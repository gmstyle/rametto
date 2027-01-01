mod history;
mod mutations;
mod read;
mod signing;
mod sync;
mod worktree;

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
pub(super) const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%B";

/// Minimum Git CLI version required by `GitCliEngine` (`git switch`).
pub const MIN_GIT_CLI_VERSION: (u32, u32, u32) = (2, 23, 0);

use history::command_failed;
use mutations::map_reference_command_failure;
use read::parse_log_record;

pub(super) struct RawOutput {
    pub(super) success: bool,
    pub(super) code: Option<i32>,
    pub(super) stdout: Vec<u8>,
    pub(super) stderr: Vec<u8>,
}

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

    pub(super) fn command(&self, repository: Option<&Path>) -> Command {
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

    pub(super) fn run<S: AsRef<OsStr>>(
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

    pub(super) fn run_with_input<S: AsRef<OsStr>>(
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

    pub(super) fn run_history_command(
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

    pub(super) fn ensure_repository(&self, repository: &Path) -> Result<(), EngineError> {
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

    pub(super) fn git_dir(&self, repository: &Path) -> Result<PathBuf, EngineError> {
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

    pub(super) fn commit_summary(
        &self,
        repository: &Path,
        oid: &str,
    ) -> Result<CommitSummary, EngineError> {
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
        self.head_info_impl(repository)
    }

    fn repository_info(&self, repository: &Path) -> Result<RepositoryInfo, EngineError> {
        self.repository_info_impl(repository)
    }

    fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError> {
        self.repository_state_impl(repository)
    }

    fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        self.refs_impl(repository)
    }

    fn status(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        self.status_impl(repository)
    }

    fn log(&self, repository: &Path, query: &LogQuery) -> Result<LogPage, EngineError> {
        self.log_impl(repository, query)
    }

    fn search_commits(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError> {
        self.search_commits_impl(repository, needle_lower, offset, limit, cancel)
    }

    fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.commit_diff_impl(repository, oid, limits)
    }

    fn compare_revisions(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<crate::RangeDiff, EngineError> {
        self.compare_revisions_impl(repository, base_ref, head_ref, limits)
    }

    fn worktree_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError> {
        self.worktree_diff_impl(repository, side, limits)
    }

    fn stage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        self.stage_path_impl(repository, path, old_path)
    }

    fn unstage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        self.unstage_path_impl(repository, path, old_path)
    }

    fn stage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.stage_all_impl(repository)
    }

    fn unstage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.unstage_all_impl(repository)
    }

    fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.stage_paths_impl(repository, paths)
    }

    fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.unstage_paths_impl(repository, paths)
    }

    fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.discard_paths_impl(repository, paths)
    }

    fn discard_path(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        self.discard_path_impl(repository, path, untracked)
    }

    fn apply_index_patch(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        self.apply_index_patch_impl(repository, patch, path, untracked)
    }

    fn commit(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError> {
        self.commit_impl(repository, request)
    }

    fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        self.create_branch_impl(repository, name, target_oid)
    }

    fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.rename_branch_impl(repository, old_name, new_name)
    }

    fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.delete_branch_impl(repository, name)
    }

    fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.checkout_branch_impl(repository, name)
    }

    fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        self.create_tag_impl(repository, name, target_oid, message)
    }

    fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.delete_tag_impl(repository, name)
    }

    fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError> {
        self.stash_list_impl(repository)
    }

    fn stash_push(&self, repository: &Path, request: &StashPushRequest) -> Result<(), EngineError> {
        self.stash_push_impl(repository, request)
    }

    fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.stash_apply_impl(repository, index)
    }

    fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.stash_pop_impl(repository, index)
    }

    fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.stash_drop_impl(repository, index)
    }

    fn stash_diff(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.stash_diff_impl(repository, index, limits)
    }

    fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        self.remotes_impl(repository)
    }

    fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError> {
        self.add_remote_impl(repository, name, url)
    }

    fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.rename_remote_impl(repository, old_name, new_name)
    }

    fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.remove_remote_impl(repository, name)
    }

    fn set_remote_url(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError> {
        self.set_remote_url_impl(repository, name, url, push)
    }

    fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        self.set_upstream_impl(repository, branch, upstream)
    }

    fn fetch(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.fetch_impl(repository, request, cancel, on_progress)
    }

    fn pull(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.pull_impl(repository, request, cancel, on_progress)
    }

    fn push(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.push_impl(repository, request, cancel, on_progress)
    }

    fn merge(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.merge_impl(repository, request)
    }

    fn rebase(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.rebase_impl(repository, request)
    }

    fn cherry_pick(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.cherry_pick_impl(repository, request)
    }

    fn revert(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.revert_impl(repository, request)
    }

    fn continue_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.continue_operation_impl(repository)
    }

    fn abort_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.abort_operation_impl(repository)
    }

    fn skip_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.skip_operation_impl(repository)
    }

    fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.reset_impl(repository, request)
    }

    fn reflog(&self, repository: &Path, limit: u32) -> Result<Vec<ReflogEntry>, EngineError> {
        self.reflog_impl(repository, limit)
    }

    fn conflict_file(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        self.conflict_file_impl(repository, path)
    }

    fn resolve_conflict(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError> {
        self.resolve_conflict_impl(repository, request)
    }
}

pub(super) fn map_spawn_error(error: std::io::Error) -> EngineError {
    if error.kind() == std::io::ErrorKind::NotFound {
        EngineError::CliUnavailable(error.to_string())
    } else {
        EngineError::Io(error)
    }
}

pub(super) fn trim_lossy(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_owned()
}

pub(super) fn trim_trailing_newline(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && matches!(bytes[end - 1], b'\n' | b'\r') {
        end -= 1;
    }
    &bytes[..end]
}

pub(super) fn trim_trailing_nul(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1] == 0 {
        end -= 1;
    }
    &bytes[..end]
}

/// Terminates a spawned Git child and any helper subprocesses (e.g. `git-remote-http`).
pub(super) fn kill_child_process_group(child: &mut std::process::Child) {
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
        let auth = sync::classify_sync_error(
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
            sync::classify_sync_error(
                " ! [remote rejected] v0.4.0 -> v0.4.0 (pre-receive hook declined)\nerror: failed to push some refs to '/tmp/origin.git'",
                "",
                Some(1)
            ),
            EngineError::HookFailed(_)
        ));
        assert!(matches!(
            sync::classify_sync_error(
                "error: unable to delete 'refs/tags/missing': remote ref does not exist\nerror: failed to push some refs to '/tmp/origin.git'",
                "",
                Some(1)
            ),
            EngineError::CommandFailed { .. }
        ));
        assert!(matches!(
            sync::classify_sync_error(" ! [rejected] main -> main (non-fast-forward)", "", Some(1)),
            EngineError::NonFastForward(_)
        ));
        assert!(matches!(
            sync::classify_sync_error(
                "fatal: Could not resolve host: invalid.example",
                "",
                Some(128)
            ),
            EngineError::NetworkError(_)
        ));
        assert!(matches!(
            sync::classify_sync_error(
                "There is no tracking information for the current branch.",
                "",
                Some(1)
            ),
            EngineError::NoUpstream(_)
        ));
        assert!(matches!(
            sync::classify_sync_error(
                "error: Your local changes to the following files would be overwritten by merge:",
                "",
                Some(1)
            ),
            EngineError::CheckoutConflict(_)
        ));
    }
}
