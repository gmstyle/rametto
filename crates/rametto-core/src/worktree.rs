//! Domain models, validators, and parsers for Git worktrees and submodules.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::EngineError;
use crate::path::{RawPath, os_string_from_bytes, path_bytes};
use crate::util::short_oid;

/// Summary of a single Git worktree returned by `git worktree list --porcelain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeInfo {
    /// Filesystem path of the worktree root.
    pub path: RawPath,
    /// Folder basename used for compact display.
    pub name: String,
    /// Full 40-hex `HEAD` object id, or `None` when bare or unborn.
    pub head_oid: Option<String>,
    /// Abbreviated `HEAD` object id, or `None` when bare or unborn.
    pub short_oid: Option<String>,
    /// Checked-out local branch short name (without `refs/heads/`), if any.
    pub branch: Option<String>,
    /// Whether this is the repository's primary (main) worktree.
    pub is_main: bool,
    /// Whether this worktree matches the currently opened repository root.
    pub is_current: bool,
    /// Whether the worktree is bare.
    pub is_bare: bool,
    /// Whether `HEAD` is detached in this worktree.
    pub is_detached: bool,
    /// Whether the worktree is locked against automatic pruning/removal.
    pub is_locked: bool,
    /// Optional lock reason recorded by Git.
    pub lock_reason: Option<String>,
    /// Whether the worktree directory is missing or eligible for pruning.
    pub is_prunable: bool,
    /// Optional prune reason recorded by Git.
    pub prune_reason: Option<String>,
}

/// Branch selection mode when creating a new linked worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorktreeBranchMode {
    /// Check out an existing local branch into the new worktree.
    Existing {
        /// Local branch name to check out.
        branch: String,
    },
    /// Create a new branch starting at `start_point` (or `HEAD`).
    NewBranch {
        /// New local branch name.
        branch: String,
        /// Optional starting revision (defaults to `HEAD`).
        start_point: Option<String>,
    },
    /// Check out a detached `HEAD` at `target` (or current `HEAD`).
    Detached {
        /// Optional target revision (defaults to `HEAD`).
        target: Option<String>,
    },
}

/// Request to add a new linked worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddWorktreeRequest {
    /// Destination directory path for the new worktree.
    pub path: RawPath,
    /// Branch/HEAD checkout mode.
    pub mode: WorktreeBranchMode,
}

/// Request to remove a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveWorktreeRequest {
    /// Path of the linked worktree to remove.
    pub path: RawPath,
    /// Force removal even with uncommitted or untracked changes.
    pub force: bool,
}

/// Request to lock a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockWorktreeRequest {
    /// Path of the linked worktree to lock.
    pub path: RawPath,
    /// Optional human-readable lock reason.
    pub reason: Option<String>,
}

/// Synchronization status of a Git submodule entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubmoduleStatusKind {
    /// Checked out at the commit recorded by the superproject.
    Clean,
    /// Declared in `.gitmodules` but not yet initialized.
    Uninitialized,
    /// Checked out at a different commit than recorded by the superproject.
    Modified,
    /// In a merge conflict state.
    Conflicted,
}

/// Summary of a single Git submodule in a repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubmoduleInfo {
    /// Display name (relative path).
    pub name: String,
    /// Repository-relative submodule path.
    pub path: RawPath,
    /// Absolute filesystem path to the submodule directory.
    pub absolute_path: RawPath,
    /// Full 40-hex commit object id reported by `git submodule status`.
    pub oid: String,
    /// Abbreviated commit object id.
    pub short_oid: String,
    /// Optional tag/branch description reported by Git.
    pub describe: Option<String>,
    /// Reported synchronization status.
    pub status: SubmoduleStatusKind,
    /// Whether the initialized submodule has uncommitted working-tree changes.
    pub is_dirty: bool,
}

/// Request to initialize and/or update submodules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateSubmodulesRequest {
    /// Repository-relative submodule paths to update. Empty means all submodules.
    pub paths: Vec<RawPath>,
    /// Pass `--init` to initialize uninitialized submodules.
    pub init: bool,
    /// Pass `--recursive` to update nested submodules.
    pub recursive: bool,
}

/// Validates a worktree filesystem path against empty/control/option-like values.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] when the path is empty, contains NUL or
/// newline bytes, or starts with `-`.
pub fn validate_worktree_path(path: &RawPath) -> Result<PathBuf, EngineError> {
    let bytes = path.as_bytes();
    if bytes.is_empty() {
        return Err(EngineError::InvalidPath(
            "worktree path cannot be empty".to_owned(),
        ));
    }
    if bytes.first() == Some(&b'-') {
        return Err(EngineError::InvalidPath(
            "worktree path cannot start with '-'".to_owned(),
        ));
    }
    if bytes.iter().any(|b| *b == 0 || *b == b'\n' || *b == b'\r') {
        return Err(EngineError::InvalidPath(
            "worktree path contains invalid control characters".to_owned(),
        ));
    }
    Ok(PathBuf::from(os_string_from_bytes(bytes)))
}

/// Validates an optional worktree lock reason.
///
/// # Errors
///
/// Returns [`EngineError::InvalidOperation`] when the reason contains NUL or
/// newline characters.
pub fn validate_lock_reason(reason: &str) -> Result<(), EngineError> {
    if reason
        .chars()
        .any(|ch| ch == '\0' || ch == '\n' || ch == '\r')
    {
        return Err(EngineError::InvalidOperation(
            "lock reason contains invalid control characters".to_owned(),
        ));
    }
    Ok(())
}

/// Parses `git worktree list --porcelain` output into [`WorktreeInfo`] records.
#[must_use]
pub fn parse_worktree_list_porcelain(stdout: &[u8], current_repo_root: &Path) -> Vec<WorktreeInfo> {
    let canonical_current = std::fs::canonicalize(current_repo_root).ok();
    let text = String::from_utf8_lossy(stdout);
    let mut worktrees = Vec::new();
    let mut current: Option<WorktreeBuilder> = None;

    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            if let Some(builder) = current.take() {
                let is_main = worktrees.is_empty();
                if let Some(info) =
                    builder.finish(is_main, current_repo_root, canonical_current.as_deref())
                {
                    worktrees.push(info);
                }
            }
            continue;
        }
        let builder = current.get_or_insert_with(WorktreeBuilder::default);
        if let Some(path_str) = line.strip_prefix("worktree ") {
            builder.path = Some(path_str.to_owned());
        } else if let Some(oid_str) = line.strip_prefix("HEAD ") {
            let trimmed = oid_str.trim();
            if !trimmed.is_empty() && !trimmed.chars().all(|ch| ch == '0') {
                builder.head_oid = Some(trimmed.to_owned());
            }
        } else if let Some(branch_ref) = line.strip_prefix("branch ") {
            let stripped = branch_ref.strip_prefix("refs/heads/").unwrap_or(branch_ref);
            builder.branch = Some(stripped.to_owned());
        } else if line == "bare" {
            builder.is_bare = true;
        } else if line == "detached" {
            builder.is_detached = true;
        } else if line == "locked" {
            builder.is_locked = true;
        } else if let Some(reason) = line.strip_prefix("locked ") {
            builder.is_locked = true;
            let trimmed = reason.trim();
            if !trimmed.is_empty() {
                builder.lock_reason = Some(trimmed.to_owned());
            }
        } else if line == "prunable" {
            builder.is_prunable = true;
        } else if let Some(reason) = line.strip_prefix("prunable ") {
            builder.is_prunable = true;
            let trimmed = reason.trim();
            if !trimmed.is_empty() {
                builder.prune_reason = Some(trimmed.to_owned());
            }
        }
    }

    if let Some(builder) = current.take() {
        let is_main = worktrees.is_empty();
        if let Some(info) = builder.finish(is_main, current_repo_root, canonical_current.as_deref())
        {
            worktrees.push(info);
        }
    }

    worktrees
}

#[derive(Default)]
struct WorktreeBuilder {
    path: Option<String>,
    head_oid: Option<String>,
    branch: Option<String>,
    is_bare: bool,
    is_detached: bool,
    is_locked: bool,
    lock_reason: Option<String>,
    is_prunable: bool,
    prune_reason: Option<String>,
}

impl WorktreeBuilder {
    fn finish(
        self,
        is_main: bool,
        current_repo_root: &Path,
        canonical_current: Option<&Path>,
    ) -> Option<WorktreeInfo> {
        let path_str = self.path?;
        let candidate = Path::new(&path_str);
        let is_current = match (canonical_current, std::fs::canonicalize(candidate).ok()) {
            (Some(curr), Some(entry)) => curr == entry,
            _ => candidate == current_repo_root,
        };
        let name = candidate
            .file_name()
            .and_then(|segment| segment.to_str())
            .filter(|segment| !segment.is_empty())
            .unwrap_or(&path_str)
            .to_owned();
        let head_oid = if self.is_bare { None } else { self.head_oid };
        let short = head_oid.as_deref().map(short_oid);

        Some(WorktreeInfo {
            path: RawPath::from_bytes(path_bytes(candidate)),
            name,
            head_oid,
            short_oid: short,
            branch: self.branch,
            is_main,
            is_current,
            is_bare: self.is_bare,
            is_detached: self.is_detached,
            is_locked: self.is_locked,
            lock_reason: self.lock_reason,
            is_prunable: self.is_prunable,
            prune_reason: self.prune_reason,
        })
    }
}

/// Parses `git submodule status` output into [`SubmoduleInfo`] records.
#[must_use]
pub fn parse_submodule_status(stdout: &[u8], repo_root: &Path) -> Vec<SubmoduleInfo> {
    let text = String::from_utf8_lossy(stdout);
    let mut items = Vec::new();

    for raw_line in text.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.is_empty() {
            continue;
        }
        let mut chars = line.chars();
        let Some(status_char) = chars.next() else {
            continue;
        };
        let status = match status_char {
            ' ' => SubmoduleStatusKind::Clean,
            '-' => SubmoduleStatusKind::Uninitialized,
            '+' => SubmoduleStatusKind::Modified,
            'U' => SubmoduleStatusKind::Conflicted,
            _ => continue,
        };
        let rest_after_prefix = chars.as_str();
        let Some((oid_str, rest)) = rest_after_prefix.split_once(' ') else {
            continue;
        };
        if oid_str.is_empty() || !oid_str.chars().all(|ch| ch.is_ascii_hexdigit()) {
            continue;
        }
        let (path_str, describe) =
            if status != SubmoduleStatusKind::Uninitialized && rest.ends_with(')') {
                if let Some(idx) = rest.rfind(" (") {
                    let desc = &rest[idx + 2..rest.len() - 1];
                    (&rest[..idx], Some(desc.to_owned()))
                } else {
                    (rest, None)
                }
            } else {
                (rest, None)
            };
        if path_str.is_empty() {
            continue;
        }
        let absolute = repo_root.join(path_str);
        items.push(SubmoduleInfo {
            name: path_str.to_owned(),
            path: RawPath::from_bytes(path_str.as_bytes()),
            absolute_path: RawPath::from_bytes(path_bytes(&absolute)),
            oid: oid_str.to_owned(),
            short_oid: short_oid(oid_str),
            describe,
            status,
            is_dirty: false,
        });
    }

    items
}

/// Parses `git status --porcelain=v1 -z --ignore-submodules=none` output and returns
/// the set of repository-relative paths reported as dirty.
#[must_use]
pub fn parse_dirty_submodule_paths(stdout: &[u8]) -> HashSet<Vec<u8>> {
    let mut dirty = HashSet::new();
    let mut records = stdout.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            continue;
        }
        let x = record[0];
        let y = record[1];
        if x == b' ' && y == b' ' {
            continue;
        }
        let path = &record[3..];
        if !path.is_empty() {
            dirty.insert(path.to_vec());
        }
        // Renames/copies emit an extra NUL-separated original path record; skip it.
        if x == b'R' || x == b'C' || y == b'R' || y == b'C' {
            let _ = records.next();
        }
    }
    dirty
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_worktree_list_porcelain_variants() {
        let sample = b"\
worktree /repo/main
HEAD 1111111111111111111111111111111111111111
branch refs/heads/main

worktree /repo/my feature
HEAD 2222222222222222222222222222222222222222
branch refs/heads/feature/ui
locked working offline

worktree /repo/detached
HEAD 3333333333333333333333333333333333333333
detached
prunable gitdir file points to non-existent location

worktree /repo/unborn
HEAD 0000000000000000000000000000000000000000
branch refs/heads/new-root
";
        let list = parse_worktree_list_porcelain(sample, Path::new("/repo/my feature"));
        assert_eq!(list.len(), 4);

        assert!(list[0].is_main);
        assert!(!list[0].is_current);
        assert_eq!(list[0].name, "main");
        assert_eq!(list[0].branch.as_deref(), Some("main"));
        assert_eq!(list[0].short_oid.as_deref(), Some("1111111"));

        assert!(!list[1].is_main);
        assert!(list[1].is_current);
        assert_eq!(list[1].name, "my feature");
        assert_eq!(list[1].branch.as_deref(), Some("feature/ui"));
        assert!(list[1].is_locked);
        assert_eq!(list[1].lock_reason.as_deref(), Some("working offline"));

        assert!(list[2].is_detached);
        assert!(list[2].is_prunable);
        assert_eq!(
            list[2].prune_reason.as_deref(),
            Some("gitdir file points to non-existent location")
        );

        assert_eq!(list[3].head_oid, None);
        assert_eq!(list[3].short_oid, None);
    }

    #[test]
    fn parses_submodule_status_and_dirty_paths() {
        let sample = concat!(
            " 1111111111111111111111111111111111111111 libs/alpha (v1.0.0)\n",
            "-2222222222222222222222222222222222222222 vendor/my lib\n",
            "+3333333333333333333333333333333333333333 deps/beta (heads/main)\n",
            "U4444444444444444444444444444444444444444 deps/conflict\n",
        )
        .as_bytes();
        let items = parse_submodule_status(sample, Path::new("/tmp/parent"));
        assert_eq!(items.len(), 4);

        assert_eq!(items[0].status, SubmoduleStatusKind::Clean);
        assert_eq!(items[0].path.display_lossy(), "libs/alpha");
        assert_eq!(items[0].describe.as_deref(), Some("v1.0.0"));
        assert_eq!(
            items[0].absolute_path.display_lossy(),
            "/tmp/parent/libs/alpha"
        );

        assert_eq!(items[1].status, SubmoduleStatusKind::Uninitialized);
        assert_eq!(items[1].path.display_lossy(), "vendor/my lib");
        assert_eq!(items[1].describe, None);

        assert_eq!(items[2].status, SubmoduleStatusKind::Modified);
        assert_eq!(items[2].describe.as_deref(), Some("heads/main"));

        assert_eq!(items[3].status, SubmoduleStatusKind::Conflicted);

        let dirty = parse_dirty_submodule_paths(b" m libs/alpha\0M  deps/beta\0  clean\0");
        assert!(dirty.contains(b"libs/alpha".as_slice()));
        assert!(dirty.contains(b"deps/beta".as_slice()));
        assert!(!dirty.contains(b"clean".as_slice()));
    }

    #[test]
    fn validates_worktree_path_and_lock_reason() {
        assert!(validate_worktree_path(&RawPath::from_bytes(b"")).is_err());
        assert!(validate_worktree_path(&RawPath::from_bytes(b"-bad")).is_err());
        assert!(validate_worktree_path(&RawPath::from_bytes(b"a\nb")).is_err());
        assert!(validate_worktree_path(&RawPath::from_bytes(b"/tmp/ok dir")).is_ok());

        assert!(validate_lock_reason("offline work").is_ok());
        assert!(validate_lock_reason("bad\nreason").is_err());
    }
}
