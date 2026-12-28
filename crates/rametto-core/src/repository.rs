use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::HeadInfo;

/// Basic identity and location of an opened repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryInfo {
    /// Canonical working-tree root.
    pub root: PathBuf,
    /// Git directory (may be a linked worktree `.git` directory).
    pub git_dir: PathBuf,
    /// Display name derived from the working-tree root directory name.
    pub name: String,
}

/// An in-progress history operation detected in the repository metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RepositoryOperation {
    /// A merge is in progress (`MERGE_HEAD`).
    Merge,
    /// A rebase is in progress (`rebase-merge` or `rebase-apply`).
    Rebase,
    /// A cherry-pick is in progress (`CHERRY_PICK_HEAD`).
    CherryPick,
    /// A revert is in progress (`REVERT_HEAD`).
    Revert,
    /// A bisect is in progress (`BISECT_LOG`).
    Bisect,
}

impl RepositoryOperation {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Rebase => "rebase",
            Self::CherryPick => "cherryPick",
            Self::Revert => "revert",
            Self::Bisect => "bisect",
        }
    }
}

/// Snapshot of the repository `HEAD`, upstream tracking and any in-progress operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryState {
    /// Current `HEAD` information.
    pub head: HeadInfo,
    /// In-progress operation marker, when present.
    pub operation: Option<RepositoryOperation>,
    /// Upstream tracking state for the current branch, when configured.
    pub tracking: Option<crate::BranchTracking>,
}

/// Cursor for paginated commit walks.
///
/// The cursor carries the number of already emitted commits and the open lane
/// frontier so consecutive pages keep deterministic lane numbering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LogCursor {
    /// Cursor format version.
    pub version: u32,
    /// Number of commits already emitted before the next page.
    pub offset: u32,
    /// Expected commit id per lane; `None` marks a free lane.
    pub lanes: Vec<Option<String>>,
}

/// Version of the serialized log cursor format.
pub const LOG_CURSOR_VERSION: u32 = 1;

impl LogCursor {
    /// Creates the initial cursor at the start of history.
    #[must_use]
    pub fn start() -> Self {
        Self {
            version: LOG_CURSOR_VERSION,
            offset: 0,
            lanes: Vec::new(),
        }
    }

    /// Encodes the cursor as an opaque URL-safe base64 token without padding.
    #[must_use]
    pub fn encode(&self) -> String {
        use base64::Engine as _;
        let json = serde_json::to_vec(self).unwrap_or_default();
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json)
    }

    /// Decodes a token produced by [`Self::encode`].
    ///
    /// # Errors
    ///
    /// Returns [`crate::EngineError::InvalidCursor`] when the token is malformed
    /// or has an unsupported version.
    pub fn decode(token: &str) -> Result<Self, crate::EngineError> {
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(token)
            .map_err(|_| crate::EngineError::InvalidCursor("cursor is not valid base64".into()))?;
        let cursor: Self = serde_json::from_slice(&bytes)
            .map_err(|_| crate::EngineError::InvalidCursor("cursor payload is invalid".into()))?;
        if cursor.version != LOG_CURSOR_VERSION {
            return Err(crate::EngineError::InvalidCursor(format!(
                "unsupported cursor version {}",
                cursor.version
            )));
        }
        Ok(cursor)
    }
}

/// Detects the first in-progress operation marker in a Git directory.
#[must_use]
pub(crate) fn detect_operation(git_dir: &std::path::Path) -> Option<RepositoryOperation> {
    if git_dir.join("MERGE_HEAD").exists() {
        Some(RepositoryOperation::Merge)
    } else if git_dir.join("rebase-merge").exists() || git_dir.join("rebase-apply").exists() {
        Some(RepositoryOperation::Rebase)
    } else if git_dir.join("CHERRY_PICK_HEAD").exists() {
        Some(RepositoryOperation::CherryPick)
    } else if git_dir.join("REVERT_HEAD").exists() {
        Some(RepositoryOperation::Revert)
    } else if git_dir.join("BISECT_LOG").exists() {
        Some(RepositoryOperation::Bisect)
    } else {
        None
    }
}
