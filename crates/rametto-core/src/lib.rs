//! Core domain and Git engine abstractions for Rametto.
//!
//! This crate is independent of Tauri and the desktop shell. It owns the
//! `GitEngine` port, domain models, Git backends, validation/service layer and
//! contract tests that run against real repositories.

mod diff;
mod engine;
mod git2_engine;
mod git_cli_engine;
mod head;
mod log;
mod path;
mod refs;
mod repository;
mod service;
mod status;
mod util;

pub use diff::{
    CommitDiff, DEFAULT_MAX_DIFF_BYTES, DEFAULT_MAX_DIFF_LINES, DiffHunk, DiffLimits, DiffLine,
    DiffLineKind, DiffSide, FileChangeKind, FileDiff, ParsedPatch, WorktreeDiff,
    parse_unified_patch,
};
pub use engine::{
    BackendKind, EngineAvailability, EngineCapabilities, EngineError, GitEngine,
    engine_availability,
};
pub use git_cli_engine::GitCliEngine;
pub use git2_engine::Git2Engine;
pub use head::{HeadInfo, HeadTarget};
pub use log::{
    CommitSummary, DEFAULT_LOG_LIMIT, GraphGeometry, LogPage, LogQuery, LogRow, MAX_LOG_LIMIT,
};
pub use path::{RawPath, os_string_from_bytes, path_bytes};
pub use refs::{RefInfo, RefKind};
pub use repository::{
    LOG_CURSOR_VERSION, LogCursor, RepositoryInfo, RepositoryOperation, RepositoryState,
};
pub use service::{GitRouter, RepositoryService};
pub use status::{ChangeKind, StatusEntry, StatusReport, StatusSummary};
