//! History sequencing, reset, reflog and conflict-resolution models and helpers.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use crate::util::{short_oid, validate_oid};
use crate::{CommitSummary, EngineError, RawPath, RepositoryOperation};

/// Default number of reflog entries returned when no limit is specified.
pub const DEFAULT_REFLOG_LIMIT: u32 = 100;
/// Hard upper bound on reflog entries returned per request.
pub const MAX_REFLOG_LIMIT: u32 = 500;
/// Default maximum bytes loaded per conflict stage or working-tree file.
pub const DEFAULT_MAX_CONFLICT_BYTES: usize = 512 * 1024;
/// Hard upper bound on commits accepted in a single interactive rebase plan.
pub const MAX_INTERACTIVE_REBASE_COMMITS: usize = 200;

const ZERO_OID_SHA1: &str = "0000000000000000000000000000000000000000";
const ZERO_OID_SHA256: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// Strategy used when merging a target ref into `HEAD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MergeStrategy {
    /// Let Git fast-forward when possible or create a merge commit otherwise.
    Default,
    /// Always create a merge commit (`--no-ff`).
    NoFastForward,
    /// Refuse to merge unless `HEAD` can fast-forward (`--ff-only`).
    FastForwardOnly,
    /// Stage the merged changes without creating a merge commit (`--squash`).
    Squash,
}

/// Request to merge a branch, tag or commit into the current branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeRequest {
    /// Revision expression or branch name to merge.
    pub target: String,
    /// Merge strategy.
    pub strategy: MergeStrategy,
    /// Optional commit message for merge commits.
    pub message: Option<String>,
}

/// Request to rebase the current branch onto another ref or commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RebaseRequest {
    /// Target revision to rebase onto.
    pub onto: String,
}

/// Request to cherry-pick a commit onto `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CherryPickRequest {
    /// Commit object id or revision to apply.
    pub commit_oid: String,
    /// Apply changes to the working tree and index without committing.
    pub no_commit: bool,
    /// Optional 1-based parent number for merge commits (`-m`).
    pub mainline: Option<u32>,
}

/// Request to revert a commit on top of `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RevertRequest {
    /// Commit object id or revision to revert.
    pub commit_oid: String,
    /// Apply inverse changes without creating a revert commit.
    pub no_commit: bool,
    /// Optional 1-based parent number for merge commits (`-m`).
    pub mainline: Option<u32>,
}

/// Mode used when resetting `HEAD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResetMode {
    /// Move `HEAD` only; keep index and working tree untouched.
    Soft,
    /// Move `HEAD` and reset the index; keep working tree files untouched.
    Mixed,
    /// Move `HEAD`, reset the index, and discard working-tree changes.
    Hard,
    /// Move `HEAD`, reset the index, and update working-tree files changed
    /// between `HEAD` and target while preserving unrelated local edits.
    Keep,
}

impl ResetMode {
    /// Stable identifier used in CLI flags and diagnostics.
    #[must_use]
    pub const fn as_flag(self) -> &'static str {
        match self {
            Self::Soft => "--soft",
            Self::Mixed => "--mixed",
            Self::Hard => "--hard",
            Self::Keep => "--keep",
        }
    }
}

/// Request to reset `HEAD` to a target commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResetRequest {
    /// Target commit id or revision expression.
    pub target: String,
    /// Reset mode (`soft`, `mixed`, `hard`).
    pub mode: ResetMode,
}

/// Structured outcome of a history operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryOutcome {
    /// Operation finished cleanly.
    Completed,
    /// Operation advanced `HEAD` by fast-forward.
    FastForward,
    /// No changes were needed because history was already up to date.
    AlreadyUpToDate,
    /// Operation paused due to merge conflicts requiring user resolution.
    Conflicted,
    /// Operation paused intentionally (for example on an interactive rebase `edit` step).
    Paused,
}

/// Action applied to a commit during an interactive rebase.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InteractiveRebaseAction {
    /// Keep the commit unchanged.
    Pick,
    /// Keep the commit changes and replace its commit message.
    Reword,
    /// Pause after applying the commit so files or message can be amended.
    Edit,
    /// Combine changes into the previous commit and edit the combined message.
    Squash,
    /// Combine changes into the previous commit, discarding this commit's message.
    Fixup,
    /// Remove the commit from history.
    Drop,
}

impl InteractiveRebaseAction {
    /// Returns the Git rebase-todo keyword for this action.
    #[must_use]
    pub const fn as_todo_keyword(self) -> &'static str {
        match self {
            Self::Pick => "pick",
            Self::Reword => "reword",
            Self::Edit => "edit",
            Self::Squash => "squash",
            Self::Fixup => "fixup",
            Self::Drop => "drop",
        }
    }
}

/// Read-only snapshot used to populate the visual interactive rebase dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InteractiveRebasePlan {
    /// Base ancestor commit kept unchanged (`base_oid..HEAD` will be rewritten).
    pub base_commit: CommitSummary,
    /// Current `HEAD` commit id when the plan was loaded.
    pub head_oid: String,
    /// Commits to rewrite, ordered oldest-first toward `HEAD`.
    pub commits: Vec<CommitSummary>,
    /// Whether the working tree has staged, unstaged, or conflicted changes.
    pub dirty_working_tree: bool,
    /// Whether `base_oid..HEAD` contains merge commits that will be linearized.
    pub has_merge_commits: bool,
}

/// One edited row submitted to an interactive rebase.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InteractiveRebaseItem {
    /// Full commit object id.
    pub oid: String,
    /// Desired action for this commit.
    pub action: InteractiveRebaseAction,
    /// Replacement message for `reword` or combined message for `squash`.
    pub message: Option<String>,
}

/// Request to execute a visual interactive rebase on top of `base_oid`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InteractiveRebaseRequest {
    /// Base ancestor commit id (exclusive lower bound).
    pub base_oid: String,
    /// Ordered list of commit actions (oldest-first).
    pub items: Vec<InteractiveRebaseItem>,
}

/// Compiled `git-rebase-todo` script and per-OID commit message files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompiledInteractiveRebase {
    /// Serialized `git-rebase-todo` contents (always ending with `\n`).
    pub todo: String,
    /// `(oid, message)` pairs to supply when `GIT_EDITOR` runs for a commit.
    pub messages: Vec<(String, String)>,
}

/// Validates and compiles interactive rebase rows into a todo script and
/// commit message map without shell interpolation.
///
/// # Errors
///
/// Returns [`EngineError::InvalidOperation`] or [`EngineError::InvalidObjectId`]
/// when the plan is empty, exceeds [`MAX_INTERACTIVE_REBASE_COMMITS`], contains
/// duplicate/invalid OIDs, starts with `squash`/`fixup`, or omits a required
/// `reword` message.
pub fn compile_interactive_rebase(
    items: &[InteractiveRebaseItem],
) -> Result<CompiledInteractiveRebase, EngineError> {
    if items.is_empty() {
        return Err(EngineError::InvalidOperation(
            "interactive rebase plan cannot be empty".to_owned(),
        ));
    }
    if items.len() > MAX_INTERACTIVE_REBASE_COMMITS {
        return Err(EngineError::InvalidOperation(format!(
            "interactive rebase plan exceeds {MAX_INTERACTIVE_REBASE_COMMITS} commits"
        )));
    }

    let mut seen = HashSet::with_capacity(items.len());
    for item in items {
        validate_oid(&item.oid)?;
        if !seen.insert(item.oid.as_str()) {
            return Err(EngineError::InvalidOperation(format!(
                "duplicate commit in interactive rebase plan: {}",
                item.oid
            )));
        }
    }

    struct Group<'a> {
        head: &'a InteractiveRebaseItem,
        followers: Vec<&'a InteractiveRebaseItem>,
    }

    enum Entry<'a> {
        Drop(&'a str),
        Group(Group<'a>),
    }

    let mut entries: Vec<Entry<'_>> = Vec::new();
    for item in items {
        match item.action {
            InteractiveRebaseAction::Drop => {
                entries.push(Entry::Drop(&item.oid));
            }
            InteractiveRebaseAction::Pick
            | InteractiveRebaseAction::Reword
            | InteractiveRebaseAction::Edit => {
                entries.push(Entry::Group(Group {
                    head: item,
                    followers: Vec::new(),
                }));
            }
            InteractiveRebaseAction::Squash | InteractiveRebaseAction::Fixup => {
                let Some(last_group) = entries.iter_mut().rev().find_map(|entry| match entry {
                    Entry::Group(group) => Some(group),
                    Entry::Drop(_) => None,
                }) else {
                    return Err(EngineError::InvalidOperation(
                        "cannot squash or fixup without a preceding commit".to_owned(),
                    ));
                };
                last_group.followers.push(item);
            }
        }
    }

    let mut todo_lines: Vec<String> = Vec::with_capacity(items.len());
    let mut messages: Vec<(String, String)> = Vec::new();

    for entry in entries {
        match entry {
            Entry::Drop(oid) => {
                todo_lines.push(format!("drop {oid}"));
            }
            Entry::Group(group) => {
                let first_squash_idx = group
                    .followers
                    .iter()
                    .position(|item| item.action == InteractiveRebaseAction::Squash);

                if let Some(first_squash) = first_squash_idx {
                    let head_kw = if group.head.action == InteractiveRebaseAction::Edit {
                        "edit"
                    } else {
                        "pick"
                    };
                    todo_lines.push(format!("{head_kw} {}", group.head.oid));
                    for follower in &group.followers {
                        todo_lines.push(format!(
                            "{} {}",
                            follower.action.as_todo_keyword(),
                            follower.oid
                        ));
                    }

                    let chosen_msg = group
                        .followers
                        .iter()
                        .rev()
                        .filter(|item| item.action == InteractiveRebaseAction::Squash)
                        .find_map(|item| non_empty_message(item.message.as_deref()))
                        .or_else(|| {
                            if group.head.action == InteractiveRebaseAction::Reword {
                                non_empty_message(group.head.message.as_deref())
                            } else {
                                None
                            }
                        });

                    if let Some(msg) = chosen_msg {
                        let normalized = ensure_trailing_newline(msg);
                        for follower in &group.followers[first_squash..] {
                            messages.push((follower.oid.clone(), normalized.clone()));
                        }
                    }
                } else {
                    todo_lines.push(format!(
                        "{} {}",
                        group.head.action.as_todo_keyword(),
                        group.head.oid
                    ));
                    if group.head.action == InteractiveRebaseAction::Reword {
                        let msg =
                            non_empty_message(group.head.message.as_deref()).ok_or_else(|| {
                                EngineError::InvalidOperation(
                                    "reword commit requires a non-empty message".to_owned(),
                                )
                            })?;
                        messages.push((group.head.oid.clone(), ensure_trailing_newline(msg)));
                    }
                    for follower in &group.followers {
                        todo_lines.push(format!("fixup {}", follower.oid));
                    }
                }
            }
        }
    }

    let mut todo = todo_lines.join("\n");
    todo.push('\n');
    Ok(CompiledInteractiveRebase { todo, messages })
}

fn non_empty_message(message: Option<&str>) -> Option<&str> {
    message.map(str::trim).filter(|value| !value.is_empty())
}

fn ensure_trailing_newline(message: &str) -> String {
    let mut out = message.to_owned();
    if !out.ends_with('\n') {
        out.push('\n');
    }
    out
}

/// Result returned by history-changing commands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryOperationResult {
    /// Outcome classification.
    pub outcome: HistoryOutcome,
    /// `HEAD` object id before the operation ran, when known.
    pub previous_head_oid: Option<String>,
    /// `HEAD` object id after the operation ran, when known.
    pub head_oid: Option<String>,
    /// Active operation marker remaining after the command, if any.
    pub operation: Option<RepositoryOperation>,
    /// Conflicted paths when [`Self::outcome`] is [`HistoryOutcome::Conflicted`].
    pub conflicted_paths: Vec<RawPath>,
    /// Safe English summary diagnostic.
    pub message: String,
}

/// One entry from the `HEAD` reflog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReflogEntry {
    /// Zero-based position in `logs/HEAD` (0 is newest).
    pub index: u32,
    /// Git reflog selector (`HEAD@{index}`).
    pub selector: String,
    /// Previous object id, or `None` for the initial entry.
    pub old_oid: Option<String>,
    /// New object id after this reflog transition.
    pub new_oid: String,
    /// Short display prefix of [`Self::new_oid`].
    pub short_oid: String,
    /// Committer name recorded in the reflog.
    pub committer_name: String,
    /// Committer email recorded in the reflog.
    pub committer_email: String,
    /// Unix timestamp in seconds.
    pub timestamp: i64,
    /// Reflog action message.
    pub message: String,
}

/// Classification of an index conflict derived from present stages.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictKind {
    /// Stages 1, 2, and 3 are all present.
    BothModified,
    /// Stages 2 and 3 are present without a common base.
    BothAdded,
    /// Stages 1 and 3 are present (deleted by ours, modified by theirs).
    DeletedByUs,
    /// Stages 1 and 2 are present (modified by ours, deleted by theirs).
    DeletedByThem,
    /// Only stage 1 is present (deleted by both sides).
    BothDeleted,
    /// Only stage 2 is present.
    AddedByUs,
    /// Only stage 3 is present.
    AddedByThem,
    /// Any other stage combination.
    Other,
}

/// Content and metadata for a single conflict stage (base, ours, or theirs).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictStageContent {
    /// Blob object id for this stage.
    pub oid: String,
    /// Git file mode (for example `0o100644` or `0o100755`).
    pub mode: u32,
    /// Decoded UTF-8 (possibly lossy) text content, or `None` for binary files.
    pub content: Option<String>,
    /// Whether the stage appears to contain binary data.
    pub is_binary: bool,
    /// Whether invalid UTF-8 sequences were replaced lossily.
    pub encoding_lossy: bool,
    /// Whether the returned content was truncated at the byte limit.
    pub truncated: bool,
    /// Total byte length of the blob when known.
    pub byte_len: u64,
}

/// A parsed conflict-marker block in the working-tree file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictHunk {
    /// Deterministic hunk identifier (`conflict-0`, `conflict-1`, ...).
    pub id: String,
    /// 1-based line number of the opening `<<<<<<<` marker.
    pub start_line: u32,
    /// 1-based line number of the closing `>>>>>>>` marker.
    pub end_line: u32,
    /// Label following `<<<<<<<`.
    pub ours_label: String,
    /// Label following `>>>>>>>`.
    pub theirs_label: String,
    /// Lines from the `ours` section.
    pub ours_lines: Vec<String>,
    /// Optional lines from the `diff3` common-base section (`|||||||`).
    pub base_lines: Option<Vec<String>>,
    /// Lines from the `theirs` section.
    pub theirs_lines: Vec<String>,
}

/// Full three-way inspection snapshot for one conflicted path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictFile {
    /// Raw repository-relative path.
    pub path: RawPath,
    /// Classified conflict kind.
    pub kind: ConflictKind,
    /// Common ancestor stage (index stage 1).
    pub base: Option<ConflictStageContent>,
    /// Local side stage (index stage 2).
    pub ours: Option<ConflictStageContent>,
    /// Incoming side stage (index stage 3).
    pub theirs: Option<ConflictStageContent>,
    /// Working-tree file contents when present, textual, and decoded.
    pub working_tree: Option<String>,
    /// Whether a working-tree file currently exists at this path.
    pub working_tree_exists: bool,
    /// Whether the working-tree file appears to be binary.
    pub working_tree_is_binary: bool,
    /// Whether invalid UTF-8 bytes in the working-tree file were replaced lossily.
    pub working_tree_encoding_lossy: bool,
    /// Whether the working-tree file exceeded the byte limit.
    pub working_tree_truncated: bool,
    /// Total byte length of the working-tree file when present.
    pub working_tree_byte_len: u64,
    /// Whether conflict markers were detected in the working-tree text.
    pub has_conflict_markers: bool,
    /// Parsed conflict-marker hunks in source order.
    pub hunks: Vec<ConflictHunk>,
}

/// Resolution strategy chosen for a conflicted path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConflictResolution {
    /// Keep stage 2 (`ours`) content, or delete the file if stage 2 is absent.
    Ours,
    /// Keep stage 3 (`theirs`) content, or delete the file if stage 3 is absent.
    Theirs,
    /// Write custom merged text content and stage the path.
    CustomContent {
        /// Merged file contents to write to the working tree.
        content: String,
    },
    /// Accept the current working-tree state (or absence) and clear the conflict.
    MarkResolved,
}

/// Request to resolve a single conflicted file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolveConflictRequest {
    /// Raw path of the conflicted entry.
    pub path: RawPath,
    /// Desired resolution strategy.
    pub resolution: ConflictResolution,
}

/// Validates a revision argument passed to Git commands.
///
/// Rejects empty/whitespace strings, leading dashes (option injection), NUL
/// bytes and ASCII control characters.
///
/// # Errors
///
/// Returns [`EngineError::InvalidReferenceName`] when validation fails.
pub fn validate_revision_arg(value: &str) -> Result<&str, EngineError> {
    if value.is_empty()
        || value.trim().is_empty()
        || value != value.trim()
        || value.starts_with('-')
        || value
            .bytes()
            .any(|byte| byte == 0 || byte < 0x20 || byte == 0x7f)
    {
        return Err(EngineError::InvalidReferenceName(format!(
            "invalid revision '{value}'"
        )));
    }
    Ok(value)
}

/// Classifies a conflict from the presence of index stages 1, 2, and 3.
#[must_use]
pub const fn classify_conflict_kind(
    has_base: bool,
    has_ours: bool,
    has_theirs: bool,
) -> ConflictKind {
    match (has_base, has_ours, has_theirs) {
        (true, true, true) => ConflictKind::BothModified,
        (false, true, true) => ConflictKind::BothAdded,
        (true, false, true) => ConflictKind::DeletedByUs,
        (true, true, false) => ConflictKind::DeletedByThem,
        (true, false, false) => ConflictKind::BothDeleted,
        (false, true, false) => ConflictKind::AddedByUs,
        (false, false, true) => ConflictKind::AddedByThem,
        (false, false, false) => ConflictKind::Other,
    }
}

/// Parses standard and `diff3` Git conflict-marker hunks from text.
#[must_use]
pub fn parse_conflict_hunks(text: &str) -> Vec<ConflictHunk> {
    enum State {
        Outside,
        InOurs {
            start_line: u32,
            ours_label: String,
            ours_lines: Vec<String>,
        },
        InBase {
            start_line: u32,
            ours_label: String,
            ours_lines: Vec<String>,
            base_lines: Vec<String>,
        },
        InTheirs {
            start_line: u32,
            ours_label: String,
            ours_lines: Vec<String>,
            base_lines: Option<Vec<String>>,
            theirs_lines: Vec<String>,
        },
    }

    let mut hunks = Vec::new();
    let mut state = State::Outside;

    for (idx, raw_line) in text.lines().enumerate() {
        let line_no = u32::try_from(idx + 1).unwrap_or(u32::MAX);
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        match &mut state {
            State::Outside => {
                if let Some(label) = line.strip_prefix("<<<<<<<") {
                    state = State::InOurs {
                        start_line: line_no,
                        ours_label: label.trim().to_owned(),
                        ours_lines: Vec::new(),
                    };
                }
            }
            State::InOurs {
                start_line,
                ours_label,
                ours_lines,
            } => {
                if line.starts_with("|||||||") {
                    state = State::InBase {
                        start_line: *start_line,
                        ours_label: std::mem::take(ours_label),
                        ours_lines: std::mem::take(ours_lines),
                        base_lines: Vec::new(),
                    };
                } else if line.starts_with("=======") {
                    state = State::InTheirs {
                        start_line: *start_line,
                        ours_label: std::mem::take(ours_label),
                        ours_lines: std::mem::take(ours_lines),
                        base_lines: None,
                        theirs_lines: Vec::new(),
                    };
                } else {
                    ours_lines.push(line.to_owned());
                }
            }
            State::InBase {
                start_line,
                ours_label,
                ours_lines,
                base_lines,
            } => {
                if line.starts_with("=======") {
                    state = State::InTheirs {
                        start_line: *start_line,
                        ours_label: std::mem::take(ours_label),
                        ours_lines: std::mem::take(ours_lines),
                        base_lines: Some(std::mem::take(base_lines)),
                        theirs_lines: Vec::new(),
                    };
                } else {
                    base_lines.push(line.to_owned());
                }
            }
            State::InTheirs {
                start_line,
                ours_label,
                ours_lines,
                base_lines,
                theirs_lines,
            } => {
                if let Some(label) = line.strip_prefix(">>>>>>>") {
                    let id = format!("conflict-{}", hunks.len());
                    hunks.push(ConflictHunk {
                        id,
                        start_line: *start_line,
                        end_line: line_no,
                        ours_label: std::mem::take(ours_label),
                        theirs_label: label.trim().to_owned(),
                        ours_lines: std::mem::take(ours_lines),
                        base_lines: base_lines.take(),
                        theirs_lines: std::mem::take(theirs_lines),
                    });
                    state = State::Outside;
                } else {
                    theirs_lines.push(line.to_owned());
                }
            }
        }
    }

    hunks
}

/// Decodes stage or working-tree bytes with binary detection and a byte cap.
///
/// Returns `(content, is_binary, encoding_lossy, truncated, byte_len)`.
#[must_use]
pub fn decode_bounded_stage_bytes(
    bytes: &[u8],
    max_bytes: usize,
) -> (Option<String>, bool, bool, bool, u64) {
    let byte_len = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let truncated = bytes.len() > max_bytes;
    let slice = if truncated {
        &bytes[..max_bytes]
    } else {
        bytes
    };
    let is_binary = slice.iter().take(8_000).any(|byte| *byte == 0);
    if is_binary {
        return (None, true, false, truncated, byte_len);
    }
    match std::str::from_utf8(slice) {
        Ok(text) => (Some(text.to_owned()), false, false, truncated, byte_len),
        Err(_) => (
            Some(String::from_utf8_lossy(slice).into_owned()),
            false,
            true,
            truncated,
            byte_len,
        ),
    }
}

/// Validates that a repository-relative raw path stays strictly inside `workdir`.
///
/// Rejects empty paths, absolute paths, `..` traversal, `.git` components, and
/// existing parent directories that resolve via symlinks outside `workdir`.
///
/// # Errors
///
/// Returns [`EngineError::InvalidPath`] when the path is unsafe.
pub fn ensure_path_within_worktree(workdir: &Path, path: &RawPath) -> Result<PathBuf, EngineError> {
    if path.as_bytes().is_empty() || path.as_bytes().contains(&0) {
        return Err(EngineError::InvalidPath(
            "path must be non-empty and must not contain NUL bytes".to_owned(),
        ));
    }
    let rel = PathBuf::from(crate::os_string_from_bytes(path.as_bytes()));
    if rel.is_absolute() {
        return Err(EngineError::InvalidPath(
            "conflict path must be relative to the repository root".to_owned(),
        ));
    }
    let mut saw_normal = false;
    for component in rel.components() {
        match component {
            Component::Normal(part) => {
                if part == ".git" {
                    return Err(EngineError::InvalidPath(
                        "path inside .git directory is not allowed".to_owned(),
                    ));
                }
                saw_normal = true;
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(EngineError::InvalidPath(
                    "path traversal outside the working tree is not allowed".to_owned(),
                ));
            }
        }
    }
    if !saw_normal {
        return Err(EngineError::InvalidPath(
            "path must reference a file inside the working tree".to_owned(),
        ));
    }

    let canonical_workdir = std::fs::canonicalize(workdir)?;
    let joined = canonical_workdir.join(&rel);
    if let Some(parent) = joined.parent() {
        let mut cursor = Some(parent);
        while let Some(dir) = cursor {
            if dir.exists() {
                let canonical_dir = std::fs::canonicalize(dir)?;
                if !canonical_dir.starts_with(&canonical_workdir) {
                    return Err(EngineError::InvalidPath(
                        "path resolves outside the working tree via symlink".to_owned(),
                    ));
                }
                break;
            }
            cursor = dir.parent();
        }
    }
    Ok(joined)
}

/// Parses Git `logs/HEAD` bytes into newest-first [`ReflogEntry`] values.
#[must_use]
pub fn parse_reflog_contents(bytes: &[u8], limit: u32) -> Vec<ReflogEntry> {
    let text = String::from_utf8_lossy(bytes);
    let max_entries = usize::try_from(limit).unwrap_or(usize::MAX);
    let mut entries = Vec::new();
    for raw_line in text.lines().rev() {
        if entries.len() >= max_entries {
            break;
        }
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let (meta, message) = line.split_once('\t').unwrap_or((line, ""));
        let Some((old_oid_raw, rest)) = meta.split_once(' ') else {
            continue;
        };
        let Some((new_oid_raw, identity)) = rest.split_once(' ') else {
            continue;
        };
        let (committer_name, committer_email, timestamp) = parse_reflog_identity(identity);
        let old_oid = if old_oid_raw == ZERO_OID_SHA1 || old_oid_raw == ZERO_OID_SHA256 {
            None
        } else {
            Some(old_oid_raw.to_owned())
        };
        let index = u32::try_from(entries.len()).unwrap_or(u32::MAX);
        entries.push(ReflogEntry {
            index,
            selector: format!("HEAD@{{{index}}}"),
            old_oid,
            new_oid: new_oid_raw.to_owned(),
            short_oid: short_oid(new_oid_raw),
            committer_name,
            committer_email,
            timestamp,
            message: message.trim().to_owned(),
        });
    }
    entries
}

fn parse_reflog_identity(raw: &str) -> (String, String, i64) {
    let Some((name_part, after_lt)) = raw.split_once(" <") else {
        return (raw.trim().to_owned(), String::new(), 0);
    };
    let Some((email_part, after_gt)) = after_lt.split_once("> ") else {
        return (name_part.trim().to_owned(), String::new(), 0);
    };
    let timestamp = after_gt
        .split_whitespace()
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(0);
    (
        name_part.trim().to_owned(),
        email_part.trim().to_owned(),
        timestamp,
    )
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn validates_revision_arguments() {
        assert_eq!(validate_revision_arg("main").unwrap(), "main");
        assert_eq!(validate_revision_arg("HEAD~2").unwrap(), "HEAD~2");
        assert_eq!(
            validate_revision_arg("origin/feature-1").unwrap(),
            "origin/feature-1"
        );
        assert!(validate_revision_arg("").is_err());
        assert!(validate_revision_arg("   ").is_err());
        assert!(validate_revision_arg(" main").is_err());
        assert!(validate_revision_arg("--exec").is_err());
        assert!(validate_revision_arg("-f").is_err());
        assert!(validate_revision_arg("main\0evil").is_err());
        assert!(validate_revision_arg("main\nnext").is_err());
    }

    #[test]
    fn classifies_all_conflict_stage_combinations() {
        assert_eq!(
            classify_conflict_kind(true, true, true),
            ConflictKind::BothModified
        );
        assert_eq!(
            classify_conflict_kind(false, true, true),
            ConflictKind::BothAdded
        );
        assert_eq!(
            classify_conflict_kind(true, false, true),
            ConflictKind::DeletedByUs
        );
        assert_eq!(
            classify_conflict_kind(true, true, false),
            ConflictKind::DeletedByThem
        );
        assert_eq!(
            classify_conflict_kind(true, false, false),
            ConflictKind::BothDeleted
        );
        assert_eq!(
            classify_conflict_kind(false, true, false),
            ConflictKind::AddedByUs
        );
        assert_eq!(
            classify_conflict_kind(false, false, true),
            ConflictKind::AddedByThem
        );
        assert_eq!(
            classify_conflict_kind(false, false, false),
            ConflictKind::Other
        );
    }

    #[test]
    fn parses_standard_and_diff3_conflict_hunks() {
        let standard =
            "top\n<<<<<<< HEAD\nours line\n=======\ntheirs line\n>>>>>>> feature\nbottom\n";
        let hunks = parse_conflict_hunks(standard);
        assert_eq!(hunks.len(), 1);
        assert_eq!(hunks[0].id, "conflict-0");
        assert_eq!(hunks[0].start_line, 2);
        assert_eq!(hunks[0].end_line, 6);
        assert_eq!(hunks[0].ours_label, "HEAD");
        assert_eq!(hunks[0].theirs_label, "feature");
        assert_eq!(hunks[0].ours_lines, vec!["ours line"]);
        assert_eq!(hunks[0].base_lines, None);
        assert_eq!(hunks[0].theirs_lines, vec!["theirs line"]);

        let diff3 = "<<<<<<< HEAD\nours\n||||||| base\ncommon\n=======\ntheirs\n>>>>>>> branch\n";
        let diff3_hunks = parse_conflict_hunks(diff3);
        assert_eq!(diff3_hunks.len(), 1);
        assert_eq!(diff3_hunks[0].base_lines, Some(vec!["common".to_owned()]));
    }

    #[test]
    fn decodes_bounded_stage_bytes_with_binary_and_lossy_flags() {
        let (text, binary, lossy, truncated, len) = decode_bounded_stage_bytes(b"hello\n", 10);
        assert_eq!(text.as_deref(), Some("hello\n"));
        assert!(!binary);
        assert!(!lossy);
        assert!(!truncated);
        assert_eq!(len, 6);

        let (text, binary, _, _, _) = decode_bounded_stage_bytes(b"a\0b", 10);
        assert!(text.is_none());
        assert!(binary);

        let (text, binary, lossy, _, _) = decode_bounded_stage_bytes(&[0xff, b'a'], 10);
        assert!(!binary);
        assert!(lossy);
        assert!(text.is_some());

        let (text, binary, _, truncated, len) = decode_bounded_stage_bytes(b"0123456789", 4);
        assert!(!binary);
        assert!(truncated);
        assert_eq!(len, 10);
        assert_eq!(text.as_deref(), Some("0123"));
    }

    #[test]
    fn ensures_conflict_paths_stay_within_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let ok = ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b"src/main.rs"));
        assert!(ok.is_ok());
        assert!(ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b"")).is_err());
        assert!(
            ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b"/etc/passwd")).is_err()
        );
        assert!(
            ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b"../escape")).is_err()
        );
        assert!(
            ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b".git/config")).is_err()
        );
        assert!(ensure_path_within_worktree(dir.path(), &RawPath::from_bytes(b"a\0b")).is_err());
    }

    #[test]
    fn parses_reflog_contents_in_reverse_order() {
        let sample = concat!(
            "0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 Ada <ada@example.test> 1700000000 +0000\tcommit (initial): init\n",
            "1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 Ada <ada@example.test> 1700000100 +0000\tcommit: second\n"
        );
        let entries = parse_reflog_contents(sample.as_bytes(), 10);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].index, 0);
        assert_eq!(entries[0].selector, "HEAD@{0}");
        assert_eq!(entries[0].short_oid, "2222222");
        assert_eq!(
            entries[0].old_oid.as_deref(),
            Some("1111111111111111111111111111111111111111")
        );
        assert_eq!(entries[0].committer_name, "Ada");
        assert_eq!(entries[0].committer_email, "ada@example.test");
        assert_eq!(entries[0].timestamp, 1_700_000_100);
        assert_eq!(entries[0].message, "commit: second");

        assert_eq!(entries[1].index, 1);
        assert_eq!(entries[1].old_oid, None);
        assert_eq!(entries[1].message, "commit (initial): init");
    }

    #[test]
    fn compiles_interactive_rebase_plan_and_groups() {
        let oid1 = "1111111111111111111111111111111111111111";
        let oid2 = "2222222222222222222222222222222222222222";
        let oid3 = "3333333333333333333333333333333333333333";
        let oid4 = "4444444444444444444444444444444444444444";
        let oid5 = "5555555555555555555555555555555555555555";

        let compiled = compile_interactive_rebase(&[
            InteractiveRebaseItem {
                oid: oid1.to_owned(),
                action: InteractiveRebaseAction::Drop,
                message: None,
            },
            InteractiveRebaseItem {
                oid: oid2.to_owned(),
                action: InteractiveRebaseAction::Reword,
                message: Some("New head msg".to_owned()),
            },
            InteractiveRebaseItem {
                oid: oid3.to_owned(),
                action: InteractiveRebaseAction::Squash,
                message: Some("Combined squash msg".to_owned()),
            },
            InteractiveRebaseItem {
                oid: oid4.to_owned(),
                action: InteractiveRebaseAction::Fixup,
                message: None,
            },
            InteractiveRebaseItem {
                oid: oid5.to_owned(),
                action: InteractiveRebaseAction::Edit,
                message: None,
            },
        ])
        .expect("compile valid plan");

        assert_eq!(
            compiled.todo,
            format!("drop {oid1}\npick {oid2}\nsquash {oid3}\nfixup {oid4}\nedit {oid5}\n")
        );
        assert_eq!(
            compiled.messages,
            vec![
                (oid3.to_owned(), "Combined squash msg\n".to_owned()),
                (oid4.to_owned(), "Combined squash msg\n".to_owned()),
            ]
        );
    }

    #[test]
    fn compiles_standalone_reword_and_rejects_invalid_plans() {
        let oid1 = "1111111111111111111111111111111111111111";
        let oid2 = "2222222222222222222222222222222222222222";

        let standalone = compile_interactive_rebase(&[
            InteractiveRebaseItem {
                oid: oid1.to_owned(),
                action: InteractiveRebaseAction::Reword,
                message: Some("Reworded".to_owned()),
            },
            InteractiveRebaseItem {
                oid: oid2.to_owned(),
                action: InteractiveRebaseAction::Fixup,
                message: None,
            },
        ])
        .expect("compile standalone reword + fixup");
        assert_eq!(standalone.todo, format!("reword {oid1}\nfixup {oid2}\n"));
        assert_eq!(
            standalone.messages,
            vec![(oid1.to_owned(), "Reworded\n".to_owned())]
        );

        assert!(compile_interactive_rebase(&[]).is_err());
        assert!(
            compile_interactive_rebase(&[InteractiveRebaseItem {
                oid: oid1.to_owned(),
                action: InteractiveRebaseAction::Squash,
                message: None,
            }])
            .is_err()
        );
        assert!(
            compile_interactive_rebase(&[
                InteractiveRebaseItem {
                    oid: oid1.to_owned(),
                    action: InteractiveRebaseAction::Drop,
                    message: None,
                },
                InteractiveRebaseItem {
                    oid: oid2.to_owned(),
                    action: InteractiveRebaseAction::Fixup,
                    message: None,
                },
            ])
            .is_err()
        );
        assert!(
            compile_interactive_rebase(&[InteractiveRebaseItem {
                oid: oid1.to_owned(),
                action: InteractiveRebaseAction::Reword,
                message: Some("   ".to_owned()),
            }])
            .is_err()
        );
        assert!(
            compile_interactive_rebase(&[
                InteractiveRebaseItem {
                    oid: oid1.to_owned(),
                    action: InteractiveRebaseAction::Pick,
                    message: None,
                },
                InteractiveRebaseItem {
                    oid: oid1.to_owned(),
                    action: InteractiveRebaseAction::Pick,
                    message: None,
                },
            ])
            .is_err()
        );
    }
}
