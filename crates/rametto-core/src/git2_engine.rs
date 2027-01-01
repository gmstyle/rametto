use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use git2::build::CheckoutBuilder;
use git2::{
    ApplyLocation, BranchType, Commit, Delta, DiffFindOptions, DiffOptions, ErrorCode, IndexEntry,
    IndexEntryExtendedFlag, IndexEntryFlag, IndexTime, Oid, Patch, Repository, Sort, StashFlags,
    Status, StatusOptions,
};

use crate::diff::{contains_binary_marker, parse_unified_patch};
use crate::history::{
    DEFAULT_MAX_CONFLICT_BYTES, classify_conflict_kind, decode_bounded_stage_bytes,
    ensure_path_within_worktree, parse_conflict_hunks, validate_revision_arg,
};
use crate::log::assign_lane;
use crate::path::os_string_from_bytes;
use crate::refs::{validate_branch_name, validate_tag_name};
use crate::repository::detect_operation;
use crate::sync::{validate_remote_name, validate_remote_url};
use crate::util::{resolve_common_git_dir, short_oid, validate_oid, worktree_state_token};
use crate::{
    BackendKind, BranchTracking, ChangeKind, CherryPickRequest, CommitDiff, CommitRequest,
    CommitSummary, ConflictFile, ConflictResolution, ConflictStageContent, DiffLimits, DiffSide,
    EngineAvailability, EngineCapabilities, EngineError, FetchRequest, FileChangeKind, FileDiff,
    GitEngine, HeadInfo, HeadTarget, HistoryOperationResult, HistoryOutcome, LogPage, LogQuery,
    LogRow, MergeRequest, PullRequest, PushRequest, RangeDiff, RawPath, RebaseRequest, RefInfo,
    RefKind, ReflogEntry, RemoteInfo, RepositoryInfo, RepositoryState, ResetMode, ResetRequest,
    ResolveConflictRequest, RevertRequest, StashEntry, StashPushRequest, StatusEntry, StatusReport,
    SyncProgress, SyncSummary, WorktreeDiff,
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
            supports_staging: true,
            supports_commit: true,
            supports_ref_mutations: true,
            supports_stash: true,
            supports_network: false,
            supports_history_writes: false,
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
        let tracking = compute_branch_tracking(&repo, &head);
        Ok(RepositoryState {
            head,
            operation: detect_operation(repo.path()),
            tracking,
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
            let peeled_commit = reference.peel_to_commit().ok();
            let commit_oid = peeled_commit.as_ref().map(|commit| commit.id().to_string());
            let (is_annotated, tag_message, tagger_date) = if kind == RefKind::Tag {
                let commit_time = peeled_commit
                    .as_ref()
                    .map(|commit| commit.committer().when().seconds());
                match reference.peel_to_tag() {
                    Ok(tag) => (
                        true,
                        tag.message()
                            .ok()
                            .flatten()
                            .and_then(crate::refs::extract_tag_subject),
                        tag.tagger().map(|sig| sig.when().seconds()).or(commit_time),
                    ),
                    Err(_) => (false, None, commit_time),
                }
            } else {
                (false, None, None)
            };
            let is_head = head_branch.as_deref() == Some(full_name.as_str());
            refs.push(RefInfo {
                name,
                full_name,
                kind,
                target_oid,
                commit_oid,
                is_head,
                is_annotated,
                tag_message,
                tagger_date,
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
            .recurse_ignored_dirs(false)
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
        let mut walk = repo.revwalk().map_err(map_git2)?;
        walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
            .map_err(map_git2)?;
        let mut has_seed = false;
        if !head_is_unborn(&repo) {
            walk.push_head().map_err(map_git2)?;
            has_seed = true;
        }
        if query.scope == crate::LogScope::All {
            for reference in repo.references().map_err(map_git2)? {
                let reference = reference.map_err(map_git2)?;
                let name = String::from_utf8_lossy(reference.name_bytes());
                let is_branch_or_tag = name.starts_with("refs/heads/")
                    || name.starts_with("refs/remotes/")
                    || name.starts_with("refs/tags/");
                if !is_branch_or_tag {
                    continue;
                }
                if let Ok(commit) = reference.peel_to_commit() {
                    walk.push(commit.id()).map_err(map_git2)?;
                    has_seed = true;
                }
            }
        }
        if !has_seed {
            return Ok(LogPage {
                commits: Vec::new(),
                next_cursor: None,
            });
        }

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

    fn search_commits(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if cancel.load(Ordering::Relaxed) {
            return Ok((Vec::new(), false));
        }
        let mut walk = repo.revwalk().map_err(map_git2)?;
        walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
            .map_err(map_git2)?;
        let mut has_seed = false;
        if !head_is_unborn(&repo) {
            walk.push_head().map_err(map_git2)?;
            has_seed = true;
        }
        for reference in repo.references().map_err(map_git2)? {
            let reference = reference.map_err(map_git2)?;
            let name = String::from_utf8_lossy(reference.name_bytes());
            let is_branch_or_tag = name.starts_with("refs/heads/")
                || name.starts_with("refs/remotes/")
                || name.starts_with("refs/tags/");
            if !is_branch_or_tag {
                continue;
            }
            if let Ok(commit) = reference.peel_to_commit() {
                walk.push(commit.id()).map_err(map_git2)?;
                has_seed = true;
            }
        }
        if !has_seed {
            return Ok((Vec::new(), false));
        }

        let mut matched = 0usize;
        let mut results = Vec::with_capacity(limit);
        let mut has_more = false;
        let needle_is_ascii = needle_lower.is_ascii();
        let needle_is_hex =
            !needle_lower.is_empty() && needle_lower.bytes().all(|byte| byte.is_ascii_hexdigit());

        for oid in walk {
            if cancel.load(Ordering::Relaxed) {
                return Ok((Vec::new(), false));
            }
            let oid = oid.map_err(map_git2)?;
            let commit = repo.find_commit(oid).map_err(map_git2)?;
            let author = commit.author();
            let message_match = commit.message().ok().is_some_and(|message| {
                contains_lower_needle(message, needle_lower, needle_is_ascii)
            });
            let author_match = author
                .name()
                .ok()
                .is_some_and(|name| contains_lower_needle(name, needle_lower, needle_is_ascii))
                || author.email().ok().is_some_and(|email| {
                    contains_lower_needle(email, needle_lower, needle_is_ascii)
                });
            let is_match = message_match
                || author_match
                || (needle_is_hex && oid.to_string().starts_with(needle_lower));
            if !is_match {
                continue;
            }
            if matched < offset {
                matched += 1;
                continue;
            }
            if results.len() == limit {
                has_more = true;
                break;
            }
            results.push(commit_summary(&commit));
            matched += 1;
        }
        Ok((results, has_more))
    }

    fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        validate_oid(oid)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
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

    fn compare_revisions(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<RangeDiff, EngineError> {
        validate_revision_arg(base_ref)?;
        validate_revision_arg(head_ref)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let base_commit = resolve_revision_commit(&repo, base_ref)?;
        let head_commit = resolve_revision_commit(&repo, head_ref)?;
        let base = commit_summary(&base_commit);
        let head = commit_summary(&head_commit);
        let old_tree = base_commit.tree().map_err(map_git2)?;
        let new_tree = head_commit.tree().map_err(map_git2)?;
        let mut options = DiffOptions::new();
        options.context_lines(3).include_typechange(true);
        let mut diff = repo
            .diff_tree_to_tree(Some(&old_tree), Some(&new_tree), Some(&mut options))
            .map_err(map_git2)?;
        let mut find_options = DiffFindOptions::new();
        find_options.renames(true);
        diff.find_similar(Some(&mut find_options))
            .map_err(map_git2)?;

        let base_oid = Some(base.oid.clone());
        let state_token = format!("{}..{}", base.oid, head.oid);
        let files = collect_file_diffs(
            &repo,
            &diff,
            &base_oid,
            DiffSide::Commit,
            &state_token,
            limits,
        )?;
        Ok(RangeDiff { base, head, files })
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
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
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
        let mut diff = repo
            .diff_index_to_workdir(Some(&index), Some(&mut options))
            .map_err(map_git2)?;
        let mut find_options = DiffFindOptions::new();
        find_options.renames(true).for_untracked(true);
        diff.find_similar(Some(&mut find_options))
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

    fn stage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let mut index = repo.index().map_err(map_git2)?;
        if let Some(old) = old_path {
            let old_rel = raw_path_os(old);
            if index.get_path(&old_rel, 0).is_some() {
                index.remove_path(&old_rel).map_err(map_git2)?;
            }
        }
        let rel = raw_path_os(path);
        let full = workdir.join(&rel);
        if std::fs::symlink_metadata(&full).is_ok() {
            index.add_path(&rel).map_err(map_git2)?;
        } else if index.get_path(&rel, 0).is_some() {
            index.remove_path(&rel).map_err(map_git2)?;
        }
        index.write().map_err(map_git2)?;
        Ok(())
    }

    fn unstage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let mut paths = vec![raw_path_os(path)];
        if let Some(old) = old_path {
            paths.push(raw_path_os(old));
        }
        let head = match repo.head() {
            Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?),
            Err(error)
                if error.code() == ErrorCode::UnbornBranch
                    || error.code() == ErrorCode::NotFound =>
            {
                None
            }
            Err(error) => return Err(map_git2(error)),
        };
        if let Some(commit) = head {
            repo.reset_default(Some(commit.as_object()), paths.iter().map(PathBuf::as_path))
                .map_err(map_git2)?;
        } else {
            let mut index = repo.index().map_err(map_git2)?;
            for rel in &paths {
                if index.get_path(rel, 0).is_some() {
                    index.remove_path(rel).map_err(map_git2)?;
                }
            }
            index.write().map_err(map_git2)?;
        }
        Ok(())
    }

    fn stage_all(&self, repository: &Path) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let status = self.status(repository)?;
        let targets: Vec<_> = status
            .entries
            .into_iter()
            .filter(|entry| !entry.conflicted && (entry.unstaged.is_some() || entry.untracked))
            .collect();
        if targets.is_empty() {
            return Ok(());
        }
        let mut index = repo.index().map_err(map_git2)?;
        for entry in &targets {
            if let Some(old) = &entry.original_path {
                let old_rel = raw_path_os(old);
                if index.get_path(&old_rel, 0).is_some() {
                    index.remove_path(&old_rel).map_err(map_git2)?;
                }
            }
            let rel = raw_path_os(&entry.path);
            let full = workdir.join(&rel);
            if std::fs::symlink_metadata(&full).is_ok() {
                index.add_path(&rel).map_err(map_git2)?;
            } else if index.get_path(&rel, 0).is_some() {
                index.remove_path(&rel).map_err(map_git2)?;
            }
        }
        index.write().map_err(map_git2)?;
        Ok(())
    }

    fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let status = self.status(repository)?;
        let targets: Vec<_> = status
            .entries
            .into_iter()
            .filter(|entry| {
                !entry.conflicted
                    && (entry.unstaged.is_some() || entry.untracked)
                    && paths.contains(&entry.path)
            })
            .collect();
        if targets.is_empty() {
            return Ok(());
        }
        let mut index = repo.index().map_err(map_git2)?;
        for entry in &targets {
            if let Some(old) = &entry.original_path {
                let old_rel = raw_path_os(old);
                if index.get_path(&old_rel, 0).is_some() {
                    index.remove_path(&old_rel).map_err(map_git2)?;
                }
            }
            let rel = raw_path_os(&entry.path);
            let full = workdir.join(&rel);
            if std::fs::symlink_metadata(&full).is_ok() {
                index.add_path(&rel).map_err(map_git2)?;
            } else if index.get_path(&rel, 0).is_some() {
                index.remove_path(&rel).map_err(map_git2)?;
            }
        }
        index.write().map_err(map_git2)?;
        Ok(())
    }

    fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let status = self.status(repository)?;
        let mut os_paths = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() || !paths.contains(&entry.path) {
                continue;
            }
            os_paths.push(raw_path_os(&entry.path));
            if let Some(old) = &entry.original_path {
                os_paths.push(raw_path_os(old));
            }
        }
        if os_paths.is_empty() {
            return Ok(());
        }
        let head = match repo.head() {
            Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?),
            Err(error)
                if error.code() == ErrorCode::UnbornBranch
                    || error.code() == ErrorCode::NotFound =>
            {
                None
            }
            Err(error) => return Err(map_git2(error)),
        };
        if let Some(commit) = head {
            repo.reset_default(
                Some(commit.as_object()),
                os_paths.iter().map(PathBuf::as_path),
            )
            .map_err(map_git2)?;
        } else {
            let mut index = repo.index().map_err(map_git2)?;
            for rel in &os_paths {
                if index.get_path(rel, 0).is_some() {
                    index.remove_path(rel).map_err(map_git2)?;
                }
            }
            index.write().map_err(map_git2)?;
        }
        Ok(())
    }

    fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let status = self.status(repository)?;
        let mut untracked = Vec::new();
        let mut tracked = Vec::new();
        for path in paths {
            let Some(entry) = status.entries.iter().find(|entry| entry.path == *path) else {
                return Err(EngineError::InvalidOperation(format!(
                    "{} has no working-tree changes",
                    path.display_lossy()
                )));
            };
            if entry.conflicted || (!entry.untracked && entry.unstaged.is_none()) {
                return Err(EngineError::InvalidOperation(format!(
                    "{} has no unstaged changes to discard",
                    path.display_lossy()
                )));
            }
            if entry.untracked {
                untracked.push(path);
            } else {
                tracked.push(path);
            }
        }
        if !tracked.is_empty() && has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        for path in untracked {
            let full = workdir.join(raw_path_os(path));
            match std::fs::remove_file(&full) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(EngineError::Io(error)),
            }
        }
        if !tracked.is_empty() {
            let mut options = CheckoutBuilder::new();
            options.force();
            for path in tracked {
                let rel = raw_path_os(path);
                options.path(rel.as_path()).map_err(map_git2)?;
            }
            repo.checkout_index(None, Some(&mut options))
                .map_err(map_checkout_conflict)?;
        }
        Ok(())
    }

    fn unstage_all(&self, repository: &Path) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let status = self.status(repository)?;
        let mut paths = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() {
                continue;
            }
            paths.push(raw_path_os(&entry.path));
            if let Some(old) = &entry.original_path {
                paths.push(raw_path_os(old));
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        let head = match repo.head() {
            Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?),
            Err(error)
                if error.code() == ErrorCode::UnbornBranch
                    || error.code() == ErrorCode::NotFound =>
            {
                None
            }
            Err(error) => return Err(map_git2(error)),
        };
        if let Some(commit) = head {
            repo.reset_default(Some(commit.as_object()), paths.iter().map(PathBuf::as_path))
                .map_err(map_git2)?;
        } else {
            let mut index = repo.index().map_err(map_git2)?;
            for rel in &paths {
                if index.get_path(rel, 0).is_some() {
                    index.remove_path(rel).map_err(map_git2)?;
                }
            }
            index.write().map_err(map_git2)?;
        }
        Ok(())
    }

    fn discard_path(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if !untracked && has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let rel = raw_path_os(path);
        if untracked {
            let full = workdir.join(&rel);
            match std::fs::remove_file(&full) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(EngineError::Io(error)),
            }
        } else {
            let mut options = CheckoutBuilder::new();
            options.force().path(rel.as_path()).map_err(map_git2)?;
            repo.checkout_index(None, Some(&mut options))
                .map_err(map_checkout_conflict)?;
            Ok(())
        }
    }

    fn apply_index_patch(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let diff = git2::Diff::from_buffer(patch)
            .map_err(|error| EngineError::PatchNotSupported(error.message().to_owned()))?;
        let rel = raw_path_os(path);
        if untracked {
            let mut mode: u32 = 0o100644;
            #[cfg(unix)]
            if let Some(workdir) = repo.workdir()
                && let Ok(metadata) = std::fs::symlink_metadata(workdir.join(&rel))
            {
                use std::os::unix::fs::PermissionsExt as _;
                if metadata.permissions().mode() & 0o111 != 0 {
                    mode = 0o100755;
                }
            }
            let mut index = repo.index().map_err(map_git2)?;
            let empty_oid = repo.blob(b"").map_err(map_git2)?;
            let entry = IndexEntry {
                ctime: IndexTime::new(0, 0),
                mtime: IndexTime::new(0, 0),
                dev: 0,
                ino: 0,
                mode,
                uid: 0,
                gid: 0,
                file_size: 0,
                id: empty_oid,
                flags: IndexEntryFlag::EXTENDED.bits(),
                flags_extended: IndexEntryExtendedFlag::INTENT_TO_ADD.bits(),
                path: path.as_bytes().to_vec(),
            };
            index.add(&entry).map_err(map_git2)?;
            index.write().map_err(map_git2)?;
        }
        if let Err(error) = repo.apply(&diff, ApplyLocation::Index, None) {
            if untracked && let Ok(mut index) = repo.index() {
                let _ = index.remove_path(&rel);
                let _ = index.write();
            }
            return Err(map_apply_error(error));
        }
        Ok(())
    }

    fn commit(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError> {
        if request.message.trim().is_empty() {
            return Err(EngineError::InvalidOperation(
                "commit message must not be empty".to_owned(),
            ));
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_commit_hooks(&repo) {
            return Err(EngineError::Unsupported(
                "repository commit hooks require the Git CLI backend".to_owned(),
            ));
        }
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let should_sign = request.sign.unwrap_or_else(|| {
            repo.config()
                .and_then(|config| config.get_bool("commit.gpgsign"))
                .unwrap_or(false)
        });
        if request.sign.is_some() || should_sign {
            return Err(EngineError::Unsupported(
                "commit signing requires the Git CLI backend".to_owned(),
            ));
        }
        let signature = repo.signature().map_err(map_identity_error)?;
        if signature.name().unwrap_or_default().trim().is_empty()
            || signature.email().unwrap_or_default().trim().is_empty()
        {
            return Err(EngineError::IdentityMissing);
        }
        let mut index = repo.index().map_err(map_git2)?;
        let tree_oid = index.write_tree().map_err(map_git2)?;
        let has_index_entries = !index.is_empty();
        let tree = repo.find_tree(tree_oid).map_err(map_git2)?;
        let head = match repo.head() {
            Ok(head) => Some(head.peel_to_commit().map_err(map_git2)?),
            Err(error)
                if error.code() == ErrorCode::UnbornBranch
                    || error.code() == ErrorCode::NotFound =>
            {
                None
            }
            Err(error) => return Err(map_git2(error)),
        };
        let oid = if request.amend {
            let head = head.ok_or_else(|| {
                EngineError::InvalidOperation("cannot amend an unborn branch".to_owned())
            })?;
            let mut parent_commits = Vec::new();
            for parent_id in head.parent_ids() {
                parent_commits.push(repo.find_commit(parent_id).map_err(map_git2)?);
            }
            let author = head.author();
            let parents: Vec<&Commit<'_>> = parent_commits.iter().collect();
            let oid = repo
                .commit(None, &author, &signature, &request.message, &tree, &parents)
                .map_err(map_git2)?;
            update_head_to_commit(&repo, oid, "commit: amend")?;
            oid
        } else if let Some(head) = &head {
            if head.tree_id() == tree.id() {
                return Err(EngineError::NothingToCommit);
            }
            repo.commit(
                Some("HEAD"),
                &signature,
                &signature,
                &request.message,
                &tree,
                &[head],
            )
            .map_err(map_git2)?
        } else {
            if !has_index_entries {
                return Err(EngineError::NothingToCommit);
            }
            repo.commit(
                Some("HEAD"),
                &signature,
                &signature,
                &request.message,
                &tree,
                &[],
            )
            .map_err(map_git2)?
        };
        let commit = repo.find_commit(oid).map_err(map_git2)?;
        Ok(commit_summary(&commit))
    }

    fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_branch(name, BranchType::Local).is_ok() {
            return Err(EngineError::ReferenceExists(name.to_owned()));
        }
        let commit = match target_oid {
            Some(oid) => {
                validate_oid(oid)?;
                let parsed =
                    Oid::from_str(oid).map_err(|_| EngineError::InvalidObjectId(oid.to_owned()))?;
                repo.find_commit(parsed)
                    .map_err(|error| map_object_error(error, oid))?
            }
            None => match repo.head() {
                Ok(head) => head.peel_to_commit().map_err(map_git2)?,
                Err(error)
                    if error.code() == ErrorCode::UnbornBranch
                        || error.code() == ErrorCode::NotFound =>
                {
                    return Err(EngineError::InvalidOperation(
                        "cannot create a branch without commits".to_owned(),
                    ));
                }
                Err(error) => return Err(map_git2(error)),
            },
        };
        repo.branch(name, &commit, false)
            .map_err(|error| map_branch_error(error, name))?;
        Ok(())
    }

    fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_branch_name(old_name)?;
        validate_branch_name(new_name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if old_name == new_name {
            return Ok(());
        }
        if repo.find_branch(new_name, BranchType::Local).is_ok() {
            return Err(EngineError::ReferenceExists(new_name.to_owned()));
        }
        let mut branch = repo
            .find_branch(old_name, BranchType::Local)
            .map_err(|error| map_branch_error(error, old_name))?;
        branch
            .rename(new_name, false)
            .map_err(|error| map_branch_error(error, new_name))?;
        Ok(())
    }

    fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let mut branch = repo
            .find_branch(name, BranchType::Local)
            .map_err(|error| map_branch_error(error, name))?;
        if branch.is_head() {
            return Err(EngineError::InvalidOperation(format!(
                "cannot delete the checked-out branch {name}"
            )));
        }
        branch
            .delete()
            .map_err(|error| map_branch_error(error, name))?;
        Ok(())
    }

    fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if has_external_filters(&repo) {
            return Err(EngineError::Unsupported(
                "repository external filters require the Git CLI backend".to_owned(),
            ));
        }
        let branch = repo
            .find_branch(name, BranchType::Local)
            .map_err(|error| map_branch_error(error, name))?;
        if branch.is_head() {
            return Ok(());
        }
        let commit = branch.get().peel_to_commit().map_err(map_git2)?;
        let mut options = CheckoutBuilder::new();
        options.safe();
        repo.checkout_tree(commit.as_object(), Some(&mut options))
            .map_err(map_checkout_conflict)?;
        repo.set_head(&format!("refs/heads/{name}"))
            .map_err(map_git2)?;
        Ok(())
    }

    fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_reference(&format!("refs/tags/{name}")).is_ok() {
            return Err(EngineError::ReferenceExists(name.to_owned()));
        }
        let target_oid = match target_oid {
            Some(oid) => {
                validate_oid(oid)?;
                Oid::from_str(oid).map_err(|_| EngineError::InvalidObjectId(oid.to_owned()))?
            }
            None => match repo.head() {
                Ok(head) => head.peel_to_commit().map_err(map_git2)?.id(),
                Err(error)
                    if error.code() == ErrorCode::UnbornBranch
                        || error.code() == ErrorCode::NotFound =>
                {
                    return Err(EngineError::InvalidOperation(
                        "cannot create a tag without commits".to_owned(),
                    ));
                }
                Err(error) => return Err(map_git2(error)),
            },
        };
        let target = repo
            .find_object(target_oid, None)
            .map_err(|error| map_object_error(error, &target_oid.to_string()))?;
        let annotated = message.map(str::trim).filter(|value| !value.is_empty());
        match annotated {
            Some(message) => {
                if repo
                    .config()
                    .and_then(|config| config.get_bool("tag.gpgSign"))
                    .unwrap_or(false)
                {
                    return Err(EngineError::Unsupported(
                        "tag signing requires the Git CLI backend".to_owned(),
                    ));
                }
                let signature = repo.signature().map_err(map_identity_error)?;
                repo.tag(name, &target, &signature, message, false)
                    .map_err(|error| map_tag_error(error, name))?;
            }
            None => {
                repo.tag_lightweight(name, &target, false)
                    .map_err(|error| map_tag_error(error, name))?;
            }
        }
        Ok(())
    }

    fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        repo.tag_delete(name)
            .map_err(|error| map_tag_error(error, name))?;
        Ok(())
    }

    fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError> {
        let mut repo = Repository::open(repository).map_err(map_open_error)?;
        let mut entries = Vec::new();
        repo.stash_foreach(|index, message, oid| {
            entries.push(StashEntry {
                index: u32::try_from(index).unwrap_or(u32::MAX),
                oid: oid.to_string(),
                message: message.to_owned(),
            });
            true
        })
        .map_err(map_git2)?;
        Ok(entries)
    }

    fn stash_push(&self, repository: &Path, request: &StashPushRequest) -> Result<(), EngineError> {
        if !request.paths.is_empty() {
            return Err(EngineError::Unsupported(
                "path-scoped stash push requires the Git CLI backend".to_owned(),
            ));
        }
        let mut repo = Repository::open(repository).map_err(map_open_error)?;
        let has_changes = {
            let mut options = StatusOptions::new();
            options
                .include_untracked(request.include_untracked)
                .include_ignored(false)
                .include_unmodified(false);
            let statuses = repo.statuses(Some(&mut options)).map_err(map_git2)?;
            statuses
                .iter()
                .any(|entry| entry.status() != Status::CURRENT && !entry.status().is_ignored())
        };
        if !has_changes {
            return Err(EngineError::StashEmpty);
        }
        let signature = repo.signature().map_err(map_identity_error)?;
        let message = request
            .message
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        let flags = request
            .include_untracked
            .then_some(StashFlags::INCLUDE_UNTRACKED);
        repo.stash_save2(&signature, message, flags)
            .map_err(map_git2)?;
        Ok(())
    }

    fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        let mut repo = Repository::open(repository).map_err(map_open_error)?;
        ensure_stash_index(&mut repo, index)?;
        let mut checkout = git2::build::CheckoutBuilder::new();
        checkout.allow_conflicts(true).conflict_style_merge(true);
        let mut options = git2::StashApplyOptions::new();
        options.checkout_options(checkout);
        repo.stash_apply(index as usize, Some(&mut options))
            .map_err(map_stash_apply_error)?;
        if repo.index().map_err(map_git2)?.has_conflicts() {
            return Err(EngineError::UnresolvedConflicts(
                "stash apply produced merge conflicts".to_owned(),
            ));
        }
        Ok(())
    }

    fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        let mut repo = Repository::open(repository).map_err(map_open_error)?;
        ensure_stash_index(&mut repo, index)?;
        let mut checkout = git2::build::CheckoutBuilder::new();
        checkout.allow_conflicts(true).conflict_style_merge(true);
        let mut options = git2::StashApplyOptions::new();
        options.checkout_options(checkout);
        repo.stash_pop(index as usize, Some(&mut options))
            .map_err(map_stash_apply_error)?;
        if repo.index().map_err(map_git2)?.has_conflicts() {
            return Err(EngineError::UnresolvedConflicts(
                "stash pop produced merge conflicts".to_owned(),
            ));
        }
        Ok(())
    }

    fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        let mut repo = Repository::open(repository).map_err(map_open_error)?;
        ensure_stash_index(&mut repo, index)?;
        repo.stash_drop(index as usize).map_err(map_git2)?;
        Ok(())
    }

    fn stash_diff(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        let entry = self
            .stash_list(repository)?
            .into_iter()
            .find(|item| item.index == index)
            .ok_or_else(|| EngineError::ReferenceNotFound(format!("stash@{{{index}}}")))?;
        let mut result = self.commit_diff(repository, &entry.oid, limits)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let parsed_oid = Oid::from_str(&entry.oid)
            .map_err(|_| EngineError::InvalidObjectId(entry.oid.clone()))?;
        let commit = repo
            .find_commit(parsed_oid)
            .map_err(|error| map_object_error(error, &entry.oid))?;
        if commit.parent_count() >= 3 {
            let untracked_tree = commit
                .parent(2)
                .map_err(map_git2)?
                .tree()
                .map_err(map_git2)?;
            let mut options = DiffOptions::new();
            options.context_lines(3).include_typechange(true);
            let diff = repo
                .diff_tree_to_tree(None, Some(&untracked_tree), Some(&mut options))
                .map_err(map_git2)?;
            let untracked_files =
                collect_file_diffs(&repo, &diff, &None, DiffSide::Commit, &entry.oid, limits)?;
            for file in untracked_files {
                if !result
                    .files
                    .iter()
                    .any(|existing| existing.path == file.path)
                {
                    result.files.push(file);
                }
            }
        }
        Ok(result)
    }

    fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let names = repo.remotes().map_err(map_git2)?;
        let mut remotes = Vec::new();
        for name in names.iter().flatten() {
            let remote = repo.find_remote(name).map_err(map_git2)?;
            let fetch_url = remote.url().unwrap_or_default().to_owned();
            let push_url = remote
                .pushurl()
                .ok()
                .flatten()
                .filter(|url| *url != fetch_url.as_str())
                .map(str::to_owned);
            remotes.push(RemoteInfo {
                name: name.to_owned(),
                fetch_url,
                push_url,
            });
        }
        remotes.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(remotes)
    }

    fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        validate_remote_url(url)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_remote(name).is_ok() {
            return Err(EngineError::RemoteExists(name.to_owned()));
        }
        let _ = repo.remote(name, url).map_err(|error| {
            if error.code() == ErrorCode::Exists {
                EngineError::RemoteExists(name.to_owned())
            } else {
                map_git2(error)
            }
        })?;
        Ok(())
    }

    fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_remote_name(old_name)?;
        validate_remote_name(new_name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_remote(old_name).is_err() {
            return Err(EngineError::RemoteNotFound(old_name.to_owned()));
        }
        if old_name == new_name {
            return Ok(());
        }
        if repo.find_remote(new_name).is_ok() {
            return Err(EngineError::RemoteExists(new_name.to_owned()));
        }
        let _ = repo
            .remote_rename(old_name, new_name)
            .map_err(|error| match error.code() {
                ErrorCode::NotFound => EngineError::RemoteNotFound(old_name.to_owned()),
                ErrorCode::Exists => EngineError::RemoteExists(new_name.to_owned()),
                _ => map_git2(error),
            })?;
        Ok(())
    }

    fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_remote(name).is_err() {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        repo.remote_delete(name).map_err(|error| {
            if error.code() == ErrorCode::NotFound {
                EngineError::RemoteNotFound(name.to_owned())
            } else {
                map_git2(error)
            }
        })?;
        Ok(())
    }

    fn set_remote_url(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        validate_remote_url(url)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if repo.find_remote(name).is_err() {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        let result = if push {
            repo.remote_set_pushurl(name, Some(url))
        } else {
            repo.remote_set_url(name, url)
        };
        result.map_err(|error| {
            if error.code() == ErrorCode::NotFound {
                EngineError::RemoteNotFound(name.to_owned())
            } else {
                map_git2(error)
            }
        })?;
        Ok(())
    }

    fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(branch)?;
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let mut local = repo
            .find_branch(branch, BranchType::Local)
            .map_err(|error| map_branch_error(error, branch))?;
        if let Some(target) = upstream {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err(EngineError::InvalidReferenceName(target.to_owned()));
            }
            let exists = repo.find_branch(trimmed, BranchType::Remote).is_ok()
                || repo.find_branch(trimmed, BranchType::Local).is_ok();
            if !exists {
                return Err(EngineError::ReferenceNotFound(trimmed.to_owned()));
            }
            local.set_upstream(Some(trimmed)).map_err(map_git2)?;
        } else {
            local.set_upstream(None).map_err(map_git2)?;
        }
        Ok(())
    }

    fn fetch(
        &self,
        _repository: &Path,
        _request: &FetchRequest,
        _cancel: &AtomicBool,
        _on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        Err(EngineError::Unsupported(
            "network synchronization requires the Git CLI backend".to_owned(),
        ))
    }

    fn pull(
        &self,
        _repository: &Path,
        _request: &PullRequest,
        _cancel: &AtomicBool,
        _on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        Err(EngineError::Unsupported(
            "network synchronization requires the Git CLI backend".to_owned(),
        ))
    }

    fn push(
        &self,
        _repository: &Path,
        _request: &PushRequest,
        _cancel: &AtomicBool,
        _on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        Err(EngineError::Unsupported(
            "network synchronization requires the Git CLI backend".to_owned(),
        ))
    }

    fn merge(
        &self,
        _repository: &Path,
        _request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn rebase(
        &self,
        _repository: &Path,
        _request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn cherry_pick(
        &self,
        _repository: &Path,
        _request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn revert(
        &self,
        _repository: &Path,
        _request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn continue_operation(
        &self,
        _repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn abort_operation(&self, _repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn skip_operation(&self, _repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        Err(EngineError::Unsupported(
            "history sequencing operations require the Git CLI".to_owned(),
        ))
    }

    fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        let target = validate_revision_arg(&request.target)?;
        if request.mode == ResetMode::Keep {
            return Err(EngineError::Unsupported(
                "reset --keep requires the Git CLI".to_owned(),
            ));
        }
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let previous_head_oid = head_info_from_repo(&repo)?.oid;
        let object = repo.revparse_single(target).map_err(|error| {
            if error.code() == ErrorCode::NotFound || error.code() == ErrorCode::InvalidSpec {
                EngineError::ReferenceNotFound(target.to_owned())
            } else {
                map_git2(error)
            }
        })?;
        let commit = object
            .peel_to_commit()
            .map_err(|_| EngineError::ReferenceNotFound(target.to_owned()))?;
        let reset_type = match request.mode {
            ResetMode::Soft => git2::ResetType::Soft,
            ResetMode::Mixed => git2::ResetType::Mixed,
            ResetMode::Hard => git2::ResetType::Hard,
            ResetMode::Keep => {
                return Err(EngineError::Unsupported(
                    "reset --keep requires the Git CLI".to_owned(),
                ));
            }
        };
        repo.reset(commit.as_object(), reset_type, None)
            .map_err(map_git2)?;
        if request.mode != ResetMode::Soft {
            let _ = repo.cleanup_state();
        }
        let head_oid = Some(commit.id().to_string());
        let operation = detect_operation(repo.path());
        Ok(HistoryOperationResult {
            outcome: HistoryOutcome::Completed,
            previous_head_oid,
            head_oid,
            operation,
            conflicted_paths: Vec::new(),
            message: format!("reset {} to {}", request.mode.as_flag(), target),
        })
    }

    fn reflog(&self, repository: &Path, limit: u32) -> Result<Vec<ReflogEntry>, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        if head_is_unborn(&repo) {
            return Ok(Vec::new());
        }
        let reflog = match repo.reflog("HEAD") {
            Ok(reflog) => reflog,
            Err(error) if error.code() == ErrorCode::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(map_git2(error)),
        };
        let count = reflog
            .len()
            .min(usize::try_from(limit).unwrap_or(usize::MAX));
        let mut entries = Vec::with_capacity(count);
        for index in 0..count {
            let Some(entry) = reflog.get(index) else {
                break;
            };
            let new_oid = entry.id_new().to_string();
            let old_oid = if entry.id_old().is_zero() {
                None
            } else {
                Some(entry.id_old().to_string())
            };
            let committer = entry.committer();
            let index_u32 = u32::try_from(index).unwrap_or(u32::MAX);
            entries.push(ReflogEntry {
                index: index_u32,
                selector: format!("HEAD@{{{index_u32}}}"),
                old_oid,
                short_oid: short_oid(&new_oid),
                new_oid,
                committer_name: committer.name().unwrap_or_default().to_owned(),
                committer_email: committer.email().unwrap_or_default().to_owned(),
                timestamp: committer.when().seconds(),
                message: entry
                    .message()
                    .ok()
                    .flatten()
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
            });
        }
        Ok(entries)
    }

    fn conflict_file(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let file_path = ensure_path_within_worktree(workdir, path)?;
        let index = repo.index().map_err(map_git2)?;
        let conflict = find_index_conflict(&index, path)?
            .ok_or_else(|| EngineError::ConflictNotFound(path.display_lossy()))?;

        let base = read_conflict_stage(&repo, conflict.ancestor.as_ref())?;
        let ours = read_conflict_stage(&repo, conflict.our.as_ref())?;
        let theirs = read_conflict_stage(&repo, conflict.their.as_ref())?;
        let kind = classify_conflict_kind(base.is_some(), ours.is_some(), theirs.is_some());

        let (
            working_tree,
            working_tree_exists,
            working_tree_is_binary,
            working_tree_encoding_lossy,
            working_tree_truncated,
            working_tree_byte_len,
        ) = read_worktree_conflict_file(&file_path)?;

        let hunks = working_tree
            .as_deref()
            .map(parse_conflict_hunks)
            .unwrap_or_default();
        let has_conflict_markers = !hunks.is_empty();

        Ok(ConflictFile {
            path: path.clone(),
            kind,
            base,
            ours,
            theirs,
            working_tree,
            working_tree_exists,
            working_tree_is_binary,
            working_tree_encoding_lossy,
            working_tree_truncated,
            working_tree_byte_len,
            has_conflict_markers,
            hunks,
        })
    }

    fn resolve_conflict(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError> {
        let repo = Repository::open(repository).map_err(map_open_error)?;
        let workdir = repo.workdir().ok_or(EngineError::BareRepository)?;
        let file_path = ensure_path_within_worktree(workdir, &request.path)?;
        let rel_path = PathBuf::from(os_string_from_bytes(request.path.as_bytes()));
        let mut index = repo.index().map_err(map_git2)?;
        let conflict = find_index_conflict(&index, &request.path)?
            .ok_or_else(|| EngineError::ConflictNotFound(request.path.display_lossy()))?;

        match &request.resolution {
            ConflictResolution::Ours | ConflictResolution::Theirs => {
                let stage = if matches!(request.resolution, ConflictResolution::Ours) {
                    conflict.our.as_ref()
                } else {
                    conflict.their.as_ref()
                };
                if let Some(entry) = stage {
                    let blob = repo.find_blob(entry.id).map_err(map_git2)?;
                    write_conflict_file(&file_path, blob.content(), entry.mode)?;
                    index.add_path(&rel_path).map_err(map_git2)?;
                } else {
                    remove_worktree_file_if_present(&file_path)?;
                    let _ = index.conflict_remove(&rel_path);
                    let _ = index.remove_path(&rel_path);
                }
            }
            ConflictResolution::CustomContent { content } => {
                write_conflict_file(&file_path, content.as_bytes(), 0o100_644)?;
                index.add_path(&rel_path).map_err(map_git2)?;
            }
            ConflictResolution::MarkResolved => {
                if file_path.exists() || file_path.symlink_metadata().is_ok() {
                    index.add_path(&rel_path).map_err(map_git2)?;
                } else {
                    let _ = index.conflict_remove(&rel_path);
                    let _ = index.remove_path(&rel_path);
                }
            }
        }
        index.write().map_err(map_git2)?;
        Ok(())
    }
}

fn find_index_conflict(
    index: &git2::Index,
    target: &RawPath,
) -> Result<Option<git2::IndexConflict>, EngineError> {
    let conflicts = index.conflicts().map_err(map_git2)?;
    let needle = target.as_bytes();
    for conflict in conflicts {
        let conflict = conflict.map_err(map_git2)?;
        let matches = conflict
            .our
            .as_ref()
            .is_some_and(|entry| entry.path == needle)
            || conflict
                .their
                .as_ref()
                .is_some_and(|entry| entry.path == needle)
            || conflict
                .ancestor
                .as_ref()
                .is_some_and(|entry| entry.path == needle);
        if matches {
            return Ok(Some(conflict));
        }
    }
    Ok(None)
}

fn read_conflict_stage(
    repo: &Repository,
    entry: Option<&IndexEntry>,
) -> Result<Option<ConflictStageContent>, EngineError> {
    let Some(entry) = entry else {
        return Ok(None);
    };
    let blob = repo.find_blob(entry.id).map_err(map_git2)?;
    let (content, is_binary, encoding_lossy, truncated, byte_len) =
        decode_bounded_stage_bytes(blob.content(), DEFAULT_MAX_CONFLICT_BYTES);
    Ok(Some(ConflictStageContent {
        oid: entry.id.to_string(),
        mode: entry.mode,
        content,
        is_binary,
        encoding_lossy,
        truncated,
        byte_len,
    }))
}

type WorktreeConflictSnapshot = (Option<String>, bool, bool, bool, bool, u64);

fn read_worktree_conflict_file(file_path: &Path) -> Result<WorktreeConflictSnapshot, EngineError> {
    let Ok(metadata) = std::fs::symlink_metadata(file_path) else {
        return Ok((None, false, false, false, false, 0));
    };
    if !metadata.is_file() {
        return Ok((None, true, true, false, false, metadata.len()));
    }
    let byte_len = metadata.len();
    let mut file = std::fs::File::open(file_path)?;
    let mut buffer = Vec::new();
    let limit = u64::try_from(DEFAULT_MAX_CONFLICT_BYTES.saturating_add(1)).unwrap_or(u64::MAX);
    let _ = file.by_ref().take(limit).read_to_end(&mut buffer)?;
    let (content, is_binary, encoding_lossy, truncated, _) =
        decode_bounded_stage_bytes(&buffer, DEFAULT_MAX_CONFLICT_BYTES);
    Ok((
        content,
        true,
        is_binary,
        encoding_lossy,
        truncated || byte_len > DEFAULT_MAX_CONFLICT_BYTES as u64,
        byte_len,
    ))
}

fn write_conflict_file(file_path: &Path, bytes: &[u8], mode: u32) -> Result<(), EngineError> {
    if let Some(parent) = file_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(file_path, bytes)?;
    #[cfg(unix)]
    if mode & 0o111 != 0 {
        use std::os::unix::fs::PermissionsExt as _;
        let perms = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(file_path, perms)?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    Ok(())
}

fn remove_worktree_file_if_present(file_path: &Path) -> Result<(), EngineError> {
    if file_path.exists() || file_path.symlink_metadata().is_ok() {
        std::fs::remove_file(file_path)?;
    }
    Ok(())
}

fn compute_branch_tracking(repo: &Repository, head: &HeadInfo) -> Option<BranchTracking> {
    let HeadTarget::Branch { name } = &head.target else {
        return None;
    };
    let local_oid_str = head.oid.as_deref()?;
    let local_oid = Oid::from_str(local_oid_str).ok()?;
    let local_branch = repo.find_branch(name, BranchType::Local).ok()?;
    let upstream_branch = local_branch.upstream().ok()?;
    let upstream_name = upstream_branch.name().ok()?.to_owned();
    let upstream_oid = upstream_branch.get().peel_to_commit().ok()?.id();
    let (ahead, behind) = repo.graph_ahead_behind(local_oid, upstream_oid).ok()?;
    let full_ref = format!("refs/heads/{name}");
    let remote = repo
        .branch_upstream_remote(&full_ref)
        .ok()
        .and_then(|buf| buf.as_str().ok().map(str::to_owned))
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            upstream_name
                .split('/')
                .next()
                .unwrap_or_default()
                .to_owned()
        });
    Some(BranchTracking {
        upstream: upstream_name,
        remote,
        ahead: u32::try_from(ahead).unwrap_or(u32::MAX),
        behind: u32::try_from(behind).unwrap_or(u32::MAX),
    })
}

fn update_head_to_commit(repo: &Repository, oid: Oid, reflog: &str) -> Result<(), EngineError> {
    let head = repo.find_reference("HEAD").map_err(map_git2)?;
    if let Some(target) = head.symbolic_target().map_err(map_git2)?.map(str::to_owned) {
        let mut branch = repo.find_reference(&target).map_err(map_git2)?;
        branch.set_target(oid, reflog).map_err(map_git2)?;
    } else {
        repo.set_head_detached(oid).map_err(map_git2)?;
    }
    Ok(())
}

fn raw_path_os(path: &RawPath) -> PathBuf {
    PathBuf::from(os_string_from_bytes(path.as_bytes()))
}

fn effective_hooks_dir(repo: &Repository) -> PathBuf {
    if let Ok(config) = repo.config()
        && let Ok(configured) = config.get_path("core.hooksPath")
    {
        if configured.is_absolute() {
            return configured;
        }
        let base = repo.workdir().unwrap_or_else(|| repo.path());
        return base.join(configured);
    }
    resolve_common_git_dir(repo.path()).join("hooks")
}

fn has_commit_hooks(repo: &Repository) -> bool {
    let hooks_dir = effective_hooks_dir(repo);
    [
        "pre-commit",
        "prepare-commit-msg",
        "commit-msg",
        "post-commit",
    ]
    .into_iter()
    .any(|name| {
        let path = hooks_dir.join(name);
        let Ok(metadata) = std::fs::metadata(path) else {
            return false;
        };
        if !metadata.is_file() {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            metadata.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        {
            true
        }
    })
}

fn has_external_filters(repo: &Repository) -> bool {
    let Ok(config) = repo.config() else {
        return false;
    };
    let mut attribute_files = Vec::new();
    if let Some(workdir) = repo.workdir() {
        attribute_files.push(workdir.join(".gitattributes"));
    }
    attribute_files.push(resolve_common_git_dir(repo.path()).join("info/attributes"));

    for file in attribute_files {
        let Ok(contents) = std::fs::read_to_string(file) else {
            continue;
        };
        for line in contents.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            for token in trimmed.split_whitespace().skip(1) {
                let Some(name) = token.strip_prefix("filter=") else {
                    continue;
                };
                if name.is_empty() || name == "false" || name == "!" {
                    continue;
                }
                let has_clean = config
                    .get_string(&format!("filter.{name}.clean"))
                    .is_ok_and(|value| !value.trim().is_empty());
                let has_smudge = config
                    .get_string(&format!("filter.{name}.smudge"))
                    .is_ok_and(|value| !value.trim().is_empty());
                if has_clean || has_smudge {
                    return true;
                }
            }
        }
    }
    false
}

fn ensure_stash_index(repo: &mut Repository, index: u32) -> Result<(), EngineError> {
    let mut count = 0usize;
    repo.stash_foreach(|_, _, _| {
        count += 1;
        true
    })
    .map_err(map_git2)?;
    if (index as usize) >= count {
        Err(EngineError::ReferenceNotFound(format!("stash@{{{index}}}")))
    } else {
        Ok(())
    }
}

fn map_identity_error(error: git2::Error) -> EngineError {
    let message = error.message();
    if message.contains("user.name")
        || message.contains("user.email")
        || message.contains("config value")
        || message.contains("empty name or email")
        || message.contains("failed to parse signature")
    {
        EngineError::IdentityMissing
    } else {
        map_git2(error)
    }
}

fn map_branch_error(error: git2::Error, name: &str) -> EngineError {
    match error.code() {
        ErrorCode::Exists => EngineError::ReferenceExists(name.to_owned()),
        ErrorCode::NotFound => EngineError::ReferenceNotFound(name.to_owned()),
        ErrorCode::InvalidSpec => EngineError::InvalidReferenceName(name.to_owned()),
        _ => map_git2(error),
    }
}

fn map_tag_error(error: git2::Error, name: &str) -> EngineError {
    match error.code() {
        ErrorCode::Exists => EngineError::ReferenceExists(name.to_owned()),
        ErrorCode::NotFound => EngineError::ReferenceNotFound(name.to_owned()),
        ErrorCode::InvalidSpec => EngineError::InvalidReferenceName(name.to_owned()),
        _ => map_git2(error),
    }
}

fn map_checkout_conflict(error: git2::Error) -> EngineError {
    match error.code() {
        ErrorCode::Conflict
        | ErrorCode::Unmerged
        | ErrorCode::Uncommitted
        | ErrorCode::IndexDirty
        | ErrorCode::MergeConflict => EngineError::CheckoutConflict(error.message().to_owned()),
        ErrorCode::NotFound => EngineError::ReferenceNotFound(error.message().to_owned()),
        _ => map_git2(error),
    }
}

fn map_apply_error(error: git2::Error) -> EngineError {
    match error.code() {
        ErrorCode::ApplyFail | ErrorCode::Modified | ErrorCode::Conflict | ErrorCode::NotFound => {
            EngineError::StaleDiff(error.message().to_owned())
        }
        _ => map_git2(error),
    }
}

fn map_stash_apply_error(error: git2::Error) -> EngineError {
    match error.code() {
        ErrorCode::NotFound => EngineError::ReferenceNotFound(error.message().to_owned()),
        ErrorCode::Conflict | ErrorCode::Unmerged | ErrorCode::IndexDirty => {
            EngineError::CheckoutConflict(error.message().to_owned())
        }
        _ => map_git2(error),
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

    let token = if side == DiffSide::Commit {
        state_token.to_owned()
    } else {
        worktree_state_token(state_token, side, status, &hunks)
    };
    Ok(FileDiff {
        path: RawPath::from_bytes(path_bytes),
        old_path,
        status,
        side,
        base_oid: base_oid.clone(),
        state_token: token,
        is_binary: false,
        encoding_lossy,
        truncated,
        total_lines,
        hunks,
    })
}

fn resolve_revision_commit<'repo>(
    repo: &'repo Repository,
    revision: &str,
) -> Result<Commit<'repo>, EngineError> {
    validate_revision_arg(revision)?;
    let object = repo.revparse_single(revision).map_err(|error| {
        if matches!(
            error.code(),
            ErrorCode::NotFound | ErrorCode::InvalidSpec | ErrorCode::Ambiguous
        ) {
            EngineError::ReferenceNotFound(revision.to_owned())
        } else {
            map_git2(error)
        }
    })?;
    object
        .peel_to_commit()
        .map_err(|_| EngineError::ReferenceNotFound(revision.to_owned()))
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

/// Checks whether `haystack` contains an already-lowercased `needle_lower`.
///
/// Uses a zero-allocation ASCII byte scan when `needle_lower` is pure ASCII.
fn contains_lower_needle(haystack: &str, needle_lower: &str, needle_is_ascii: bool) -> bool {
    if needle_lower.is_empty() {
        return true;
    }
    if needle_is_ascii {
        let hay = haystack.as_bytes();
        let needle = needle_lower.as_bytes();
        if needle.len() > hay.len() {
            return false;
        }
        return hay.windows(needle.len()).any(|window| {
            window
                .iter()
                .zip(needle.iter())
                .all(|(h, n)| h.to_ascii_lowercase() == *n)
        });
    }
    haystack.to_lowercase().contains(needle_lower)
}
