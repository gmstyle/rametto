use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;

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

const DEFAULT_PROGRAM: &str = "git";
const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%B";

/// Fallback Git backend that spawns the Git CLI with fixed arguments.
#[derive(Debug, Clone)]
pub struct GitCliEngine {
    program: OsString,
}

impl Default for GitCliEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GitCliEngine {
    /// Creates a backend that runs the `git` executable found on `PATH`.
    #[must_use]
    pub fn new() -> Self {
        Self {
            program: OsString::from(DEFAULT_PROGRAM),
        }
    }

    /// Creates a backend with an explicit executable path or name.
    ///
    /// This is primarily useful for tests and for runtime probing.
    #[must_use]
    pub fn with_program(program: impl Into<OsString>) -> Self {
        Self {
            program: program.into(),
        }
    }

    /// Detects whether the Git CLI is runnable and reads its version.
    #[must_use]
    pub fn detect() -> EngineAvailability {
        match Self::new().version() {
            Ok(version) => EngineAvailability {
                backend: BackendKind::GitCli,
                available: true,
                version: Some(version),
            },
            Err(_) => EngineAvailability {
                backend: BackendKind::GitCli,
                available: false,
                version: None,
            },
        }
    }

    fn version(&self) -> Result<String, EngineError> {
        let output = self
            .command(None)
            .arg("--version")
            .output()
            .map_err(map_spawn_error)?;
        if !output.status.success() {
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr: trim_lossy(&output.stderr),
            });
        }
        let line = String::from_utf8_lossy(&output.stdout);
        let first = line.lines().next().unwrap_or_default().trim();
        let parsed = first.strip_prefix("git version ").unwrap_or(first);
        if parsed.is_empty() {
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr: "unexpected git --version output".to_owned(),
            });
        }
        Ok(parsed.to_owned())
    }

    fn command(&self, repository: Option<&Path>) -> Command {
        let mut command = Command::new(&self.program);
        command
            .arg("--no-pager")
            .arg("--no-optional-locks")
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_PAGER", "cat")
            .env("PAGER", "cat");
        for variable in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_COMMON_DIR",
        ] {
            command.env_remove(variable);
        }
        if let Some(path) = repository {
            command.arg("-C").arg(path);
        }
        command
    }

    fn run<S: AsRef<OsStr>>(
        &self,
        repository: &Path,
        args: &[S],
    ) -> Result<RawOutput, EngineError> {
        let output = self
            .command(Some(repository))
            .args(args)
            .output()
            .map_err(map_spawn_error)?;
        Ok(RawOutput {
            success: output.status.success(),
            code: output.status.code(),
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }

    fn ensure_repository(&self, repository: &Path) -> Result<(), EngineError> {
        let probe = self.run(repository, &["rev-parse", "--git-dir"])?;
        if probe.success {
            return Ok(());
        }
        let stderr = trim_lossy(&probe.stderr);
        if stderr.contains("not a git repository") || stderr.contains("cannot change to") {
            Err(EngineError::NotARepository)
        } else {
            Err(EngineError::CommandFailed {
                code: probe.code,
                stderr,
            })
        }
    }

    fn git_dir(&self, repository: &Path) -> Result<PathBuf, EngineError> {
        let output = self.run(repository, &["rev-parse", "--absolute-git-dir"])?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let bytes = trim_trailing_newline(&output.stdout);
        Ok(PathBuf::from(os_string_from_bytes(bytes)))
    }

    fn commit_summary(&self, repository: &Path, oid: &str) -> Result<CommitSummary, EngineError> {
        let check = self.run(
            repository,
            &["cat-file", "-e", &format!("{oid}^{{commit}}")],
        )?;
        if !check.success {
            return Err(EngineError::ObjectNotFound(oid.to_owned()));
        }
        let output = self.run(repository, &["log", "-1", "-z", LOG_FORMAT, oid])?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let raw = trim_trailing_nul(&output.stdout);
        parse_log_record(raw)
    }
}

impl GitEngine for GitCliEngine {
    fn backend(&self) -> BackendKind {
        BackendKind::GitCli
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
        self.ensure_repository(repository)?;

        let symbolic = self.run(repository, &["symbolic-ref", "--quiet", "HEAD"])?;
        let target = if symbolic.success {
            let full_name = String::from_utf8_lossy(&symbolic.stdout).trim().to_owned();
            let name = full_name
                .strip_prefix("refs/heads/")
                .unwrap_or(&full_name)
                .to_owned();
            HeadTarget::Branch { name }
        } else if symbolic.code == Some(1) {
            HeadTarget::Detached
        } else {
            return Err(EngineError::CommandFailed {
                code: symbolic.code,
                stderr: trim_lossy(&symbolic.stderr),
            });
        };

        let commit = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        let oid = if commit.success {
            let value = trim_lossy(&commit.stdout);
            if value.is_empty() { None } else { Some(value) }
        } else if matches!(target, HeadTarget::Branch { .. }) {
            None
        } else {
            return Err(EngineError::CommandFailed {
                code: commit.code,
                stderr: trim_lossy(&commit.stderr),
            });
        };

        Ok(HeadInfo { oid, target })
    }

    fn repository_info(&self, repository: &Path) -> Result<RepositoryInfo, EngineError> {
        self.ensure_repository(repository)?;
        let bare = self.run(repository, &["rev-parse", "--is-bare-repository"])?;
        if bare.success && trim_lossy(&bare.stdout) == "true" {
            return Err(EngineError::BareRepository);
        }
        let toplevel = self.run(repository, &["rev-parse", "--show-toplevel"])?;
        if !toplevel.success {
            let stderr = trim_lossy(&toplevel.stderr);
            if stderr.contains("this operation must be run in a work tree") {
                return Err(EngineError::BareRepository);
            }
            return Err(EngineError::CommandFailed {
                code: toplevel.code,
                stderr,
            });
        }
        let root_bytes = trim_trailing_newline(&toplevel.stdout);
        let root_path = PathBuf::from(os_string_from_bytes(root_bytes));
        let root = std::fs::canonicalize(&root_path)?;
        let git_dir = self.git_dir(repository)?;
        let name = root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| root.display().to_string());
        Ok(RepositoryInfo {
            root,
            git_dir,
            name,
        })
    }

    fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError> {
        let head = self.head_info(repository)?;
        let git_dir = self.git_dir(repository)?;
        Ok(RepositoryState {
            head,
            operation: detect_operation(&git_dir),
        })
    }

    fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let head_branch = match self.head_info(repository)?.target {
            HeadTarget::Branch { name } => Some(format!("refs/heads/{name}")),
            HeadTarget::Detached => None,
        };
        let output = self.run(
            repository,
            &[
                "for-each-ref",
                "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(symref)",
                "refs/",
            ],
        )?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let mut refs = Vec::new();
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if line.is_empty() {
                continue;
            }
            let fields: Vec<&[u8]> = line.split(|byte| *byte == 0).collect();
            if fields.len() < 4 {
                continue;
            }
            let full_name = String::from_utf8_lossy(fields[0]).into_owned();
            if !full_name.starts_with("refs/") {
                continue;
            }
            let kind = classify_ref(&full_name);
            let name = short_ref_name(&full_name, kind);
            let object_oid = String::from_utf8_lossy(fields[1]).into_owned();
            let object_type = String::from_utf8_lossy(fields[2]).into_owned();
            let peeled_oid = String::from_utf8_lossy(fields[3]).into_owned();
            let target_oid = (!object_oid.is_empty()).then_some(object_oid.clone());
            let commit_oid = if object_type == "commit" {
                Some(object_oid)
            } else if !peeled_oid.is_empty() {
                Some(peeled_oid)
            } else {
                None
            };
            refs.push(RefInfo {
                name,
                full_name,
                kind,
                target_oid,
                commit_oid,
                is_head: head_branch.is_some(),
            });
            if let Some(entry) = refs.last_mut()
                && let Some(branch) = head_branch.as_deref()
            {
                entry.is_head = entry.full_name == branch;
            }
        }
        RefInfo::sort(&mut refs);
        Ok(refs)
    }

    fn status(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(
            repository,
            &[
                "status",
                "--porcelain=v2",
                "-z",
                "--untracked-files=all",
                "--renames",
                "--no-ignored",
            ],
        )?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        let entries = parse_porcelain_status(&output.stdout)?;
        Ok(StatusReport::from_entries(entries))
    }

    fn log(&self, repository: &Path, query: &LogQuery) -> Result<LogPage, EngineError> {
        self.ensure_repository(repository)?;
        let head = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        if !head.success {
            return Ok(LogPage {
                commits: Vec::new(),
                next_cursor: None,
            });
        }
        let limit = query.effective_limit() as usize;
        let offset = query.cursor.offset as usize;
        let skip_arg = format!("--skip={offset}");
        let max_count_arg = format!("--max-count={}", limit.saturating_add(1));
        let output = self.run(
            repository,
            &[
                "log",
                "-z",
                "--date-order",
                &skip_arg,
                &max_count_arg,
                LOG_FORMAT,
                "HEAD",
            ],
        )?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }

        let mut records = Vec::new();
        for record in output.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            records.push(parse_log_record(record)?);
        }
        let has_more = records.len() > limit;
        let mut lanes = query.cursor.lanes.clone();
        let mut rows = Vec::new();
        for summary in records.into_iter().take(limit) {
            let assignment = assign_lane(&mut lanes, &summary.oid, &summary.parent_oids);
            rows.push(LogRow {
                commit: summary,
                lane: assignment.lane,
                graph: assignment.graph,
            });
        }
        let next_cursor = if has_more {
            Some(crate::LogCursor {
                version: crate::LOG_CURSOR_VERSION,
                offset: offset.saturating_add(rows.len()).min(u32::MAX as usize) as u32,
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
        self.ensure_repository(repository)?;
        let summary = self.commit_summary(repository, oid)?;
        let base_oid = summary.parent_oids.first().cloned();
        let metas = self.diff_metadata(repository, oid, base_oid.as_deref())?;
        let mut files = Vec::with_capacity(metas.len());
        for meta in metas {
            let path = if meta.status == FileChangeKind::Deleted {
                meta.old_path.clone().or_else(|| meta.new_path.clone())
            } else {
                meta.new_path.clone().or_else(|| meta.old_path.clone())
            }
            .unwrap_or_else(|| RawPath::from_bytes(Vec::new()));
            let old_path = if matches!(
                meta.status,
                FileChangeKind::Renamed | FileChangeKind::Copied
            ) {
                meta.old_path
                    .clone()
                    .filter(|old| old.as_bytes() != path.as_bytes())
            } else {
                None
            };
            let patch_args = self.patch_args(oid, base_oid.as_deref(), &meta);
            let patch_output = self.run(repository, &patch_args)?;
            if !patch_output.success {
                return Err(EngineError::CommandFailed {
                    code: patch_output.code,
                    stderr: trim_lossy(&patch_output.stderr),
                });
            }
            let is_binary = contains_binary_marker(&patch_output.stdout);
            if is_binary {
                files.push(FileDiff {
                    path,
                    old_path,
                    status: meta.status,
                    side: DiffSide::Commit,
                    base_oid: base_oid.clone(),
                    state_token: oid.to_owned(),
                    is_binary: true,
                    encoding_lossy: false,
                    truncated: false,
                    total_lines: None,
                    hunks: Vec::new(),
                });
                continue;
            }
            let parsed = parse_unified_patch(&patch_output.stdout, DiffSide::Commit, limits);
            files.push(FileDiff {
                path,
                old_path,
                status: meta.status,
                side: DiffSide::Commit,
                base_oid: base_oid.clone(),
                state_token: oid.to_owned(),
                is_binary: false,
                encoding_lossy: parsed.encoding_lossy,
                truncated: parsed.truncated,
                total_lines: Some(parsed.total_lines),
                hunks: parsed.hunks,
            });
        }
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
        self.ensure_repository(repository)?;
        let (mut metas, base_oid, state_token) = match side {
            DiffSide::Staged => {
                let base = self.head_commit_oid(repository)?;
                let output = self.run(
                    repository,
                    &[
                        "diff",
                        "--cached",
                        "--raw",
                        "-z",
                        "--no-abbrev",
                        "--find-renames",
                        "-M",
                    ],
                )?;
                if !output.success {
                    return Err(EngineError::CommandFailed {
                        code: output.code,
                        stderr: trim_lossy(&output.stderr),
                    });
                }
                let state_token = base
                    .as_ref()
                    .map_or_else(|| "staged:unborn".to_owned(), |oid| format!("staged:{oid}"));
                (parse_raw_diff(&output.stdout)?, base, state_token)
            }
            DiffSide::Unstaged => {
                let output = self.run(
                    repository,
                    &["diff", "--raw", "-z", "--no-abbrev", "--find-renames", "-M"],
                )?;
                if !output.success {
                    return Err(EngineError::CommandFailed {
                        code: output.code,
                        stderr: trim_lossy(&output.stderr),
                    });
                }
                let mut metas = parse_raw_diff(&output.stdout)?;
                let untracked = self.run(
                    repository,
                    &["ls-files", "--others", "--exclude-standard", "-z"],
                )?;
                if !untracked.success {
                    return Err(EngineError::CommandFailed {
                        code: untracked.code,
                        stderr: trim_lossy(&untracked.stderr),
                    });
                }
                for chunk in untracked.stdout.split(|byte| *byte == 0) {
                    if chunk.is_empty() {
                        continue;
                    }
                    metas.push(FileMeta {
                        old_path: None,
                        new_path: Some(RawPath::from_bytes(chunk.to_vec())),
                        status: FileChangeKind::Added,
                        untracked: true,
                    });
                }
                metas.sort_by(|left, right| meta_sort_key(left).cmp(meta_sort_key(right)));
                (metas, None, "unstaged:worktree".to_owned())
            }
            DiffSide::Commit => unreachable!("commit side rejected above"),
        };

        let mut files = Vec::with_capacity(metas.len());
        for meta in metas.drain(..) {
            let path = if meta.status == FileChangeKind::Deleted {
                meta.old_path.clone().or_else(|| meta.new_path.clone())
            } else {
                meta.new_path.clone().or_else(|| meta.old_path.clone())
            }
            .unwrap_or_else(|| RawPath::from_bytes(Vec::new()));
            let old_path = if matches!(
                meta.status,
                FileChangeKind::Renamed | FileChangeKind::Copied
            ) {
                meta.old_path
                    .clone()
                    .filter(|old| old.as_bytes() != path.as_bytes())
            } else {
                None
            };
            let patch_args = self.worktree_patch_args(side, &meta);
            let patch_output = self.run(repository, &patch_args)?;
            let accepted = patch_output.success || (meta.untracked && patch_output.code == Some(1));
            if !accepted {
                return Err(EngineError::CommandFailed {
                    code: patch_output.code,
                    stderr: trim_lossy(&patch_output.stderr),
                });
            }
            let is_binary = contains_binary_marker(&patch_output.stdout);
            if is_binary {
                files.push(FileDiff {
                    path,
                    old_path,
                    status: meta.status,
                    side,
                    base_oid: base_oid.clone(),
                    state_token: state_token.clone(),
                    is_binary: true,
                    encoding_lossy: false,
                    truncated: false,
                    total_lines: None,
                    hunks: Vec::new(),
                });
                continue;
            }
            let parsed = parse_unified_patch(&patch_output.stdout, side, limits);
            files.push(FileDiff {
                path,
                old_path,
                status: meta.status,
                side,
                base_oid: base_oid.clone(),
                state_token: state_token.clone(),
                is_binary: false,
                encoding_lossy: parsed.encoding_lossy,
                truncated: parsed.truncated,
                total_lines: Some(parsed.total_lines),
                hunks: parsed.hunks,
            });
        }
        Ok(WorktreeDiff {
            side,
            base_oid,
            files,
        })
    }
}

impl GitCliEngine {
    fn head_commit_oid(&self, repository: &Path) -> Result<Option<String>, EngineError> {
        let output = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        )?;
        if output.success {
            let value = trim_lossy(&output.stdout);
            Ok((!value.is_empty()).then_some(value))
        } else {
            Ok(None)
        }
    }

    fn worktree_patch_args(&self, side: DiffSide, meta: &FileMeta) -> Vec<OsString> {
        if meta.untracked {
            let mut args: Vec<OsString> = vec![
                "diff".into(),
                "--no-index".into(),
                "--no-color".into(),
                "--no-ext-diff".into(),
                "-U3".into(),
                "--".into(),
                "/dev/null".into(),
            ];
            if let Some(new) = &meta.new_path {
                args.push(new.to_os_string());
            }
            return args;
        }
        let mut args: Vec<OsString> = vec!["diff".into()];
        if side == DiffSide::Staged {
            args.push("--cached".into());
        }
        for flag in [
            "-p",
            "-U3",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--full-index",
            "--find-renames",
            "-M",
            "--",
        ] {
            args.push(flag.into());
        }
        push_patch_paths(&mut args, meta);
        args
    }
}

fn meta_sort_key(meta: &FileMeta) -> &[u8] {
    if meta.status == FileChangeKind::Deleted {
        meta.old_path
            .as_ref()
            .or(meta.new_path.as_ref())
            .map_or(&[][..], RawPath::as_bytes)
    } else {
        meta.new_path
            .as_ref()
            .or(meta.old_path.as_ref())
            .map_or(&[][..], RawPath::as_bytes)
    }
}

fn push_patch_paths(args: &mut Vec<OsString>, meta: &FileMeta) {
    if let Some(old) = &meta.old_path {
        args.push(old.to_os_string());
    }
    if let Some(new) = &meta.new_path
        && meta.old_path.as_ref().map(RawPath::as_bytes) != Some(new.as_bytes())
    {
        args.push(new.to_os_string());
    }
}

impl GitCliEngine {
    fn diff_metadata(
        &self,
        repository: &Path,
        oid: &str,
        base_oid: Option<&str>,
    ) -> Result<Vec<FileMeta>, EngineError> {
        let mut args: Vec<OsString> = vec![
            "diff-tree".into(),
            "-r".into(),
            "--raw".into(),
            "-z".into(),
            "--no-commit-id".into(),
            "--no-abbrev".into(),
            "--find-renames".into(),
            "-M".into(),
        ];
        if base_oid.is_some() {
            if let Some(base) = base_oid {
                args.push(base.into());
            }
        } else {
            args.push("--root".into());
        }
        args.push(oid.into());
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: trim_lossy(&output.stderr),
            });
        }
        parse_raw_diff(&output.stdout)
    }

    fn patch_args(&self, oid: &str, base_oid: Option<&str>, meta: &FileMeta) -> Vec<OsString> {
        let mut args: Vec<OsString> = vec![
            "diff-tree".into(),
            "-r".into(),
            "-p".into(),
            "-U3".into(),
            "--no-color".into(),
            "--no-ext-diff".into(),
            "--no-textconv".into(),
            "--full-index".into(),
            "--find-renames".into(),
            "-M".into(),
        ];
        if let Some(base) = base_oid {
            args.push(base.into());
        } else {
            args.push("--root".into());
        }
        args.push(oid.into());
        args.push("--".into());
        if let Some(old) = &meta.old_path {
            args.push(old.to_os_string());
        }
        if let Some(new) = &meta.new_path
            && meta.old_path.as_ref().map(RawPath::as_bytes) != Some(new.as_bytes())
        {
            args.push(new.to_os_string());
        }
        args
    }
}

struct FileMeta {
    old_path: Option<RawPath>,
    new_path: Option<RawPath>,
    status: FileChangeKind,
    untracked: bool,
}

struct RawOutput {
    success: bool,
    code: Option<i32>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn parse_log_record(record: &[u8]) -> Result<CommitSummary, EngineError> {
    let mut fields: Vec<&[u8]> = Vec::with_capacity(8);
    let mut rest = record;
    while fields.len() < 7 {
        let Some(position) = rest.iter().position(|byte| *byte == 0x1f) else {
            return Err(invalid_log_output());
        };
        fields.push(&rest[..position]);
        rest = &rest[position + 1..];
    }
    fields.push(rest);
    let oid = String::from_utf8_lossy(fields[0]).into_owned();
    let parents_raw = String::from_utf8_lossy(fields[1]);
    let parent_oids = parents_raw.split_whitespace().map(str::to_owned).collect();
    let authored_at = std::str::from_utf8(fields[4])
        .ok()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .ok_or_else(invalid_log_output)?;
    let committed_at = std::str::from_utf8(fields[5])
        .ok()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .ok_or_else(invalid_log_output)?;
    Ok(CommitSummary {
        short_oid: short_oid(&oid),
        oid,
        parent_oids,
        summary: String::from_utf8_lossy(fields[6]).into_owned(),
        message: String::from_utf8_lossy(fields[7]).into_owned(),
        author_name: String::from_utf8_lossy(fields[2]).into_owned(),
        author_email: String::from_utf8_lossy(fields[3]).into_owned(),
        authored_at,
        committed_at,
    })
}

fn invalid_log_output() -> EngineError {
    EngineError::CommandFailed {
        code: None,
        stderr: "unexpected git log output".to_owned(),
    }
}

fn parse_raw_diff(bytes: &[u8]) -> Result<Vec<FileMeta>, EngineError> {
    let chunks: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    let mut metas = Vec::new();
    let mut index = 0;
    while index < chunks.len() {
        let chunk = chunks[index];
        if chunk.is_empty() {
            index += 1;
            continue;
        }
        if !chunk.starts_with(b":") {
            index += 1;
            continue;
        }
        let header = String::from_utf8_lossy(chunk);
        let status_token = header.split_whitespace().last().unwrap_or("");
        let status = parse_status_token(status_token);
        index += 1;
        if index >= chunks.len() {
            break;
        }
        let first_path = RawPath::from_bytes(chunks[index].to_vec());
        index += 1;
        let (old_path, new_path) =
            if matches!(status, FileChangeKind::Renamed | FileChangeKind::Copied) {
                if index >= chunks.len() {
                    break;
                }
                let second_path = RawPath::from_bytes(chunks[index].to_vec());
                index += 1;
                (Some(first_path), Some(second_path))
            } else {
                match status {
                    FileChangeKind::Added => (None, Some(first_path)),
                    FileChangeKind::Deleted => (Some(first_path), None),
                    _ => (Some(first_path.clone()), Some(first_path)),
                }
            };
        metas.push(FileMeta {
            old_path,
            new_path,
            status,
            untracked: false,
        });
    }
    Ok(metas)
}

fn parse_status_token(token: &str) -> FileChangeKind {
    match token.as_bytes().first().copied() {
        Some(b'A') => FileChangeKind::Added,
        Some(b'D') => FileChangeKind::Deleted,
        Some(b'M') => FileChangeKind::Modified,
        Some(b'R') => FileChangeKind::Renamed,
        Some(b'C') => FileChangeKind::Copied,
        Some(b'T') => FileChangeKind::TypeChange,
        _ => FileChangeKind::Other,
    }
}

fn parse_porcelain_status(bytes: &[u8]) -> Result<Vec<StatusEntry>, EngineError> {
    let records: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    let mut entries = Vec::new();
    let mut index = 0;
    while index < records.len() {
        let record = records[index];
        if record.is_empty() {
            index += 1;
            continue;
        }
        match record[0] {
            b'1' => {
                if let Some((header, path)) = split_after_spaces(record, 8) {
                    let xy = xy_from_header(header)?;
                    let staged = char_change_kind(xy.0);
                    let unstaged = char_change_kind(xy.1);
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: None,
                        staged,
                        unstaged,
                        untracked: false,
                        conflicted: false,
                    });
                }
                index += 1;
            }
            b'2' => {
                if let Some((header, path)) = split_after_spaces(record, 9) {
                    let xy = xy_from_header(header)?;
                    let staged = char_change_kind(xy.0);
                    let unstaged = char_change_kind(xy.1);
                    let original = records
                        .get(index + 1)
                        .map(|chunk| RawPath::from_bytes(chunk.to_vec()));
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: original,
                        staged,
                        unstaged,
                        untracked: false,
                        conflicted: false,
                    });
                    index += 2;
                } else {
                    index += 1;
                }
            }
            b'u' => {
                if let Some((_, path)) = split_after_spaces(record, 10) {
                    entries.push(StatusEntry {
                        path: RawPath::from_bytes(path.to_vec()),
                        original_path: None,
                        staged: None,
                        unstaged: None,
                        untracked: false,
                        conflicted: true,
                    });
                }
                index += 1;
            }
            b'?' => {
                let path = if record.len() > 2 {
                    &record[2..]
                } else {
                    &record[1..]
                };
                entries.push(StatusEntry {
                    path: RawPath::from_bytes(path.to_vec()),
                    original_path: None,
                    staged: None,
                    unstaged: None,
                    untracked: true,
                    conflicted: false,
                });
                index += 1;
            }
            _ => {
                index += 1;
            }
        }
    }
    Ok(entries)
}

fn split_after_spaces(record: &[u8], spaces: usize) -> Option<(&[u8], &[u8])> {
    let mut seen = 0;
    for (position, byte) in record.iter().enumerate() {
        if *byte == b' ' {
            seen += 1;
            if seen == spaces {
                return Some((&record[..position], &record[position + 1..]));
            }
        }
    }
    None
}

fn xy_from_header(header: &[u8]) -> Result<(char, char), EngineError> {
    let token = header
        .split(|byte| *byte == b' ')
        .nth(1)
        .ok_or_else(invalid_status_output)?;
    if token.len() < 2 {
        return Err(invalid_status_output());
    }
    Ok((token[0] as char, token[1] as char))
}

fn invalid_status_output() -> EngineError {
    EngineError::CommandFailed {
        code: None,
        stderr: "unexpected git status output".to_owned(),
    }
}

fn char_change_kind(character: char) -> Option<ChangeKind> {
    match character {
        'A' => Some(ChangeKind::Added),
        'M' => Some(ChangeKind::Modified),
        'D' => Some(ChangeKind::Deleted),
        'R' => Some(ChangeKind::Renamed),
        'C' => Some(ChangeKind::Copied),
        'T' => Some(ChangeKind::TypeChange),
        '.' => None,
        _ => None,
    }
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

fn map_spawn_error(error: std::io::Error) -> EngineError {
    if error.kind() == std::io::ErrorKind::NotFound {
        EngineError::CliUnavailable(error.to_string())
    } else {
        EngineError::Io(error)
    }
}

fn trim_lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_owned()
}

fn trim_trailing_newline(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && matches!(bytes[end - 1], b'\n' | b'\r') {
        end -= 1;
    }
    &bytes[..end]
}

fn trim_trailing_nul(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1] == 0 {
        end -= 1;
    }
    &bytes[..end]
}
