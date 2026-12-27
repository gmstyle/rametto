use std::path::{Path, PathBuf};

use crate::EngineError;

/// Resolves the common Git directory for a repository or linked worktree.
///
/// When `git_dir/commondir` exists, its path is resolved relative to `git_dir`
/// if it is not absolute. Otherwise `git_dir` itself is returned.
#[must_use]
pub fn resolve_common_git_dir(git_dir: &Path) -> PathBuf {
    let commondir_file = git_dir.join("commondir");
    let Ok(raw) = std::fs::read_to_string(commondir_file) else {
        return git_dir.to_path_buf();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return git_dir.to_path_buf();
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        git_dir.join(path)
    }
}

/// Validates a full commit object id string (SHA-1 or SHA-256 hex).
pub(crate) fn validate_oid(oid: &str) -> Result<(), EngineError> {
    let valid_length = matches!(oid.len(), 40 | 64);
    let valid_chars = oid.bytes().all(|byte| byte.is_ascii_hexdigit());
    if valid_length && valid_chars {
        Ok(())
    } else {
        Err(EngineError::InvalidObjectId(oid.to_owned()))
    }
}

/// Returns the first seven characters of an object id.
pub(crate) fn short_oid(oid: &str) -> String {
    oid.chars().take(7).collect()
}

/// Computes a stable per-file worktree state token from the parsed diff content.
///
/// Both engines produce identical hunks for the same change, so hashing the
/// hunk lines gives the frontend a token that changes when the diff changes.
pub(crate) fn worktree_state_token(
    base: &str,
    side: crate::DiffSide,
    status: crate::FileChangeKind,
    hunks: &[crate::DiffHunk],
) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut feed = |bytes: &[u8]| {
        for byte in bytes {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    feed(side.as_str().as_bytes());
    feed(status.as_str().as_bytes());
    for hunk in hunks {
        feed(hunk.header.as_bytes());
        for line in &hunk.lines {
            feed(line.kind.as_str().as_bytes());
            feed(&line.old_line.unwrap_or_default().to_le_bytes());
            feed(&line.new_line.unwrap_or_default().to_le_bytes());
            feed(line.content.as_bytes());
            feed(&[u8::from(line.no_newline_at_eof)]);
        }
    }
    format!("{base}:{hash:016x}")
}
