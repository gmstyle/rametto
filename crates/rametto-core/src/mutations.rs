use crate::RawPath;

/// Request to stage or unstage a file, hunk or selected lines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchRequest {
    /// Side of the working-tree diff the selection belongs to.
    pub side: crate::DiffSide,
    /// Current path of the file in that diff.
    pub path: RawPath,
    /// State token captured with the diff; stale tokens are rejected.
    pub state_token: String,
    /// Target hunk id, or `None` for whole-file operations.
    pub hunk_id: Option<String>,
    /// Selected line ids inside `hunk_id`; empty means the whole hunk or file.
    pub line_ids: Vec<String>,
}

/// Request to create a commit or amend the current `HEAD` commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitRequest {
    /// Commit message; whitespace-only messages are rejected.
    pub message: String,
    /// Whether to amend the current `HEAD` commit.
    pub amend: bool,
    /// Optional explicit signing override (`None` respects `commit.gpgsign`).
    pub sign: Option<bool>,
}

/// Request to push working-tree changes onto the stash stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashPushRequest {
    /// Optional stash message.
    pub message: Option<String>,
    /// Whether untracked files are included in the stash.
    pub include_untracked: bool,
    /// Optional subset of paths to stash. When empty, all working-tree changes are stashed.
    pub paths: Vec<RawPath>,
}

/// One entry in the stash stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StashEntry {
    /// Zero-based stash index (`stash@{index}`).
    pub index: u32,
    /// Commit id of the stash entry.
    pub oid: String,
    /// Stash reflog message.
    pub message: String,
}

/// Category of a global search result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchResultKind {
    /// Commit history match.
    Commit,
    /// Local branch match.
    LocalBranch,
    /// Remote-tracking branch match.
    RemoteBranch,
    /// Tag match.
    Tag,
}

impl SearchResultKind {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::LocalBranch => "localBranch",
            Self::RemoteBranch => "remoteBranch",
            Self::Tag => "tag",
        }
    }
}

/// One result row returned by global search.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    /// Result category.
    pub kind: SearchResultKind,
    /// Target commit id.
    pub oid: String,
    /// Primary display text.
    pub title: String,
    /// Secondary display text.
    pub subtitle: String,
}

/// One page of global search results.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchPage {
    /// Results in this page.
    pub results: Vec<SearchResult>,
    /// Offset of the next page, when more results exist.
    pub next_offset: Option<u32>,
}
