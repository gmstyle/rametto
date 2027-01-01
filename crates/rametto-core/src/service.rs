use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::{
    CherryPickRequest, CloneRequest, CommitDiff, CommitRequest, CommitSummary, ConflictFile,
    DEFAULT_LOG_LIMIT, DEFAULT_REFLOG_LIMIT, DiffLimits, DiffSide, EngineError, FetchRequest,
    FileBlame, FileDiff, FileHistoryPage, Git2Engine, GitCliEngine, GitEngine,
    HistoryOperationResult, LogCursor, LogPage, LogQuery, MAX_LOG_LIMIT, MAX_REFLOG_LIMIT,
    MergeRequest, PatchRequest, PullRequest, PushRequest, RangeDiff, RawPath, RebaseRequest,
    RefInfo, RefKind, ReflogEntry, RemoteInfo, RepositoryInfo, RepositoryState, ResetRequest,
    ResolveConflictRequest, RevertRequest, SearchPage, SearchResult, SearchResultKind, StashEntry,
    StashPushRequest, StatusReport, SyncProgress, SyncSummary, WorktreeDiff, build_patch,
};

/// Raised per-file diff limits used when the user explicitly loads a full diff.
const FULL_DIFF_LIMITS: DiffLimits = DiffLimits {
    max_lines: 200_000,
    max_bytes: 32 * 1024 * 1024,
};

/// Capability-aware router that prefers libgit2 and falls back to the Git CLI.
///
/// Fallback happens only for explicit [`EngineError::Unsupported`] results
/// reported before side effects occur (reads and pre-write checks such as
/// commit hooks or external filters).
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

    /// Initializes a new Git repository at `path`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any initialization error returned by [`GitCliEngine::init_repository`].
    pub fn init_repository(
        &self,
        path: &Path,
        initial_branch: Option<&str>,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.init_repository(path, initial_branch)
    }

    /// Reads paginated history for a single file, following renames.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::file_history`].
    pub fn file_history(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
        limit: u32,
        offset: u32,
    ) -> Result<FileHistoryPage, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.file_history(repository, path, revision, limit, offset)
    }

    /// Reads the diff of a single file within a commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::file_commit_diff`].
    pub fn file_commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        path: &RawPath,
        limits: &DiffLimits,
    ) -> Result<FileDiff, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.file_commit_diff(repository, oid, path, limits)
    }

    /// Computes line-level blame annotations for a tracked file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::file_blame`].
    pub fn file_blame(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
    ) -> Result<FileBlame, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.file_blame(repository, path, revision)
    }

    /// Reads and verifies the cryptographic signature (if any) of a single commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::commit_signature`].
    pub fn commit_signature(
        &self,
        repository: &Path,
        oid: &str,
    ) -> Result<crate::CommitSignature, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.commit_signature(repository, oid)
    }

    /// Reads local and effective Git identity and signing configuration for a repository.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::repository_git_config`].
    pub fn repository_git_config(
        &self,
        repository: &Path,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.repository_git_config(repository)
    }

    /// Updates Git identity and signing configuration in local or global scope.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::update_repository_git_config`].
    pub fn update_repository_git_config(
        &self,
        repository: &Path,
        request: &crate::UpdateRepositoryGitConfigRequest,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.update_repository_git_config(repository, request)
    }

    /// Lists the main and linked worktrees for a repository.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::list_worktrees`].
    pub fn list_worktrees(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::WorktreeInfo>, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.list_worktrees(repository)
    }

    /// Creates a new linked worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::add_worktree`].
    pub fn add_worktree(
        &self,
        repository: &Path,
        request: &crate::AddWorktreeRequest,
    ) -> Result<crate::WorktreeInfo, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.add_worktree(repository, request)
    }

    /// Removes a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::remove_worktree`].
    pub fn remove_worktree(
        &self,
        repository: &Path,
        request: &crate::RemoveWorktreeRequest,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.remove_worktree(repository, request)
    }

    /// Locks a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::lock_worktree`].
    pub fn lock_worktree(
        &self,
        repository: &Path,
        request: &crate::LockWorktreeRequest,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.lock_worktree(repository, request)
    }

    /// Unlocks a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::unlock_worktree`].
    pub fn unlock_worktree(&self, repository: &Path, path: &RawPath) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.unlock_worktree(repository, path)
    }

    /// Prunes stale worktree metadata.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::prune_worktrees`].
    pub fn prune_worktrees(&self, repository: &Path) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.prune_worktrees(repository)
    }

    /// Lists submodules declared in `.gitmodules`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::list_submodules`].
    pub fn list_submodules(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.list_submodules(repository)
    }

    /// Initializes and/or updates submodules.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::update_submodules`].
    pub fn update_submodules(
        &self,
        repository: &Path,
        request: &crate::UpdateSubmodulesRequest,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.update_submodules(repository, request)
    }

    /// Clones a Git repository with live progress and cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any clone error returned by [`GitCliEngine::clone_repository`].
    pub fn clone_repository(
        &self,
        request: &CloneRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.clone_repository(request, cancel, on_progress)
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

    /// Searches commits in a single pass using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when history cannot be read.
    pub fn search_commits(
        &self,
        repository: &Path,
        needle_lower: &str,
        offset: usize,
        limit: usize,
        cancel: &AtomicBool,
    ) -> Result<(Vec<CommitSummary>, bool), EngineError> {
        self.execute(|engine| {
            engine.search_commits(repository, needle_lower, offset, limit, cancel)
        })
    }

    /// Filters commit history via Git CLI (`--author`, `-S`, pathspec, and text).
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Cancelled`], [`EngineError::InvalidPath`],
    /// [`EngineError::InvalidOperation`], [`EngineError::CliUnavailable`], or a Git error.
    pub fn filter_commits(
        &self,
        repository: &Path,
        query: &crate::CommitFilterQuery,
        cancel: &AtomicBool,
    ) -> Result<crate::FilteredCommitsPage, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.filter_commits(repository, query, cancel)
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

    /// Reads the aggregated diff between two revisions using the primary backend
    /// with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when either revision cannot be resolved or read.
    pub fn compare_revisions(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<RangeDiff, EngineError> {
        self.execute(|engine| engine.compare_revisions(repository, base_ref, head_ref, limits))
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

    /// Stages a whole file using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn stage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.stage_path(repository, path, old_path))
    }

    /// Unstages a whole file using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn unstage_path(
        &self,
        repository: &Path,
        path: &RawPath,
        old_path: Option<&RawPath>,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.unstage_path(repository, path, old_path))
    }

    /// Stages all non-conflicted unstaged and untracked paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn stage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.execute(|engine| engine.stage_all(repository))
    }

    /// Unstages all non-conflicted staged paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn unstage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.execute(|engine| engine.unstage_all(repository))
    }

    /// Stages the selected non-conflicted unstaged or untracked paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.execute(|engine| engine.stage_paths(repository, paths))
    }

    /// Unstages the selected non-conflicted staged paths back to `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.execute(|engine| engine.unstage_paths(repository, paths))
    }

    /// Discards unstaged changes or removes untracked files for the selected paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when any path cannot be discarded.
    pub fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.execute(|engine| engine.discard_paths(repository, paths))
    }

    /// Discards unstaged changes for a path.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the working tree cannot be restored.
    pub fn discard_path(
        &self,
        repository: &Path,
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.discard_path(repository, path, untracked))
    }

    /// Applies a generated patch to the index.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the patch cannot be applied.
    pub fn apply_index_patch(
        &self,
        repository: &Path,
        patch: &[u8],
        path: &RawPath,
        untracked: bool,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.apply_index_patch(repository, patch, path, untracked))
    }

    /// Creates or amends a commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the commit cannot be created.
    pub fn commit(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError> {
        self.execute(|engine| engine.commit(repository, request))
    }

    /// Creates a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be created.
    pub fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.create_branch(repository, name, target_oid))
    }

    /// Renames a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be renamed.
    pub fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.rename_branch(repository, old_name, new_name))
    }

    /// Deletes a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be deleted.
    pub fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.execute(|engine| engine.delete_branch(repository, name))
    }

    /// Checks out an existing local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when checkout cannot complete safely.
    pub fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.execute(|engine| engine.checkout_branch(repository, name))
    }

    /// Creates a lightweight or annotated tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be created.
    pub fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.create_tag(repository, name, target_oid, message))
    }

    /// Deletes a tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be deleted.
    pub fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.execute(|engine| engine.delete_tag(repository, name))
    }

    /// Lists stashed states.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash list cannot be read.
    pub fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError> {
        self.execute(|engine| engine.stash_list(repository))
    }

    /// Pushes working-tree changes to the stash stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be created.
    pub fn stash_push(
        &self,
        repository: &Path,
        request: &StashPushRequest,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.stash_push(repository, request))
    }

    /// Applies a stash entry without removing it.
    ///
    /// Prefers the Git CLI engine when available so cross-branch 3-way merges
    /// and untracked files match native `git stash apply` semantics.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be applied.
    pub fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        match &self.fallback {
            Some(fallback) => fallback.stash_apply(repository, index),
            None => self.primary.stash_apply(repository, index),
        }
    }

    /// Pops a stash entry from the stack.
    ///
    /// Prefers the Git CLI engine when available so cross-branch 3-way merges
    /// and untracked files match native `git stash pop` semantics.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be popped.
    pub fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        match &self.fallback {
            Some(fallback) => fallback.stash_pop(repository, index),
            None => self.primary.stash_pop(repository, index),
        }
    }

    /// Drops a stash entry from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be dropped.
    pub fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.execute(|engine| engine.stash_drop(repository, index))
    }

    /// Reads the commit metadata and per-file diff for a stash entry.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::ReferenceNotFound`] when the stash index does not
    /// exist or an engine error when the diff cannot be read.
    pub fn stash_diff(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.execute(|engine| engine.stash_diff(repository, index, limits))
    }

    /// Lists configured remotes using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when remotes cannot be read.
    pub fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        self.execute(|engine| engine.remotes(repository))
    }

    /// Adds a remote using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be added.
    pub fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError> {
        self.execute(|engine| engine.add_remote(repository, name, url))
    }

    /// Renames a remote using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be renamed.
    pub fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.rename_remote(repository, old_name, new_name))
    }

    /// Removes a remote using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be removed.
    pub fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.execute(|engine| engine.remove_remote(repository, name))
    }

    /// Updates a remote URL using the primary backend with CLI fallback.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the URL cannot be updated.
    pub fn set_remote_url(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.set_remote_url(repository, name, url, push))
    }

    /// Sets or clears branch upstream tracking.
    ///
    /// # Errors
    ///
    /// Returns an engine error when upstream cannot be updated.
    pub fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.set_upstream(repository, branch, upstream))
    }

    /// Fetches objects and refs via the network-capable backend.
    ///
    /// # Errors
    ///
    /// Returns an engine error when fetch fails or is cancelled.
    pub fn fetch(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.execute(|engine| engine.fetch(repository, request, cancel, on_progress))
    }

    /// Pulls changes into the current branch via the network-capable backend.
    ///
    /// # Errors
    ///
    /// Returns an engine error when pull fails or is cancelled.
    pub fn pull(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.execute(|engine| engine.pull(repository, request, cancel, on_progress))
    }

    /// Pushes changes to a remote via the network-capable backend.
    ///
    /// # Errors
    ///
    /// Returns an engine error when push fails or is cancelled.
    pub fn push(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.execute(|engine| engine.push(repository, request, cancel, on_progress))
    }

    /// Pushes one tag or all tags via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::push_tags`].
    pub fn push_tags(
        &self,
        repository: &Path,
        request: &crate::PushTagsRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.push_tags(repository, request, cancel, on_progress)
    }

    /// Deletes a branch or tag on a remote via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::delete_remote_ref`].
    pub fn delete_remote_ref(
        &self,
        repository: &Path,
        request: &crate::DeleteRemoteRefRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.delete_remote_ref(repository, request, cancel, on_progress)
    }

    /// Appends a validated, deduplicated ignore rule via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::append_gitignore_rule`].
    pub fn append_gitignore_rule(
        &self,
        repository: &Path,
        request: &crate::AppendIgnoreRuleRequest,
    ) -> Result<bool, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.append_gitignore_rule(repository, request)
    }

    /// Restores a single file from a revision via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::restore_file_from_revision`].
    pub fn restore_file_from_revision(
        &self,
        repository: &Path,
        revision: &str,
        path: &RawPath,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.restore_file_from_revision(repository, revision, path)
    }

    /// Exports a commit or working-tree diff to a `.patch` file via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::export_patch`].
    pub fn export_patch(
        &self,
        repository: &Path,
        request: &crate::ExportPatchRequest,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.export_patch(repository, request)
    }

    /// Validates and optionally applies a `.patch` file via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::apply_patch`].
    pub fn apply_patch(
        &self,
        repository: &Path,
        request: &crate::ApplyPatchRequest,
    ) -> Result<(), EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.apply_patch(repository, request)
    }

    /// Reads the configured `commit.template` file via the Git CLI engine.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::commit_template`].
    pub fn commit_template(&self, repository: &Path) -> Result<Option<String>, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.commit_template(repository)
    }

    /// Merges a ref or commit into the current branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the merge fails.
    pub fn merge(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.merge(repository, request))
    }

    /// Rebases the current branch onto another ref or commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the rebase fails.
    pub fn rebase(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.rebase(repository, request))
    }

    /// Loads the read-only snapshot used to populate the interactive rebase modal.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::interactive_rebase_plan`].
    pub fn interactive_rebase_plan(
        &self,
        repository: &Path,
        base_oid: &str,
    ) -> Result<crate::InteractiveRebasePlan, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.interactive_rebase_plan(repository, base_oid)
    }

    /// Executes a visual interactive rebase on top of `request.base_oid`.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::CliUnavailable`] when Git CLI is unavailable, or
    /// any error returned by [`GitCliEngine::interactive_rebase`].
    pub fn interactive_rebase(
        &self,
        repository: &Path,
        request: &crate::InteractiveRebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        let cli = self
            .fallback
            .as_ref()
            .ok_or_else(|| EngineError::CliUnavailable("git CLI is not available".to_owned()))?;
        cli.interactive_rebase(repository, request)
    }

    /// Cherry-picks a commit onto `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when cherry-pick fails.
    pub fn cherry_pick(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.cherry_pick(repository, request))
    }

    /// Reverts a commit on top of `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when revert fails.
    pub fn revert(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.revert(repository, request))
    }

    /// Continues the currently active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when continuation fails.
    pub fn continue_operation(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.continue_operation(repository))
    }

    /// Aborts the currently active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when abort fails.
    pub fn abort_operation(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.abort_operation(repository))
    }

    /// Skips the current commit in an active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when skip fails.
    pub fn skip_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.skip_operation(repository))
    }

    /// Resets `HEAD` to a target commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when reset fails.
    pub fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.execute(|engine| engine.reset(repository, request))
    }

    /// Reads the `HEAD` reflog.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the reflog cannot be read.
    pub fn reflog(&self, repository: &Path, limit: u32) -> Result<Vec<ReflogEntry>, EngineError> {
        self.execute(|engine| engine.reflog(repository, limit))
    }

    /// Inspects a conflicted path.
    ///
    /// # Errors
    ///
    /// Returns an engine error when conflict inspection fails.
    pub fn conflict_file(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        self.execute(|engine| engine.conflict_file(repository, path))
    }

    /// Resolves a conflicted path.
    ///
    /// # Errors
    ///
    /// Returns an engine error when conflict resolution fails.
    pub fn resolve_conflict(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError> {
        self.execute(|engine| engine.resolve_conflict(repository, request))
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

    /// Initializes a new Git repository at `path` and opens it.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::InvalidOperation`],
    /// [`EngineError::CliUnavailable`] or a Git/I/O error on failure.
    pub fn init_repository(
        &self,
        path: &Path,
        initial_branch: Option<&str>,
    ) -> Result<RepositoryInfo, EngineError> {
        self.router.init_repository(path, initial_branch)?;
        self.open_repository(path)
    }

    /// Reads paginated history for a single file, following renames.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::InvalidOperation`],
    /// [`EngineError::CliUnavailable`] or a Git error.
    pub fn file_history(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
        limit: u32,
        offset: u32,
    ) -> Result<FileHistoryPage, EngineError> {
        self.router
            .file_history(repository, path, revision, limit, offset)
    }

    /// Reads the diff of a single file within a commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidObjectId`], [`EngineError::ObjectNotFound`],
    /// [`EngineError::CliUnavailable`] or a Git error.
    pub fn file_commit_diff(
        &self,
        repository: &Path,
        oid: &str,
        path: &RawPath,
        limits: &DiffLimits,
    ) -> Result<FileDiff, EngineError> {
        self.router.file_commit_diff(repository, oid, path, limits)
    }

    /// Computes line-level blame annotations for a tracked file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidPath`], [`EngineError::ObjectNotFound`],
    /// [`EngineError::CliUnavailable`] or a Git error.
    pub fn file_blame(
        &self,
        repository: &Path,
        path: &RawPath,
        revision: Option<&str>,
    ) -> Result<FileBlame, EngineError> {
        self.router.file_blame(repository, path, revision)
    }

    /// Reads and verifies the cryptographic signature (if any) of a single commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when signature verification fails.
    pub fn commit_signature(
        &self,
        repository: &Path,
        oid: &str,
    ) -> Result<crate::CommitSignature, EngineError> {
        self.router.commit_signature(repository, oid)
    }

    /// Reads local and effective Git identity and signing configuration for a repository.
    ///
    /// # Errors
    ///
    /// Returns an engine error when Git configuration cannot be read.
    pub fn repository_git_config(
        &self,
        repository: &Path,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        self.router.repository_git_config(repository)
    }

    /// Updates Git identity and signing configuration in local or global scope.
    ///
    /// # Errors
    ///
    /// Returns an engine error when Git configuration cannot be updated.
    pub fn update_repository_git_config(
        &self,
        repository: &Path,
        request: &crate::UpdateRepositoryGitConfigRequest,
    ) -> Result<crate::RepositoryGitConfig, EngineError> {
        self.router
            .update_repository_git_config(repository, request)
    }

    /// Lists the main and linked worktrees for a repository.
    ///
    /// # Errors
    ///
    /// Returns an engine error when worktrees cannot be listed.
    pub fn list_worktrees(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::WorktreeInfo>, EngineError> {
        self.router.list_worktrees(repository)
    }

    /// Creates a new linked worktree.
    ///
    /// # Errors
    ///
    /// Returns an engine error when adding the worktree fails.
    pub fn add_worktree(
        &self,
        repository: &Path,
        request: &crate::AddWorktreeRequest,
    ) -> Result<crate::WorktreeInfo, EngineError> {
        self.router.add_worktree(repository, request)
    }

    /// Removes a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns an engine error when removing the worktree fails.
    pub fn remove_worktree(
        &self,
        repository: &Path,
        request: &crate::RemoveWorktreeRequest,
    ) -> Result<(), EngineError> {
        self.router.remove_worktree(repository, request)
    }

    /// Locks a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns an engine error when locking the worktree fails.
    pub fn lock_worktree(
        &self,
        repository: &Path,
        request: &crate::LockWorktreeRequest,
    ) -> Result<(), EngineError> {
        self.router.lock_worktree(repository, request)
    }

    /// Unlocks a linked worktree.
    ///
    /// # Errors
    ///
    /// Returns an engine error when unlocking the worktree fails.
    pub fn unlock_worktree(&self, repository: &Path, path: &RawPath) -> Result<(), EngineError> {
        self.router.unlock_worktree(repository, path)
    }

    /// Prunes stale worktree metadata.
    ///
    /// # Errors
    ///
    /// Returns an engine error when pruning fails.
    pub fn prune_worktrees(&self, repository: &Path) -> Result<(), EngineError> {
        self.router.prune_worktrees(repository)
    }

    /// Lists submodules declared in `.gitmodules`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when submodules cannot be listed.
    pub fn list_submodules(
        &self,
        repository: &Path,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        self.router.list_submodules(repository)
    }

    /// Initializes and/or updates submodules.
    ///
    /// # Errors
    ///
    /// Returns an engine error when updating submodules fails.
    pub fn update_submodules(
        &self,
        repository: &Path,
        request: &crate::UpdateSubmodulesRequest,
    ) -> Result<Vec<crate::SubmoduleInfo>, EngineError> {
        self.router.update_submodules(repository, request)
    }

    /// Clones a Git repository and opens the resulting working tree.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidRemoteUrl`], [`EngineError::InvalidPath`],
    /// [`EngineError::Cancelled`], [`EngineError::CliUnavailable`] or a sync error.
    pub fn clone_repository(
        &self,
        request: &CloneRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<RepositoryInfo, EngineError> {
        self.router.clone_repository(request, cancel, on_progress)?;
        self.open_repository(&request.destination)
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
        scope: crate::LogScope,
    ) -> Result<LogPage, EngineError> {
        let cursor = match cursor {
            Some(token) if !token.is_empty() => LogCursor::decode(token)?,
            _ => LogCursor::start(),
        };
        let limit = limit.unwrap_or(DEFAULT_LOG_LIMIT).clamp(1, MAX_LOG_LIMIT);
        let query = LogQuery {
            cursor,
            limit,
            scope,
        };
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

    /// Reads the aggregated diff between two revisions (`base_ref` -> `head_ref`).
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`],
    /// [`EngineError::ReferenceNotFound`] or an engine error when either
    /// revision cannot be resolved or read.
    pub fn compare_revisions(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        limits: &DiffLimits,
    ) -> Result<RangeDiff, EngineError> {
        self.router
            .compare_revisions(repository, base_ref, head_ref, limits)
    }

    /// Loads one file's diff from a revision comparison with raised bounded limits.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidReferenceName`],
    /// [`EngineError::ReferenceNotFound`], [`EngineError::ObjectNotFound`] or an
    /// engine error on read failure.
    pub fn full_compare_file_diff(
        &self,
        repository: &Path,
        base_ref: &str,
        head_ref: &str,
        path: &RawPath,
    ) -> Result<FileDiff, EngineError> {
        let diff =
            self.router
                .compare_revisions(repository, base_ref, head_ref, &FULL_DIFF_LIMITS)?;
        diff.files
            .into_iter()
            .find(|file| file.path == *path)
            .ok_or_else(|| {
                EngineError::ObjectNotFound(format!(
                    "{base_ref}..{head_ref}:{}",
                    path.display_lossy()
                ))
            })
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

    /// Loads one file's diff with raised bounded limits for explicit expansion.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] if `oid` is missing for commit
    /// diffs, [`EngineError::ObjectNotFound`] / [`EngineError::StaleDiff`] when
    /// the file is absent, or an engine error on read failure.
    pub fn full_file_diff(
        &self,
        repository: &Path,
        side: DiffSide,
        oid: Option<&str>,
        path: &RawPath,
    ) -> Result<FileDiff, EngineError> {
        match side {
            DiffSide::Commit => {
                let commit_oid = oid.ok_or_else(|| {
                    EngineError::InvalidOperation("commit oid is required for commit diffs".into())
                })?;
                let diff = self
                    .router
                    .commit_diff(repository, commit_oid, &FULL_DIFF_LIMITS)?;
                if let Some(found) = diff.files.into_iter().find(|file| file.path == *path) {
                    return Ok(found);
                }
                if let Ok(stashes) = self.router.stash_list(repository)
                    && let Some(entry) = stashes.into_iter().find(|item| item.oid == commit_oid)
                {
                    let stash_diff =
                        self.router
                            .stash_diff(repository, entry.index, &FULL_DIFF_LIMITS)?;
                    if let Some(found) =
                        stash_diff.files.into_iter().find(|file| file.path == *path)
                    {
                        return Ok(found);
                    }
                }
                Err(EngineError::ObjectNotFound(format!(
                    "{commit_oid}:{}",
                    path.display_lossy()
                )))
            }
            DiffSide::Staged | DiffSide::Unstaged => {
                let diff = self
                    .router
                    .worktree_diff(repository, side, &FULL_DIFF_LIMITS)?;
                diff.files
                    .into_iter()
                    .find(|file| file.path == *path)
                    .ok_or_else(|| {
                        EngineError::StaleDiff(format!(
                            "{} is not part of the current {} diff",
                            path.display_lossy(),
                            side.as_str()
                        ))
                    })
            }
        }
    }

    /// Stages or unstages a file, hunk or selected lines after validating the
    /// diff state token.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::StaleDiff`] when the diff changed,
    /// [`EngineError::PatchNotSupported`] for binary, truncated, lossy or
    /// renamed files on partial selections, or an engine error on apply failure.
    pub fn stage_patch(
        &self,
        repository: &Path,
        request: &PatchRequest,
    ) -> Result<(), EngineError> {
        if request.side == DiffSide::Commit {
            return Err(EngineError::Unsupported(
                "patches cannot be generated for the commit side".to_owned(),
            ));
        }
        let diff = self.worktree_diff(repository, request.side, &DiffLimits::default())?;
        let file = diff
            .files
            .iter()
            .find(|file| file.path == request.path)
            .ok_or_else(|| {
                EngineError::StaleDiff(format!(
                    "{} is not part of the current {} diff",
                    request.path.display_lossy(),
                    request.side.as_str()
                ))
            })?;
        if file.state_token != request.state_token {
            return Err(EngineError::StaleDiff(format!(
                "{} changed since the diff was loaded",
                request.path.display_lossy()
            )));
        }
        if request.hunk_id.is_none() && request.line_ids.is_empty() {
            return match request.side {
                DiffSide::Unstaged => {
                    self.router
                        .stage_path(repository, &request.path, file.old_path.as_ref())
                }
                DiffSide::Staged => {
                    self.router
                        .unstage_path(repository, &request.path, file.old_path.as_ref())
                }
                DiffSide::Commit => unreachable!("commit side rejected above"),
            };
        }
        let patch = build_patch(file, request.hunk_id.as_deref(), &request.line_ids)?;
        let untracked = if request.side == DiffSide::Unstaged {
            let status = self.status(repository)?;
            status
                .entries
                .iter()
                .any(|entry| entry.untracked && entry.path == request.path)
        } else {
            false
        };
        self.router
            .apply_index_patch(repository, &patch, &request.path, untracked)
    }

    /// Discards unstaged changes for a path or removes an untracked file.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] when the path has no
    /// unstaged or untracked changes, or an engine error on failure.
    pub fn discard_changes(&self, repository: &Path, path: &RawPath) -> Result<(), EngineError> {
        let status = self.status(repository)?;
        let entry = status
            .entries
            .iter()
            .find(|entry| entry.path == *path)
            .ok_or_else(|| {
                EngineError::InvalidOperation(format!(
                    "{} has no working-tree changes",
                    path.display_lossy()
                ))
            })?;
        if entry.conflicted || (!entry.untracked && entry.unstaged.is_none()) {
            return Err(EngineError::InvalidOperation(format!(
                "{} has no unstaged changes to discard",
                path.display_lossy()
            )));
        }
        self.router.discard_path(repository, path, entry.untracked)
    }

    /// Creates or amends a commit.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::InvalidOperation`] for an empty message or an
    /// engine error when the commit cannot be created.
    pub fn commit(
        &self,
        repository: &Path,
        request: &CommitRequest,
    ) -> Result<CommitSummary, EngineError> {
        if request.message.trim().is_empty() {
            return Err(EngineError::InvalidOperation(
                "commit message must not be empty".to_owned(),
            ));
        }
        self.router.commit(repository, request)
    }

    /// Creates a local branch at `target_oid` or `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be created.
    pub fn create_branch(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
    ) -> Result<(), EngineError> {
        self.router.create_branch(repository, name, target_oid)
    }

    /// Renames a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be renamed.
    pub fn rename_branch(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.router.rename_branch(repository, old_name, new_name)
    }

    /// Deletes a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the branch cannot be deleted.
    pub fn delete_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.router.delete_branch(repository, name)
    }

    /// Checks out an existing local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when checkout cannot complete safely.
    pub fn checkout_branch(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.router.checkout_branch(repository, name)
    }

    /// Creates a lightweight or annotated tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be created.
    pub fn create_tag(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        message: Option<&str>,
    ) -> Result<(), EngineError> {
        self.router
            .create_tag(repository, name, target_oid, message)
    }

    /// Deletes a tag.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the tag cannot be deleted.
    pub fn delete_tag(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.router.delete_tag(repository, name)
    }

    /// Lists stashed states from newest to oldest.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash list cannot be read.
    pub fn stash_list(&self, repository: &Path) -> Result<Vec<StashEntry>, EngineError> {
        self.router.stash_list(repository)
    }

    /// Pushes working-tree changes to the stash stack.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::StashEmpty`] when there is nothing to stash.
    pub fn stash_push(
        &self,
        repository: &Path,
        request: &StashPushRequest,
    ) -> Result<(), EngineError> {
        self.router.stash_push(repository, request)
    }

    /// Applies a stash entry without removing it from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be applied.
    pub fn stash_apply(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.router.stash_apply(repository, index)
    }

    /// Applies and removes a stash entry.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be popped.
    pub fn stash_pop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.router.stash_pop(repository, index)
    }

    /// Removes a stash entry from the stack.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the stash cannot be dropped.
    pub fn stash_drop(&self, repository: &Path, index: u32) -> Result<(), EngineError> {
        self.router.stash_drop(repository, index)
    }

    /// Reads the commit metadata and per-file diff for a stash entry.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::ReferenceNotFound`] when the stash index does not
    /// exist or an engine error when the diff cannot be read.
    pub fn stash_diff(
        &self,
        repository: &Path,
        index: u32,
        limits: &DiffLimits,
    ) -> Result<CommitDiff, EngineError> {
        self.router.stash_diff(repository, index, limits)
    }

    /// Stages all non-conflicted unstaged and untracked working-tree paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn stage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.router.stage_all(repository)
    }

    /// Unstages all non-conflicted staged paths back to `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn unstage_all(&self, repository: &Path) -> Result<(), EngineError> {
        self.router.unstage_all(repository)
    }

    /// Stages the selected non-conflicted unstaged or untracked paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn stage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.router.stage_paths(repository, paths)
    }

    /// Unstages the selected non-conflicted staged paths back to `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the index cannot be updated.
    pub fn unstage_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.router.unstage_paths(repository, paths)
    }

    /// Discards unstaged changes or removes untracked files for the selected paths.
    ///
    /// # Errors
    ///
    /// Returns an engine error when any path cannot be discarded.
    pub fn discard_paths(&self, repository: &Path, paths: &[RawPath]) -> Result<(), EngineError> {
        self.router.discard_paths(repository, paths)
    }

    /// Lists configured Git remotes sorted by name.
    ///
    /// # Errors
    ///
    /// Returns an engine error when remotes cannot be read.
    pub fn remotes(&self, repository: &Path) -> Result<Vec<RemoteInfo>, EngineError> {
        self.router.remotes(repository)
    }

    /// Adds a new remote.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be added.
    pub fn add_remote(&self, repository: &Path, name: &str, url: &str) -> Result<(), EngineError> {
        self.router.add_remote(repository, name, url)
    }

    /// Renames an existing remote.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be renamed.
    pub fn rename_remote(
        &self,
        repository: &Path,
        old_name: &str,
        new_name: &str,
    ) -> Result<(), EngineError> {
        self.router.rename_remote(repository, old_name, new_name)
    }

    /// Removes an existing remote.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the remote cannot be removed.
    pub fn remove_remote(&self, repository: &Path, name: &str) -> Result<(), EngineError> {
        self.router.remove_remote(repository, name)
    }

    /// Updates a remote fetch or push URL.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the URL cannot be updated.
    pub fn set_remote_url(
        &self,
        repository: &Path,
        name: &str,
        url: &str,
        push: bool,
    ) -> Result<(), EngineError> {
        self.router.set_remote_url(repository, name, url, push)
    }

    /// Sets or clears upstream tracking for a local branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when upstream cannot be updated.
    pub fn set_upstream(
        &self,
        repository: &Path,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        self.router.set_upstream(repository, branch, upstream)
    }

    /// Fetches objects and references from one or all remotes.
    ///
    /// # Errors
    ///
    /// Returns an engine error when fetch fails or is cancelled.
    pub fn fetch(
        &self,
        repository: &Path,
        request: &FetchRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.router.fetch(repository, request, cancel, on_progress)
    }

    /// Pulls changes into the current branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when pull fails or is cancelled.
    pub fn pull(
        &self,
        repository: &Path,
        request: &PullRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.router.pull(repository, request, cancel, on_progress)
    }

    /// Creates a local branch with optional upstream tracking and immediate checkout.
    ///
    /// Rolls back the newly created branch if setting upstream or checking out fails.
    ///
    /// # Errors
    ///
    /// Returns an engine error when branch creation, upstream setup, or checkout fails.
    pub fn create_branch_with_options(
        &self,
        repository: &Path,
        name: &str,
        target_oid: Option<&str>,
        checkout: bool,
        track_upstream: Option<&str>,
    ) -> Result<(), EngineError> {
        self.create_branch(repository, name, target_oid)?;
        if let Some(upstream) = track_upstream
            .map(str::trim)
            .filter(|value| !value.is_empty())
            && let Err(error) = self.set_upstream(repository, name, Some(upstream))
        {
            let _ = self.delete_branch(repository, name);
            return Err(error);
        }
        if checkout && let Err(error) = self.checkout_branch(repository, name) {
            let _ = self.delete_branch(repository, name);
            return Err(error);
        }
        Ok(())
    }

    /// Pushes changes to a remote.
    ///
    /// # Errors
    ///
    /// Returns an engine error when push fails or is cancelled.
    pub fn push(
        &self,
        repository: &Path,
        request: &PushRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.router.push(repository, request, cancel, on_progress)
    }

    /// Pushes a single tag or all local tags to one or all remotes.
    ///
    /// # Errors
    ///
    /// Returns an engine error when pushing tags fails or is cancelled.
    pub fn push_tags(
        &self,
        repository: &Path,
        request: &crate::PushTagsRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.router
            .push_tags(repository, request, cancel, on_progress)
    }

    /// Deletes a branch or tag on a remote.
    ///
    /// # Errors
    ///
    /// Returns an engine error when remote ref deletion fails or is cancelled.
    pub fn delete_remote_ref(
        &self,
        repository: &Path,
        request: &crate::DeleteRemoteRefRequest,
        cancel: &AtomicBool,
        on_progress: &mut dyn FnMut(SyncProgress),
    ) -> Result<SyncSummary, EngineError> {
        self.router
            .delete_remote_ref(repository, request, cancel, on_progress)
    }

    /// Appends a validated, deduplicated ignore rule to `.gitignore` or `.git/info/exclude`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the pattern is invalid or writing fails.
    pub fn append_gitignore_rule(
        &self,
        repository: &Path,
        request: &crate::AppendIgnoreRuleRequest,
    ) -> Result<bool, EngineError> {
        self.router.append_gitignore_rule(repository, request)
    }

    /// Restores a single file in the working tree from the given revision.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the revision or path is invalid or restore fails.
    pub fn restore_file_from_revision(
        &self,
        repository: &Path,
        revision: &str,
        path: &RawPath,
    ) -> Result<(), EngineError> {
        self.router
            .restore_file_from_revision(repository, revision, path)
    }

    /// Exports a commit or working-tree diff to a `.patch` file.
    ///
    /// # Errors
    ///
    /// Returns an engine error when there is nothing to export or writing fails.
    pub fn export_patch(
        &self,
        repository: &Path,
        request: &crate::ExportPatchRequest,
    ) -> Result<(), EngineError> {
        self.router.export_patch(repository, request)
    }

    /// Validates and optionally applies a `.patch` file.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the patch file is invalid or does not apply cleanly.
    pub fn apply_patch(
        &self,
        repository: &Path,
        request: &crate::ApplyPatchRequest,
    ) -> Result<(), EngineError> {
        self.router.apply_patch(repository, request)
    }

    /// Reads the configured `commit.template` file (bounded to 64 KiB).
    ///
    /// # Errors
    ///
    /// Returns an engine error when repository access fails.
    pub fn commit_template(&self, repository: &Path) -> Result<Option<String>, EngineError> {
        self.router.commit_template(repository)
    }

    /// Merges a ref or commit into the current branch.
    ///
    /// # Errors
    ///
    /// Returns an engine error when merge fails.
    pub fn merge(
        &self,
        repository: &Path,
        request: &MergeRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.merge(repository, request)
    }

    /// Rebases the current branch onto another ref or commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when rebase fails.
    pub fn rebase(
        &self,
        repository: &Path,
        request: &RebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.rebase(repository, request)
    }

    /// Loads the read-only snapshot used to populate the interactive rebase modal.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the plan cannot be loaded.
    pub fn interactive_rebase_plan(
        &self,
        repository: &Path,
        base_oid: &str,
    ) -> Result<crate::InteractiveRebasePlan, EngineError> {
        self.router.interactive_rebase_plan(repository, base_oid)
    }

    /// Executes a visual interactive rebase on top of `request.base_oid`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the interactive rebase fails.
    pub fn interactive_rebase(
        &self,
        repository: &Path,
        request: &crate::InteractiveRebaseRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.interactive_rebase(repository, request)
    }

    /// Cherry-picks a commit onto `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when cherry-pick fails.
    pub fn cherry_pick(
        &self,
        repository: &Path,
        request: &CherryPickRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.cherry_pick(repository, request)
    }

    /// Reverts a commit on top of `HEAD`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when revert fails.
    pub fn revert(
        &self,
        repository: &Path,
        request: &RevertRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.revert(repository, request)
    }

    /// Continues the currently active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when continuation fails.
    pub fn continue_operation(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.continue_operation(repository)
    }

    /// Aborts the currently active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when abort fails.
    pub fn abort_operation(
        &self,
        repository: &Path,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.abort_operation(repository)
    }

    /// Skips the current commit in an active history operation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when skip fails.
    pub fn skip_operation(&self, repository: &Path) -> Result<HistoryOperationResult, EngineError> {
        self.router.skip_operation(repository)
    }

    /// Resets `HEAD` to a target commit.
    ///
    /// # Errors
    ///
    /// Returns an engine error when reset fails.
    pub fn reset(
        &self,
        repository: &Path,
        request: &ResetRequest,
    ) -> Result<HistoryOperationResult, EngineError> {
        self.router.reset(repository, request)
    }

    /// Reads the `HEAD` reflog, clamped to `1..=MAX_REFLOG_LIMIT`.
    ///
    /// # Errors
    ///
    /// Returns an engine error when the reflog cannot be read.
    pub fn reflog(
        &self,
        repository: &Path,
        limit: Option<u32>,
    ) -> Result<Vec<ReflogEntry>, EngineError> {
        let bounded = limit
            .unwrap_or(DEFAULT_REFLOG_LIMIT)
            .clamp(1, MAX_REFLOG_LIMIT);
        self.router.reflog(repository, bounded)
    }

    /// Inspects a conflicted path.
    ///
    /// # Errors
    ///
    /// Returns an engine error when conflict inspection fails.
    pub fn conflict_file(
        &self,
        repository: &Path,
        path: &RawPath,
    ) -> Result<ConflictFile, EngineError> {
        self.router.conflict_file(repository, path)
    }

    /// Resolves a conflicted path.
    ///
    /// # Errors
    ///
    /// Returns an engine error when conflict resolution fails.
    pub fn resolve_conflict(
        &self,
        repository: &Path,
        request: &ResolveConflictRequest,
    ) -> Result<(), EngineError> {
        self.router.resolve_conflict(repository, request)
    }

    /// Searches references and full history, returning one paginated result set.
    ///
    /// # Errors
    ///
    /// Returns an engine error when refs or history cannot be read.
    pub fn search(
        &self,
        repository: &Path,
        query: &str,
        offset: u32,
        limit: u32,
    ) -> Result<SearchPage, EngineError> {
        let cancel = AtomicBool::new(false);
        self.search_cancellable(repository, query, offset, limit, &cancel)
    }

    /// Searches references and full history with cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when refs or history cannot be read.
    pub fn search_cancellable(
        &self,
        repository: &Path,
        query: &str,
        offset: u32,
        limit: u32,
        cancel: &AtomicBool,
    ) -> Result<SearchPage, EngineError> {
        let needle = query.trim().to_lowercase();
        if needle.is_empty() || cancel.load(Ordering::Relaxed) {
            return Ok(SearchPage {
                results: Vec::new(),
                next_offset: None,
            });
        }
        let limit = limit.clamp(1, 100) as usize;
        let offset = offset as usize;
        let mut ref_matches = 0usize;
        let mut results = Vec::with_capacity(limit);
        let mut has_more = false;

        for reference in self.router.refs(repository)? {
            let haystack_name = reference.name.to_lowercase();
            let haystack_full = reference.full_name.to_lowercase();
            if !haystack_name.contains(&needle) && !haystack_full.contains(&needle) {
                continue;
            }
            let kind = match reference.kind {
                RefKind::LocalBranch => SearchResultKind::LocalBranch,
                RefKind::RemoteBranch => SearchResultKind::RemoteBranch,
                RefKind::Tag => SearchResultKind::Tag,
                RefKind::Other => continue,
            };
            let Some(oid) = reference.commit_oid else {
                continue;
            };
            if ref_matches < offset {
                ref_matches += 1;
                continue;
            }
            if results.len() == limit {
                has_more = true;
                break;
            }
            results.push(SearchResult {
                kind,
                oid,
                title: reference.name.clone(),
                subtitle: reference.full_name,
            });
            ref_matches += 1;
        }

        if !has_more && !cancel.load(Ordering::Relaxed) {
            let commit_offset = offset.saturating_sub(ref_matches);
            let commit_limit = limit.saturating_sub(results.len());
            let (commits, more_commits) = self.router.search_commits(
                repository,
                &needle,
                commit_offset,
                commit_limit,
                cancel,
            )?;
            if cancel.load(Ordering::Relaxed) {
                return Ok(SearchPage {
                    results: Vec::new(),
                    next_offset: None,
                });
            }
            for commit in commits {
                results.push(SearchResult {
                    kind: SearchResultKind::Commit,
                    oid: commit.oid,
                    title: if commit.summary.is_empty() {
                        commit.short_oid.clone()
                    } else {
                        commit.summary
                    },
                    subtitle: format!("{} · {}", commit.short_oid, commit.author_name),
                });
            }
            has_more = more_commits;
        }

        Ok(SearchPage {
            results,
            next_offset: has_more
                .then(|| offset.saturating_add(limit).min(u32::MAX as usize) as u32),
        })
    }

    /// Filters commit history without cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns an engine error when validation or history scanning fails.
    pub fn filter_commits(
        &self,
        repository: &Path,
        query: &crate::CommitFilterQuery,
    ) -> Result<crate::FilteredCommitsPage, EngineError> {
        let cancel = AtomicBool::new(false);
        self.filter_commits_cancellable(repository, query, &cancel)
    }

    /// Filters commit history with cooperative cancellation.
    ///
    /// # Errors
    ///
    /// Returns [`EngineError::Cancelled`] or an engine error when scanning fails.
    pub fn filter_commits_cancellable(
        &self,
        repository: &Path,
        query: &crate::CommitFilterQuery,
        cancel: &AtomicBool,
    ) -> Result<crate::FilteredCommitsPage, EngineError> {
        if query.is_empty() {
            return Ok(crate::FilteredCommitsPage {
                commits: Vec::new(),
                next_offset: None,
            });
        }
        self.router.filter_commits(repository, query, cancel)
    }
}
