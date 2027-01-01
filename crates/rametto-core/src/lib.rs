//! Core domain and Git engine abstractions for Rametto.
//!
//! This crate is independent of Tauri and the desktop shell. It owns the
//! `GitEngine` port, domain models, Git backends, validation/service layer and
//! contract tests that run against real repositories.

mod diff;
mod engine;
mod file_history;
mod git2_engine;
mod git_cli_engine;
mod head;
mod history;
mod log;
mod mutations;
mod patch;
mod path;
mod refs;
mod remote_url;
mod repository;
mod service;
mod signing;
mod status;
mod sync;
mod util;
mod worktree;

pub use diff::{
    CommitDiff, DEFAULT_MAX_DIFF_BYTES, DEFAULT_MAX_DIFF_LINES, DiffHunk, DiffLimits, DiffLine,
    DiffLineKind, DiffSide, FileChangeKind, FileDiff, ParsedPatch, RangeDiff, WorktreeDiff,
    parse_unified_patch,
};
pub use engine::{
    BackendKind, EngineAvailability, EngineCapabilities, EngineError, GitEngine,
    engine_availability,
};
pub use file_history::{
    BlameLine, DEFAULT_FILE_HISTORY_LIMIT, DEFAULT_MAX_BLAME_BYTES, DEFAULT_MAX_BLAME_LINES,
    FILE_HISTORY_FORMAT, FileBlame, FileHistoryEntry, FileHistoryPage, MAX_FILE_HISTORY_LIMIT,
    parse_blame_porcelain, parse_file_history_log,
};
pub use git_cli_engine::{GitCliEngine, MIN_GIT_CLI_VERSION};
pub use git2_engine::Git2Engine;
pub use head::{HeadInfo, HeadTarget};
pub use history::{
    CherryPickRequest, CompiledInteractiveRebase, ConflictFile, ConflictHunk, ConflictKind,
    ConflictResolution, ConflictStageContent, DEFAULT_MAX_CONFLICT_BYTES, DEFAULT_REFLOG_LIMIT,
    HistoryOperationResult, HistoryOutcome, InteractiveRebaseAction, InteractiveRebaseItem,
    InteractiveRebasePlan, InteractiveRebaseRequest, MAX_INTERACTIVE_REBASE_COMMITS,
    MAX_REFLOG_LIMIT, MergeRequest, MergeStrategy, RebaseRequest, ReflogEntry, ResetMode,
    ResetRequest, ResolveConflictRequest, RevertRequest, classify_conflict_kind,
    compile_interactive_rebase, decode_bounded_stage_bytes, ensure_path_within_worktree,
    parse_conflict_hunks, parse_reflog_contents, validate_revision_arg,
};
pub use log::{
    CommitFilterQuery, CommitSummary, DEFAULT_LOG_LIMIT, FilteredCommitsPage, GraphGeometry,
    LogPage, LogQuery, LogRow, LogScope, MAX_LOG_LIMIT,
};
pub use mutations::{
    AppendIgnoreRuleRequest, ApplyPatchRequest, CommitRequest, ExportPatchRequest, IgnoreTarget,
    MAX_APPLY_PATCH_BYTES, MAX_COMMIT_TEMPLATE_BYTES, PatchExportSource, PatchRequest, SearchPage,
    SearchResult, SearchResultKind, StashEntry, StashPushRequest,
};
pub use patch::build_patch;
pub use path::{RawPath, os_string_from_bytes, path_bytes};
pub use refs::{RefInfo, RefKind};
pub use remote_url::{ForgeProvider, ParsedRemoteUrl, parse_remote_url};
pub use repository::{
    LOG_CURSOR_VERSION, LogCursor, RepositoryInfo, RepositoryOperation, RepositoryState,
};
pub use service::{GitRouter, RepositoryService};
pub use signing::{
    CommitSignature, ConfigScope, LocalSigningKey, MAX_DISCOVERED_SSH_KEYS,
    MAX_SIGNATURE_OUTPUT_BYTES, RepositoryGitConfig, SignatureStatus, SigningFormat,
    UpdateRepositoryGitConfigRequest, detect_signing_format, parse_commit_signature,
    parse_gpg_secret_keys, parse_ssh_public_key_label, validate_git_config_value,
};
pub use status::{ChangeKind, StatusEntry, StatusReport, StatusSummary};
pub use sync::{
    BranchTracking, CloneRequest, DeleteRemoteRefRequest, FetchRequest, PullRequest, PullStrategy,
    PushRequest, PushTagsRequest, RemoteInfo, RemoteRefKind, SyncPhase, SyncProgress, SyncSummary,
    parse_git_progress_line, redact_url_credentials, validate_remote_name, validate_remote_url,
};
pub use util::{resolve_common_git_dir, sanitize_appimage_env, strip_appimage_paths};
pub use worktree::{
    AddWorktreeRequest, LockWorktreeRequest, RemoveWorktreeRequest, SubmoduleInfo,
    SubmoduleStatusKind, UpdateSubmodulesRequest, WorktreeBranchMode, WorktreeInfo,
    parse_dirty_submodule_paths, parse_submodule_status, parse_worktree_list_porcelain,
    validate_lock_reason, validate_worktree_path,
};
