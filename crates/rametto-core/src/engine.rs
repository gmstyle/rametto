use std::fmt;
use std::path::Path;

use crate::{
    CommitDiff, DiffLimits, DiffSide, Git2Engine, GitCliEngine, HeadInfo, LogPage, LogQuery,
    RefInfo, RepositoryInfo, RepositoryState, StatusReport, WorktreeDiff,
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
    /// Network operations are implemented and enabled.
    pub supports_network: bool,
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
}

/// Availability of the built-in engines for the current runtime.
#[must_use]
pub fn engine_availability() -> Vec<EngineAvailability> {
    vec![Git2Engine::availability(), GitCliEngine::detect()]
}
