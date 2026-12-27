use std::io::Read as _;
use std::path::Path;

use git2::{
    Commit, Delta, DiffFindOptions, DiffOptions, ErrorCode, Oid, Patch, Repository, Sort, Status,
    StatusOptions,
};

use crate::diff::{contains_binary_marker, parse_unified_patch};
use crate::log::assign_lane;
use crate::path::os_string_from_bytes;
use crate::repository::detect_operation;
use crate::util::{short_oid, validate_oid};
use crate::{
    BackendKind, ChangeKind, CommitDiff, CommitSummary, DiffLimits, DiffSide, EngineAvailability,
    EngineCapabilities, EngineError, FileChangeKind, FileDiff, GitEngine, HeadInfo, HeadTarget,
    LogPage, LogQuery, LogRow, RawPath, RefInfo, RefKind, RepositoryInfo, RepositoryState,
    StatusEntry, StatusReport, WorktreeDiff,
};

/// Primary in-process Git backend backed by libgit2.
#[derive(Debug, Default, Clone, Copy)]
pub struct Git2Engine;

impl Git2Engine {
    /// Creates a new libgit2 backend. No state is shared between calls.
    #[must_use]
    pub const fn new() -> Self {
        Self
    }

    /// Reports the linked libgit2 version.
    #[must_use]
    pub fn availability() -> EngineAvailability {
        let version = git2::Version::get();
        let (major, minor, patch) = version.libgit2_version();
        EngineAvailability {
            backend: BackendKind::Git2,
            available: true,
            version: Some(format!("{major}.{minor}.{patch}")),
        }
    }
}

impl GitEngine for Git2Engine {
    fn backend(&self) -> BackendKind {
        BackendKind::Git2
    }

    fn capabilities(&self) -> EngineCapabilities {
        EngineCapabilities {
            supports_head_info: true,
            supports_repository_info: true,
            supports_repository_state: true,
            supports_refs: true,
            supports_status: true,
            supports_log: true,
            supports_commit_diff: true,
            supports_worktree_diff: true,
            supports_network: false,
        }
    }

    fn head_info(&self, repository: &Path) -> Result<HeadInfo, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        head_info_from_repo(&repo)
    }

    fn repository_info(&self, repository: &Path) -> Result<RepositoryInfo, EngineError> {
        let repo = Repository::discover(repository).map_err(map_open_error)?;
        if repo.is_bare() {
            return Err(EngineError::BareRepository);
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let root = std::fs::canonicalize(workdir)?;
        let name = root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| root.display().to_string());
        Ok(RepositoryInfo {
            root,
            git_dir: repo.path().to_path_buf(),
            name,
        })
    }

    fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let head = head_info_from_repo(&repo)?;
        Ok(RepositoryState {
            head,
            operation: detect_operation(repo.path()),
        })
    }

    fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let head_branch = match head_info_from_repo(&repo)?.target {
            HeadTarget::Branch { name } => Some(format!("refs/heads/{name}")),
            HeadTarget::Detached => None,
        };
        let mut refs = Vec::new();
        for reference in repo.references().map_err(map_git2)?.flatten() {
            let full_name = String::from_utf8_lossy(reference.name_bytes()).into_owned();
            if !full_name.starts_with("refs/") {
                continue;
            }
            let kind = classify_ref(&full_name);
            let name = short_ref_name(&full_name, kind);
            let target_oid = reference
                .target()
                .or_else(|| {
                    reference
                        .resolve()
                        .ok()
                        .and_then(|resolved| resolved.target())
                })
                .map(|oid| oid.to_string());
            let commit_oid = reference
                .peel_to_commit()
                .ok()
                .map(|commit| commit.id().to_string());
            let is_head = head_branch.as_deref() == Some(full_name.as_str());
            refs.push(RefInfo {
                name,
                full_name,
                kind,
                target_oid,
                commit_oid,
                is_head,
            });
        }
        RefInfo::sort(&mut refs);
        Ok(refs)
    }

    fn status(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let mut options = StatusOptions::new();
        options
            .include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false)
            .include_unmodified(false)
            .renames_head_to_index(true)
            .renames_index_to_workdir(true)
            .sort_case_sensitively(true);
        let statuses = repo.statuses(Some(&mut options)).map_err(map_git2)?;
        let mut entries = Vec::new();
        for entry in statuses.iter() {
            let status = entry.status();
            if status.is_ignored() || status == Status::CURRENT {
                continue;
            }
            let head_to_index = entry.head_to_index();
            let index_to_workdir = entry.index_to_workdir();
            let path_bytes = index_to_workdir
                .as_ref()
                .and_then(|delta| path_from_delta(delta, false))
                .or_else(|| {
                    head_to_index
                        .as_ref()
                        .and_then(|delta| path_from_delta(delta, false))
                })
                .unwrap_or_else(|| entry.path_bytes().to_vec());

            let conflicted = status.is_conflicted();
            let staged = if conflicted {
                None
            } else {
                index_change_kind(status)
            };
            let mut unstaged = if conflicted {
                None
            } else {
                worktree_change_kind(status)
            };
            let mut untracked = false;
            if status.is_wt_new() && !conflicted {
                untracked = true;
                unstaged = None;
            }

            let original_path = if status.is_index_renamed() {
                head_to_index
                    .as_ref()
                    .and_then(|delta| path_from_delta(delta, true))
                    .filter(|old| old.as_slice() != path_bytes.as_slice())
                    .map(RawPath::from_bytes)
            } else if status.is_wt_renamed() {
                index_to_workdir
                    .as_ref()
                    .and_then(|delta| path_from_delta(delta, true))
                    .filter(|old| old.as_slice() != path_bytes.as_slice())
                    .map(RawPath::from_bytes)
            } else {
                None
            };

            if staged.is_none() && unstaged.is_none() && !untracked && !conflicted {
                continue;
            }
            entries.push(StatusEntry {
                path: RawPath::from_bytes(path_bytes),
                original_path,
                staged,
                unstaged,
                untracked,
                conflicted,
            });
        }
        Ok(StatusReport::from_entries(entries))
    }

    fn log(&self, repository: &Path, query: &LogQuery) -> Result<LogPage, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if head_is_unborn(&repo) {
            return Ok(LogPage {
                commits: Vec::new(),
                next_cursor: None,
            });
        }
        let mut walk = repo.revwalk().map_err(map_git2)?;
        walk.set_sorting(Sort::TIME).map_err(map_git2)?;
        walk.push_head().map_err(map_git2)?;

        let limit = query.effective_limit() as usize;
        let initial_offset = query.cursor.offset as usize;
        let mut remaining_skip = initial_offset;
        let mut lanes = query.cursor.lanes.clone();
        let mut rows = Vec::with_capacity(limit);
        let mut has_more = false;

        for oid in walk {
            let oid = oid.map_err(map_git2)?;
            if remaining_skip > 0 {
                remaining_skip -= 1;
                continue;
            }
            if rows.len() == limit {
                has_more = true;
                break;
            }
            let commit = repo.find_commit(oid).map_err(map_git2)?;
            let summary = commit_summary(&commit);
            let assignment = assign_lane(&mut lanes, &summary.oid, &summary.parent_oids);
            rows.push(LogRow {
                commit: summary,
                lane: assignment.lane,
                graph: assignment.graph,
            });
        }

        let next_cursor = if has_more {
            let offset = initial_offset
                .saturating_add(rows.len())
                .min(u32::MAX as usize) as u32;
            Some(crate::LogCursor {
                version: crate::LOG_CURSOR_VERSION,
                offset,
                lanes,
            })
        } else {
            None
        };
        Ok(LogPage {
            commits: rows,
            next_cursor,
        })
    }

    fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        validate_oid(oid)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let parsed_oid =
            Oid::from_str(oid).map_err(|_| EngineError::InvalidObjectId(oid.to_owned()))?;
        let commit = repo
            .find_commit(parsed_oid)
            .map_err(|error| map_object_error(error, oid))?;
        let summary = commit_summary(&commit);
        let base_oid = summary.parent_oids.first().cloned();
        let old_tree = if commit.parent_count() > 0 {
            Some(
                commit
                    .parent(0)
                    .map_err(map_git2)?
                    .tree()
                    .map_err(map_git2)?,
            )
        } else {
            None
        };
        let new_tree = commit.tree().map_err(map_git2)?;
        let mut options = DiffOptions::new();
        options.context_lines(3).include_typechange(true);
        let mut diff = repo
            .diff_tree_to_tree(old_tree.as_ref(), Some(&new_tree), Some(&mut options))
            .map_err(map_git2)?;
        let mut find_options = DiffFindOptions::new();
        find_options.renames(true);
        diff.find_similar(Some(&mut find_options))
            .map_err(map_git2)?;

        let files = collect_file_diffs(
            &repo,
            &diff,
            &base_oid,
            DiffSide::Commit,
            &summary.oid,
            limits,
        )?;

        Ok(CommitDiff {
            commit: summary,
            base_oid,
            files,
        })
    }

    fn worktree_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError> {
        if side == DiffSide::Commit {
            return Err(EngineError::Unsupported(
                "worktree diff does not support the commit side".to_owned(),
            ));
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let index = repo.index().map_err(map_git2)?;
        let mut options = DiffOptions::new();
        options.context_lines(3).include_typechange(true);

        if side == DiffSide::Staged {
            let head_oid = match repo.head() {
                Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?.id()),
                Err(error)
                    if error.code() == ErrorCode::UnbornBranch
                        || error.code() == ErrorCode::NotFound =>
                {
                    None
                }
                Err(error) => return Err(map_git2(error)),
            };
            let base_oid = head_oid.map(|oid| oid.to_string());
            let state_token =
                head_oid.map_or_else(|| "staged:unborn".to_owned(), |oid| format!("staged:{oid}"));
            let head_tree = match head_oid {
                Some(oid) => Some(
                    repo.find_commit(oid)
                        .map_err(map_git2)?
                        .tree()
                        .map_err(map_git2)?,
                ),
                None => None,
            };
            let mut diff = repo
                .diff_tree_to_index(head_tree.as_ref(), Some(&index), Some(&mut options))
                .map_err(map_git2)?;
            let mut find_options = DiffFindOptions::new();
            find_options.renames(true);
            diff.find_similar(Some(&mut find_options))
                .map_err(map_git2)?;
            let files = collect_file_diffs(
                &repo,
                &diff,
                &base_oid,
                DiffSide::Staged,
                &state_token,
                limits,
            )?;
            return Ok(WorktreeDiff {
                side,
                base_oid,
                files,
            });
        }

        options
            .include_untracked(true)
            .recurse_untracked_dirs(true)
            .show_untracked_content(true);
        let base_oid = None;
        let state_token = "unstaged:worktree".to_owned();
        let diff = repo
            .diff_index_to_workdir(Some(&index), Some(&mut options))
            .map_err(map_git2)?;
        let files = collect_file_diffs(
            &repo,
            &diff,
            &base_oid,
            DiffSide::Unstaged,
            &state_token,
            limits,
        )?;
        Ok(WorktreeDiff {
            side,
            base_oid,
            files,
        })
    }
}

fn collect_file_diffs(
    repo: &Repository,
    diff: &git2::Diff<'_>,
    base_oid: &Option<String>,
    side: DiffSide,
    state_token: &str,
    limits: &DiffLimits,
) -> Result<Vec<FileDiff>, EngineError> {
    let mut files = Vec::new();
    for (index, delta) in diff.deltas().enumerate() {
        files.push(build_file_diff(
            repo,
            diff,
            index,
            &delta,
            base_oid,
            side,
            state_token,
            limits,
        )?);
    }
    Ok(files)
}

fn head_is_unborn(repo: &Repository) -> bool {
    match repo.head() {
        Ok(_) => false,
        Err(error) => {
            error.code() == ErrorCode::UnbornBranch || error.code() == ErrorCode::NotFound
        }
    }
}

fn head_info_from_repo(repo: &Repository) -> Result<HeadInfo, EngineError> {
    let head_ref = repo
        .find_reference("HEAD")
        .map_err(|error| EngineError::Git2(error.message().to_owned()))?;
    let symbolic_target = head_ref
        .symbolic_target()
        .map_err(|error| EngineError::Git2(error.message().to_owned()))?
        .map(str::to_owned);

    let oid = match repo.head() {
        Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?.id().to_string()),
        Err(error) if error.code() == ErrorCode::UnbornBranch => None,
        Err(error) => return Err(map_git2(error)),
    };

    let target = symbolic_target.map_or(HeadTarget::Detached, |full_name| {
        let name = full_name
            .strip_prefix("refs/heads/")
            .unwrap_or(&full_name)
            .to_owned();
        HeadTarget::Branch { name }
    });

    Ok(HeadInfo { oid, target })
}

fn classify_ref(full_name: &str) -> RefKind {
    if full_name.starts_with("refs/heads/") {
        RefKind::LocalBranch
    } else if full_name.starts_with("refs/remotes/") {
        RefKind::RemoteBranch
    } else if full_name.starts_with("refs/tags/") {
        RefKind::Tag
    } else {
        RefKind::Other
    }
}

fn short_ref_name(full_name: &str, kind: RefKind) -> String {
    match kind {
        RefKind::LocalBranch => full_name
            .strip_prefix("refs/heads/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::RemoteBranch => full_name
            .strip_prefix("refs/remotes/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::Tag => full_name
            .strip_prefix("refs/tags/")
            .unwrap_or(full_name)
            .to_owned(),
        RefKind::Other => full_name.to_owned(),
    }
}

fn path_from_delta(delta: &git2::DiffDelta<'_>, old: bool) -> Option<Vec<u8>> {
    let file = if old {
        delta.old_file()
    } else {
        delta.new_file()
    };
    file.path_bytes().map(ToOwned::to_owned)
}

fn index_change_kind(status: Status) -> Option<ChangeKind> {
    if status.is_index_new() {
        Some(ChangeKind::Added)
    } else if status.is_index_modified() {
        Some(ChangeKind::Modified)
    } else if status.is_index_deleted() {
        Some(ChangeKind::Deleted)
    } else if status.is_index_renamed() {
        Some(ChangeKind::Renamed)
    } else if status.is_index_typechange() {
        Some(ChangeKind::TypeChange)
    } else {
        None
    }
}

fn worktree_change_kind(status: Status) -> Option<ChangeKind> {
    if status.is_wt_modified() {
        Some(ChangeKind::Modified)
    } else if status.is_wt_deleted() {
        Some(ChangeKind::Deleted)
    } else if status.is_wt_renamed() {
        Some(ChangeKind::Renamed)
    } else if status.is_wt_typechange() {
        Some(ChangeKind::TypeChange)
    } else {
        None
    }
}

fn commit_summary(commit: &Commit<'_>) -> CommitSummary {
    let oid = commit.id().to_string();
    let author = commit.author();
    let committer = commit.committer();
    CommitSummary {
        short_oid: short_oid(&oid),
        parent_oids: commit.parent_ids().map(|id| id.to_string()).collect(),
        summary: commit
            .summary_bytes()
            .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
            .unwrap_or_default(),
        message: String::from_utf8_lossy(commit.message_bytes()).into_owned(),
        author_name: author
            .name()
            .map(|name| name.to_owned())
            .unwrap_or_default(),
        author_email: author
            .email()
            .map(|email| email.to_owned())
            .unwrap_or_default(),
        authored_at: author.when().seconds(),
        committed_at: committer.when().seconds(),
        oid,
    }
}

fn blob_is_binary(repo: &Repository, oid: Oid) -> bool {
    if oid.is_zero() {
        return false;
    }
    repo.find_blob(oid)
        .map(|blob| blob.is_binary())
        .unwrap_or(false)
}

fn delta_file_kind(status: Delta) -> FileChangeKind {
    match status {
        Delta::Added | Delta::Untracked => FileChangeKind::Added,
        Delta::Deleted => FileChangeKind::Deleted,
        Delta::Modified => FileChangeKind::Modified,
        Delta::Renamed => FileChangeKind::Renamed,
        Delta::Copied => FileChangeKind::Copied,
        Delta::Typechange => FileChangeKind::TypeChange,
        _ => FileChangeKind::Other,
    }
}

fn workdir_file_is_binary(repo: &Repository, delta: &git2::DiffDelta<'_>) -> bool {
    let Some(workdir) = repo.workdir() else {
        return false;
    };
    let Some(path_bytes) = delta.new_file().path_bytes() else {
        return false;
    };
    let path = workdir.join(os_string_from_bytes(path_bytes));
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut buffer = [0u8; 8000];
    let read = file.read(&mut buffer).unwrap_or(0);
    buffer[..read].contains(&0)
}

fn binary_file_diff(
    path_bytes: Vec<u8>,
    old_path: Option<RawPath>,
    status: FileChangeKind,
    side: DiffSide,
    base_oid: &Option<String>,
    state_token: &str,
) -> FileDiff {
    FileDiff {
        path: RawPath::from_bytes(path_bytes),
        old_path,
        status,
        side,
        base_oid: base_oid.clone(),
        state_token: state_token.to_owned(),
        is_binary: true,
        encoding_lossy: false,
        truncated: false,
        total_lines: None,
        hunks: Vec::new(),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_file_diff(
    repo: &Repository,
    diff: &git2::Diff<'_>,
    index: usize,
    delta: &git2::DiffDelta<'_>,
    base_oid: &Option<String>,
    side: DiffSide,
    state_token: &str,
    limits: &DiffLimits,
) -> Result<FileDiff, EngineError> {
    let status = delta_file_kind(delta.status());
    let old_bytes = delta.old_file().path_bytes().map(ToOwned::to_owned);
    let new_bytes = delta.new_file().path_bytes().map(ToOwned::to_owned);
    let path_bytes = match status {
        FileChangeKind::Deleted => old_bytes.clone().or_else(|| new_bytes.clone()),
        _ => new_bytes.clone().or_else(|| old_bytes.clone()),
    }
    .unwrap_or_default();
    let old_path = if matches!(status, FileChangeKind::Renamed | FileChangeKind::Copied) {
        old_bytes
            .filter(|old| old != &path_bytes)
            .map(RawPath::from_bytes)
    } else {
        None
    };
    let is_binary = blob_is_binary(repo, delta.old_file().id())
        || blob_is_binary(repo, delta.new_file().id())
        || (side == DiffSide::Unstaged && workdir_file_is_binary(repo, delta));

    if is_binary {
        return Ok(binary_file_diff(
            path_bytes,
            old_path,
            status,
            side,
            base_oid,
            state_token,
        ));
    }

    let patch_bytes = match Patch::from_diff(diff, index).map_err(map_git2)? {
        Some(mut patch) => {
            let buffer = patch.to_buf().map_err(map_git2)?;
            Some(buffer.as_ref().to_vec())
        }
        None => None,
    };
    if let Some(bytes) = &patch_bytes
        && contains_binary_marker(bytes)
    {
        return Ok(binary_file_diff(
            path_bytes,
            old_path,
            status,
            side,
            base_oid,
            state_token,
        ));
    }

    let parsed = patch_bytes
        .as_deref()
        .map(|bytes| parse_unified_patch(bytes, side, limits));
    let (hunks, truncated, total_lines, encoding_lossy) = match parsed {
        Some(parsed) => (
            parsed.hunks,
            parsed.truncated,
            Some(parsed.total_lines),
            parsed.encoding_lossy,
        ),
        None => (Vec::new(), false, Some(0), false),
    };

    Ok(FileDiff {
        path: RawPath::from_bytes(path_bytes),
        old_path,
        status,
        side,
        base_oid: base_oid.clone(),
        state_token: state_token.to_owned(),
        is_binary: false,
        encoding_lossy,
        truncated,
        total_lines,
        hunks,
    })
}

fn map_open_error(error: git2::Error) -> EngineError {
    if error.code() == ErrorCode::NotFound {
        EngineError::NotARepository
    } else {
        EngineError::Git2(error.message().to_owned())
    }
}

fn map_object_error(error: git2::Error, oid: &str) -> EngineError {
    if error.code() == ErrorCode::NotFound {
        EngineError::ObjectNotFound(oid.to_owned())
    } else {
        map_git2(error)
    }
}

fn map_git2(error: git2::Error) -> EngineError {
    EngineError::Git2(error.message().to_owned())
}
