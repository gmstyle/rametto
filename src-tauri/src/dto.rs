use base64::Engine as _;
use rametto_core::{
    BlameLine, BranchTracking, ChangeKind, CherryPickRequest, CommitDiff, CommitRequest,
    CommitSummary, ConflictFile, ConflictHunk, ConflictKind, ConflictResolution,
    ConflictStageContent, DiffHunk, DiffLine, DiffLineKind, DiffSide, EngineError, FetchRequest,
    FileBlame, FileChangeKind, FileDiff, FileHistoryEntry, FileHistoryPage, GraphGeometry,
    HeadInfo, HeadTarget, HistoryOperationResult, HistoryOutcome, InteractiveRebaseAction,
    InteractiveRebaseItem, InteractiveRebasePlan, InteractiveRebaseRequest, LogPage, LogRow,
    MergeRequest, MergeStrategy, PatchRequest, PullRequest, PullStrategy, PushRequest, RangeDiff,
    RawPath, RebaseRequest, RefInfo, RefKind, ReflogEntry, RemoteInfo, RepositoryOperation,
    RepositoryState, ResetMode, ResetRequest, ResolveConflictRequest, RevertRequest, SearchPage,
    SearchResult, SearchResultKind, StashEntry, StashPushRequest, StatusEntry, StatusReport,
    StatusSummary, SyncPhase, SyncProgress, SyncSummary, WorktreeDiff,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use crate::error::CommandError;

/// Lossy display string and raw bytes for a path crossing the IPC boundary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RawPathDto {
    /// UTF-8 lossy representation for presentation only.
    pub display: String,
    /// Standard padded base64 of the raw path bytes.
    pub bytes_base64: String,
}

impl From<&RawPath> for RawPathDto {
    fn from(path: &RawPath) -> Self {
        Self {
            display: path.display_lossy(),
            bytes_base64: base64::engine::general_purpose::STANDARD.encode(path.as_bytes()),
        }
    }
}

impl RawPathDto {
    /// Decodes the raw path bytes back into a core path.
    ///
    /// # Errors
    ///
    /// Returns an invalid path command error when `bytes_base64` is malformed.
    pub fn decode(&self) -> Result<RawPath, CommandError> {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(&self.bytes_base64)
            .map_err(|error| {
                CommandError::from_engine(EngineError::InvalidPath(format!(
                    "invalid path encoding: {error}"
                )))
            })?;
        Ok(RawPath::from_bytes(bytes))
    }
}

/// Backend identifier exposed over IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum BackendDto {
    /// In-process libgit2 backend.
    #[serde(rename = "git2")]
    Git2,
    /// Git CLI fallback backend.
    #[serde(rename = "gitCli")]
    GitCli,
}

/// Runtime availability of one Git backend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EngineAvailabilityDto {
    /// Backend identity.
    pub backend: BackendDto,
    /// Whether the backend can be used in this runtime.
    pub available: bool,
    /// Backend version, when known.
    pub version: Option<String>,
}

/// Git engine status shown by the application shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatusDto {
    /// Availability of every built-in backend.
    pub engines: Vec<EngineAvailabilityDto>,
}

/// Recently opened repository persisted in settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepositoryDto {
    /// Canonical repository root path.
    pub path: RawPathDto,
    /// Display name of the repository.
    pub name: String,
    /// Last time the repository was opened, in Unix seconds.
    pub last_opened_at: i64,
}

/// Identity of an opened repository registered in the shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryDto {
    /// Opaque identifier used by repository commands.
    pub repo_id: String,
    /// Display name derived from the repository root.
    pub name: String,
    /// Canonical working-tree root.
    pub root: RawPathDto,
}

/// Current `HEAD` identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HeadDto {
    /// Full commit object id, or `None` for an unborn branch.
    pub oid: Option<String>,
    /// Abbreviated commit object id.
    pub short_oid: Option<String>,
    /// Branch name when attached, `None` when detached.
    pub branch: Option<String>,
    /// Whether `HEAD` is detached.
    pub detached: bool,
    /// Whether `HEAD` points to an unborn branch.
    pub unborn: bool,
}

impl From<HeadInfo> for HeadDto {
    fn from(head: HeadInfo) -> Self {
        let branch = match &head.target {
            HeadTarget::Branch { name } => Some(name.clone()),
            HeadTarget::Detached => None,
        };
        let detached = matches!(head.target, HeadTarget::Detached);
        let unborn = head.oid.is_none() && !detached;
        let short_oid = head.oid.as_deref().map(short_oid);
        Self {
            oid: head.oid,
            short_oid,
            branch,
            detached,
            unborn,
        }
    }
}

/// In-progress history operation marker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RepositoryOperationDto {
    /// Merge in progress.
    Merge,
    /// Rebase in progress.
    Rebase,
    /// Cherry-pick in progress.
    CherryPick,
    /// Revert in progress.
    Revert,
    /// Bisect in progress.
    Bisect,
}

impl From<RepositoryOperation> for RepositoryOperationDto {
    fn from(operation: RepositoryOperation) -> Self {
        match operation {
            RepositoryOperation::Merge => Self::Merge,
            RepositoryOperation::Rebase => Self::Rebase,
            RepositoryOperation::CherryPick => Self::CherryPick,
            RepositoryOperation::Revert => Self::Revert,
            RepositoryOperation::Bisect => Self::Bisect,
        }
    }
}

/// Upstream tracking state for the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BranchTrackingDto {
    /// Upstream branch name, for example `origin/main`.
    pub upstream: String,
    /// Remote name owning the upstream branch.
    pub remote: String,
    /// Commits ahead of upstream.
    pub ahead: u32,
    /// Commits behind upstream.
    pub behind: u32,
}

impl From<BranchTracking> for BranchTrackingDto {
    fn from(tracking: BranchTracking) -> Self {
        Self {
            upstream: tracking.upstream,
            remote: tracking.remote,
            ahead: tracking.ahead,
            behind: tracking.behind,
        }
    }
}

/// Snapshot of repository `HEAD`, upstream tracking and operation state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryStateDto {
    /// Current `HEAD` identity.
    pub head: HeadDto,
    /// In-progress operation, when present.
    pub operation: Option<RepositoryOperationDto>,
    /// Upstream tracking state for the current branch, when configured.
    pub tracking: Option<BranchTrackingDto>,
}

impl From<RepositoryState> for RepositoryStateDto {
    fn from(state: RepositoryState) -> Self {
        Self {
            head: HeadDto::from(state.head),
            operation: state.operation.map(RepositoryOperationDto::from),
            tracking: state.tracking.map(BranchTrackingDto::from),
        }
    }
}

/// Kind of a repository reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RefKindDto {
    /// Local branch.
    LocalBranch,
    /// Remote-tracking branch.
    RemoteBranch,
    /// Tag.
    Tag,
    /// Any other reference.
    Other,
}

impl From<RefKind> for RefKindDto {
    fn from(kind: RefKind) -> Self {
        match kind {
            RefKind::LocalBranch => Self::LocalBranch,
            RefKind::RemoteBranch => Self::RemoteBranch,
            RefKind::Tag => Self::Tag,
            RefKind::Other => Self::Other,
        }
    }
}

/// Reference exposed to the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryRefDto {
    /// Short name for branches and tags, full name otherwise.
    pub name: String,
    /// Full reference name.
    pub full_name: String,
    /// Reference category.
    pub kind: RefKindDto,
    /// Object id the reference points to.
    pub target_oid: Option<String>,
    /// Peeled commit id when the reference resolves to a commit.
    pub commit_oid: Option<String>,
    /// Whether `HEAD` is attached to this reference.
    pub is_head: bool,
    /// Whether this tag is an annotated tag object.
    pub is_annotated: bool,
    /// First non-empty line of an annotated tag message, when present.
    pub tag_message: Option<String>,
    /// Tagger Unix timestamp for annotated tags, or commit timestamp for lightweight tags.
    pub tagger_date: Option<i64>,
}

impl From<RefInfo> for RepositoryRefDto {
    fn from(info: RefInfo) -> Self {
        Self {
            name: info.name,
            full_name: info.full_name,
            kind: RefKindDto::from(info.kind),
            target_oid: info.target_oid,
            commit_oid: info.commit_oid,
            is_head: info.is_head,
            is_annotated: info.is_annotated,
            tag_message: info.tag_message,
            tagger_date: info.tagger_date,
        }
    }
}

/// Change kind for status and diff entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKindDto {
    /// Path added.
    Added,
    /// Path modified.
    Modified,
    /// Path deleted.
    Deleted,
    /// Path renamed.
    Renamed,
    /// Path copied.
    Copied,
    /// File type changed.
    TypeChange,
    /// Any other change kind.
    Other,
}

impl From<ChangeKind> for ChangeKindDto {
    fn from(kind: ChangeKind) -> Self {
        match kind {
            ChangeKind::Added => Self::Added,
            ChangeKind::Modified => Self::Modified,
            ChangeKind::Deleted => Self::Deleted,
            ChangeKind::Renamed => Self::Renamed,
            ChangeKind::Copied => Self::Copied,
            ChangeKind::TypeChange => Self::TypeChange,
            ChangeKind::Other => Self::Other,
        }
    }
}

/// One working-tree or index status entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StatusEntryDto {
    /// Current path of the entry.
    pub path: RawPathDto,
    /// Previous path for renames and copies.
    pub original_path: Option<RawPathDto>,
    /// Staged change kind.
    pub staged: Option<ChangeKindDto>,
    /// Unstaged change kind.
    pub unstaged: Option<ChangeKindDto>,
    /// Whether the entry is untracked.
    pub untracked: bool,
    /// Whether the entry has unresolved conflicts.
    pub conflicted: bool,
}

impl From<StatusEntry> for StatusEntryDto {
    fn from(entry: StatusEntry) -> Self {
        Self {
            path: RawPathDto::from(&entry.path),
            original_path: entry.original_path.as_ref().map(RawPathDto::from),
            staged: entry.staged.map(ChangeKindDto::from),
            unstaged: entry.unstaged.map(ChangeKindDto::from),
            untracked: entry.untracked,
            conflicted: entry.conflicted,
        }
    }
}

/// Counts of status entries by category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StatusSummaryDto {
    /// Entries with staged changes.
    pub staged: u32,
    /// Entries with unstaged changes.
    pub unstaged: u32,
    /// Untracked entries.
    pub untracked: u32,
    /// Conflicted entries.
    pub conflicted: u32,
}

impl From<StatusSummary> for StatusSummaryDto {
    fn from(summary: StatusSummary) -> Self {
        Self {
            staged: summary.staged,
            unstaged: summary.unstaged,
            untracked: summary.untracked,
            conflicted: summary.conflicted,
        }
    }
}

/// Complete repository status report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryStatusDto {
    /// Counts of entries by category.
    pub summary: StatusSummaryDto,
    /// Sorted status entries.
    pub entries: Vec<StatusEntryDto>,
}

impl From<StatusReport> for RepositoryStatusDto {
    fn from(report: StatusReport) -> Self {
        Self {
            summary: StatusSummaryDto::from(report.summary),
            entries: report
                .entries
                .into_iter()
                .map(StatusEntryDto::from)
                .collect(),
        }
    }
}

/// Summary metadata for a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummaryDto {
    /// Full commit object id.
    pub oid: String,
    /// Abbreviated commit object id.
    pub short_oid: String,
    /// Parent commit ids in parent order.
    pub parent_oids: Vec<String>,
    /// First line of the commit message.
    pub summary: String,
    /// Full commit message.
    pub message: String,
    /// Author display name.
    pub author_name: String,
    /// Author email.
    pub author_email: String,
    /// Author timestamp in Unix seconds.
    pub authored_at: i64,
    /// Committer timestamp in Unix seconds.
    pub committed_at: i64,
}

impl From<CommitSummary> for CommitSummaryDto {
    fn from(summary: CommitSummary) -> Self {
        Self {
            oid: summary.oid,
            short_oid: summary.short_oid,
            parent_oids: summary.parent_oids,
            summary: summary.summary,
            message: summary.message,
            author_name: summary.author_name,
            author_email: summary.author_email,
            authored_at: summary.authored_at,
            committed_at: summary.committed_at,
        }
    }
}

/// Graph geometry for one commit row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GraphGeometryDto {
    /// Zero-based lane assigned to the commit itself.
    pub lane: u32,
    /// Number of lanes needed to draw this row.
    pub lane_count: u32,
    /// Active lanes entering the row from above.
    pub lanes_before: Vec<u32>,
    /// Active lanes leaving the row below.
    pub lanes_after: Vec<u32>,
    /// Lane each parent continues in, in parent order.
    pub parent_lanes: Vec<u32>,
}

impl From<GraphGeometry> for GraphGeometryDto {
    fn from(geometry: GraphGeometry) -> Self {
        Self {
            lane: geometry.lane,
            lane_count: geometry.lane_count,
            lanes_before: geometry.lanes_before,
            lanes_after: geometry.lanes_after,
            parent_lanes: geometry.parent_lanes,
        }
    }
}

/// One commit row with its assigned graph lane and geometry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LogRowDto {
    /// Commit metadata.
    pub commit: CommitSummaryDto,
    /// Zero-based lane assigned to the commit.
    pub lane: u32,
    /// Lane geometry used by the graph renderer.
    pub graph: GraphGeometryDto,
}

/// Which refs seed a paginated commit log walk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LogScopeDto {
    /// Walk commits reachable from all local branches, remote branches, tags and `HEAD`.
    #[default]
    All,
    /// Walk only commits reachable from the current `HEAD`.
    Head,
}

impl From<LogScopeDto> for rametto_core::LogScope {
    fn from(scope: LogScopeDto) -> Self {
        match scope {
            LogScopeDto::All => Self::All,
            LogScopeDto::Head => Self::Head,
        }
    }
}

/// Paginated commit log response.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitLogPageDto {
    /// Commit rows in this page.
    pub commits: Vec<LogRowDto>,
    /// Opaque cursor for the next page, or `None` at the end.
    pub next_cursor: Option<String>,
}

impl From<LogRow> for LogRowDto {
    fn from(row: LogRow) -> Self {
        Self {
            commit: CommitSummaryDto::from(row.commit),
            lane: row.lane,
            graph: GraphGeometryDto::from(row.graph),
        }
    }
}

impl From<LogPage> for CommitLogPageDto {
    fn from(page: LogPage) -> Self {
        Self {
            commits: page.commits.into_iter().map(LogRowDto::from).collect(),
            next_cursor: page.next_cursor.map(|cursor| cursor.encode()),
        }
    }
}

/// Request parameters for filtering commit history via Git CLI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitFilterRequestDto {
    /// Optional case-insensitive text substring.
    pub text: Option<String>,
    /// Optional literal case-insensitive author filter.
    pub author: Option<String>,
    /// Optional repository-relative file or folder pathspec.
    pub path: Option<String>,
    /// Optional literal case-insensitive pickaxe (`-S`) string.
    pub pickaxe: Option<String>,
    /// Optional history scope (`all` by default).
    pub scope: Option<LogScopeDto>,
    /// Number of matching commits to skip.
    pub offset: u32,
    /// Maximum number of commits to return.
    pub limit: u32,
}

impl From<CommitFilterRequestDto> for rametto_core::CommitFilterQuery {
    fn from(request: CommitFilterRequestDto) -> Self {
        Self {
            text: request.text,
            author: request.author,
            path: request.path,
            pickaxe: request.pickaxe,
            scope: request
                .scope
                .map_or(rametto_core::LogScope::All, Into::into),
            offset: request.offset,
            limit: request.limit,
        }
    }
}

/// One paginated page of filtered commits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FilteredCommitsPageDto {
    /// Matching commit summaries in commit-time order.
    pub commits: Vec<CommitSummaryDto>,
    /// Offset for the next page, or `None` when no more matches remain.
    pub next_offset: Option<u32>,
}

impl From<rametto_core::FilteredCommitsPage> for FilteredCommitsPageDto {
    fn from(page: rametto_core::FilteredCommitsPage) -> Self {
        Self {
            commits: page
                .commits
                .into_iter()
                .map(CommitSummaryDto::from)
                .collect(),
            next_offset: page.next_offset,
        }
    }
}

/// Which comparison side a file diff belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DiffSideDto {
    /// Commit against its first parent.
    Commit,
    /// `HEAD` against the index.
    Staged,
    /// Index against the working tree.
    Unstaged,
}

impl From<DiffSide> for DiffSideDto {
    fn from(side: DiffSide) -> Self {
        match side {
            DiffSide::Commit => Self::Commit,
            DiffSide::Staged => Self::Staged,
            DiffSide::Unstaged => Self::Unstaged,
        }
    }
}

impl From<DiffSideDto> for DiffSide {
    fn from(side: DiffSideDto) -> Self {
        match side {
            DiffSideDto::Commit => Self::Commit,
            DiffSideDto::Staged => Self::Staged,
            DiffSideDto::Unstaged => Self::Unstaged,
        }
    }
}

/// File-level change kind in a diff.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FileChangeKindDto {
    /// File added.
    Added,
    /// File modified.
    Modified,
    /// File deleted.
    Deleted,
    /// File renamed.
    Renamed,
    /// File copied.
    Copied,
    /// File type changed.
    TypeChange,
    /// Any other change kind.
    Other,
}

impl From<FileChangeKind> for FileChangeKindDto {
    fn from(kind: FileChangeKind) -> Self {
        match kind {
            FileChangeKind::Added => Self::Added,
            FileChangeKind::Modified => Self::Modified,
            FileChangeKind::Deleted => Self::Deleted,
            FileChangeKind::Renamed => Self::Renamed,
            FileChangeKind::Copied => Self::Copied,
            FileChangeKind::TypeChange => Self::TypeChange,
            FileChangeKind::Other => Self::Other,
        }
    }
}

/// Kind of a line in a diff hunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DiffLineKindDto {
    /// Unchanged context line.
    Context,
    /// Added line.
    Addition,
    /// Deleted line.
    Deletion,
}

impl From<DiffLineKind> for DiffLineKindDto {
    fn from(kind: DiffLineKind) -> Self {
        match kind {
            DiffLineKind::Context => Self::Context,
            DiffLineKind::Addition => Self::Addition,
            DiffLineKind::Deletion => Self::Deletion,
        }
    }
}

/// One line of a diff hunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiffLineDto {
    /// Deterministic line identifier.
    pub id: String,
    /// Line kind.
    pub kind: DiffLineKindDto,
    /// Old-file line number.
    pub old_line: Option<u32>,
    /// New-file line number.
    pub new_line: Option<u32>,
    /// Line content without trailing newline.
    pub content: String,
    /// Whether the content was decoded lossily.
    pub encoding_lossy: bool,
    /// Whether the line lacks a final newline at end of file.
    pub no_newline_at_eof: bool,
}

impl From<DiffLine> for DiffLineDto {
    fn from(line: DiffLine) -> Self {
        Self {
            id: line.id,
            kind: DiffLineKindDto::from(line.kind),
            old_line: line.old_line,
            new_line: line.new_line,
            content: line.content,
            encoding_lossy: line.encoding_lossy,
            no_newline_at_eof: line.no_newline_at_eof,
        }
    }
}

/// One hunk of a file diff.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunkDto {
    /// Deterministic hunk identifier.
    pub id: String,
    /// Hunk header including coordinates.
    pub header: String,
    /// Old-file start line.
    pub old_start: u32,
    /// Old-file line count.
    pub old_lines: u32,
    /// New-file start line.
    pub new_start: u32,
    /// New-file line count.
    pub new_lines: u32,
    /// Lines in this hunk.
    pub lines: Vec<DiffLineDto>,
}

impl From<DiffHunk> for DiffHunkDto {
    fn from(hunk: DiffHunk) -> Self {
        Self {
            id: hunk.id,
            header: hunk.header,
            old_start: hunk.old_start,
            old_lines: hunk.old_lines,
            new_start: hunk.new_start,
            new_lines: hunk.new_lines,
            lines: hunk.lines.into_iter().map(DiffLineDto::from).collect(),
        }
    }
}

/// Diff for one file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileDiffDto {
    /// Current path of the file.
    pub path: RawPathDto,
    /// Previous path for renames and copies.
    pub old_path: Option<RawPathDto>,
    /// File-level change kind.
    pub status: FileChangeKindDto,
    /// Comparison side.
    pub side: DiffSideDto,
    /// Base object id for the comparison.
    pub base_oid: Option<String>,
    /// Stable state token used to reject stale diffs.
    pub state_token: String,
    /// Whether the file is binary.
    pub is_binary: bool,
    /// Whether any retained content was decoded lossily.
    pub encoding_lossy: bool,
    /// Whether core limits truncated the diff.
    pub truncated: bool,
    /// Total number of diff lines when known.
    pub total_lines: Option<u32>,
    /// Retained hunks.
    pub hunks: Vec<DiffHunkDto>,
}

impl From<FileDiff> for FileDiffDto {
    fn from(diff: FileDiff) -> Self {
        Self {
            path: RawPathDto::from(&diff.path),
            old_path: diff.old_path.as_ref().map(RawPathDto::from),
            status: FileChangeKindDto::from(diff.status),
            side: DiffSideDto::from(diff.side),
            base_oid: diff.base_oid,
            state_token: diff.state_token,
            is_binary: diff.is_binary,
            encoding_lossy: diff.encoding_lossy,
            truncated: diff.truncated,
            total_lines: diff.total_lines,
            hunks: diff.hunks.into_iter().map(DiffHunkDto::from).collect(),
        }
    }
}

/// Commit metadata and its diff against the first parent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitDiffDto {
    /// Commit metadata.
    pub commit: CommitSummaryDto,
    /// First parent commit id, or `None` for a root commit.
    pub base_oid: Option<String>,
    /// Per-file diffs.
    pub files: Vec<FileDiffDto>,
}

impl From<CommitDiff> for CommitDiffDto {
    fn from(diff: CommitDiff) -> Self {
        Self {
            commit: CommitSummaryDto::from(diff.commit),
            base_oid: diff.base_oid,
            files: diff.files.into_iter().map(FileDiffDto::from).collect(),
        }
    }
}

/// Aggregated diff between two resolved revisions (`base` -> `head`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RangeDiffDto {
    /// Base commit metadata ("from" side).
    pub base: CommitSummaryDto,
    /// Target commit metadata ("to" side).
    pub head: CommitSummaryDto,
    /// Per-file diffs from `base` tree to `head` tree.
    pub files: Vec<FileDiffDto>,
}

impl From<RangeDiff> for RangeDiffDto {
    fn from(diff: RangeDiff) -> Self {
        Self {
            base: CommitSummaryDto::from(diff.base),
            head: CommitSummaryDto::from(diff.head),
            files: diff.files.into_iter().map(FileDiffDto::from).collect(),
        }
    }
}

/// Working-tree comparison for one explicit side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeDiffDto {
    /// Comparison side (`staged` or `unstaged`).
    pub side: DiffSideDto,
    /// Base object id when known.
    pub base_oid: Option<String>,
    /// Per-file diffs.
    pub files: Vec<FileDiffDto>,
}

impl From<WorktreeDiff> for WorktreeDiffDto {
    fn from(diff: WorktreeDiff) -> Self {
        Self {
            side: DiffSideDto::from(diff.side),
            base_oid: diff.base_oid,
            files: diff.files.into_iter().map(FileDiffDto::from).collect(),
        }
    }
}

/// Side accepted by staging commands (`staged` or `unstaged`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PatchSideDto {
    /// `HEAD -> index` side; selected changes are unstaged.
    Staged,
    /// `index -> working tree` side; selected changes are staged.
    Unstaged,
}

impl From<PatchSideDto> for DiffSide {
    fn from(side: PatchSideDto) -> Self {
        match side {
            PatchSideDto::Staged => Self::Staged,
            PatchSideDto::Unstaged => Self::Unstaged,
        }
    }
}

/// Request to stage or unstage a file, hunk or selected lines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PatchRequestDto {
    /// Diff side the selection belongs to.
    pub side: PatchSideDto,
    /// Current raw path of the file.
    pub path: RawPathDto,
    /// State token captured with the diff.
    pub state_token: String,
    /// Target hunk id, or `None` for whole-file operations.
    pub hunk_id: Option<String>,
    /// Selected line ids inside the hunk; empty means whole hunk or file.
    pub line_ids: Vec<String>,
}

impl PatchRequestDto {
    /// Decodes and converts the request into the core mutation model.
    ///
    /// # Errors
    ///
    /// Returns an invalid path error when the raw path is malformed.
    pub fn into_core(self) -> Result<PatchRequest, CommandError> {
        Ok(PatchRequest {
            side: DiffSide::from(self.side),
            path: self.path.decode()?,
            state_token: self.state_token,
            hunk_id: self.hunk_id,
            line_ids: self.line_ids,
        })
    }
}

/// Request to create a commit or amend `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitRequestDto {
    /// Commit message.
    pub message: String,
    /// Whether to amend the current `HEAD` commit.
    pub amend: bool,
    /// Optional explicit signing override (`None` respects `commit.gpgsign`).
    #[serde(default)]
    pub sign: Option<bool>,
}

impl From<CommitRequestDto> for CommitRequest {
    fn from(request: CommitRequestDto) -> Self {
        Self {
            message: request.message,
            amend: request.amend,
            sign: request.sign,
        }
    }
}

/// Request to create a local branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateBranchDto {
    /// New branch name.
    pub name: String,
    /// Target commit id, or `None` for `HEAD`.
    pub target_oid: Option<String>,
    /// Whether to check out the newly created branch immediately.
    #[serde(default)]
    pub checkout: bool,
    /// Optional remote-tracking branch to configure as upstream (e.g. `origin/main`).
    #[serde(default)]
    pub track_upstream: Option<String>,
}

/// Request to rename a local branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenameBranchDto {
    /// Existing branch name.
    pub old_name: String,
    /// New branch name.
    pub new_name: String,
}

/// Request to create a lightweight or annotated tag.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateTagDto {
    /// New tag name.
    pub name: String,
    /// Target commit id, or `None` for `HEAD`.
    pub target_oid: Option<String>,
    /// Annotation message; `None` or blank creates a lightweight tag.
    pub message: Option<String>,
}

/// Request to stash current working-tree changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StashPushDto {
    /// Optional stash message.
    pub message: Option<String>,
    /// Whether to include untracked files.
    pub include_untracked: bool,
    /// Optional subset of paths to stash. When empty, all changes are stashed.
    #[serde(default)]
    pub paths: Vec<RawPathDto>,
}

impl StashPushDto {
    /// Decodes the raw path bytes and converts into the core stash request.
    ///
    /// # Errors
    ///
    /// Returns `invalid_path` when any entry in `paths` has malformed base64.
    pub fn into_core(self) -> Result<StashPushRequest, CommandError> {
        let mut paths = Vec::with_capacity(self.paths.len());
        for path in self.paths {
            paths.push(path.decode()?);
        }
        Ok(StashPushRequest {
            message: self.message,
            include_untracked: self.include_untracked,
            paths,
        })
    }
}

/// Target ignore file for quick-ignore rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum IgnoreTargetDto {
    /// Repository-tracked `.gitignore` file at the worktree root.
    Gitignore,
    /// Local-only `.git/info/exclude` file in the common Git directory.
    InfoExclude,
}

impl From<IgnoreTargetDto> for rametto_core::IgnoreTarget {
    fn from(target: IgnoreTargetDto) -> Self {
        match target {
            IgnoreTargetDto::Gitignore => Self::Gitignore,
            IgnoreTargetDto::InfoExclude => Self::InfoExclude,
        }
    }
}

/// Request to append one deduplicated ignore rule pattern.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendIgnoreRuleDto {
    /// Ignore pattern line (without trailing newline or leading `#`).
    pub pattern: String,
    /// Destination ignore file.
    pub target: IgnoreTargetDto,
}

impl From<AppendIgnoreRuleDto> for rametto_core::AppendIgnoreRuleRequest {
    fn from(request: AppendIgnoreRuleDto) -> Self {
        Self {
            pattern: request.pattern,
            target: rametto_core::IgnoreTarget::from(request.target),
        }
    }
}

/// Source diff or commit exported into a `.patch` file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PatchExportSourceDto {
    /// Single commit exported via `git format-patch -1 --stdout`.
    Commit {
        /// Commit object id.
        oid: String,
    },
    /// Unstaged working-tree diff (`git diff`).
    Unstaged,
    /// Staged index diff (`git diff --cached`).
    Staged,
}

impl From<PatchExportSourceDto> for rametto_core::PatchExportSource {
    fn from(source: PatchExportSourceDto) -> Self {
        match source {
            PatchExportSourceDto::Commit { oid } => Self::Commit { oid },
            PatchExportSourceDto::Unstaged => Self::Unstaged,
            PatchExportSourceDto::Staged => Self::Staged,
        }
    }
}

/// Request to write a commit or working-tree diff to a `.patch` file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPatchRequestDto {
    /// Content to export.
    pub source: PatchExportSourceDto,
    /// Destination `.patch` file path.
    pub destination: RawPathDto,
}

impl ExportPatchRequestDto {
    /// Decodes the destination path into the core request type.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when `destination` cannot be decoded.
    pub fn into_core(self) -> Result<rametto_core::ExportPatchRequest, CommandError> {
        Ok(rametto_core::ExportPatchRequest {
            source: rametto_core::PatchExportSource::from(self.source),
            destination: self.destination.decode()?,
        })
    }
}

/// Request to validate or apply a `.patch` file to the working tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ApplyPatchRequestDto {
    /// Path to the `.patch` file to read.
    pub patch_path: RawPathDto,
    /// When `true`, only runs `git apply --check` without modifying files.
    #[serde(default)]
    pub check_only: bool,
}

impl ApplyPatchRequestDto {
    /// Decodes the patch path into the core request type.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when `patch_path` cannot be decoded.
    pub fn into_core(self) -> Result<rametto_core::ApplyPatchRequest, CommandError> {
        Ok(rametto_core::ApplyPatchRequest {
            patch_path: self.patch_path.decode()?,
            check_only: self.check_only,
        })
    }
}

/// One entry in the stash stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StashEntryDto {
    /// Zero-based stash index.
    pub index: u32,
    /// Commit id of the stash entry.
    pub oid: String,
    /// Stash reflog message.
    pub message: String,
}

impl From<StashEntry> for StashEntryDto {
    fn from(entry: StashEntry) -> Self {
        Self {
            index: entry.index,
            oid: entry.oid,
            message: entry.message,
        }
    }
}

/// Category of a global search result.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SearchResultKindDto {
    /// Commit history match.
    Commit,
    /// Local branch match.
    LocalBranch,
    /// Remote-tracking branch match.
    RemoteBranch,
    /// Tag match.
    Tag,
}

impl From<SearchResultKind> for SearchResultKindDto {
    fn from(kind: SearchResultKind) -> Self {
        match kind {
            SearchResultKind::Commit => Self::Commit,
            SearchResultKind::LocalBranch => Self::LocalBranch,
            SearchResultKind::RemoteBranch => Self::RemoteBranch,
            SearchResultKind::Tag => Self::Tag,
        }
    }
}

/// One global search result row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultDto {
    /// Result category.
    pub kind: SearchResultKindDto,
    /// Target commit id.
    pub oid: String,
    /// Primary display text.
    pub title: String,
    /// Secondary display text.
    pub subtitle: String,
}

impl From<SearchResult> for SearchResultDto {
    fn from(result: SearchResult) -> Self {
        Self {
            kind: SearchResultKindDto::from(result.kind),
            oid: result.oid,
            title: result.title,
            subtitle: result.subtitle,
        }
    }
}

/// One page of global search results.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchPageDto {
    /// Results in this page.
    pub results: Vec<SearchResultDto>,
    /// Offset of the next page, when more results exist.
    pub next_offset: Option<u32>,
}

impl From<SearchPage> for SearchPageDto {
    fn from(page: SearchPage) -> Self {
        Self {
            results: page
                .results
                .into_iter()
                .map(SearchResultDto::from)
                .collect(),
            next_offset: page.next_offset,
        }
    }
}

/// Supported Git hosting provider families for zero-auth web links.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
pub enum ForgeProviderDto {
    /// GitHub and GitHub Enterprise.
    #[serde(rename = "github")]
    GitHub,
    /// GitLab and self-managed GitLab.
    #[serde(rename = "gitlab")]
    GitLab,
    /// Bitbucket Cloud.
    #[serde(rename = "bitbucket")]
    Bitbucket,
    /// Gitea, Forgejo, and Codeberg.
    #[serde(rename = "giteaForgejo")]
    GiteaForgejo,
}

impl From<rametto_core::ForgeProvider> for ForgeProviderDto {
    fn from(provider: rametto_core::ForgeProvider) -> Self {
        match provider {
            rametto_core::ForgeProvider::GitHub => Self::GitHub,
            rametto_core::ForgeProvider::GitLab => Self::GitLab,
            rametto_core::ForgeProvider::Bitbucket => Self::Bitbucket,
            rametto_core::ForgeProvider::GiteaForgejo => Self::GiteaForgejo,
        }
    }
}

/// Normalized web link metadata parsed from a Git remote URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWebInfoDto {
    /// Hosting provider family.
    pub provider: ForgeProviderDto,
    /// Display label (e.g. `"GitHub"`, `"GitLab"`, `"Bitbucket"`, `"Codeberg"`).
    pub provider_label: String,
    /// Lowercase hostname without credentials or port.
    pub host: String,
    /// Normalized repository path (e.g. `owner/repo` or `group/subgroup/repo`).
    pub repo_path: String,
    /// Canonical `https://` repository base URL with no trailing slash.
    pub base_url: String,
}

impl From<rametto_core::ParsedRemoteUrl> for RemoteWebInfoDto {
    fn from(parsed: rametto_core::ParsedRemoteUrl) -> Self {
        let provider_label = parsed.provider_label().to_owned();
        Self {
            provider: parsed.provider.into(),
            provider_label,
            host: parsed.host,
            repo_path: parsed.repo_path,
            base_url: parsed.web_base_url,
        }
    }
}

/// Configured Git remote metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDto {
    /// Remote short name.
    pub name: String,
    /// Configured fetch URL.
    pub fetch_url: String,
    /// Distinct push URL, when configured.
    pub push_url: Option<String>,
    /// Parsed web hosting metadata when the URL matches a supported provider.
    #[serde(default)]
    pub web: Option<RemoteWebInfoDto>,
}

impl From<RemoteInfo> for RemoteDto {
    fn from(info: RemoteInfo) -> Self {
        let web = rametto_core::parse_remote_url(&info.fetch_url)
            .or_else(|| {
                info.push_url
                    .as_deref()
                    .and_then(rametto_core::parse_remote_url)
            })
            .map(RemoteWebInfoDto::from);
        Self {
            name: info.name,
            fetch_url: info.fetch_url,
            push_url: info.push_url,
            web,
        }
    }
}

/// Request to add a new Git remote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddRemoteDto {
    /// Remote name.
    pub name: String,
    /// Remote URL or local path.
    pub url: String,
}

/// Request to rename an existing remote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenameRemoteDto {
    /// Existing remote name.
    pub old_name: String,
    /// New remote name.
    pub new_name: String,
}

/// Request to update a remote fetch or push URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetRemoteUrlDto {
    /// Remote name.
    pub name: String,
    /// New URL or local path.
    pub url: String,
    /// Whether to update the push URL instead of the fetch URL.
    pub push: bool,
}

/// Request to set or clear upstream tracking for a local branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetUpstreamDto {
    /// Local branch name.
    pub branch: String,
    /// Upstream branch name, or `None` to unset.
    pub upstream: Option<String>,
}

/// Request to fetch from one or all remotes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FetchRequestDto {
    /// Specific remote name, or `None` for all remotes.
    pub remote: Option<String>,
    /// Whether to prune deleted remote-tracking branches.
    pub prune: bool,
    /// Whether to fetch tags.
    pub tags: bool,
}

impl From<FetchRequestDto> for FetchRequest {
    fn from(request: FetchRequestDto) -> Self {
        Self {
            remote: request.remote,
            prune: request.prune,
            tags: request.tags,
        }
    }
}

/// Integration strategy for `pull`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PullStrategyDto {
    /// Fast-forward only.
    FastForwardOnly,
    /// Merge upstream commits.
    Merge,
    /// Rebase local commits onto upstream.
    Rebase,
}

impl From<PullStrategyDto> for PullStrategy {
    fn from(strategy: PullStrategyDto) -> Self {
        match strategy {
            PullStrategyDto::FastForwardOnly => Self::FastForwardOnly,
            PullStrategyDto::Merge => Self::Merge,
            PullStrategyDto::Rebase => Self::Rebase,
        }
    }
}

/// Request to pull changes into the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PullRequestDto {
    /// Explicit remote name, or `None` for upstream.
    pub remote: Option<String>,
    /// Explicit remote branch name, or `None` for upstream.
    pub branch: Option<String>,
    /// Integration strategy.
    pub strategy: PullStrategyDto,
}

impl From<PullRequestDto> for PullRequest {
    fn from(request: PullRequestDto) -> Self {
        Self {
            remote: request.remote,
            branch: request.branch,
            strategy: PullStrategy::from(request.strategy),
        }
    }
}

/// Request to push a local branch to a remote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PushRequestDto {
    /// Explicit remote name, or `None` for upstream.
    pub remote: Option<String>,
    /// Explicit local branch name, or `None` for checked-out branch.
    pub branch: Option<String>,
    /// Whether to set upstream tracking.
    pub set_upstream: bool,
    /// Whether to pass `--force-with-lease`.
    pub force_with_lease: bool,
    /// Whether to push tags.
    pub tags: bool,
}

impl From<PushRequestDto> for PushRequest {
    fn from(request: PushRequestDto) -> Self {
        Self {
            remote: request.remote,
            branch: request.branch,
            set_upstream: request.set_upstream,
            force_with_lease: request.force_with_lease,
            tags: request.tags,
        }
    }
}

/// Request to push one tag or all tags to one or all remotes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PushTagsRequestDto {
    /// Explicit remote name, or `None` for all configured remotes.
    #[serde(default)]
    pub remote: Option<String>,
    /// Specific tag name to push, or `None` for all local tags.
    #[serde(default)]
    pub tag_name: Option<String>,
}

impl From<PushTagsRequestDto> for rametto_core::PushTagsRequest {
    fn from(request: PushTagsRequestDto) -> Self {
        Self {
            remote: request.remote,
            tag_name: request.tag_name,
        }
    }
}

/// Category of a remote reference targeted for deletion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteRefKindDto {
    /// Remote branch under `refs/heads/`.
    Branch,
    /// Remote tag under `refs/tags/`.
    Tag,
}

impl From<RemoteRefKindDto> for rametto_core::RemoteRefKind {
    fn from(kind: RemoteRefKindDto) -> Self {
        match kind {
            RemoteRefKindDto::Branch => Self::Branch,
            RemoteRefKindDto::Tag => Self::Tag,
        }
    }
}

/// Request to delete a branch or tag on a remote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DeleteRemoteRefRequestDto {
    /// Target remote name.
    pub remote: String,
    /// Whether `name` refers to a branch or a tag.
    pub kind: RemoteRefKindDto,
    /// Short branch or tag name.
    pub name: String,
}

impl From<DeleteRemoteRefRequestDto> for rametto_core::DeleteRemoteRefRequest {
    fn from(request: DeleteRemoteRefRequestDto) -> Self {
        Self {
            remote: request.remote,
            kind: rametto_core::RemoteRefKind::from(request.kind),
            name: request.name,
        }
    }
}

/// Coarse sync progress phase exposed over IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SyncPhaseDto {
    /// Command is starting.
    Starting,
    /// Enumerating or counting objects.
    Counting,
    /// Compressing objects.
    Compressing,
    /// Receiving or unpacking objects.
    Receiving,
    /// Resolving deltas.
    Resolving,
    /// Writing objects to the remote.
    Writing,
    /// Updating refs.
    UpdatingRefs,
    /// Operation finished successfully.
    Done,
}

impl From<SyncPhase> for SyncPhaseDto {
    fn from(phase: SyncPhase) -> Self {
        match phase {
            SyncPhase::Starting => Self::Starting,
            SyncPhase::Counting => Self::Counting,
            SyncPhase::Compressing => Self::Compressing,
            SyncPhase::Receiving => Self::Receiving,
            SyncPhase::Resolving => Self::Resolving,
            SyncPhase::Writing => Self::Writing,
            SyncPhase::UpdatingRefs => Self::UpdatingRefs,
            SyncPhase::Done => Self::Done,
        }
    }
}

/// Progress event streamed over a Tauri `Channel` during sync jobs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressDto {
    /// Job identifier accepted by `cancel_job`.
    pub job_id: String,
    /// Active phase.
    pub phase: SyncPhaseDto,
    /// Redacted status message.
    pub message: String,
    /// Current item count when available.
    pub current: Option<u32>,
    /// Total item count when available.
    pub total: Option<u32>,
    /// Completion percentage (0..=100) when available.
    pub percent: Option<u8>,
}

impl SyncProgressDto {
    /// Builds a progress DTO bound to `job_id`.
    #[must_use]
    pub fn from_core(job_id: &str, progress: SyncProgress) -> Self {
        Self {
            job_id: job_id.to_owned(),
            phase: SyncPhaseDto::from(progress.phase),
            message: progress.message,
            current: progress.current,
            total: progress.total,
            percent: progress.percent,
        }
    }
}

/// Summary returned when a fetch, pull or push finishes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummaryDto {
    /// Remote targeted by the operation, when single-remote.
    pub remote: Option<String>,
    /// Number of updated refs (best effort).
    pub updated_refs: u32,
    /// Redacted summary message.
    pub message: String,
}

impl From<SyncSummary> for SyncSummaryDto {
    fn from(summary: SyncSummary) -> Self {
        Self {
            remote: summary.remote,
            updated_refs: summary.updated_refs,
            message: summary.message,
        }
    }
}

/// UI locale preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UiLocaleDto {
    /// English.
    En,
    /// Italian.
    It,
    /// Spanish.
    Es,
    /// French.
    Fr,
}

impl UiLocaleDto {
    /// Canonical persisted identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::It => "it",
            Self::Es => "es",
            Self::Fr => "fr",
        }
    }

    /// Parses a persisted identifier.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "en" => Some(Self::En),
            "it" => Some(Self::It),
            "es" => Some(Self::Es),
            "fr" => Some(Self::Fr),
            _ => None,
        }
    }
}

/// Theme preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ThemePreferenceDto {
    /// Light theme.
    Light,
    /// Dark theme.
    Dark,
}

impl ThemePreferenceDto {
    /// Canonical persisted identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    /// Parses a persisted identifier.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }
}

/// Interface density preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DensityDto {
    /// Comfortable spacing.
    Comfortable,
    /// Compact spacing.
    Compact,
}

impl DensityDto {
    /// Canonical persisted identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Comfortable => "comfortable",
            Self::Compact => "compact",
        }
    }

    /// Parses a persisted identifier.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "comfortable" => Some(Self::Comfortable),
            "compact" => Some(Self::Compact),
            _ => None,
        }
    }
}

/// Color palette preference for neutral surfaces and accents.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ColorPaletteDto {
    /// Neutral slate surfaces with calm cobalt accent.
    Cobalt,
    /// Neutral graphite surfaces with teal accent.
    Teal,
    /// Minimal monochrome carbon surfaces.
    Ink,
    /// Warm charcoal surfaces with copper accent.
    Copper,
    /// Original botanical forest surfaces.
    Forest,
}

impl ColorPaletteDto {
    /// Canonical persisted identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cobalt => "cobalt",
            Self::Teal => "teal",
            Self::Ink => "ink",
            Self::Copper => "copper",
            Self::Forest => "forest",
        }
    }

    /// Parses a persisted identifier.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cobalt" => Some(Self::Cobalt),
            "teal" => Some(Self::Teal),
            "ink" => Some(Self::Ink),
            "copper" => Some(Self::Copper),
            "forest" => Some(Self::Forest),
            _ => None,
        }
    }
}

/// Preferred commit inspector orientation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum InspectorLayoutDto {
    /// Inspector below the commit graph.
    Bottom,
    /// Inspector to the right of the commit graph.
    Right,
}

impl InspectorLayoutDto {
    /// Canonical persisted identifier.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bottom => "bottom",
            Self::Right => "right",
        }
    }

    /// Parses a persisted identifier.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "bottom" => Some(Self::Bottom),
            "right" => Some(Self::Right),
            _ => None,
        }
    }
}

/// Non-secret UI preferences exposed over IPC.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsDto {
    /// Explicit UI locale, or `None` for the system language.
    pub locale: Option<UiLocaleDto>,
    /// Explicit theme, or `None` for the system theme.
    pub theme: Option<ThemePreferenceDto>,
    /// Explicit density, or `None` for comfortable.
    pub density: Option<DensityDto>,
    /// Explicit color palette, or `None` for the default (`cobalt`).
    #[serde(default)]
    pub palette: Option<ColorPaletteDto>,
    /// Opt-in automatic update check preference (defaults to `false`).
    #[serde(default)]
    pub check_for_updates: Option<bool>,
    /// Preferred commit inspector layout (`bottom` or `right`).
    #[serde(default)]
    pub inspector_layout: Option<InspectorLayoutDto>,
    /// Preferred left sidebar width in pixels (`176..=380`).
    #[serde(default)]
    pub sidebar_width: Option<u32>,
    /// Preferred graph pane percentage (`24..=78`).
    #[serde(default)]
    pub graph_split_pct: Option<u32>,
}

/// Severity level for a local diagnostic log entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticLevelDto {
    /// Informational event.
    Info,
    /// Recoverable warning.
    Warn,
    /// Error event.
    Error,
}

impl From<crate::diagnostics::DiagnosticLevel> for DiagnosticLevelDto {
    fn from(value: crate::diagnostics::DiagnosticLevel) -> Self {
        match value {
            crate::diagnostics::DiagnosticLevel::Info => Self::Info,
            crate::diagnostics::DiagnosticLevel::Warn => Self::Warn,
            crate::diagnostics::DiagnosticLevel::Error => Self::Error,
        }
    }
}

/// One sanitized local diagnostic log entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEntryDto {
    /// Unix timestamp in seconds.
    pub timestamp_unix: i64,
    /// Severity level.
    pub level: DiagnosticLevelDto,
    /// Subsystem identifier.
    pub target: String,
    /// Sanitized message text.
    pub message: String,
}

impl From<crate::diagnostics::DiagnosticEntry> for DiagnosticEntryDto {
    fn from(entry: crate::diagnostics::DiagnosticEntry) -> Self {
        Self {
            timestamp_unix: entry.timestamp_unix,
            level: entry.level.into(),
            target: entry.target,
            message: entry.message,
        }
    }
}

/// Summary of the most recent local crash report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CrashReportDto {
    /// Unix timestamp in seconds.
    pub timestamp_unix: i64,
    /// Redacted summary line.
    pub summary: String,
    /// Local path to the crash file.
    pub path: String,
}

impl From<crate::diagnostics::CrashReport> for CrashReportDto {
    fn from(crash: crate::diagnostics::CrashReport) -> Self {
        Self {
            timestamp_unix: crash.timestamp_unix,
            summary: crash.summary,
            path: crash.path,
        }
    }
}

/// Runtime distribution channel detected for this build.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DistributionChannelDto {
    /// Portable Linux AppImage bundle.
    AppImage,
    /// Linux system package (`.deb` / `.rpm`).
    SystemPackage,
    /// Local development build.
    Development,
    /// Future Windows installer (NSIS / MSI).
    WindowsInstaller,
}

impl From<crate::updates::DistributionChannel> for DistributionChannelDto {
    fn from(channel: crate::updates::DistributionChannel) -> Self {
        match channel {
            crate::updates::DistributionChannel::AppImage => Self::AppImage,
            crate::updates::DistributionChannel::SystemPackage => Self::SystemPackage,
            crate::updates::DistributionChannel::Development => Self::Development,
            crate::updates::DistributionChannel::WindowsInstaller => Self::WindowsInstaller,
        }
    }
}

/// Local diagnostics snapshot returned to the Diagnostics & Updates dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSummaryDto {
    /// Application version.
    pub app_version: String,
    /// Operating system identifier.
    pub os: String,
    /// CPU architecture identifier.
    pub arch: String,
    /// Detected distribution channel.
    pub channel: DistributionChannelDto,
    /// Local log directory path, when configured.
    pub log_dir: Option<String>,
    /// Suggested default file path for exporting a diagnostic report.
    pub default_export_path: String,
    /// Always `false`; included explicitly for user transparency.
    pub telemetry_enabled: bool,
    /// Recent sanitized log entries, oldest first.
    pub entries: Vec<DiagnosticEntryDto>,
    /// Most recent captured panic report, if any.
    pub last_crash: Option<CrashReportDto>,
}

/// Outcome classification for an update check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStatusKindDto {
    /// Already on the latest version.
    UpToDate,
    /// A newer version is available.
    Available,
    /// Updates are managed by the OS package manager.
    ManagedByPackageManager,
    /// No release feed URL is configured in this build.
    Unconfigured,
    /// The manifest could not be read or parsed.
    Error,
}

impl From<crate::updates::UpdateStatusKind> for UpdateStatusKindDto {
    fn from(kind: crate::updates::UpdateStatusKind) -> Self {
        match kind {
            crate::updates::UpdateStatusKind::UpToDate => Self::UpToDate,
            crate::updates::UpdateStatusKind::Available => Self::Available,
            crate::updates::UpdateStatusKind::ManagedByPackageManager => {
                Self::ManagedByPackageManager
            }
            crate::updates::UpdateStatusKind::Unconfigured => Self::Unconfigured,
            crate::updates::UpdateStatusKind::Error => Self::Error,
        }
    }
}

/// Structured update check status exposed over IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusDto {
    /// Outcome classification.
    pub status: UpdateStatusKindDto,
    /// Installed application version.
    pub current_version: String,
    /// Latest available version, when known.
    pub latest_version: Option<String>,
    /// Release or download URL, when available.
    pub release_url: Option<String>,
    /// Optional release notes or error detail.
    pub notes: Option<String>,
    /// Unix timestamp in seconds when the check ran.
    pub checked_at: i64,
    /// Distribution channel for this build.
    pub channel: DistributionChannelDto,
    /// Whether this channel supports self-updates.
    pub can_auto_update: bool,
}

impl From<crate::updates::UpdateCheckResult> for UpdateStatusDto {
    fn from(result: crate::updates::UpdateCheckResult) -> Self {
        Self {
            status: result.status.into(),
            current_version: result.current_version,
            latest_version: result.latest_version,
            release_url: result.release_url,
            notes: result.notes,
            checked_at: result.checked_at,
            channel: result.channel.into(),
            can_auto_update: result.can_auto_update,
        }
    }
}

/// Progress phase emitted while downloading and installing a signed update.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateProgressStageDto {
    /// Downloading the signed update artifact.
    Downloading,
    /// Verifying and installing the downloaded artifact.
    Installing,
    /// Installation finished; the app is ready to restart.
    Installed,
}

impl From<crate::updates::UpdateProgressStage> for UpdateProgressStageDto {
    fn from(stage: crate::updates::UpdateProgressStage) -> Self {
        match stage {
            crate::updates::UpdateProgressStage::Downloading => Self::Downloading,
            crate::updates::UpdateProgressStage::Installing => Self::Installing,
            crate::updates::UpdateProgressStage::Installed => Self::Installed,
        }
    }
}

/// Download and installation progress payload streamed over IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressDto {
    /// Current install phase.
    pub stage: UpdateProgressStageDto,
    /// Total bytes downloaded so far.
    pub downloaded_bytes: u64,
    /// Expected artifact size in bytes when provided by the server.
    pub total_bytes: Option<u64>,
}

impl From<crate::updates::UpdateProgress> for UpdateProgressDto {
    fn from(progress: crate::updates::UpdateProgress) -> Self {
        Self {
            stage: progress.stage.into(),
            downloaded_bytes: progress.downloaded_bytes,
            total_bytes: progress.total_bytes,
        }
    }
}

/// One remembered repository tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionTabDto {
    /// Canonical repository root path.
    pub path: String,
    /// Display name of the repository.
    pub name: String,
}

/// Persisted window session of open repository tabs.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SessionDto {
    /// Open repository tabs in tab order.
    pub tabs: Vec<SessionTabDto>,
    /// Canonical path of the active tab, when set.
    pub active_path: Option<String>,
}

/// Repository data area affected by a change event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RepoChangeScope {
    /// Working tree and index status.
    Status,
    /// `HEAD` and branch attachment.
    Head,
    /// Local and remote references and tags.
    Refs,
    /// Stash list.
    Stash,
    /// In-progress operation markers.
    Operations,
    /// Repository-relevant configuration.
    Config,
}

/// Cause of a repository change event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RepoChangeOrigin {
    /// Filesystem watcher observation.
    Watcher,
    /// Completed local operation.
    Operation,
    /// Window focus refresh.
    Focus,
}

/// Typed event emitted when repository state may have changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[tauri_specta(event_name = "repo://changed")]
#[serde(rename_all = "camelCase")]
pub struct RepoChangedEvent {
    /// Repository the change applies to.
    pub repo_id: String,
    /// Affected data scopes.
    pub scopes: Vec<RepoChangeScope>,
    /// Cause of the change notification.
    pub origin: RepoChangeOrigin,
}

fn short_oid(oid: &str) -> String {
    oid.chars().take(7).collect()
}

/// Strategy used when merging a target ref into `HEAD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MergeStrategyDto {
    /// Let Git fast-forward when possible or create a merge commit otherwise.
    Default,
    /// Always create a merge commit (`--no-ff`).
    NoFastForward,
    /// Refuse to merge unless `HEAD` can fast-forward (`--ff-only`).
    FastForwardOnly,
    /// Stage merged changes without committing (`--squash`).
    Squash,
}

impl From<MergeStrategyDto> for MergeStrategy {
    fn from(strategy: MergeStrategyDto) -> Self {
        match strategy {
            MergeStrategyDto::Default => Self::Default,
            MergeStrategyDto::NoFastForward => Self::NoFastForward,
            MergeStrategyDto::FastForwardOnly => Self::FastForwardOnly,
            MergeStrategyDto::Squash => Self::Squash,
        }
    }
}

/// Request to merge a branch, tag or commit into the current branch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MergeRequestDto {
    /// Revision expression or branch name to merge.
    pub target: String,
    /// Merge strategy.
    pub strategy: MergeStrategyDto,
    /// Optional commit message for merge commits.
    pub message: Option<String>,
}

impl From<MergeRequestDto> for MergeRequest {
    fn from(request: MergeRequestDto) -> Self {
        Self {
            target: request.target,
            strategy: MergeStrategy::from(request.strategy),
            message: request.message,
        }
    }
}

/// Request to rebase the current branch onto another ref or commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RebaseRequestDto {
    /// Target revision to rebase onto.
    pub onto: String,
}

impl From<RebaseRequestDto> for RebaseRequest {
    fn from(request: RebaseRequestDto) -> Self {
        Self { onto: request.onto }
    }
}

/// Request to cherry-pick a commit onto `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CherryPickRequestDto {
    /// Commit object id or revision to apply.
    pub commit_oid: String,
    /// Apply changes without creating a commit.
    pub no_commit: bool,
    /// Optional 1-based parent number for merge commits (`-m`).
    pub mainline: Option<u32>,
}

impl From<CherryPickRequestDto> for CherryPickRequest {
    fn from(request: CherryPickRequestDto) -> Self {
        Self {
            commit_oid: request.commit_oid,
            no_commit: request.no_commit,
            mainline: request.mainline,
        }
    }
}

/// Request to revert a commit on top of `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RevertRequestDto {
    /// Commit object id or revision to revert.
    pub commit_oid: String,
    /// Apply inverse changes without creating a commit.
    pub no_commit: bool,
    /// Optional 1-based parent number for merge commits (`-m`).
    pub mainline: Option<u32>,
}

impl From<RevertRequestDto> for RevertRequest {
    fn from(request: RevertRequestDto) -> Self {
        Self {
            commit_oid: request.commit_oid,
            no_commit: request.no_commit,
            mainline: request.mainline,
        }
    }
}

/// Reset mode for `HEAD`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ResetModeDto {
    /// Move `HEAD` only.
    Soft,
    /// Move `HEAD` and reset the index.
    Mixed,
    /// Move `HEAD`, reset the index, and discard working-tree changes.
    Hard,
    /// Move `HEAD`, reset the index, and update files changed between `HEAD`
    /// and target while preserving unrelated local edits.
    Keep,
}

impl From<ResetModeDto> for ResetMode {
    fn from(mode: ResetModeDto) -> Self {
        match mode {
            ResetModeDto::Soft => Self::Soft,
            ResetModeDto::Mixed => Self::Mixed,
            ResetModeDto::Hard => Self::Hard,
            ResetModeDto::Keep => Self::Keep,
        }
    }
}

/// Request to reset `HEAD` to a target commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResetRequestDto {
    /// Target commit id or revision expression.
    pub target: String,
    /// Reset mode (`soft`, `mixed`, `hard`).
    pub mode: ResetModeDto,
}

impl From<ResetRequestDto> for ResetRequest {
    fn from(request: ResetRequestDto) -> Self {
        Self {
            target: request.target,
            mode: ResetMode::from(request.mode),
        }
    }
}

/// Structured outcome of a history operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HistoryOutcomeDto {
    /// Operation finished cleanly.
    Completed,
    /// Operation advanced `HEAD` by fast-forward.
    FastForward,
    /// Already up to date.
    AlreadyUpToDate,
    /// Paused due to merge conflicts.
    Conflicted,
    /// Paused intentionally (for example on an interactive rebase `edit` step).
    Paused,
}

impl From<HistoryOutcome> for HistoryOutcomeDto {
    fn from(outcome: HistoryOutcome) -> Self {
        match outcome {
            HistoryOutcome::Completed => Self::Completed,
            HistoryOutcome::FastForward => Self::FastForward,
            HistoryOutcome::AlreadyUpToDate => Self::AlreadyUpToDate,
            HistoryOutcome::Conflicted => Self::Conflicted,
            HistoryOutcome::Paused => Self::Paused,
        }
    }
}

/// Action applied to a commit during an interactive rebase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum InteractiveRebaseActionDto {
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

impl From<InteractiveRebaseActionDto> for InteractiveRebaseAction {
    fn from(action: InteractiveRebaseActionDto) -> Self {
        match action {
            InteractiveRebaseActionDto::Pick => Self::Pick,
            InteractiveRebaseActionDto::Reword => Self::Reword,
            InteractiveRebaseActionDto::Edit => Self::Edit,
            InteractiveRebaseActionDto::Squash => Self::Squash,
            InteractiveRebaseActionDto::Fixup => Self::Fixup,
            InteractiveRebaseActionDto::Drop => Self::Drop,
        }
    }
}

/// Read-only snapshot used to populate the visual interactive rebase dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRebasePlanDto {
    /// Base ancestor commit kept unchanged.
    pub base_commit: CommitSummaryDto,
    /// Current `HEAD` commit id when the plan was loaded.
    pub head_oid: String,
    /// Commits to rewrite, ordered oldest-first toward `HEAD`.
    pub commits: Vec<CommitSummaryDto>,
    /// Whether the working tree has staged, unstaged, or conflicted changes.
    pub dirty_working_tree: bool,
    /// Whether `base_oid..HEAD` contains merge commits that will be linearized.
    pub has_merge_commits: bool,
}

impl From<InteractiveRebasePlan> for InteractiveRebasePlanDto {
    fn from(plan: InteractiveRebasePlan) -> Self {
        Self {
            base_commit: CommitSummaryDto::from(plan.base_commit),
            head_oid: plan.head_oid,
            commits: plan
                .commits
                .into_iter()
                .map(CommitSummaryDto::from)
                .collect(),
            dirty_working_tree: plan.dirty_working_tree,
            has_merge_commits: plan.has_merge_commits,
        }
    }
}

/// One edited row submitted to an interactive rebase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRebaseItemDto {
    /// Full commit object id.
    pub oid: String,
    /// Desired action for this commit.
    pub action: InteractiveRebaseActionDto,
    /// Replacement message for `reword` or combined message for `squash`.
    pub message: Option<String>,
}

impl From<InteractiveRebaseItemDto> for InteractiveRebaseItem {
    fn from(item: InteractiveRebaseItemDto) -> Self {
        Self {
            oid: item.oid,
            action: InteractiveRebaseAction::from(item.action),
            message: item.message,
        }
    }
}

/// Request to execute a visual interactive rebase on top of `base_oid`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveRebaseRequestDto {
    /// Base ancestor commit id (exclusive lower bound).
    pub base_oid: String,
    /// Ordered list of commit actions (oldest-first).
    pub items: Vec<InteractiveRebaseItemDto>,
}

impl From<InteractiveRebaseRequestDto> for InteractiveRebaseRequest {
    fn from(request: InteractiveRebaseRequestDto) -> Self {
        Self {
            base_oid: request.base_oid,
            items: request
                .items
                .into_iter()
                .map(InteractiveRebaseItem::from)
                .collect(),
        }
    }
}

/// Result returned by history-changing commands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOperationResultDto {
    /// Outcome classification.
    pub outcome: HistoryOutcomeDto,
    /// `HEAD` object id before the operation ran, when known.
    pub previous_head_oid: Option<String>,
    /// `HEAD` object id after the operation ran, when known.
    pub head_oid: Option<String>,
    /// Active operation marker remaining after the command, if any.
    pub operation: Option<RepositoryOperationDto>,
    /// Conflicted paths when `outcome` is `conflicted`.
    pub conflicted_paths: Vec<RawPathDto>,
    /// Safe English summary diagnostic.
    pub message: String,
}

impl From<HistoryOperationResult> for HistoryOperationResultDto {
    fn from(result: HistoryOperationResult) -> Self {
        Self {
            outcome: HistoryOutcomeDto::from(result.outcome),
            previous_head_oid: result.previous_head_oid,
            head_oid: result.head_oid,
            operation: result.operation.map(RepositoryOperationDto::from),
            conflicted_paths: result
                .conflicted_paths
                .iter()
                .map(RawPathDto::from)
                .collect(),
            message: result.message,
        }
    }
}

/// One entry from the `HEAD` reflog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReflogEntryDto {
    /// Zero-based position in `logs/HEAD` (0 is newest).
    pub index: u32,
    /// Git reflog selector (`HEAD@{index}`).
    pub selector: String,
    /// Previous object id, or `None` for the initial entry.
    pub old_oid: Option<String>,
    /// New object id after this transition.
    pub new_oid: String,
    /// Short display prefix of `newOid`.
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

impl From<ReflogEntry> for ReflogEntryDto {
    fn from(entry: ReflogEntry) -> Self {
        Self {
            index: entry.index,
            selector: entry.selector,
            old_oid: entry.old_oid,
            new_oid: entry.new_oid,
            short_oid: entry.short_oid,
            committer_name: entry.committer_name,
            committer_email: entry.committer_email,
            timestamp: entry.timestamp,
            message: entry.message,
        }
    }
}

/// Classification of an index conflict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ConflictKindDto {
    /// Both sides modified the file.
    BothModified,
    /// Both sides added the file.
    BothAdded,
    /// Deleted by ours, modified by theirs.
    DeletedByUs,
    /// Modified by ours, deleted by theirs.
    DeletedByThem,
    /// Deleted by both sides.
    BothDeleted,
    /// Added by ours only.
    AddedByUs,
    /// Added by theirs only.
    AddedByThem,
    /// Any other stage combination.
    Other,
}

impl From<ConflictKind> for ConflictKindDto {
    fn from(kind: ConflictKind) -> Self {
        match kind {
            ConflictKind::BothModified => Self::BothModified,
            ConflictKind::BothAdded => Self::BothAdded,
            ConflictKind::DeletedByUs => Self::DeletedByUs,
            ConflictKind::DeletedByThem => Self::DeletedByThem,
            ConflictKind::BothDeleted => Self::BothDeleted,
            ConflictKind::AddedByUs => Self::AddedByUs,
            ConflictKind::AddedByThem => Self::AddedByThem,
            ConflictKind::Other => Self::Other,
        }
    }
}

/// Content and metadata for one conflict stage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConflictStageContentDto {
    /// Blob object id.
    pub oid: String,
    /// Git file mode.
    pub mode: u32,
    /// Decoded UTF-8 text content, or `None` for binary stages.
    pub content: Option<String>,
    /// Whether the stage appears to be binary.
    pub is_binary: bool,
    /// Whether invalid UTF-8 sequences were replaced lossily.
    pub encoding_lossy: bool,
    /// Whether the stage was truncated at the byte cap.
    pub truncated: bool,
    /// Total byte length of the blob.
    pub byte_len: u64,
}

impl From<ConflictStageContent> for ConflictStageContentDto {
    fn from(stage: ConflictStageContent) -> Self {
        Self {
            oid: stage.oid,
            mode: stage.mode,
            content: stage.content,
            is_binary: stage.is_binary,
            encoding_lossy: stage.encoding_lossy,
            truncated: stage.truncated,
            byte_len: stage.byte_len,
        }
    }
}

/// One parsed conflict-marker hunk in the working-tree file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConflictHunkDto {
    /// Deterministic hunk identifier.
    pub id: String,
    /// 1-based start line number.
    pub start_line: u32,
    /// 1-based end line number.
    pub end_line: u32,
    /// Label following `<<<<<<<`.
    pub ours_label: String,
    /// Label following `>>>>>>>`.
    pub theirs_label: String,
    /// Lines from the `ours` section.
    pub ours_lines: Vec<String>,
    /// Optional lines from the `diff3` base section.
    pub base_lines: Option<Vec<String>>,
    /// Lines from the `theirs` section.
    pub theirs_lines: Vec<String>,
}

impl From<ConflictHunk> for ConflictHunkDto {
    fn from(hunk: ConflictHunk) -> Self {
        Self {
            id: hunk.id,
            start_line: hunk.start_line,
            end_line: hunk.end_line,
            ours_label: hunk.ours_label,
            theirs_label: hunk.theirs_label,
            ours_lines: hunk.ours_lines,
            base_lines: hunk.base_lines,
            theirs_lines: hunk.theirs_lines,
        }
    }
}

/// Three-way inspection snapshot for a conflicted file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConflictFileDto {
    /// Raw repository-relative path.
    pub path: RawPathDto,
    /// Classified conflict kind.
    pub kind: ConflictKindDto,
    /// Common base stage (stage 1).
    pub base: Option<ConflictStageContentDto>,
    /// Local ours stage (stage 2).
    pub ours: Option<ConflictStageContentDto>,
    /// Incoming theirs stage (stage 3).
    pub theirs: Option<ConflictStageContentDto>,
    /// Working-tree file content when present and textual.
    pub working_tree: Option<String>,
    /// Whether the working-tree file exists.
    pub working_tree_exists: bool,
    /// Whether the working-tree file is binary.
    pub working_tree_is_binary: bool,
    /// Whether invalid UTF-8 bytes were replaced lossily.
    pub working_tree_encoding_lossy: bool,
    /// Whether the working-tree file was truncated.
    pub working_tree_truncated: bool,
    /// Total byte length of the working-tree file.
    pub working_tree_byte_len: u64,
    /// Whether conflict markers were found.
    pub has_conflict_markers: bool,
    /// Parsed conflict hunks in source order.
    pub hunks: Vec<ConflictHunkDto>,
}

impl From<ConflictFile> for ConflictFileDto {
    fn from(file: ConflictFile) -> Self {
        Self {
            path: RawPathDto::from(&file.path),
            kind: ConflictKindDto::from(file.kind),
            base: file.base.map(ConflictStageContentDto::from),
            ours: file.ours.map(ConflictStageContentDto::from),
            theirs: file.theirs.map(ConflictStageContentDto::from),
            working_tree: file.working_tree,
            working_tree_exists: file.working_tree_exists,
            working_tree_is_binary: file.working_tree_is_binary,
            working_tree_encoding_lossy: file.working_tree_encoding_lossy,
            working_tree_truncated: file.working_tree_truncated,
            working_tree_byte_len: file.working_tree_byte_len,
            has_conflict_markers: file.has_conflict_markers,
            hunks: file.hunks.into_iter().map(ConflictHunkDto::from).collect(),
        }
    }
}

/// Resolution strategy chosen for a conflicted file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ConflictResolutionKindDto {
    /// Keep `ours` (stage 2), or remove if absent.
    Ours,
    /// Keep `theirs` (stage 3), or remove if absent.
    Theirs,
    /// Write custom merged text content and stage.
    CustomContent,
    /// Mark current working-tree state (or absence) as resolved.
    MarkResolved,
}

/// Request to resolve one conflicted file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResolveConflictRequestDto {
    /// Raw path of the conflicted file.
    pub path: RawPathDto,
    /// Resolution strategy.
    pub resolution: ConflictResolutionKindDto,
    /// Merged text content used when `resolution` is `customContent`.
    pub content: Option<String>,
}

impl ResolveConflictRequestDto {
    /// Decodes and converts the request into the core domain model.
    ///
    /// # Errors
    ///
    /// Returns `invalid_path` when `path` is malformed or `invalid_operation`
    /// when `customContent` is missing `content`.
    pub fn into_core(self) -> Result<ResolveConflictRequest, CommandError> {
        let path = self.path.decode()?;
        let resolution = match self.resolution {
            ConflictResolutionKindDto::Ours => ConflictResolution::Ours,
            ConflictResolutionKindDto::Theirs => ConflictResolution::Theirs,
            ConflictResolutionKindDto::CustomContent => {
                let content = self.content.ok_or_else(|| {
                    CommandError::from_engine(EngineError::InvalidOperation(
                        "custom conflict resolution requires content".to_owned(),
                    ))
                })?;
                ConflictResolution::CustomContent { content }
            }
            ConflictResolutionKindDto::MarkResolved => ConflictResolution::MarkResolved,
        };
        Ok(ResolveConflictRequest { path, resolution })
    }
}

/// Request payload to initialize a new Git repository.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InitRepositoryDto {
    /// Destination directory path.
    pub path: RawPathDto,
    /// Optional initial branch name (defaults to Git's default, typically `main`).
    #[serde(default)]
    pub initial_branch: Option<String>,
}

/// Request payload to clone a Git repository.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CloneRepositoryDto {
    /// Remote repository URL or local path.
    pub url: String,
    /// Destination directory for the cloned working tree.
    pub destination: RawPathDto,
    /// Optional branch or tag name to check out.
    #[serde(default)]
    pub branch: Option<String>,
    /// Optional shallow clone depth.
    #[serde(default)]
    pub depth: Option<u32>,
}

/// One commit touching a file (following renames).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryEntryDto {
    /// Commit metadata.
    pub commit: CommitSummaryDto,
    /// File path as recorded in this commit.
    pub path: RawPathDto,
    /// Previous path when the file was renamed or copied in this commit.
    pub previous_path: Option<RawPathDto>,
    /// Change kind recorded for the file.
    pub status: FileChangeKindDto,
}

impl From<FileHistoryEntry> for FileHistoryEntryDto {
    fn from(entry: FileHistoryEntry) -> Self {
        Self {
            commit: entry.commit.into(),
            path: RawPathDto::from(&entry.path),
            previous_path: entry.previous_path.as_ref().map(RawPathDto::from),
            status: entry.status.into(),
        }
    }
}

/// Paginated file history response.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileHistoryPageDto {
    /// History entries, newest first.
    pub entries: Vec<FileHistoryEntryDto>,
    /// Next offset when more entries are available.
    pub next_offset: Option<u32>,
}

impl From<FileHistoryPage> for FileHistoryPageDto {
    fn from(page: FileHistoryPage) -> Self {
        Self {
            entries: page
                .entries
                .into_iter()
                .map(FileHistoryEntryDto::from)
                .collect(),
            next_offset: page.next_offset,
        }
    }
}

/// One annotated line from `git blame --porcelain`.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BlameLineDto {
    /// 1-based line number.
    pub line_number: u32,
    /// Full commit object id (or zeroes for uncommitted edits).
    pub commit_oid: String,
    /// Abbreviated commit object id.
    pub short_oid: String,
    /// Author name.
    pub author_name: String,
    /// Author email.
    pub author_email: String,
    /// Author Unix timestamp in seconds.
    pub authored_at: i64,
    /// Commit summary line.
    pub summary: String,
    /// Whether this commit is a blame boundary commit.
    pub is_boundary: bool,
    /// Whether this line has uncommitted local edits.
    pub is_uncommitted: bool,
    /// Line text content.
    pub content: String,
}

impl From<BlameLine> for BlameLineDto {
    fn from(line: BlameLine) -> Self {
        Self {
            line_number: line.line_number,
            commit_oid: line.commit_oid,
            short_oid: line.short_oid,
            author_name: line.author_name,
            author_email: line.author_email,
            authored_at: line.authored_at,
            summary: line.summary,
            is_boundary: line.is_boundary,
            is_uncommitted: line.is_uncommitted,
            content: line.content,
        }
    }
}

/// Blame response for a single file.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileBlameDto {
    /// Blamed file path.
    pub path: RawPathDto,
    /// Optional blamed revision (`None` means working tree).
    pub revision: Option<String>,
    /// Annotated lines in file order.
    pub lines: Vec<BlameLineDto>,
    /// Whether the file is binary.
    pub is_binary: bool,
    /// Whether blame output was truncated by limits.
    pub truncated: bool,
    /// Whether any line contained non-UTF-8 bytes decoded lossily.
    pub encoding_lossy: bool,
    /// Whether this path currently exists as a tracked file in the working tree.
    pub worktree_available: bool,
}

impl From<FileBlame> for FileBlameDto {
    fn from(blame: FileBlame) -> Self {
        Self {
            path: RawPathDto::from(&blame.path),
            revision: blame.revision,
            lines: blame.lines.into_iter().map(BlameLineDto::from).collect(),
            is_binary: blame.is_binary,
            truncated: blame.truncated,
            encoding_lossy: blame.encoding_lossy,
            worktree_available: blame.worktree_available,
        }
    }
}

/// Cryptographic signing format configured via `gpg.format`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SigningFormatDto {
    /// OpenPGP / GPG.
    OpenPgp,
    /// OpenSSH.
    Ssh,
    /// X.509 / S/MIME.
    X509,
}

impl From<rametto_core::SigningFormat> for SigningFormatDto {
    fn from(format: rametto_core::SigningFormat) -> Self {
        match format {
            rametto_core::SigningFormat::OpenPgp => Self::OpenPgp,
            rametto_core::SigningFormat::Ssh => Self::Ssh,
            rametto_core::SigningFormat::X509 => Self::X509,
        }
    }
}

impl From<SigningFormatDto> for rametto_core::SigningFormat {
    fn from(format: SigningFormatDto) -> Self {
        match format {
            SigningFormatDto::OpenPgp => Self::OpenPgp,
            SigningFormatDto::Ssh => Self::Ssh,
            SigningFormatDto::X509 => Self::X509,
        }
    }
}

/// Verification outcome mapped from Git's `%G?` placeholder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignatureStatusDto {
    /// No cryptographic signature.
    Unsigned,
    /// Valid signature with trusted key.
    Good,
    /// Invalid or tampered signature.
    Bad,
    /// Valid signature with unknown key validity.
    GoodUnknownValidity,
    /// Valid signature that has expired.
    GoodExpired,
    /// Valid signature made by an expired key.
    GoodExpiredKey,
    /// Valid signature made by a revoked key.
    GoodRevokedKey,
    /// Signature present, but could not be verified locally.
    CannotVerify,
}

impl From<rametto_core::SignatureStatus> for SignatureStatusDto {
    fn from(status: rametto_core::SignatureStatus) -> Self {
        match status {
            rametto_core::SignatureStatus::Unsigned => Self::Unsigned,
            rametto_core::SignatureStatus::Good => Self::Good,
            rametto_core::SignatureStatus::Bad => Self::Bad,
            rametto_core::SignatureStatus::GoodUnknownValidity => Self::GoodUnknownValidity,
            rametto_core::SignatureStatus::GoodExpired => Self::GoodExpired,
            rametto_core::SignatureStatus::GoodExpiredKey => Self::GoodExpiredKey,
            rametto_core::SignatureStatus::GoodRevokedKey => Self::GoodRevokedKey,
            rametto_core::SignatureStatus::CannotVerify => Self::CannotVerify,
        }
    }
}

/// Signature verification metadata for a single commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitSignatureDto {
    /// Verification status.
    pub status: SignatureStatusDto,
    /// Detected signing format, when signed.
    pub format: Option<SigningFormatDto>,
    /// Signer name/identity reported by Git.
    pub signer: Option<String>,
    /// Key ID used to sign.
    pub key: Option<String>,
    /// Primary key fingerprint.
    pub fingerprint: Option<String>,
    /// Trust level string reported by Git.
    pub trust_level: Option<String>,
    /// Bounded raw verification message.
    pub raw_output: Option<String>,
}

impl From<rametto_core::CommitSignature> for CommitSignatureDto {
    fn from(signature: rametto_core::CommitSignature) -> Self {
        Self {
            status: signature.status.into(),
            format: signature.format.map(SigningFormatDto::from),
            signer: signature.signer,
            key: signature.key,
            fingerprint: signature.fingerprint,
            trust_level: signature.trust_level,
            raw_output: signature.raw_output,
        }
    }
}

/// Discovered local signing key (public metadata only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalSigningKeyDto {
    /// Key format (`openPgp` or `ssh`).
    pub format: SigningFormatDto,
    /// Value suitable for `user.signingkey`.
    pub value: String,
    /// Human-readable display label.
    pub label: String,
}

impl From<rametto_core::LocalSigningKey> for LocalSigningKeyDto {
    fn from(key: rametto_core::LocalSigningKey) -> Self {
        Self {
            format: key.format.into(),
            value: key.value,
            label: key.label,
        }
    }
}

/// Git configuration write scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ConfigScopeDto {
    /// Repository-local `.git/config`.
    Local,
    /// User-global `~/.gitconfig`.
    Global,
}

impl From<ConfigScopeDto> for rametto_core::ConfigScope {
    fn from(scope: ConfigScopeDto) -> Self {
        match scope {
            ConfigScopeDto::Local => Self::Local,
            ConfigScopeDto::Global => Self::Global,
        }
    }
}

/// Snapshot of local and effective Git identity and signing configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryGitConfigDto {
    /// Repository-local `user.name`.
    pub local_user_name: Option<String>,
    /// Repository-local `user.email`.
    pub local_user_email: Option<String>,
    /// Effective `user.name`.
    pub effective_user_name: Option<String>,
    /// Effective `user.email`.
    pub effective_user_email: Option<String>,
    /// Repository-local `gpg.format`.
    pub local_signing_format: Option<SigningFormatDto>,
    /// Effective `gpg.format`.
    pub effective_signing_format: SigningFormatDto,
    /// Repository-local `user.signingkey`.
    pub local_signing_key: Option<String>,
    /// Effective `user.signingkey`.
    pub effective_signing_key: Option<String>,
    /// Repository-local `commit.gpgsign`.
    pub local_commit_gpgsign: Option<bool>,
    /// Effective `commit.gpgsign`.
    pub effective_commit_gpgsign: bool,
    /// Repository-local `tag.gpgSign`.
    pub local_tag_gpgsign: Option<bool>,
    /// Effective `tag.gpgSign`.
    pub effective_tag_gpgsign: bool,
    /// Repository-local `gpg.ssh.allowedSignersFile`.
    pub local_ssh_allowed_signers: Option<String>,
    /// Effective `gpg.ssh.allowedSignersFile`.
    pub effective_ssh_allowed_signers: Option<String>,
    /// Best-effort list of locally available signing keys.
    pub discovered_keys: Vec<LocalSigningKeyDto>,
}

impl From<rametto_core::RepositoryGitConfig> for RepositoryGitConfigDto {
    fn from(config: rametto_core::RepositoryGitConfig) -> Self {
        Self {
            local_user_name: config.local_user_name,
            local_user_email: config.local_user_email,
            effective_user_name: config.effective_user_name,
            effective_user_email: config.effective_user_email,
            local_signing_format: config.local_signing_format.map(SigningFormatDto::from),
            effective_signing_format: config.effective_signing_format.into(),
            local_signing_key: config.local_signing_key,
            effective_signing_key: config.effective_signing_key,
            local_commit_gpgsign: config.local_commit_gpgsign,
            effective_commit_gpgsign: config.effective_commit_gpgsign,
            local_tag_gpgsign: config.local_tag_gpgsign,
            effective_tag_gpgsign: config.effective_tag_gpgsign,
            local_ssh_allowed_signers: config.local_ssh_allowed_signers,
            effective_ssh_allowed_signers: config.effective_ssh_allowed_signers,
            discovered_keys: config
                .discovered_keys
                .into_iter()
                .map(LocalSigningKeyDto::from)
                .collect(),
        }
    }
}

/// Request to update Git identity and signing keys for a scope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRepositoryGitConfigDto {
    /// Target Git configuration scope.
    pub scope: ConfigScopeDto,
    /// Value for `user.name`.
    pub user_name: Option<String>,
    /// Value for `user.email`.
    pub user_email: Option<String>,
    /// Value for `gpg.format`.
    pub signing_format: Option<SigningFormatDto>,
    /// Value for `user.signingkey`.
    pub signing_key: Option<String>,
    /// Value for `commit.gpgsign`.
    pub commit_gpgsign: Option<bool>,
    /// Value for `tag.gpgSign`.
    pub tag_gpgsign: Option<bool>,
    /// Value for `gpg.ssh.allowedSignersFile`.
    pub ssh_allowed_signers: Option<String>,
}

impl From<UpdateRepositoryGitConfigDto> for rametto_core::UpdateRepositoryGitConfigRequest {
    fn from(request: UpdateRepositoryGitConfigDto) -> Self {
        Self {
            scope: request.scope.into(),
            user_name: request.user_name,
            user_email: request.user_email,
            signing_format: request
                .signing_format
                .map(rametto_core::SigningFormat::from),
            signing_key: request.signing_key,
            commit_gpgsign: request.commit_gpgsign,
            tag_gpgsign: request.tag_gpgsign,
            ssh_allowed_signers: request.ssh_allowed_signers,
        }
    }
}

/// Summary of a single Git worktree sent across IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeInfoDto {
    /// Filesystem path of the worktree root.
    pub path: RawPathDto,
    /// Folder basename used for compact display.
    pub name: String,
    /// Full 40-hex `HEAD` object id, when available.
    pub head_oid: Option<String>,
    /// Abbreviated `HEAD` object id, when available.
    pub short_oid: Option<String>,
    /// Checked-out local branch short name, if any.
    pub branch: Option<String>,
    /// Whether this is the primary (main) worktree.
    pub is_main: bool,
    /// Whether this matches the currently open repository tab.
    pub is_current: bool,
    /// Whether this worktree is bare.
    pub is_bare: bool,
    /// Whether `HEAD` is detached in this worktree.
    pub is_detached: bool,
    /// Whether this worktree is locked.
    pub is_locked: bool,
    /// Optional lock reason recorded by Git.
    pub lock_reason: Option<String>,
    /// Whether this worktree directory is missing or eligible for pruning.
    pub is_prunable: bool,
    /// Optional prune reason recorded by Git.
    pub prune_reason: Option<String>,
}

impl From<rametto_core::WorktreeInfo> for WorktreeInfoDto {
    fn from(info: rametto_core::WorktreeInfo) -> Self {
        Self {
            path: RawPathDto::from(&info.path),
            name: info.name,
            head_oid: info.head_oid,
            short_oid: info.short_oid,
            branch: info.branch,
            is_main: info.is_main,
            is_current: info.is_current,
            is_bare: info.is_bare,
            is_detached: info.is_detached,
            is_locked: info.is_locked,
            lock_reason: info.lock_reason,
            is_prunable: info.is_prunable,
            prune_reason: info.prune_reason,
        }
    }
}

/// Branch checkout mode when adding a new linked worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorktreeBranchModeDto {
    /// Check out an existing local branch.
    Existing {
        /// Existing local branch name.
        branch: String,
    },
    /// Create a new local branch at `startPoint` (or `HEAD`).
    NewBranch {
        /// New local branch name.
        branch: String,
        /// Optional starting revision.
        #[serde(rename = "startPoint")]
        start_point: Option<String>,
    },
    /// Check out a detached `HEAD`.
    Detached {
        /// Optional target revision.
        target: Option<String>,
    },
}

impl From<WorktreeBranchModeDto> for rametto_core::WorktreeBranchMode {
    fn from(mode: WorktreeBranchModeDto) -> Self {
        match mode {
            WorktreeBranchModeDto::Existing { branch } => Self::Existing { branch },
            WorktreeBranchModeDto::NewBranch {
                branch,
                start_point,
            } => Self::NewBranch {
                branch,
                start_point,
            },
            WorktreeBranchModeDto::Detached { target } => Self::Detached { target },
        }
    }
}

/// Request payload for adding a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddWorktreeRequestDto {
    /// Destination directory path for the new worktree.
    pub path: RawPathDto,
    /// Branch/HEAD checkout mode.
    pub mode: WorktreeBranchModeDto,
}

impl AddWorktreeRequestDto {
    /// Converts the IPC payload into the core domain request.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when `path` cannot be base64-decoded.
    pub fn into_core(self) -> Result<rametto_core::AddWorktreeRequest, CommandError> {
        Ok(rametto_core::AddWorktreeRequest {
            path: self.path.decode()?,
            mode: self.mode.into(),
        })
    }
}

/// Request payload for removing a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoveWorktreeRequestDto {
    /// Path of the linked worktree to remove.
    pub path: RawPathDto,
    /// Force removal even with uncommitted or untracked files.
    pub force: bool,
}

impl RemoveWorktreeRequestDto {
    /// Converts the IPC payload into the core domain request.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when `path` cannot be base64-decoded.
    pub fn into_core(self) -> Result<rametto_core::RemoveWorktreeRequest, CommandError> {
        Ok(rametto_core::RemoveWorktreeRequest {
            path: self.path.decode()?,
            force: self.force,
        })
    }
}

/// Request payload for locking a linked worktree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LockWorktreeRequestDto {
    /// Path of the linked worktree to lock.
    pub path: RawPathDto,
    /// Optional lock reason.
    pub reason: Option<String>,
}

impl LockWorktreeRequestDto {
    /// Converts the IPC payload into the core domain request.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when `path` cannot be base64-decoded.
    pub fn into_core(self) -> Result<rametto_core::LockWorktreeRequest, CommandError> {
        Ok(rametto_core::LockWorktreeRequest {
            path: self.path.decode()?,
            reason: self.reason,
        })
    }
}

/// Synchronization status of a Git submodule sent across IPC.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SubmoduleStatusKindDto {
    /// Aligned with the commit recorded by the superproject.
    Clean,
    /// Not yet initialized.
    Uninitialized,
    /// Checked out at a different commit than recorded by the superproject.
    Modified,
    /// In a merge conflict state.
    Conflicted,
}

impl From<rametto_core::SubmoduleStatusKind> for SubmoduleStatusKindDto {
    fn from(kind: rametto_core::SubmoduleStatusKind) -> Self {
        match kind {
            rametto_core::SubmoduleStatusKind::Clean => Self::Clean,
            rametto_core::SubmoduleStatusKind::Uninitialized => Self::Uninitialized,
            rametto_core::SubmoduleStatusKind::Modified => Self::Modified,
            rametto_core::SubmoduleStatusKind::Conflicted => Self::Conflicted,
        }
    }
}

/// Summary of a single Git submodule sent across IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SubmoduleInfoDto {
    /// Display name (relative path).
    pub name: String,
    /// Repository-relative submodule path.
    pub path: RawPathDto,
    /// Absolute filesystem path to the submodule directory.
    pub absolute_path: RawPathDto,
    /// Full 40-hex commit object id.
    pub oid: String,
    /// Abbreviated commit object id.
    pub short_oid: String,
    /// Optional tag/branch description reported by Git.
    pub describe: Option<String>,
    /// Synchronization status.
    pub status: SubmoduleStatusKindDto,
    /// Whether the initialized submodule has uncommitted working-tree changes.
    pub is_dirty: bool,
}

impl From<rametto_core::SubmoduleInfo> for SubmoduleInfoDto {
    fn from(info: rametto_core::SubmoduleInfo) -> Self {
        Self {
            name: info.name,
            path: RawPathDto::from(&info.path),
            absolute_path: RawPathDto::from(&info.absolute_path),
            oid: info.oid,
            short_oid: info.short_oid,
            describe: info.describe,
            status: info.status.into(),
            is_dirty: info.is_dirty,
        }
    }
}

/// Request payload for initializing and/or updating submodules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSubmodulesRequestDto {
    /// Repository-relative submodule paths (empty updates all submodules).
    pub paths: Vec<RawPathDto>,
    /// Pass `--init` to initialize uninitialized submodules.
    pub init: bool,
    /// Pass `--recursive` to update nested submodules.
    pub recursive: bool,
}

impl UpdateSubmodulesRequestDto {
    /// Converts the IPC payload into the core domain request.
    ///
    /// # Errors
    ///
    /// Returns [`CommandError`] when any path cannot be base64-decoded.
    pub fn into_core(self) -> Result<rametto_core::UpdateSubmodulesRequest, CommandError> {
        let mut paths = Vec::with_capacity(self.paths.len());
        for path in self.paths {
            paths.push(path.decode()?);
        }
        Ok(rametto_core::UpdateSubmodulesRequest {
            paths,
            init: self.init,
            recursive: self.recursive,
        })
    }
}

/// External desktop target for opening a linked worktree or submodule directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ExternalDirectoryTargetDto {
    /// Launch a terminal emulator inside the directory.
    Terminal,
    /// Reveal the directory in the system file manager.
    FileManager,
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn raw_path_round_trips_non_utf8_bytes() {
        let raw = RawPath::from_bytes(vec![b'c', b'a', b'f', 0xe9, b'.', b't', b'x', b't']);
        let dto = RawPathDto::from(&raw);
        assert!(dto.display.contains('\u{fffd}'));
        assert_eq!(dto.decode().expect("decode"), raw);
    }

    #[test]
    fn raw_path_rejects_invalid_base64() {
        let dto = RawPathDto {
            display: "bad".to_owned(),
            bytes_base64: "***".to_owned(),
        };
        let error = dto.decode().expect_err("must fail");
        assert_eq!(error.code, crate::error::CommandErrorCode::InvalidPath);
    }

    #[test]
    fn head_dto_distinguishes_unborn_detached_and_branch() {
        let unborn = HeadDto::from(HeadInfo {
            oid: None,
            target: HeadTarget::Branch {
                name: "main".to_owned(),
            },
        });
        assert!(unborn.unborn);
        assert!(!unborn.detached);
        assert_eq!(unborn.branch.as_deref(), Some("main"));

        let detached = HeadDto::from(HeadInfo {
            oid: Some("1234567890abcdef".to_owned()),
            target: HeadTarget::Detached,
        });
        assert!(detached.detached);
        assert!(!detached.unborn);
        assert_eq!(detached.branch, None);
        assert_eq!(detached.short_oid.as_deref(), Some("1234567"));
    }

    #[test]
    fn log_page_encodes_cursor() {
        let cursor = rametto_core::LogCursor {
            version: rametto_core::LOG_CURSOR_VERSION,
            offset: 2,
            lanes: vec![Some("abc".to_owned()), None],
        };
        let page = LogPage {
            commits: Vec::new(),
            next_cursor: Some(cursor.clone()),
        };
        let dto = CommitLogPageDto::from(page);
        let encoded = dto.next_cursor.expect("encoded cursor");
        assert_eq!(rametto_core::LogCursor::decode(&encoded).unwrap(), cursor);
    }

    #[test]
    fn commit_filter_dtos_serialize_camel_case_shape() {
        let req = CommitFilterRequestDto {
            text: Some("feat".to_owned()),
            author: Some("Alice".to_owned()),
            path: Some("src/main.rs".to_owned()),
            pickaxe: Some("needle".to_owned()),
            scope: Some(LogScopeDto::Head),
            offset: 10,
            limit: 25,
        };
        let req_json = serde_json::to_value(&req).expect("serialize request");
        assert_eq!(req_json["text"], "feat");
        assert_eq!(req_json["author"], "Alice");
        assert_eq!(req_json["path"], "src/main.rs");
        assert_eq!(req_json["pickaxe"], "needle");
        assert_eq!(req_json["scope"], "head");
        assert_eq!(req_json["offset"], 10);
        assert_eq!(req_json["limit"], 25);

        let page = FilteredCommitsPageDto {
            commits: Vec::new(),
            next_offset: Some(35),
        };
        let page_json = serde_json::to_value(&page).expect("serialize page");
        assert_eq!(page_json["nextOffset"], 35);
    }

    #[test]
    fn changed_event_uses_expected_name_and_shape() {
        assert_eq!(RepoChangedEvent::NAME, "repo://changed");
        let event = RepoChangedEvent {
            repo_id: "repo-1".to_owned(),
            scopes: vec![RepoChangeScope::Head, RepoChangeScope::Status],
            origin: RepoChangeOrigin::Operation,
        };
        let json = serde_json::to_value(&event).expect("serialize");
        assert_eq!(json["repoId"], "repo-1");
        assert_eq!(json["scopes"][0], "head");
        assert_eq!(json["origin"], "operation");
    }

    #[test]
    fn settings_dto_serializes_optional_preferences() {
        let settings = AppSettingsDto {
            locale: Some(UiLocaleDto::It),
            theme: Some(ThemePreferenceDto::Dark),
            density: Some(DensityDto::Compact),
            palette: Some(ColorPaletteDto::Cobalt),
            check_for_updates: Some(true),
            inspector_layout: Some(InspectorLayoutDto::Right),
            sidebar_width: Some(260),
            graph_split_pct: Some(55),
        };
        let json = serde_json::to_value(&settings).expect("serialize");
        assert_eq!(json["locale"], "it");
        assert_eq!(json["theme"], "dark");
        assert_eq!(json["density"], "compact");
        assert_eq!(json["palette"], "cobalt");
        assert_eq!(json["checkForUpdates"], true);
        assert_eq!(json["inspectorLayout"], "right");
        assert_eq!(json["sidebarWidth"], 260);
        assert_eq!(json["graphSplitPct"], 55);
        assert_eq!(UiLocaleDto::parse("it"), Some(UiLocaleDto::It));
        assert_eq!(UiLocaleDto::parse("es"), Some(UiLocaleDto::Es));
        assert_eq!(UiLocaleDto::parse("fr"), Some(UiLocaleDto::Fr));
        assert_eq!(ThemePreferenceDto::parse("system"), None);
        assert_eq!(
            ColorPaletteDto::parse("copper"),
            Some(ColorPaletteDto::Copper)
        );
        assert_eq!(ColorPaletteDto::parse("unknown"), None);
    }

    #[test]
    fn update_dtos_serialize_camel_case_shape() {
        let status = UpdateStatusDto {
            status: UpdateStatusKindDto::Available,
            current_version: "0.2.0".to_owned(),
            latest_version: Some("0.2.1".to_owned()),
            release_url: Some("https://github.com/gmstyle/rametto/releases/tag/v0.2.1".to_owned()),
            notes: Some("Highlights".to_owned()),
            checked_at: 1_700_000_000,
            channel: DistributionChannelDto::AppImage,
            can_auto_update: true,
        };
        let status_json = serde_json::to_value(status).expect("serialize status");
        assert_eq!(status_json["status"], "available");
        assert_eq!(status_json["currentVersion"], "0.2.0");
        assert_eq!(status_json["latestVersion"], "0.2.1");
        assert_eq!(
            status_json["releaseUrl"],
            "https://github.com/gmstyle/rametto/releases/tag/v0.2.1"
        );
        assert_eq!(status_json["checkedAt"], 1_700_000_000);
        assert_eq!(status_json["channel"], "appImage");
        assert_eq!(status_json["canAutoUpdate"], true);

        let progress = UpdateProgressDto {
            stage: UpdateProgressStageDto::Downloading,
            downloaded_bytes: 512,
            total_bytes: Some(1024),
        };
        let progress_json = serde_json::to_value(progress).expect("serialize progress");
        assert_eq!(progress_json["stage"], "downloading");
        assert_eq!(progress_json["downloadedBytes"], 512);
        assert_eq!(progress_json["totalBytes"], 1024);
    }

    #[test]
    fn session_dto_round_trips_camel_case_shape() {
        let dto = SessionDto {
            tabs: vec![SessionTabDto {
                path: "/repo".to_owned(),
                name: "repo".to_owned(),
            }],
            active_path: Some("/repo".to_owned()),
        };
        let json = serde_json::to_value(&dto).expect("serialize");
        assert_eq!(json["tabs"][0]["path"], "/repo");
        assert_eq!(json["activePath"], "/repo");
    }

    #[test]
    fn log_row_dto_includes_graph_geometry() {
        let row = LogRow {
            commit: CommitSummary {
                oid: "abc".to_owned(),
                short_oid: "abc".to_owned(),
                parent_oids: vec!["p1".to_owned(), "p2".to_owned()],
                summary: "merge".to_owned(),
                message: "merge".to_owned(),
                author_name: "Ada".to_owned(),
                author_email: "ada@example.test".to_owned(),
                authored_at: 1,
                committed_at: 1,
            },
            lane: 1,
            graph: GraphGeometry {
                lane: 1,
                lane_count: 3,
                lanes_before: vec![0, 1],
                lanes_after: vec![0, 1, 2],
                parent_lanes: vec![0, 2],
            },
        };
        let dto = LogRowDto::from(row);
        assert_eq!(dto.graph.lane_count, 3);
        assert_eq!(dto.graph.parent_lanes, vec![0, 2]);
    }

    #[test]
    fn sync_dtos_serialize_camel_case_shape() {
        let state = RepositoryStateDto::from(RepositoryState {
            head: HeadInfo {
                oid: Some("abc".to_owned()),
                target: HeadTarget::Branch {
                    name: "main".to_owned(),
                },
            },
            operation: None,
            tracking: Some(BranchTracking {
                upstream: "origin/main".to_owned(),
                remote: "origin".to_owned(),
                ahead: 2,
                behind: 1,
            }),
        });
        let json = serde_json::to_value(&state).expect("serialize state");
        assert_eq!(json["tracking"]["upstream"], "origin/main");
        assert_eq!(json["tracking"]["ahead"], 2);
        assert_eq!(json["tracking"]["behind"], 1);

        let remote = RemoteDto::from(RemoteInfo {
            name: "origin".to_owned(),
            fetch_url: "https://example.com/r.git".to_owned(),
            push_url: None,
        });
        let remote_json = serde_json::to_value(&remote).expect("serialize remote");
        assert_eq!(remote_json["fetchUrl"], "https://example.com/r.git");
        assert!(remote_json["pushUrl"].is_null());
        assert!(remote_json["web"].is_null());

        let github_remote = RemoteDto::from(RemoteInfo {
            name: "origin".to_owned(),
            fetch_url: "git@github.com:gmstyle/rametto.git".to_owned(),
            push_url: None,
        });
        let github_json = serde_json::to_value(&github_remote).expect("serialize github remote");
        assert_eq!(github_json["web"]["provider"], "github");
        assert_eq!(github_json["web"]["providerLabel"], "GitHub");
        assert_eq!(
            github_json["web"]["baseUrl"],
            "https://github.com/gmstyle/rametto"
        );

        let progress = SyncProgressDto::from_core(
            "job-1",
            SyncProgress {
                phase: SyncPhase::Receiving,
                message: "Receiving objects: 50% (1/2)".to_owned(),
                current: Some(1),
                total: Some(2),
                percent: Some(50),
            },
        );
        let progress_json = serde_json::to_value(&progress).expect("serialize progress");
        assert_eq!(progress_json["jobId"], "job-1");
        assert_eq!(progress_json["phase"], "receiving");
        assert_eq!(progress_json["percent"], 50);
    }

    #[test]
    fn history_and_conflict_dtos_convert_and_serialize() {
        let result = HistoryOperationResultDto::from(HistoryOperationResult {
            outcome: HistoryOutcome::Conflicted,
            previous_head_oid: Some("111".to_owned()),
            head_oid: Some("222".to_owned()),
            operation: Some(RepositoryOperation::Merge),
            conflicted_paths: vec![RawPath::from_bytes(b"a.txt")],
            message: "CONFLICT".to_owned(),
        });
        let json = serde_json::to_value(&result).expect("serialize history result");
        assert_eq!(json["outcome"], "conflicted");
        assert_eq!(json["previousHeadOid"], "111");
        assert_eq!(json["operation"], "merge");
        assert_eq!(json["conflictedPaths"][0]["display"], "a.txt");

        let req = ResolveConflictRequestDto {
            path: RawPathDto::from(&RawPath::from_bytes(b"a.txt")),
            resolution: ConflictResolutionKindDto::CustomContent,
            content: None,
        };
        assert!(req.into_core().is_err());

        let ignore_req = AppendIgnoreRuleDto {
            pattern: "*.log".to_owned(),
            target: IgnoreTargetDto::InfoExclude,
        };
        let ignore_json = serde_json::to_value(&ignore_req).expect("serialize ignore request");
        assert_eq!(ignore_json["pattern"], "*.log");
        assert_eq!(ignore_json["target"], "infoExclude");

        let commit_patch_source = PatchExportSourceDto::Commit {
            oid: "abc123".to_owned(),
        };
        let commit_source_json =
            serde_json::to_value(&commit_patch_source).expect("serialize commit patch source");
        assert_eq!(commit_source_json["kind"], "commit");
        assert_eq!(commit_source_json["oid"], "abc123");

        let staged_source_json =
            serde_json::to_value(PatchExportSourceDto::Staged).expect("serialize staged source");
        assert_eq!(staged_source_json["kind"], "staged");

        let ok_req = ResolveConflictRequestDto {
            path: RawPathDto::from(&RawPath::from_bytes(b"a.txt")),
            resolution: ConflictResolutionKindDto::CustomContent,
            content: Some("resolved\n".to_owned()),
        };
        let core = ok_req.into_core().expect("valid resolve request");
        assert!(matches!(
            core.resolution,
            ConflictResolution::CustomContent { .. }
        ));
    }
}
