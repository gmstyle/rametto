use std::path::Path;

use crate::{
    CommitDiff, DEFAULT_LOG_LIMIT, DiffLimits, DiffSide, EngineError, Git2Engine, GitCliEngine,
    GitEngine, LogCursor, LogPage, LogQuery, MAX_LOG_LIMIT, RefInfo, RepositoryInfo,
    RepositoryState, StatusReport, WorktreeDiff,
};

/// Capability-aware router that prefers libgit2 and falls back to the Git CLI.
///
/// Fallback happens only for explicit [`EngineError::Unsupported`] results
/// from read operations, where retrying cannot duplicate side effects.
#[derive(Debug, Clone)]
pub struct GitRouter {
    primary: Git2Engine,
    fallback: Option<GitCliEngine>,
}

impl Default for GitRouter {
    fn default() -> Self {
        Self::new()
    }
}

impl GitRouter {
    /// Creates a router with the primary backend and a detected CLI fallback.
    #[must_use]
    pub fn new() -> Self {
        let fallback = if GitCliEngine::detect().available {
            Some(GitCliEngine::new())
        } else {
            None
        };
        Self {
            primary: Git2Engine::new(),
            fallback,
        }
    }

    fn execute<T>(
        &self,
        mut operation: impl FnMut(&dyn GitEngine) -> Result<T, EngineError>,
    ) -> Result<T, EngineError> {
        match operation(&self.primary) {
            Err(EngineError::Unsupported(message)) => match &self.fallback {
                Some(fallback) => match operation(fallback) {
                    Err(EngineError::Unsupported(_)) => Err(EngineError::Unsupported(message)),
                    other => other,
                },
                None => Err(EngineError::Unsupported(message)),
            },
            other => other,
        }
    }

    /// Reads `HEAD` state using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository cannot be read.
    pub fn head_info(&self, repository: &Path) -> Result<crate::HeadInfo, EngineError> {
        self.execute(|engine| engine.head_info(repository))
    }

    /// Reads repository identity using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository cannot be read.
    pub fn repository_info(&self, repository: &Path) -> Result<RepositoryInfo, EngineError> {
        self.execute(|engine| engine.repository_info(repository))
    }

    /// Reads repository state using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository cannot be read.
    pub fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError> {
        self.execute(|engine| engine.repository_state(repository))
    }

    /// Reads refs using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when refs cannot be read.
    pub fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        self.execute(|engine| engine.refs(repository))
    }

    /// Reads status using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when status cannot be read.
    pub fn status(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        self.execute(|engine| engine.status(repository))
    }

    /// Reads a commit log page using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when history cannot be read.
    pub fn log(&self, repository: &Path, query: &LogQuery) -> Result<LogPage, EngineError> {
        self.execute(|engine| engine.log(repository, query))
    }

    /// Reads a commit diff using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the commit or diff cannot be read.
    pub fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.execute(|engine| engine.commit_diff(repository, oid, limits))
    }

    /// Reads a working-tree diff using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the diff cannot be read.
    pub fn worktree_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError> {
        self.execute(|engine| engine.worktree_diff(repository, side, limits))
    }
}

/// Repository use cases consumed by the Tauri shell.
///
/// The service validates paths and query parameters before delegating to the
/// capability-aware Git router.
#[derive(Debug, Clone)]
pub struct RepositoryService {
    router: GitRouter,
}

impl Default for RepositoryService {
    fn default() -> Self {
        Self::new()
    }
}

impl RepositoryService {
    /// Creates a service backed by the built-in Git engines.
    #[must_use]
    pub fn new() -> Self {
        Self {
            router: GitRouter::new(),
        }
    }

    /// Validates and identifies a local repository at `path`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`] for missing paths and
    /// [`EngineError::BareRepository`] for bare repositories.
    pub fn open_repository(&self, path: &Path) -> Result<RepositoryInfo, EngineError> {
        let canonical = std::fs::canonicalize(path)
            .map_err(|error| EngineError::InvalidPath(format!("{}: {error}", path.display())))?;
        if !canonical.is_dir() {
            return Err(EngineError::InvalidPath(format!(
                "{} is not a directory",
                canonical.display()
            )));
        }
        let info = self.router.repository_info(&canonical)?;
        let root = std::fs::canonicalize(&info.root)?;
        Ok(RepositoryInfo { root, ..info })
    }

    /// Reads `HEAD` and in-progress operation state.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the repository cannot be read.
    pub fn repository_state(&self, repository: &Path) -> Result<RepositoryState, EngineError> {
        self.router.repository_state(repository)
    }

    /// Lists repository refs in stable order.
    ///
    /// # Errors
    ///
    /// Returns an engine error when refs cannot be read.
    pub fn refs(&self, repository: &Path) -> Result<Vec<RefInfo>, EngineError> {
        self.router.refs(repository)
    }

    /// Reads working-tree and index status.
    ///
    /// # Errors
    ///
    /// Returns an engine error when status cannot be read.
    pub fn status(&self, repository: &Path) -> Result<StatusReport, EngineError> {
        self.router.status(repository)
    }

    /// Reads one paginated commit log page.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidCursor`] for a malformed cursor token.
    pub fn log(
        &self,
        repository: &Path,
        cursor: Option<&str>,
        limit: Option<u32>,
    ) -> Result<LogPage, EngineError> {
        let cursor = match cursor {
            Some(token) if !token.is_empty() => LogCursor::decode(token)?,
            _ => LogCursor::start(),
        };
        let limit = limit.unwrap_or(DEFAULT_LOG_LIMIT).clamp(1, MAX_LOG_LIMIT);
        let query = LogQuery { cursor, limit };
        self.router.log(repository, &query)
    }

    /// Reads commit metadata and its diff against the first parent.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the commit cannot be resolved or read.
    pub fn commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.router.commit_diff(repository, oid, limits)
    }

    /// Reads staged or unstaged working-tree diffs.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Unsupported`] for the commit side or an engine
    /// error when the diff cannot be read.
    pub fn worktree_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        limits: &DiffLimits,
    ) -> Result<WorktreeDiff, EngineError> {
        self.router.worktree_diff(repository, side, limits)
    }
}
