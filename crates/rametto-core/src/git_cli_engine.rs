use std::ffi::{OsStr, OsString};
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use crate::diff::{contains_binary_marker, parse_unified_patch};
use crate::history::{
    DEFAULT_MAX_CONFLICT_BYTES, classify_conflict_kind, decode_bounded_stage_bytes,
    ensure_path_within_worktree, parse_conflict_hunks, parse_reflog_contents,
    validate_revision_arg,
};
use crate::log::assign_lane;
use crate::path::os_string_from_bytes;
use crate::refs::{validate_branch_name, validate_tag_name};
use crate::repository::detect_operation;
use crate::sync::{
    parse_git_progress_line, redact_url_credentials, validate_remote_name, validate_remote_url,
};
use crate::util::{short_oid, validate_oid, worktree_state_token};
use crate::{
    BackendKind, BranchTracking, ChangeKind, CherryPickRequest, CloneRequest, CommitDiff,
    CommitRequest, CommitSummary, ConflictFile, ConflictResolution, ConflictStageContent,
    DiffLimits, DiffSide, EngineAvailability, EngineCapabilities, EngineError, FetchRequest,
    FileChangeKind, FileDiff, GitEngine, HeadInfo, HeadTarget, HistoryOperationResult,
    HistoryOutcome, LogPage, LogQuery, LogRow, MergeRequest, MergeStrategy, PullRequest,
    PullStrategy, PushRequest, RawPath, RebaseRequest, RefInfo, RefKind, ReflogEntry, RemoteInfo,
    RepositoryInfo, RepositoryOperation, RepositoryState, ResetRequest, ResolveConflictRequest,
    RevertRequest, StashEntry, StashPushRequest, StatusEntry, StatusReport, SyncProgress,
    SyncSummary, WorktreeDiff,
};

const DEFAULT_PROGRAM: &str = "git";
const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%B";

/// Minimum Git CLI version required by `GitCliEngine` (`git switch`).
pub const MIN_GIT_CLI_VERSION: (u32, u32, u32) = (2, 23, 0);

/// Parses a leading `major.minor[.patch]` triple from a Git version string.
#[must_use]
pub(crate) fn parse_git_version(version: &str) -> Option<(u32, u32, u32)> {
    let mut parts = version.split('.');
    let parse_leading = |part: &str| -> Option<u32> {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        if digits.is_empty() {
            None
        } else {
            digits.parse().ok()
        }
    };
    let major = parse_leading(parts.next()?)?;
    let minor = parse_leading(parts.next()?)?;
    let patch = parts.next().and_then(parse_leading).unwrap_or(0);
    Some((major, minor, patch))
}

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

    /// Detects whether a supported Git CLI version is runnable.
    #[must_use]
    pub fn detect() -> EngineAvailability {
        match Self::new().version() {
            Ok(version) => {
                let supported =
                    parse_git_version(&version).is_some_and(|parsed| parsed >= MIN_GIT_CLI_VERSION);
                EngineAvailability {
                    backend: BackendKind::GitCli,
                    available: supported,
                    version: Some(version),
                }
            }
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
        crate::sanitize_appimage_env(&mut command);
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

    fn run_with_input<S: AsRef<OsStr>>(
        &self,
        repository: &Path,
        args: &[S],
        input: &[u8],
    ) -> Result<RawOutput, EngineError> {
        let mut child = self
            .command(Some(repository))
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(map_spawn_error)?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(input).map_err(EngineError::Io)?;
        }
        let output = child.wait_with_output().map_err(EngineError::Io)?;
        Ok(RawOutput {
            success: output.status.success(),
            code: output.status.code(),
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }

    fn run_history_command(
        &self,
        repository: &Path,
        args: &[OsString],
    ) -> Result<RawOutput, EngineError> {
        let output = self
            .command(Some(repository))
            .args(args)
            .env("GIT_EDITOR", "true")
            .env("GIT_SEQUENCE_EDITOR", "true")
            .env("EDITOR", "true")
            .stdin(Stdio::null())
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
            supports_staging: true,
            supports_commit: true,
            supports_ref_mutations: true,
            supports_stash: true,
            supports_network: true,
            supports_history_writes: true,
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
        let tracking = self.compute_branch_tracking(repository, &head);
        Ok(RepositoryState {
            head,
            operation: detect_operation(&git_dir),
            tracking,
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
        let limit = query.effective_limit() as usize;
        let offset = query.cursor.offset as usize;
        let skip_arg = format!("--skip={offset}");
        let max_count_arg = format!("--max-count={}", limit.saturating_add(1));
        let mut args: Vec<&str> = vec![
            "log",
            "-z",
            "--date-order",
            &skip_arg,
            &max_count_arg,
            LOG_FORMAT,
        ];
        if query.scope == crate::LogScope::All {
            let refs = self.run(
                repository,
                &[
                    "for-each-ref",
                    "--count=1",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
            )?;
            let has_refs = refs.success && !refs.stdout.trim_ascii().is_empty();
            if !head.success && !has_refs {
                return Ok(LogPage {
                    commits: Vec::new(),
                    next_cursor: None,
                });
            }
            args.push("--branches");
            args.push("--remotes");
            args.push("--tags");
            if head.success {
                args.push("HEAD");
            }
        } else {
            if !head.success {
                return Ok(LogPage {
                    commits: Vec::new(),
                    next_cursor: None,
                });
            }
            args.push("HEAD");
        }
        let output = self.run(repository, &args)?;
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

    fn search_commits(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError> {
        self.ensure_repository(repository)?;
        if cancel.load(Ordering::Relaxed) {
            return Ok((Vec::new(), false));
        }
        let head = self.head_commit_oid(repository)?;
        let refs = self.run(
            repository,
            &[
                "for-each-ref",
                "--count=1",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )?;
        let has_refs = refs.success && !refs.stdout.trim_ascii().is_empty();
        if head.is_none() && !has_refs {
            return Ok((Vec::new(), false));
        }
        let mut args: Vec<&str> = vec![
            "log",
            "-z",
            "--date-order",
            LOG_FORMAT,
            "--branches",
            "--remotes",
            "--tags",
        ];
        if head.is_some() {
            args.push("HEAD");
        }
        let mut child = self
            .command(Some(repository))
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(map_spawn_error)?;

        let mut matched = 0usize;
        let mut results = Vec::with_capacity(limit);
        let mut has_more = false;
        let mut cancelled = false;
        let mut record = Vec::new();
        let mut parse_error: Option<EngineError> = None;

        if let Some(stdout) = child.stdout.take() {
            let mut reader = BufReader::new(stdout);
            loop {
                if cancel.load(Ordering::Relaxed) {
                    cancelled = true;
                    break;
                }
                record.clear();
                let read = match reader.read_until(0, &mut record) {
                    Ok(read) => read,
                    Err(error) => {
                        parse_error = Some(EngineError::Io(error));
                        break;
                    }
                };
                if read == 0 {
                    break;
                }
                let raw = trim_trailing_nul(&record);
                if raw.is_empty() {
                    continue;
                }
                let summary = match parse_log_record(raw) {
                    Ok(summary) => summary,
                    Err(error) => {
                        parse_error = Some(error);
                        break;
                    }
                };
                let is_match = summary.oid.to_lowercase().starts_with(needle_lower)
                    || summary.summary.to_lowercase().contains(needle_lower)
                    || summary.message.to_lowercase().contains(needle_lower)
                    || summary.author_name.to_lowercase().contains(needle_lower)
                    || summary.author_email.to_lowercase().contains(needle_lower);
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
                results.push(summary);
                matched += 1;
            }
        }

        if cancelled || has_more || parse_error.is_some() {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(error) = parse_error {
                return Err(error);
            }
            if cancelled {
                return Ok((Vec::new(), false));
            }
            return Ok((results, has_more));
        }

        let output = child.wait_with_output().map_err(EngineError::Io)?;
        if !output.status.success() {
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr: trim_lossy(&output.stderr),
            });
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
            let file_token = if side == DiffSide::Commit {
                state_token.clone()
            } else {
                worktree_state_token(&state_token, side, meta.status, &parsed.hunks)
            };
            files.push(FileDiff {
                path,
                old_path,
                status: meta.status,
                side,
                base_oid: base_oid.clone(),
                state_token: file_token,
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

    fn stage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let mut args: Vec<OsString> = vec!["add".into(), "-A".into(), "--".into()];
        args.push(path.to_os_string());
        if let Some(old) = old_path {
            args.push(old.to_os_string());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn unstage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.push(path.to_os_string());
        if let Some(old) = old_path {
            args.push(old.to_os_string());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn stage_all(&self, repository: &Path) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let mut paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || (entry.unstaged.is_none() && !entry.untracked) {
                continue;
            }
            paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                paths.push(old.to_os_string());
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        let mut args: Vec<OsString> = vec!["add".into(), "--all".into(), "--".into()];
        args.extend(paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn unstage_all(&self, repository: &Path) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let mut paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() {
                continue;
            }
            paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                paths.push(old.to_os_string());
            }
        }
        if paths.is_empty() {
            return Ok(());
        }
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.extend(paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let status = self.status(repository)?;
        let mut args: Vec<OsString> = vec!["add".into(), "--all".into(), "--".into()];
        let before = args.len();
        for entry in status.entries {
            if entry.conflicted
                || (entry.unstaged.is_none() && !entry.untracked)
                || !paths.contains(&entry.path)
            {
                continue;
            }
            args.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                args.push(old.to_os_string());
            }
        }
        if args.len() == before {
            return Ok(());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
        let status = self.status(repository)?;
        let mut target_paths: Vec<OsString> = Vec::new();
        for entry in status.entries {
            if entry.conflicted || entry.staged.is_none() || !paths.contains(&entry.path) {
                continue;
            }
            target_paths.push(entry.path.to_os_string());
            if let Some(old) = entry.original_path {
                target_paths.push(old.to_os_string());
            }
        }
        if target_paths.is_empty() {
            return Ok(());
        }
        let has_head = self.head_commit_oid(repository)?.is_some();
        let mut args: Vec<OsString> = if has_head {
            vec!["reset".into(), "-q".into(), "HEAD".into(), "--".into()]
        } else {
            vec![
                "rm".into(),
                "-q".into(),
                "--cached".into(),
                "--ignore-unmatch".into(),
                "--".into(),
            ]
        };
        args.extend(target_paths);
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        if paths.is_empty() {
            return Ok(());
        }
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
        for path in untracked {
            let full = repository.join(path.to_os_string());
            match std::fs::remove_file(&full) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(EngineError::Io(error)),
            }
        }
        if !tracked.is_empty() {
            let mut args: Vec<OsString> = vec!["checkout".into(), "--".into()];
            for path in tracked {
                args.push(path.to_os_string());
            }
            let output = self.run(repository, &args)?;
            if !output.success {
                return Err(command_failed(&output));
            }
        }
        Ok(())
    }

    fn discard_path(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        if untracked {
            let full = repository.join(path.to_os_string());
            match std::fs::remove_file(&full) {
                Ok(()) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(EngineError::Io(error)),
            }
        }
        let mut args: Vec<OsString> = vec!["checkout".into(), "--".into()];
        args.push(path.to_os_string());
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn apply_index_patch(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        if untracked {
            let args: Vec<OsString> = vec![
                "add".into(),
                "--intent-to-add".into(),
                "--".into(),
                path.to_os_string(),
            ];
            let output = self.run(repository, &args)?;
            if !output.success {
                return Err(command_failed(&output));
            }
        }
        let args = ["apply", "--cached", "--recount", "--whitespace=nowarn", "-"];
        let output = self.run_with_input(repository, &args, patch)?;
        if output.success {
            return Ok(());
        }
        let stderr = trim_lossy(&output.stderr);
        let lower = stderr.to_lowercase();
        if lower.contains("does not apply")
            || lower.contains("patch failed")
            || lower.contains("does not match index")
            || lower.contains("already exists")
            || lower.contains("no such file")
        {
            Err(EngineError::StaleDiff(stderr))
        } else {
            Err(command_failed(&output))
        }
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
        if request.amend && self.head_commit_oid(repository)?.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot amend an unborn branch".to_owned(),
            ));
        }
        let mut args: Vec<&str> = vec!["commit", "--file", "-"];
        if request.amend {
            args.push("--amend");
        }
        let input = if request.message.ends_with('\n') {
            request.message.clone()
        } else {
            format!("{}\n", request.message)
        };
        let output = self.run_with_input(repository, &args, input.as_bytes())?;
        if !output.success {
            let stdout = trim_lossy(&output.stdout);
            let stderr = trim_lossy(&output.stderr);
            let combined = format!("{stderr}\n{stdout}");
            let lower = combined.to_lowercase();
            if lower.contains("nothing to commit")
                || lower.contains("no changes added to commit")
                || lower.contains("nothing added to commit")
            {
                return Err(EngineError::NothingToCommit);
            }
            if lower.contains("please tell me who you are")
                || lower.contains("unable to auto-detect email address")
                || lower.contains("author identity unknown")
                || lower.contains("empty ident name")
            {
                return Err(EngineError::IdentityMissing);
            }
            if lower.contains("index.lock")
                || lower.contains("could not open")
                || lower.contains("bad revision")
                || lower.contains("cannot amend")
            {
                return Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined.trim().to_owned(),
                });
            }
            if self.has_commit_hooks(repository)? || lower.contains("hook") {
                return Err(EngineError::HookFailed(combined.trim().to_owned()));
            }
            return Err(EngineError::CommandFailed {
                code: output.code,
                stderr: combined.trim().to_owned(),
            });
        }
        let head = self.run(repository, &["rev-parse", "HEAD"])?;
        if !head.success {
            return Err(command_failed(&head));
        }
        let oid = trim_lossy(&head.stdout);
        self.commit_summary(repository, &oid)
    }

    fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        if let Some(oid) = target_oid {
            validate_oid(oid)?;
        }
        let mut args: Vec<OsString> = vec!["branch".into(), "--".into(), name.into()];
        if let Some(oid) = target_oid {
            args.push(oid.into());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_branch_name(old_name)?;
        validate_branch_name(new_name)?;
        if old_name == new_name {
            return Ok(());
        }
        let args: Vec<OsString> = vec![
            "branch".into(),
            "-m".into(),
            old_name.into(),
            new_name.into(),
        ];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, new_name, false))
        }
    }

    fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let args: Vec<OsString> = vec!["branch".into(), "-D".into(), "--".into(), name.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_branch_name(name)?;
        let output = self.run(repository, &["switch", "--no-guess", name])?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, true))
        }
    }

    fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        if let Some(oid) = target_oid {
            validate_oid(oid)?;
        }
        let annotated = message.map(str::trim).filter(|value| !value.is_empty());
        let mut args: Vec<OsString> = vec!["tag".into()];
        if let Some(message) = annotated {
            args.push("-a".into());
            args.push(name.into());
            args.push("-m".into());
            args.push(message.into());
        } else {
            args.push(name.into());
        }
        if let Some(oid) = target_oid {
            args.push(oid.into());
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let stderr = trim_lossy(&output.stderr);
            let lower = stderr.to_lowercase();
            if lower.contains("please tell me who you are")
                || lower.contains("unable to auto-detect email address")
                || lower.contains("author identity unknown")
                || lower.contains("empty ident name")
            {
                Err(EngineError::IdentityMissing)
            } else {
                Err(map_reference_command_failure(&output, name, false))
            }
        }
    }

    fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_tag_name(name)?;
        let args: Vec<OsString> = vec!["tag".into(), "-d".into(), "--".into(), name.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            Err(map_reference_command_failure(&output, name, false))
        }
    }

    fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError> {
        let output = self.run(repository, &["stash", "list", "--format=%gd%x1f%H%x1f%gs"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut entries = Vec::new();
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if line.is_empty() {
                continue;
            }
            let text = String::from_utf8_lossy(line);
            let mut parts = text.splitn(3, '\x1f');
            let selector = parts.next().unwrap_or_default();
            let oid = parts.next().unwrap_or_default().to_owned();
            let message = parts.next().unwrap_or_default().to_owned();
            let index = selector
                .strip_prefix("stash@{")
                .and_then(|value| value.strip_suffix('}'))
                .and_then(|value| value.parse::<u32>().ok());
            if let Some(index) = index {
                entries.push(StashEntry {
                    index,
                    oid,
                    message,
                });
            }
        }
        Ok(entries)
    }

    fn stash_push(&self, repository: &Path, request: &StashPushRequest) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let has_changes = status.entries.iter().any(|entry| {
            let matches_path = request.paths.is_empty() || request.paths.contains(&entry.path);
            matches_path
                && (entry.staged.is_some()
                    || entry.unstaged.is_some()
                    || entry.conflicted
                    || (request.include_untracked && entry.untracked))
        });
        if !has_changes {
            return Err(EngineError::StashEmpty);
        }
        let mut args: Vec<OsString> = vec!["stash".into(), "push".into()];
        if request.include_untracked {
            args.push("--include-untracked".into());
        }
        if let Some(message) = request
            .message
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            args.push("-m".into());
            args.push(message.into());
        }
        if !request.paths.is_empty() {
            args.push("--".into());
            for path in &request.paths {
                args.push(path.to_os_string());
            }
        }
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let combined = format!(
                "{}\n{}",
                trim_lossy(&output.stderr),
                trim_lossy(&output.stdout)
            );
            if combined.to_lowercase().contains("no local changes") {
                Err(EngineError::StashEmpty)
            } else {
                Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined.trim().to_owned(),
                })
            }
        }
    }

    fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "apply")
    }

    fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "pop")
    }

    fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.run_stash_action(repository, index, "drop")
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
        let third_parent_spec = format!("{}^3", entry.oid);
        let check = self.run(
            repository,
            &["rev-parse", "--verify", "--quiet", &third_parent_spec],
        )?;
        if check.success {
            let untracked_oid = trim_lossy(&check.stdout);
            if !untracked_oid.is_empty() && validate_oid(&untracked_oid).is_ok() {
                let untracked_diff = self.commit_diff(repository, &untracked_oid, limits)?;
                for file in untracked_diff.files {
                    if !result
                        .files
                        .iter()
                        .any(|existing| existing.path == file.path)
                    {
                        result.files.push(file);
                    }
                }
            }
        }
        Ok(result)
    }

    fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["remote"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut names: Vec<String> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect();
        names.sort();
        let mut remotes = Vec::with_capacity(names.len());
        for name in names {
            let fetch_out = self.run(repository, &["remote", "get-url", "--", &name])?;
            let fetch_url = if fetch_out.success {
                trim_lossy(&fetch_out.stdout)
            } else {
                String::new()
            };
            let push_out = self.run(repository, &["remote", "get-url", "--push", "--", &name])?;
            let push_url = if push_out.success {
                let candidate = trim_lossy(&push_out.stdout);
                (!candidate.is_empty() && candidate != fetch_url).then_some(candidate)
            } else {
                None
            };
            remotes.push(RemoteInfo {
                name,
                fetch_url,
                push_url,
            });
        }
        Ok(remotes)
    }

    fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        validate_remote_url(url)?;
        self.ensure_repository(repository)?;
        if self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteExists(name.to_owned()));
        }
        let output = self.run(repository, &["remote", "add", "--", name, url])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        validate_remote_name(old_name)?;
        validate_remote_name(new_name)?;
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, old_name)? {
            return Err(EngineError::RemoteNotFound(old_name.to_owned()));
        }
        if old_name == new_name {
            return Ok(());
        }
        if self.remote_exists(repository, new_name)? {
            return Err(EngineError::RemoteExists(new_name.to_owned()));
        }
        let output = self.run(repository, &["remote", "rename", "--", old_name, new_name])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        validate_remote_name(name)?;
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        let output = self.run(repository, &["remote", "remove", "--", name])?;
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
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
        self.ensure_repository(repository)?;
        if !self.remote_exists(repository, name)? {
            return Err(EngineError::RemoteNotFound(name.to_owned()));
        }
        let output = if push {
            self.run(
                repository,
                &["remote", "set-url", "--push", "--", name, url],
            )?
        } else {
            self.run(repository, &["remote", "set-url", "--", name, url])?
        };
        if output.success {
            Ok(())
        } else {
            Err(command_failed(&output))
        }
    }

    fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        validate_branch_name(branch)?;
        self.ensure_repository(repository)?;
        let local_ref = format!("refs/heads/{branch}");
        let local_exists =
            self.run(repository, &["show-ref", "--verify", "--quiet", &local_ref])?;
        if !local_exists.success {
            return Err(EngineError::ReferenceNotFound(branch.to_owned()));
        }
        if let Some(target) = upstream {
            let trimmed = target.trim();
            if trimmed.is_empty() {
                return Err(EngineError::InvalidReferenceName(target.to_owned()));
            }
            let remote_check = self.run(
                repository,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/remotes/{trimmed}"),
                ],
            )?;
            let local_check = self.run(
                repository,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{trimmed}"),
                ],
            )?;
            if !remote_check.success && !local_check.success {
                return Err(EngineError::ReferenceNotFound(trimmed.to_owned()));
            }
            let output = self.run(
                repository,
                &[
                    "branch",
                    &format!("--set-upstream-to={trimmed}"),
                    "--",
                    branch,
                ],
            )?;
            if output.success {
                Ok(())
            } else {
                Err(map_reference_command_failure(&output, trimmed, false))
            }
        } else {
            let output = self.run(repository, &["branch", "--unset-upstream", "--", branch])?;
            if output.success {
                Ok(())
            } else {
                // Unsetting when no upstream is configured is a safe no-op.
                let stderr = trim_lossy(&output.stderr).to_lowercase();
                if stderr.contains("has no upstream information")
                    || stderr.contains("has no upstream branch")
                {
                    Ok(())
                } else {
                    Err(map_reference_command_failure(&output, branch, false))
                }
            }
        }
    }

    fn fetch(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
        }
        let mut args: Vec<OsString> = vec!["fetch".into(), "--progress".into()];
        if request.prune {
            args.push("--prune".into());
        }
        if request.tags {
            args.push("--tags".into());
        }
        if let Some(remote) = request.remote.as_deref() {
            args.push(remote.into());
        } else {
            args.push("--all".into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_ref_updates(&stderr);
        let message = redact_url_credentials(if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        });
        Ok(SyncSummary {
            remote: request.remote.clone(),
            updated_refs,
            message,
        })
    }

    fn pull(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        let state = self.repository_state(repository)?;
        if matches!(state.head.target, HeadTarget::Detached) && request.branch.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot pull while HEAD is detached without an explicit branch".to_owned(),
            ));
        }
        if state.head.is_unborn() && request.branch.is_none() {
            return Err(EngineError::InvalidOperation(
                "cannot pull onto an unborn branch without an explicit branch".to_owned(),
            ));
        }
        if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
        } else if state.tracking.is_none() {
            return Err(EngineError::NoUpstream(match state.head.target {
                HeadTarget::Branch { name } => name,
                HeadTarget::Detached => "HEAD".to_owned(),
            }));
        }
        let mut args: Vec<OsString> = vec!["pull".into(), "--progress".into()];
        match request.strategy {
            PullStrategy::FastForwardOnly => args.push("--ff-only".into()),
            PullStrategy::Merge => args.push("--no-rebase".into()),
            PullStrategy::Rebase => args.push("--rebase".into()),
        }
        if let Some(remote) = request.remote.as_deref() {
            args.push(remote.into());
        }
        if let Some(branch) = request.branch.as_deref() {
            validate_branch_name(branch)?;
            args.push(branch.into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_ref_updates(&stderr).max(u32::from(
            !stdout.to_lowercase().contains("already up to date"),
        ));
        let remote = request
            .remote
            .clone()
            .or_else(|| state.tracking.map(|tracking| tracking.remote));
        let message = redact_url_credentials(stdout.trim());
        Ok(SyncSummary {
            remote,
            updated_refs,
            message,
        })
    }

    fn push(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.ensure_repository(repository)?;
        let state = self.repository_state(repository)?;
        let branch_name = match request.branch.as_deref() {
            Some(branch) => {
                validate_branch_name(branch)?;
                branch.to_owned()
            }
            None => match &state.head.target {
                HeadTarget::Branch { name } if !state.head.is_unborn() => name.clone(),
                HeadTarget::Branch { .. } => {
                    return Err(EngineError::InvalidOperation(
                        "cannot push an unborn branch".to_owned(),
                    ));
                }
                HeadTarget::Detached => {
                    return Err(EngineError::InvalidOperation(
                        "cannot push while HEAD is detached without an explicit branch".to_owned(),
                    ));
                }
            },
        };
        let target_remote = if let Some(remote) = request.remote.as_deref() {
            validate_remote_name(remote)?;
            if !self.remote_exists(repository, remote)? {
                return Err(EngineError::RemoteNotFound(remote.to_owned()));
            }
            Some(remote.to_owned())
        } else if state.tracking.is_some() && !request.set_upstream {
            None
        } else if request.set_upstream {
            let remotes = self.remotes(repository)?;
            if remotes.len() == 1 {
                Some(remotes[0].name.clone())
            } else if remotes.iter().any(|remote| remote.name == "origin") {
                Some("origin".to_owned())
            } else {
                return Err(EngineError::NoUpstream(branch_name));
            }
        } else {
            return Err(EngineError::NoUpstream(branch_name));
        };

        let mut args: Vec<OsString> =
            vec!["push".into(), "--progress".into(), "--porcelain".into()];
        if request.set_upstream {
            args.push("--set-upstream".into());
        }
        if request.force_with_lease {
            args.push("--force-with-lease".into());
        }
        if request.tags {
            args.push("--tags".into());
        }
        if let Some(remote) = target_remote.as_deref() {
            args.push(remote.into());
            args.push(branch_name.into());
        }
        let (stdout, stderr) =
            self.run_sync_command(Some(repository), &args, cancel, on_progress)?;
        let updated_refs = count_push_porcelain_updates(&stdout);
        let remote = target_remote.or_else(|| state.tracking.map(|tracking| tracking.remote));
        let message = redact_url_credentials(if stdout.trim().is_empty() {
            stderr.trim()
        } else {
            stdout.trim()
        });
        Ok(SyncSummary {
            remote,
            updated_refs,
            message,
        })
    }

    fn merge(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.target)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["merge".into()];
        match request.strategy {
            MergeStrategy::Default => {}
            MergeStrategy::NoFastForward => args.push("--no-ff".into()),
            MergeStrategy::FastForwardOnly => args.push("--ff-only".into()),
            MergeStrategy::Squash => args.push("--squash".into()),
        }
        if let Some(message) = request.message.as_deref()
            && !message.trim().is_empty()
            && request.strategy != MergeStrategy::Squash
        {
            args.push("-m".into());
            args.push(message.into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "merge")
    }

    fn rebase(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let onto = validate_revision_arg(&request.onto)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, onto)?;
        let previous_head_oid = self.head_info(repository)?.oid;

        let args: Vec<OsString> = vec!["rebase".into(), onto.into()];
        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "rebase")
    }

    fn cherry_pick(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.commit_oid)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        if let Some(mainline) = request.mainline
            && mainline == 0
        {
            return Err(EngineError::InvalidOperation(
                "mainline parent index must be >= 1".to_owned(),
            ));
        }
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["cherry-pick".into()];
        if request.no_commit {
            args.push("--no-commit".into());
        }
        if let Some(mainline) = request.mainline {
            args.push("-m".into());
            args.push(mainline.to_string().into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "cherry-pick")
    }

    fn revert(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.commit_oid)?;
        self.ensure_no_operation_in_progress(repository)?;
        self.ensure_commit_exists(repository, target)?;
        if let Some(mainline) = request.mainline
            && mainline == 0
        {
            return Err(EngineError::InvalidOperation(
                "mainline parent index must be >= 1".to_owned(),
            ));
        }
        let previous_head_oid = self.head_info(repository)?.oid;

        let mut args: Vec<OsString> = vec!["revert".into()];
        if request.no_commit {
            args.push("--no-commit".into());
        }
        if let Some(mainline) = request.mainline {
            args.push("-m".into());
            args.push(mainline.to_string().into());
        }
        args.push(target.into());

        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, "revert")
    }

    fn continue_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Merge => "merge",
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect continue is not supported".to_owned(),
                ));
            }
        };
        let status = self.status(repository)?;
        if status.summary.conflicted > 0 {
            let paths = status
                .entries
                .into_iter()
                .filter(|entry| entry.conflicted)
                .map(|entry| entry.path.display_lossy())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(EngineError::UnresolvedConflicts(paths));
        }
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--continue".into()];
        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, subcommand)
    }

    fn abort_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Merge => "merge",
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect abort is not supported".to_owned(),
                ));
            }
        };
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--abort".into()];
        let output = self.run_history_command(repository, &args)?;
        if !output.success {
            return Err(classify_history_error(&output));
        }
        let head_oid = self.head_info(repository)?.oid;
        let remaining = self.current_operation(repository)?;
        Ok(HistoryOperationResult {
            outcome: HistoryOutcome::Completed,
            previous_head_oid,
            head_oid,
            operation: remaining,
            conflicted_paths: Vec::new(),
            message: format!("{subcommand} aborted"),
        })
    }

    fn skip_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let operation = self
            .current_operation(repository)?
            .ok_or(EngineError::NoOperationInProgress)?;
        let subcommand = match operation {
            RepositoryOperation::Rebase => "rebase",
            RepositoryOperation::CherryPick => "cherry-pick",
            RepositoryOperation::Revert => "revert",
            RepositoryOperation::Merge => {
                return Err(EngineError::InvalidOperation(
                    "cannot skip during a merge".to_owned(),
                ));
            }
            RepositoryOperation::Bisect => {
                return Err(EngineError::Unsupported(
                    "bisect skip is not supported".to_owned(),
                ));
            }
        };
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> = vec![subcommand.into(), "--skip".into()];
        let output = self.run_history_command(repository, &args)?;
        self.finalize_history_output(repository, previous_head_oid, &output, subcommand)
    }

    fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.ensure_repository(repository)?;
        let target = validate_revision_arg(&request.target)?;
        self.ensure_commit_exists(repository, target)?;
        let previous_head_oid = self.head_info(repository)?.oid;
        let args: Vec<OsString> =
            vec!["reset".into(), request.mode.as_flag().into(), target.into()];
        let output = self.run_history_command(repository, &args)?;
        if !output.success {
            return Err(classify_history_error(&output));
        }
        let head_oid = self.head_info(repository)?.oid;
        let operation = self.current_operation(repository)?;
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
        self.ensure_repository(repository)?;
        let output = self.run(repository, &["rev-parse", "--git-path", "logs/HEAD"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let raw_path = trim_lossy(&output.stdout);
        let path = if Path::new(&raw_path).is_absolute() {
            PathBuf::from(raw_path)
        } else {
            repository.join(raw_path)
        };
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let bytes = std::fs::read(path)?;
        Ok(parse_reflog_contents(&bytes, limit))
    }

    fn conflict_file(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        self.ensure_repository(repository)?;
        let workdir = self.repository_workdir(repository)?;
        let file_path = ensure_path_within_worktree(&workdir, path)?;
        let stages = self.list_conflict_stages(repository, path)?;
        if stages.base.is_none() && stages.ours.is_none() && stages.theirs.is_none() {
            return Err(EngineError::ConflictNotFound(path.display_lossy()));
        }
        let base = self.read_conflict_stage(repository, stages.base.as_ref())?;
        let ours = self.read_conflict_stage(repository, stages.ours.as_ref())?;
        let theirs = self.read_conflict_stage(repository, stages.theirs.as_ref())?;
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
        self.ensure_repository(repository)?;
        let workdir = self.repository_workdir(repository)?;
        let file_path = ensure_path_within_worktree(&workdir, &request.path)?;
        let stages = self.list_conflict_stages(repository, &request.path)?;
        if stages.base.is_none() && stages.ours.is_none() && stages.theirs.is_none() {
            return Err(EngineError::ConflictNotFound(request.path.display_lossy()));
        }
        let rel_os = os_string_from_bytes(request.path.as_bytes());

        match &request.resolution {
            ConflictResolution::Ours | ConflictResolution::Theirs => {
                let stage = if matches!(request.resolution, ConflictResolution::Ours) {
                    stages.ours.as_ref()
                } else {
                    stages.theirs.as_ref()
                };
                if let Some((mode, oid)) = stage {
                    let output = self.run(repository, &["cat-file", "blob", oid])?;
                    if !output.success {
                        return Err(command_failed(&output));
                    }
                    write_conflict_file(&file_path, &output.stdout, *mode)?;
                    let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                    let add_out = self.run(repository, &args)?;
                    if !add_out.success {
                        return Err(command_failed(&add_out));
                    }
                } else {
                    let rm_args: Vec<OsString> = vec![
                        "rm".into(),
                        "-f".into(),
                        "--ignore-unmatch".into(),
                        "--".into(),
                        rel_os.clone(),
                    ];
                    let _ = self.run(repository, &rm_args)?;
                    let idx_args: Vec<OsString> = vec![
                        "update-index".into(),
                        "--force-remove".into(),
                        "--".into(),
                        rel_os,
                    ];
                    let idx_out = self.run(repository, &idx_args)?;
                    if !idx_out.success {
                        return Err(command_failed(&idx_out));
                    }
                }
            }
            ConflictResolution::CustomContent { content } => {
                write_conflict_file(&file_path, content.as_bytes(), 0o100_644)?;
                let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                let add_out = self.run(repository, &args)?;
                if !add_out.success {
                    return Err(command_failed(&add_out));
                }
            }
            ConflictResolution::MarkResolved => {
                if file_path.exists() || file_path.symlink_metadata().is_ok() {
                    let args: Vec<OsString> = vec!["add".into(), "--".into(), rel_os];
                    let add_out = self.run(repository, &args)?;
                    if !add_out.success {
                        return Err(command_failed(&add_out));
                    }
                } else {
                    let rm_args: Vec<OsString> = vec![
                        "rm".into(),
                        "-f".into(),
                        "--ignore-unmatch".into(),
                        "--".into(),
                        rel_os.clone(),
                    ];
                    let _ = self.run(repository, &rm_args)?;
                    let idx_args: Vec<OsString> = vec![
                        "update-index".into(),
                        "--force-remove".into(),
                        "--".into(),
                        rel_os,
                    ];
                    let idx_out = self.run(repository, &idx_args)?;
                    if !idx_out.success {
                        return Err(command_failed(&idx_out));
                    }
                }
            }
        }
        Ok(())
    }
}

struct CliConflictStages {
    base: Option<(u32, String)>,
    ours: Option<(u32, String)>,
    theirs: Option<(u32, String)>,
}

impl GitCliEngine {
    fn current_operation(
        &self,
        repository: &Path,
    ) -> Result<Option<RepositoryOperation>, EngineError> {
        let output = self.run(repository, &["rev-parse", "--git-dir"])?;
        if !output.success {
            return Err(EngineError::NotARepository);
        }
        let raw = trim_lossy(&output.stdout);
        let git_dir = if Path::new(&raw).is_absolute() {
            PathBuf::from(raw)
        } else {
            repository.join(raw)
        };
        Ok(detect_operation(&git_dir))
    }

    fn ensure_no_operation_in_progress(&self, repository: &Path) -> Result<(), EngineError> {
        if let Some(op) = self.current_operation(repository)? {
            return Err(EngineError::OperationInProgress(op.as_str().to_owned()));
        }
        Ok(())
    }

    fn ensure_commit_exists(&self, repository: &Path, target: &str) -> Result<(), EngineError> {
        let rev = format!("{target}^{{commit}}");
        let output = self.run(repository, &["rev-parse", "--verify", "--quiet", &rev])?;
        if !output.success {
            return Err(EngineError::ReferenceNotFound(target.to_owned()));
        }
        Ok(())
    }

    fn repository_workdir(&self, repository: &Path) -> Result<PathBuf, EngineError> {
        let output = self.run(repository, &["rev-parse", "--show-toplevel"])?;
        if !output.success {
            return Err(EngineError::BareRepository);
        }
        Ok(PathBuf::from(trim_lossy(&output.stdout)))
    }

    fn finalize_history_output(
        &self,
        repository: &Path,
        previous_head_oid: Option<String>,
        output: &RawOutput,
        subcommand: &str,
    ) -> Result<HistoryOperationResult, EngineError> {
        let combined = format!(
            "{}\n{}",
            trim_lossy(&output.stdout),
            trim_lossy(&output.stderr)
        );
        let trimmed = combined.trim();
        let lower = trimmed.to_lowercase();
        if !output.success {
            let status = self.status(repository)?;
            let conflicted_paths: Vec<RawPath> = status
                .entries
                .into_iter()
                .filter(|entry| entry.conflicted)
                .map(|entry| entry.path)
                .collect();
            let operation = self.current_operation(repository)?;
            if !conflicted_paths.is_empty()
                || (operation.is_some()
                    && (lower.contains("conflict") || lower.contains("could not apply")))
            {
                return Ok(HistoryOperationResult {
                    outcome: HistoryOutcome::Conflicted,
                    previous_head_oid,
                    head_oid: self.head_info(repository)?.oid,
                    operation,
                    conflicted_paths,
                    message: trimmed.to_owned(),
                });
            }
            return Err(classify_history_error(output));
        }

        let outcome =
            if lower.contains("already up to date") || lower.contains("already up-to-date") {
                HistoryOutcome::AlreadyUpToDate
            } else if lower.contains("fast-forward") && !lower.contains("squash commit") {
                HistoryOutcome::FastForward
            } else {
                HistoryOutcome::Completed
            };
        let head_oid = self.head_info(repository)?.oid;
        let operation = self.current_operation(repository)?;
        Ok(HistoryOperationResult {
            outcome,
            previous_head_oid,
            head_oid,
            operation,
            conflicted_paths: Vec::new(),
            message: if trimmed.is_empty() {
                format!("{subcommand} completed")
            } else {
                trimmed.to_owned()
            },
        })
    }

    fn list_conflict_stages(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<CliConflictStages, EngineError> {
        let args: Vec<OsString> = vec![
            "ls-files".into(),
            "-u".into(),
            "-z".into(),
            "--".into(),
            os_string_from_bytes(path.as_bytes()),
        ];
        let output = self.run(repository, &args)?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let mut stages = CliConflictStages {
            base: None,
            ours: None,
            theirs: None,
        };
        for record in output.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            let Some(tab_pos) = record.iter().position(|byte| *byte == b'\t') else {
                continue;
            };
            let entry_path = &record[tab_pos + 1..];
            if entry_path != path.as_bytes() {
                continue;
            }
            let header = String::from_utf8_lossy(&record[..tab_pos]);
            let mut parts = header.split_whitespace();
            let Some(mode_str) = parts.next() else {
                continue;
            };
            let Some(oid) = parts.next() else {
                continue;
            };
            let Some(stage_str) = parts.next() else {
                continue;
            };
            let mode = u32::from_str_radix(mode_str, 8).unwrap_or(0o100_644);
            match stage_str {
                "1" => stages.base = Some((mode, oid.to_owned())),
                "2" => stages.ours = Some((mode, oid.to_owned())),
                "3" => stages.theirs = Some((mode, oid.to_owned())),
                _ => {}
            }
        }
        Ok(stages)
    }

    fn read_conflict_stage(
        &self,
        repository: &Path,
        stage: Option<&(u32, String)>,
    ) -> Result<Option<ConflictStageContent>, EngineError> {
        let Some((mode, oid)) = stage else {
            return Ok(None);
        };
        let output = self.run(repository, &["cat-file", "blob", oid])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        let (content, is_binary, encoding_lossy, truncated, byte_len) =
            decode_bounded_stage_bytes(&output.stdout, DEFAULT_MAX_CONFLICT_BYTES);
        Ok(Some(ConflictStageContent {
            oid: oid.clone(),
            mode: *mode,
            content,
            is_binary,
            encoding_lossy,
            truncated,
            byte_len,
        }))
    }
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
    let _ = std::io::Read::by_ref(&mut file)
        .take(limit)
        .read_to_end(&mut buffer)?;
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

fn classify_history_error(output: &RawOutput) -> EngineError {
    let stderr = trim_lossy(&output.stderr);
    let stdout = trim_lossy(&output.stdout);
    let combined = format!("{stderr}\n{stdout}");
    let trimmed = combined.trim().to_owned();
    let lower = trimmed.to_lowercase();

    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("unstaged changes")
        || lower.contains("please commit or stash")
        || lower.contains("local changes")
        || lower.contains("index contains uncommitted")
        || lower.contains("not uptodate")
    {
        return EngineError::DirtyWorkingTree(trimmed);
    }
    if lower.contains("not possible to fast-forward") || lower.contains("cannot fast-forward") {
        return EngineError::NonFastForward(trimmed);
    }
    if lower.contains("hook") && lower.contains("fail") {
        return EngineError::HookFailed(trimmed);
    }
    if lower.contains("please tell me who you are")
        || lower.contains("author identity unknown")
        || lower.contains("committer identity unknown")
    {
        return EngineError::IdentityMissing;
    }
    if lower.contains("nothing to commit") || lower.contains("previous cherry-pick is now empty") {
        return EngineError::NothingToCommit;
    }
    if lower.contains("not something we can merge")
        || lower.contains("unknown revision")
        || lower.contains("invalid object name")
        || lower.contains("does not exist")
    {
        return EngineError::ReferenceNotFound(trimmed);
    }
    if lower.contains("no merge in progress")
        || lower.contains("no rebase in progress")
        || lower.contains("no cherry-pick in progress")
        || lower.contains("no revert in progress")
    {
        return EngineError::NoOperationInProgress;
    }
    if lower.contains("already in progress") {
        return EngineError::OperationInProgress(trimmed);
    }
    if lower.contains("is a merge but no -m option")
        || lower.contains("cannot skip")
        || lower.contains("cannot cherry-pick")
        || lower.contains("cannot revert")
    {
        return EngineError::InvalidOperation(trimmed);
    }
    EngineError::CommandFailed {
        code: output.code,
        stderr: trimmed,
    }
}

fn command_failed(output: &RawOutput) -> EngineError {
    EngineError::CommandFailed {
        code: output.code,
        stderr: trim_lossy(&output.stderr),
    }
}

fn map_reference_command_failure(output: &RawOutput, name: &str, checkout: bool) -> EngineError {
    let stderr = trim_lossy(&output.stderr);
    let lower = stderr.to_lowercase();
    if lower.contains("already exists") {
        return EngineError::ReferenceExists(name.to_owned());
    }
    if lower.contains("not a valid branch name")
        || lower.contains("not a valid tag name")
        || lower.contains("is not a valid")
        || lower.contains("check-ref-format")
    {
        return EngineError::InvalidReferenceName(name.to_owned());
    }
    if lower.contains("currently checked out") || lower.contains("cannot delete branch") {
        return EngineError::InvalidOperation(stderr);
    }
    if lower.contains("would be overwritten")
        || lower.contains("local changes")
        || lower.contains("conflict")
        || (checkout && lower.contains("overwritten by checkout"))
    {
        return EngineError::CheckoutConflict(stderr);
    }
    if lower.contains("not found")
        || lower.contains("does not exist")
        || lower.contains("not a valid object name")
        || lower.contains("invalid reference")
        || lower.contains("unknown revision")
    {
        return EngineError::ReferenceNotFound(name.to_owned());
    }
    EngineError::CommandFailed {
        code: output.code,
        stderr,
    }
}

impl GitCliEngine {
    fn compute_branch_tracking(
        &self,
        repository: &Path,
        head: &HeadInfo,
    ) -> Option<BranchTracking> {
        let HeadTarget::Branch { name } = &head.target else {
            return None;
        };
        if head.is_unborn() {
            return None;
        }
        let upstream_out = self
            .run(
                repository,
                &[
                    "rev-parse",
                    "--abbrev-ref",
                    "--symbolic-full-name",
                    "@{upstream}",
                ],
            )
            .ok()?;
        if !upstream_out.success {
            return None;
        }
        let upstream = trim_lossy(&upstream_out.stdout);
        if upstream.is_empty() {
            return None;
        }
        let counts_out = self
            .run(
                repository,
                &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
            )
            .ok()?;
        if !counts_out.success {
            return None;
        }
        let counts = trim_lossy(&counts_out.stdout);
        let mut parts = counts.split_whitespace();
        let ahead = parts.next()?.parse::<u32>().ok()?;
        let behind = parts.next()?.parse::<u32>().ok()?;
        let remote = self
            .run(
                repository,
                &["config", "--get", &format!("branch.{name}.remote")],
            )
            .ok()
            .filter(|output| output.success)
            .map(|output| trim_lossy(&output.stdout))
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| upstream.split('/').next().unwrap_or_default().to_owned());
        Some(BranchTracking {
            upstream,
            remote,
            ahead,
            behind,
        })
    }

    fn remote_exists(&self, repository: &Path, name: &str) -> Result<bool, EngineError> {
        let output = self.run(repository, &["remote"])?;
        if !output.success {
            return Err(command_failed(&output));
        }
        Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .any(|line| line.trim() == name))
    }

    /// Initializes a new Git repository at `path`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`] if `path` is empty,
    /// [`EngineError::InvalidOperation`] if `path` already contains `.git`,
    /// or a command/I/O error if `git init` fails.
    pub fn init_repository(
        &self,
        path: &Path,
        initial_branch: Option<&str>,
    ) -> Result<(), EngineError> {
        if path.as_os_str().is_empty() {
            return Err(EngineError::InvalidPath("path cannot be empty".to_owned()));
        }
        if path.join(".git").exists() {
            return Err(EngineError::InvalidOperation(
                "directory is already a git repository".to_owned(),
            ));
        }
        if let Some(branch) = initial_branch.filter(|value| !value.trim().is_empty()) {
            validate_branch_name(branch)?;
        }
        if !path.exists() {
            std::fs::create_dir_all(path)?;
        } else if !path.is_dir() {
            return Err(EngineError::InvalidPath(format!(
                "{} is not a directory",
                path.display()
            )));
        }

        let mut args: Vec<OsString> = vec!["init".into()];
        if let Some(branch) = initial_branch.filter(|value| !value.trim().is_empty()) {
            args.push("--initial-branch".into());
            args.push(branch.into());
        }
        let output = self
            .command(Some(path))
            .args(&args)
            .output()
            .map_err(map_spawn_error)?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(EngineError::CommandFailed {
                code: output.status.code(),
                stderr,
            });
        }
        Ok(())
    }

    /// Clones a Git repository with live progress and cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteUrl`] for invalid URLs,
    /// [`EngineError::InvalidPath`] when the destination is empty or non-empty,
    /// [`EngineError::Cancelled`] when cancelled, or a classified sync error.
    pub fn clone_repository(
        &self,
        request: &CloneRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<(), EngineError> {
        validate_remote_url(&request.url)?;
        if request.destination.as_os_str().is_empty() {
            return Err(EngineError::InvalidPath(
                "destination cannot be empty".to_owned(),
            ));
        }
        let destination_existed = request.destination.exists();
        if destination_existed {
            let is_non_empty = std::fs::read_dir(&request.destination)
                .map_err(EngineError::Io)?
                .next()
                .is_some();
            if is_non_empty {
                return Err(EngineError::InvalidPath(format!(
                    "{} is not empty",
                    request.destination.display()
                )));
            }
        }
        if let Some(branch) = request.branch.as_deref().filter(|b| !b.trim().is_empty()) {
            validate_revision_arg(branch)?;
        }

        let mut args: Vec<OsString> = vec!["clone".into(), "--progress".into()];
        if let Some(branch) = request.branch.as_deref().filter(|b| !b.trim().is_empty()) {
            args.push("--branch".into());
            args.push(branch.into());
        }
        if let Some(depth) = request.depth.filter(|value| *value > 0) {
            args.push("--depth".into());
            args.push(depth.to_string().into());
        }
        args.push("--".into());
        args.push(request.url.as_str().into());
        args.push(request.destination.as_os_str().to_os_string());

        on_progress(SyncProgress {
            phase: crate::SyncPhase::Starting,
            percent: None,
            current: None,
            total: None,
            message: String::new(),
        });
        let result = self.run_sync_command(None, &args, cancel, on_progress);
        if matches!(result, Err(EngineError::Cancelled)) && !destination_existed {
            let _ = std::fs::remove_dir_all(&request.destination);
        }
        result?;
        on_progress(SyncProgress {
            phase: crate::SyncPhase::Done,
            percent: Some(100),
            current: None,
            total: None,
            message: String::new(),
        });
        Ok(())
    }

    fn run_sync_command(
        &self,
        repository: Option<&Path>,
        args: &[OsString],
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<(String, String), EngineError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::Cancelled);
        }
        let mut cmd = self.command(repository);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt as _;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(map_spawn_error)?;

        let stdout_handle = child.stdout.take().map(|mut stdout| {
            thread::spawn(move || {
                let mut buf = Vec::new();
                let _ = stdout.read_to_end(&mut buf);
                String::from_utf8_lossy(&buf).into_owned()
            })
        });

        let (tx, rx) = mpsc::channel::<String>();
        let stderr_handle = child.stderr.take().map(|mut stderr| {
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::new();
                loop {
                    let read = match stderr.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    for &byte in &buf[..read] {
                        if byte == b'\r' || byte == b'\n' {
                            if !pending.is_empty() {
                                let line = String::from_utf8_lossy(&pending).into_owned();
                                pending.clear();
                                let _ = tx.send(line);
                            }
                        } else {
                            pending.push(byte);
                        }
                    }
                }
                if !pending.is_empty() {
                    let line = String::from_utf8_lossy(&pending).into_owned();
                    let _ = tx.send(line);
                }
            })
        });

        const MAX_STDERR_BYTES: usize = 16 * 1024;
        let mut stderr_collected = String::new();
        let mut channel_closed = false;
        let status = loop {
            if cancel.load(Ordering::Relaxed) {
                kill_child_process_group(&mut child);
                if let Some(handle) = stderr_handle {
                    let _ = handle.join();
                }
                if let Some(handle) = stdout_handle {
                    let _ = handle.join();
                }
                return Err(EngineError::Cancelled);
            }
            if !channel_closed {
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(line) => {
                        if let Some(progress) = parse_git_progress_line(&line) {
                            on_progress(progress);
                        }
                        if stderr_collected.len() < MAX_STDERR_BYTES {
                            if !stderr_collected.is_empty() {
                                stderr_collected.push('\n');
                            }
                            stderr_collected.push_str(&line);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        channel_closed = true;
                    }
                }
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if channel_closed {
                        thread::sleep(Duration::from_millis(25));
                    }
                }
                Err(error) => {
                    if let Some(handle) = stderr_handle {
                        let _ = handle.join();
                    }
                    if let Some(handle) = stdout_handle {
                        let _ = handle.join();
                    }
                    return Err(EngineError::Io(error));
                }
            }
        };

        while let Ok(line) = rx.try_recv() {
            if let Some(progress) = parse_git_progress_line(&line) {
                on_progress(progress);
            }
            if stderr_collected.len() < MAX_STDERR_BYTES {
                if !stderr_collected.is_empty() {
                    stderr_collected.push('\n');
                }
                stderr_collected.push_str(&line);
            }
        }
        if let Some(handle) = stderr_handle {
            let _ = handle.join();
        }
        let stdout_collected = stdout_handle
            .and_then(|handle| handle.join().ok())
            .unwrap_or_default();

        if status.success() {
            Ok((stdout_collected, stderr_collected))
        } else {
            Err(classify_sync_error(
                &stderr_collected,
                &stdout_collected,
                status.code(),
            ))
        }
    }

    fn run_stash_action(
        &self,
        repository: &Path,
        index: u32,
        action: &str,
    ) -> Result<(), EngineError> {
        let entries = self.stash_list(repository)?;
        if !entries.iter().any(|entry| entry.index == index) {
            return Err(EngineError::ReferenceNotFound(format!("stash@{{{index}}}")));
        }
        let selector = format!("stash@{{{index}}}");
        let args: Vec<OsString> = vec!["stash".into(), action.into(), selector.into()];
        let output = self.run(repository, &args)?;
        if output.success {
            Ok(())
        } else {
            let stdout = trim_lossy(&output.stdout);
            let stderr = trim_lossy(&output.stderr);
            let combined = match (stdout.is_empty(), stderr.is_empty()) {
                (true, true) => String::new(),
                (false, true) => stdout,
                (true, false) => stderr,
                (false, false) => format!("{stdout}\n{stderr}"),
            };
            let lower = combined.to_lowercase();
            if lower.contains("would be overwritten")
                || lower.contains("please commit your changes or stash them")
            {
                Err(EngineError::CheckoutConflict(combined))
            } else if lower.contains("conflict")
                || lower.contains("could not restore untracked files")
                || self.has_unmerged_files(repository)
            {
                Err(EngineError::UnresolvedConflicts(combined))
            } else if lower.contains("not a valid reference") || lower.contains("no stash entries")
            {
                Err(EngineError::ReferenceNotFound(format!("stash@{{{index}}}")))
            } else {
                Err(EngineError::CommandFailed {
                    code: output.code,
                    stderr: combined,
                })
            }
        }
    }

    fn has_unmerged_files(&self, repository: &Path) -> bool {
        self.run(repository, &["ls-files", "-u"])
            .is_ok_and(|output| output.success && !output.stdout.trim_ascii().is_empty())
    }

    fn has_commit_hooks(&self, repository: &Path) -> Result<bool, EngineError> {
        let output = self.run(repository, &["rev-parse", "--git-path", "hooks"])?;
        let hooks_dir = if output.success {
            let path = PathBuf::from(os_string_from_bytes(trim_trailing_newline(&output.stdout)));
            if path.is_absolute() {
                path
            } else {
                repository.join(path)
            }
        } else {
            self.git_dir(repository)?.join("hooks")
        };
        for name in [
            "pre-commit",
            "prepare-commit-msg",
            "commit-msg",
            "post-commit",
        ] {
            let path = hooks_dir.join(name);
            let Ok(metadata) = std::fs::metadata(path) else {
                continue;
            };
            if !metadata.is_file() {
                continue;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                if metadata.permissions().mode() & 0o111 != 0 {
                    return Ok(true);
                }
            }
            #[cfg(not(unix))]
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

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

/// Terminates a spawned Git child and any helper subprocesses (e.g. `git-remote-http`).
fn kill_child_process_group(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        let pgid = format!("-{}", child.id());
        let _ = Command::new("kill")
            .args(["-KILL", "--", &pgid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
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

fn count_ref_updates(stderr: &str) -> u32 {
    stderr
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            trimmed.contains(" -> ")
                && (trimmed.starts_with('*')
                    || trimmed.starts_with('+')
                    || trimmed.starts_with('-')
                    || trimmed
                        .chars()
                        .next()
                        .is_some_and(|ch| ch.is_ascii_hexdigit()))
        })
        .count() as u32
}

fn count_push_porcelain_updates(stdout: &str) -> u32 {
    stdout
        .lines()
        .filter(|line| {
            let first = line.as_bytes().first().copied();
            matches!(first, Some(b' ' | b'+' | b'-' | b'*' | b't')) && line.contains('\t')
        })
        .count() as u32
}

fn classify_sync_error(stderr: &str, stdout: &str, code: Option<i32>) -> EngineError {
    let combined = format!("{}\n{}", stderr.trim(), stdout.trim());
    let redacted = redact_url_credentials(combined.trim());
    let lower = redacted.to_lowercase();

    if lower.contains("authentication failed")
        || lower.contains("permission denied (publickey")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("terminal prompts disabled")
        || lower.contains("host key verification failed")
        || lower.contains("returned error: 401")
        || lower.contains("returned error: 403")
        || lower.contains("access denied")
    {
        return EngineError::AuthenticationFailed(redacted);
    }
    if lower.contains("non-fast-forward")
        || lower.contains("[rejected]")
        || lower.contains("fetch first")
        || lower.contains("stale info")
        || lower.contains("failed to push some refs")
        || lower.contains("not possible to fast-forward")
        || lower.contains("cannot fast-forward")
        || lower.contains("updates were rejected")
        || lower.contains("tip of your current branch is behind")
    {
        return EngineError::NonFastForward(redacted);
    }
    if lower.contains("has no upstream branch")
        || lower.contains("no tracking information for the current branch")
        || lower.contains("there is no tracking information")
    {
        return EngineError::NoUpstream(redacted);
    }
    if lower.contains("would be overwritten by merge")
        || lower.contains("local changes to the following files would be overwritten")
        || lower.contains("automatic merge failed")
        || lower.contains("conflict (")
        || lower.contains("could not apply")
    {
        return EngineError::CheckoutConflict(redacted);
    }
    if lower.contains("could not resolve host")
        || lower.contains("failed to connect")
        || lower.contains("connection refused")
        || lower.contains("connection timed out")
        || lower.contains("operation timed out")
        || lower.contains("network is unreachable")
        || lower.contains("ssl certificate problem")
        || lower.contains("unable to access")
        || lower.contains("the remote end hung up unexpectedly")
        || lower.contains("early eof")
        || lower.contains("name or service not known")
        || lower.contains("temporary failure in name resolution")
        || lower.contains("could not read from remote repository")
    {
        return EngineError::NetworkError(redacted);
    }
    EngineError::CommandFailed {
        code,
        stderr: redacted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_version_and_checks_minimum() {
        assert_eq!(parse_git_version("2.23.0"), Some((2, 23, 0)));
        assert_eq!(parse_git_version("2.43.0.windows.1"), Some((2, 43, 0)));
        assert_eq!(parse_git_version("2.40"), Some((2, 40, 0)));
        assert_eq!(parse_git_version("2.22.9"), Some((2, 22, 9)));
        assert_eq!(parse_git_version("unknown"), None);
        assert!(parse_git_version("2.23.0").is_some_and(|v| v >= MIN_GIT_CLI_VERSION));
        assert!(parse_git_version("2.22.9").is_some_and(|v| v < MIN_GIT_CLI_VERSION));
    }

    #[test]
    fn classifies_sync_errors_and_redacts_credentials() {
        let auth = classify_sync_error(
            "fatal: Authentication failed for 'https://alice:secret@example.com/repo.git/'",
            "",
            Some(128),
        );
        match auth {
            EngineError::AuthenticationFailed(message) => {
                assert!(!message.contains("secret"));
                assert!(message.contains("https://***@example.com/repo.git/"));
            }
            other => panic!("expected AuthenticationFailed, got {other:?}"),
        }

        assert!(matches!(
            classify_sync_error(" ! [rejected] main -> main (non-fast-forward)", "", Some(1)),
            EngineError::NonFastForward(_)
        ));
        assert!(matches!(
            classify_sync_error(
                "fatal: Could not resolve host: invalid.example",
                "",
                Some(128)
            ),
            EngineError::NetworkError(_)
        ));
        assert!(matches!(
            classify_sync_error(
                "There is no tracking information for the current branch.",
                "",
                Some(1)
            ),
            EngineError::NoUpstream(_)
        ));
        assert!(matches!(
            classify_sync_error(
                "error: Your local changes to the following files would be overwritten by merge:",
                "",
                Some(1)
            ),
            EngineError::CheckoutConflict(_)
        ));
    }
}
