use std::fmt;
use std::path::Path;

use crate::{
    CherryPickRequest, CommitDiff, CommitRequest, CommitSummary, ConflictFile, DiffLimits,
    DiffSide, FetchRequest, Git2Engine, GitCliEngine, HeadInfo, HistoryOperationResult, LogPage,
    LogQuery, MergeRequest, PullRequest, PushRequest, RangeDiff, RawPath, RebaseRequest, RefInfo,
    ReflogEntry, RemoteInfo, RepositoryInfo, RepositoryState, ResetRequest, ResolveConflictRequest,
    RevertRequest, StashEntry, StashPushRequest, StatusReport, SyncProgress, SyncSummary,
    WorktreeDiff,
};

/// Identifies a Git engine backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackendKind {
    /// In-process libgit2 backend.
    Git2,
    /// Git command-line fallback backend.
    GitCli,
}

impl BackendKind {
    /// Stable identifier used in diagnostics and adapters.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Git2 => "git2",
            Self::GitCli => "gitCli",
        }
    }
}

impl fmt::Display for BackendKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Runtime availability and version information for a backend.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineAvailability {
    /// Which backend this describes.
    pub backend: BackendKind,
    /// Whether the backend can be used in this runtime.
    pub available: bool,
    /// Backend version string when known.
    pub version: Option<String>,
}

/// Operations an engine declares it can perform.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EngineCapabilities {
    /// Supports reading repository `HEAD` state.
    pub supports_head_info: bool,
    /// Supports reading repository identity and root.
    pub supports_repository_info: bool,
    /// Supports reading repository state and operation markers.
    pub supports_repository_state: bool,
    /// Supports listing references.
    pub supports_refs: bool,
    /// Supports reading working-tree status.
    pub supports_status: bool,
    /// Supports paginated commit log reads.
    pub supports_log: bool,
    /// Supports commit diff reads.
    pub supports_commit_diff: bool,
    /// Supports staged and unstaged working-tree diff reads.
    pub supports_worktree_diff: bool,
    /// Supports staging, unstaging and discarding working-tree changes.
    pub supports_staging: bool,
    /// Supports creating local commits and amending `HEAD`.
    pub supports_commit: bool,
    /// Supports local branch and tag mutations and branch checkout.
    pub supports_ref_mutations: bool,
    /// Supports stash list, push, apply, pop and drop operations.
    pub supports_stash: bool,
    /// Network operations are implemented and enabled.
    pub supports_network: bool,
    /// History sequencing operations (merge, rebase, cherry-pick, revert) are supported.
    pub supports_history_writes: bool,
}

/// Errors returned by Git engines.
#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    /// The given path is not a Git repository.
    #[error("path is not a git repository")]
    NotARepository,
    /// Bare repositories are rejected for v0.1.
    #[error("bare repositories are not supported")]
    BareRepository,
    /// The repository path is missing or cannot be resolved.
    #[error("invalid repository path: {0}")]
    InvalidPath(String),
    /// A requested commit id is not a valid object id.
    #[error("invalid object id: {0}")]
    InvalidObjectId(String),
    /// A requested commit or object does not exist.
    #[error("object not found: {0}")]
    ObjectNotFound(String),
    /// A log cursor token is malformed or unsupported.
    #[error("invalid log cursor: {0}")]
    InvalidCursor(String),
    /// The backend reports that it cannot perform the operation.
    #[error("unsupported operation: {0}")]
    Unsupported(String),
    /// The Git CLI executable could not be started.
    #[error("git CLI is unavailable: {0}")]
    CliUnavailable(String),
    /// A Git CLI command exited unsuccessfully.
    #[error("git command failed (exit code {code:?}): {stderr}")]
    CommandFailed {
        /// Process exit code when available.
        code: Option<i32>,
        /// Captured standard error, trimmed.
        stderr: String,
    },
    /// A libgit2 operation failed.
    #[error("libgit2 error: {0}")]
    Git2(String),
    /// The diff used for a mutation no longer matches the repository state.
    #[error("stale diff: {0}")]
    StaleDiff(String),
    /// The selected change cannot be represented as a partial text patch.
    #[error("patch is not supported: {0}")]
    PatchNotSupported(String),
    /// The operation is invalid for the current repository state.
    #[error("invalid operation: {0}")]
    InvalidOperation(String),
    /// There are no staged changes to commit.
    #[error("nothing to commit")]
    NothingToCommit,
    /// The repository has no configured commit identity.
    #[error("git identity is not configured")]
    IdentityMissing,
    /// A Git hook rejected or interrupted the operation.
    #[error("hook failed: {0}")]
    HookFailed(String),
    /// The supplied reference name is not valid.
    #[error("invalid reference name: {0}")]
    InvalidReferenceName(String),
    /// A requested reference or stash entry does not exist.
    #[error("reference not found: {0}")]
    ReferenceNotFound(String),
    /// A reference or tag already exists.
    #[error("reference already exists: {0}")]
    ReferenceExists(String),
    /// Checkout would overwrite local changes or conflicts.
    #[error("checkout conflict: {0}")]
    CheckoutConflict(String),
    /// The stash stack is empty or there is nothing to stash.
    #[error("nothing to stash")]
    StashEmpty,
    /// Remote authentication failed.
    #[error("authentication failed: {0}")]
    AuthenticationFailed(String),
    /// A network or transport failure occurred while contacting a remote.
    #[error("network error: {0}")]
    NetworkError(String),
    /// Push or pull was rejected because history diverged (non-fast-forward).
    #[error("non-fast-forward update rejected: {0}")]
    NonFastForward(String),
    /// The requested remote does not exist.
    #[error("remote not found: {0}")]
    RemoteNotFound(String),
    /// A remote with this name already exists.
    #[error("remote already exists: {0}")]
    RemoteExists(String),
    /// The supplied remote name is not valid.
    #[error("invalid remote name: {0}")]
    InvalidRemoteName(String),
    /// The supplied remote URL is not valid.
    #[error("invalid remote url: {0}")]
    InvalidRemoteUrl(String),
    /// The current branch has no configured upstream tracking branch.
    #[error("no upstream branch configured: {0}")]
    NoUpstream(String),
    /// The operation was cancelled by the user.
    #[error("operation cancelled")]
    Cancelled,
    /// Uncommitted local changes prevent the operation from proceeding.
    #[error("working tree has uncommitted changes: {0}")]
    DirtyWorkingTree(String),
    /// Another history operation is already in progress.
    #[error("operation already in progress: {0}")]
    OperationInProgress(String),
    /// Unresolved conflicts must be resolved before continuing.
    #[error("unresolved conflicts remain: {0}")]
    UnresolvedConflicts(String),
    /// No history operation is currently in progress.
    #[error("no operation in progress")]
    NoOperationInProgress,
    /// The requested path is not currently conflicted.
    #[error("conflict not found: {0}")]
    ConflictNotFound(String),
    /// An operating-system operation failed.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

/// Port implemented by every Git backend.
pub trait GitEngine: Send + Sync {
    /// The backend identity.
    fn backend(&self) -> BackendKind;
    /// Operations declared by this backend.
    fn capabilities(&self) -> EngineCapabilities;
    /// Reads `HEAD` state from the repository at `repository`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] when `repository` is not a Git
    /// repository, [`EngineError::CliUnavailable`] when the CLI cannot start,
    /// or a backend-specific error when the repository cannot be read.
    fn head_info(&self, repository: &Path) -> Result<HeadInfo, EngineError>;
    /// Reads repository root and git directory metadata.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NotARepository`] or
    /// [`EngineError::BareRepository`] for unsupported paths.
    fn repository_info(&self, repository: &Path) -> Result<RepositoryInfo, EngineError>;
    /// Reads `HEAD` and in-progress operation state.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository cannot be read.
    fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError>;
    /// Lists all repository references.
    ///
    /// # Errors
    ///
    /// Returns an engine error when references cannot be read.
    fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError>;
    /// Reads working-tree and index status.
    ///
    /// # Errors
    ///
    /// Returns an engine error when status cannot be read.
    fn status(&self, repository: &Path) -> Result<StatusReport, EngineError>;
    /// Reads one paginated commit log page starting at `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the history or cursor cannot be read.
    fn log(&self, repository: &Path, query: &LogQuery) -> Result<LogPage, EngineError>;
    /// Searches commit history from `HEAD` in a single pass.
    ///
    /// Returns matching commits for `[offset .. offset + limit]` and a flag
    /// indicating whether at least one further match exists. Respects `cancel`
    /// and returns an empty result early when cancelled.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the history cannot be read.
    fn search_commits(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError>;
    /// Reads commit metadata and its diff against the first parent.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`] or
    /// [`EngineError::ObjectNotFound`] when the commit cannot be resolved.
    fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError>;
    /// Reads the aggregated diff between two revisions (`base_ref` -> `head_ref`).
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`],
    /// [`EngineError::ReferenceNotFound`] or a backend-specific error when either
    /// revision cannot be resolved.
    fn compare_revisions(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<RangeDiff, EngineError>;
    /// Reads staged or unstaged working-tree diffs for the repository.
    ///
    /// Passing [`DiffSide::Commit`] returns [`EngineError::Unsupported`].
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository or comparison cannot be
    /// read, or [`EngineError::Unsupported`] for the commit side.
    fn worktree_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError>;
    /// Stages a whole file from the working tree into the index.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn stage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError>;
    /// Restores a whole staged path in the index from `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn unstage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError>;
    /// Stages all non-conflicted unstaged and untracked working-tree paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn stage_all(&self, repository: &Path) -> Result<(), EngineError>;
    /// Unstages all non-conflicted staged paths back to `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn unstage_all(&self, repository: &Path) -> Result<(), EngineError>;
    /// Stages the selected non-conflicted unstaged or untracked paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError>;
    /// Unstages the selected non-conflicted staged paths back to `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError>;
    /// Discards unstaged changes or removes untracked files for the selected paths.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] if any requested path is
    /// conflicted or has no unstaged/untracked changes, or an engine error on failure.
    fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError>;
    /// Discards unstaged changes for a path, or removes an untracked file.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the working tree cannot be restored.
    fn discard_path(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError>;
    /// Applies a generated unified patch to the index.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::StaleDiff`] or [`EngineError::PatchNotSupported`]
    /// when the patch cannot be applied safely.
    fn apply_index_patch(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError>;
    /// Creates a commit or amends `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the commit cannot be created.
    fn commit(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError>;
    /// Creates a local branch at `target_oid` or `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be created.
    fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError>;
    /// Renames an existing local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be renamed.
    fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError>;
    /// Deletes an existing local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be deleted.
    fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError>;
    /// Switches `HEAD` and the working tree to an existing local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when checkout cannot be completed safely.
    fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError>;
    /// Creates a lightweight or annotated tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be created.
    fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError>;
    /// Deletes an existing tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be deleted.
    fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError>;
    /// Lists stashed states from the newest to the oldest.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash list cannot be read.
    fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError>;
    /// Stashes current working-tree changes.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::StashEmpty`] when there is nothing to stash.
    fn stash_push(&self, repository: &Path, request: &StashPushRequest) -> Result<(), EngineError>;
    /// Applies a stash entry without removing it from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be applied.
    fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError>;
    /// Applies a stash entry and removes it from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be popped.
    fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError>;
    /// Removes a stash entry from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be dropped.
    fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError>;
    /// Reads the commit metadata and per-file diff for a stash entry,
    /// including untracked files when present in the stash's third parent.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::ReferenceNotFound`] when the stash index does not
    /// exist or an engine error when the diff cannot be read.
    fn stash_diff(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError>;
    /// Lists configured Git remotes sorted by name.
    ///
    /// # Errors
    ///
    /// Returns an engine error when remotes cannot be read.
    fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError>;
    /// Adds a new remote with the given name and URL.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteName`],
    /// [`EngineError::InvalidRemoteUrl`], [`EngineError::RemoteExists`] or an
    /// engine error on failure.
    fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError>;
    /// Renames an existing remote.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteName`],
    /// [`EngineError::RemoteNotFound`], [`EngineError::RemoteExists`] or an
    /// engine error on failure.
    fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError>;
    /// Removes an existing remote.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::RemoteNotFound`] or an engine error on failure.
    fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError>;
    /// Updates the fetch or push URL of an existing remote.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::RemoteNotFound`],
    /// [`EngineError::InvalidRemoteUrl`] or an engine error on failure.
    fn set_remote_url(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError>;
    /// Sets or clears the upstream tracking branch for a local branch.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`],
    /// [`EngineError::ReferenceNotFound`] or an engine error on failure.
    fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError>;
    /// Fetches objects and references from one or all remotes.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without network
    /// support, [`EngineError::Cancelled`] when cancelled, or a classified
    /// sync error.
    fn fetch(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &std::sync::atomic::AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError>;
    /// Pulls changes into the current branch.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without network
    /// support, [`EngineError::Cancelled`] when cancelled, or a classified
    /// sync error.
    fn pull(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &std::sync::atomic::AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError>;
    /// Pushes a local branch (and optionally tags) to a remote.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without network
    /// support, [`EngineError::Cancelled`] when cancelled, or a classified
    /// sync error.
    fn push(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &std::sync::atomic::AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError>;
    /// Merges a ref or commit into the current branch.
    ///
    /// Conflicts are returned as `Ok(HistoryOperationResult)` with
    /// [`crate::HistoryOutcome::Conflicted`].
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without history
    /// sequencing support, or a classified engine error on failure.
    fn merge(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError>;
    /// Rebases the current branch onto another ref or commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without history
    /// sequencing support, or a classified engine error on failure.
    fn rebase(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError>;
    /// Cherry-picks a commit onto `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without history
    /// sequencing support, or a classified engine error on failure.
    fn cherry_pick(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError>;
    /// Reverts a commit on top of `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] on backends without history
    /// sequencing support, or a classified engine error on failure.
    fn revert(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError>;
    /// Continues the currently active merge, rebase, cherry-pick, or revert.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NoOperationInProgress`] or
    /// [`EngineError::UnresolvedConflicts`] when continuation cannot proceed.
    fn continue_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError>;
    /// Aborts the currently active merge, rebase, cherry-pick, or revert.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NoOperationInProgress`] when no operation is active.
    fn abort_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError>;
    /// Skips the current commit in an active rebase, cherry-pick, or revert.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::NoOperationInProgress`] or
    /// [`EngineError::InvalidOperation`] when skipping is not supported.
    fn skip_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError>;
    /// Resets `HEAD` to a target commit with `soft`, `mixed`, or `hard` mode.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the target is invalid or reset fails.
    fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError>;
    /// Reads the `HEAD` reflog newest-first, capped at `limit`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the reflog cannot be read.
    fn reflog(&self, repository: &Path, limit: u32) -> Result<Vec<ReflogEntry>, EngineError>;
    /// Inspects index stages and working-tree content for a conflicted path.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::ConflictNotFound`] when the path is not conflicted.
    fn conflict_file(&self, repository: &Path, path: &RawPath)
    -> Result<ConflictFile, EngineError>;
    /// Resolves a conflicted path using the requested strategy.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::ConflictNotFound`] or [`EngineError::InvalidPath`]
    /// when the path cannot be resolved safely.
    fn resolve_conflict(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError>;
}

/// Availability of the built-in engines for the current runtime.
#[must_use]
pub fn engine_availability() -> Vec<EngineAvailability> {
    vec![Git2Engine::availability(), GitCliEngine::detect()]
}
