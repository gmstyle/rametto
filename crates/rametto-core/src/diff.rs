use crate::RawPath;

/// Default maximum number of diff lines retained per file.
pub const DEFAULT_MAX_DIFF_LINES: usize = 5_000;
/// Default maximum number of diff text bytes retained per file.
pub const DEFAULT_MAX_DIFF_BYTES: usize = 512 * 1024;

/// Limits enforced by the core when collecting a file diff.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiffLimits {
    /// Maximum number of lines retained across hunks.
    pub max_lines: usize,
    /// Maximum number of content bytes retained across lines.
    pub max_bytes: usize,
}

impl Default for DiffLimits {
    fn default() -> Self {
        Self {
            max_lines: DEFAULT_MAX_DIFF_LINES,
            max_bytes: DEFAULT_MAX_DIFF_BYTES,
        }
    }
}

/// Which comparison side a file diff belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffSide {
    /// Diff from a commit's first parent to the commit itself.
    Commit,
    /// Diff from `HEAD` to the index.
    Staged,
    /// Diff from the index to the working tree.
    Unstaged,
}

impl DiffSide {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Staged => "staged",
            Self::Unstaged => "unstaged",
        }
    }
}

/// File-level change kind in a diff.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileChangeKind {
    /// File was added.
    Added,
    /// File was modified.
    Modified,
    /// File was deleted.
    Deleted,
    /// File was renamed.
    Renamed,
    /// File was copied.
    Copied,
    /// File type changed.
    TypeChange,
    /// Any other change kind.
    Other,
}

impl FileChangeKind {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Added => "added",
            Self::Modified => "modified",
            Self::Deleted => "deleted",
            Self::Renamed => "renamed",
            Self::Copied => "copied",
            Self::TypeChange => "typeChange",
            Self::Other => "other",
        }
    }
}

/// Kind of a line inside a diff hunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DiffLineKind {
    /// Unchanged context line.
    Context,
    /// Added line.
    Addition,
    /// Removed line.
    Deletion,
}

impl DiffLineKind {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Context => "context",
            Self::Addition => "addition",
            Self::Deletion => "deletion",
        }
    }
}

/// One line of a diff hunk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffLine {
    /// Deterministic line identifier.
    pub id: String,
    /// Line kind.
    pub kind: DiffLineKind,
    /// Old-file line number for context and deletions.
    pub old_line: Option<u32>,
    /// New-file line number for context and additions.
    pub new_line: Option<u32>,
    /// Line content without the trailing newline, decoded as UTF-8 lossily.
    pub content: String,
    /// Whether `content` contains replacement characters from invalid UTF-8.
    pub encoding_lossy: bool,
    /// Whether this line lacks a trailing newline at end of file.
    pub no_newline_at_eof: bool,
}

/// One hunk of a file diff.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffHunk {
    /// Deterministic hunk identifier.
    pub id: String,
    /// Hunk header line including `@@` coordinates.
    pub header: String,
    /// Old-file start line.
    pub old_start: u32,
    /// Old-file line count.
    pub old_lines: u32,
    /// New-file start line.
    pub new_start: u32,
    /// New-file line count.
    pub new_lines: u32,
    /// Retained lines in this hunk.
    pub lines: Vec<DiffLine>,
}

/// Diff for one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileDiff {
    /// Current path (or old path for deletions).
    pub path: RawPath,
    /// Previous path for renames and copies.
    pub old_path: Option<RawPath>,
    /// File-level change kind.
    pub status: FileChangeKind,
    /// Comparison side.
    pub side: DiffSide,
    /// Base object id for the comparison.
    pub base_oid: Option<String>,
    /// Stable state token used to reject stale diffs.
    pub state_token: String,
    /// Whether the file is binary.
    pub is_binary: bool,
    /// Whether any retained content was decoded lossily.
    pub encoding_lossy: bool,
    /// Whether core limits truncated the retained hunks/lines.
    pub truncated: bool,
    /// Total number of diff lines in the full patch when known.
    pub total_lines: Option<u32>,
    /// Retained hunks.
    pub hunks: Vec<DiffHunk>,
}

/// Commit metadata plus the diff against the first parent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitDiff {
    /// Commit metadata.
    pub commit: crate::CommitSummary,
    /// First parent commit id, or `None` for a root commit.
    pub base_oid: Option<String>,
    /// Per-file diffs.
    pub files: Vec<FileDiff>,
}

/// Aggregated diff between two resolved revisions (`base` -> `head`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RangeDiff {
    /// Base commit metadata ("from" side).
    pub base: crate::CommitSummary,
    /// Target commit metadata ("to" side).
    pub head: crate::CommitSummary,
    /// Per-file diffs from `base` tree to `head` tree.
    pub files: Vec<FileDiff>,
}

/// Working-tree comparison for one explicit side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorktreeDiff {
    /// Comparison side (`staged` or `unstaged`).
    pub side: DiffSide,
    /// Base object id when known (`HEAD` for staged diffs).
    pub base_oid: Option<String>,
    /// Per-file diffs.
    pub files: Vec<FileDiff>,
}

/// Intermediate parsed hunks before file-level metadata is attached.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPatch {
    /// Retained hunks.
    pub hunks: Vec<DiffHunk>,
    /// Whether any line was dropped due to limits.
    pub truncated: bool,
    /// Total number of diff lines in the patch and whether content was lossy.
    pub total_lines: u32,
    /// Whether any line content was decoded lossily.
    pub encoding_lossy: bool,
}

/// Detects Git's binary diff markers in a textual patch.
#[must_use]
pub(crate) fn contains_binary_marker(patch: &[u8]) -> bool {
    patch
        .split(|byte| *byte == b'\n')
        .any(|line| line.starts_with(b"Binary files ") || line == b"GIT binary patch")
}

/// Parses a textual unified patch's hunks and enforces core limits.
#[must_use]
pub fn parse_unified_patch(patch: &[u8], side: DiffSide, limits: &DiffLimits) -> ParsedPatch {
    let mut hunks: Vec<(HunkHeader, Vec<DiffLine>)> = Vec::new();
    let mut current: Option<PendingHunk> = None;
    let mut total_lines = 0u32;
    let mut stored_lines = 0usize;
    let mut stored_bytes = 0usize;
    let mut truncated = false;
    let mut encoding_lossy = false;

    for raw_line in patch.split(|byte| *byte == b'\n') {
        if raw_line.is_empty() {
            continue;
        }
        if raw_line.starts_with(b"@@ ") {
            if let Some(pending) = current.take() {
                finish_hunk(pending, &mut hunks);
            }
            if let Some(header) = parse_hunk_header(raw_line) {
                current = Some(PendingHunk {
                    header,
                    lines: Vec::new(),
                });
            }
            continue;
        }
        if raw_line.starts_with(b"\\") {
            if let Some(pending) = current.as_mut()
                && let Some(last) = pending.lines.last_mut()
            {
                last.no_newline_at_eof = true;
            }
            continue;
        }
        let Some(pending) = current.as_mut() else {
            continue;
        };
        let Some(prefix) = raw_line.first().copied() else {
            continue;
        };
        let kind = match prefix {
            b' ' => DiffLineKind::Context,
            b'+' => DiffLineKind::Addition,
            b'-' => DiffLineKind::Deletion,
            _ => continue,
        };
        let content_bytes = &raw_line[1..];
        total_lines = total_lines.saturating_add(1);
        let (old_line, new_line) = pending.line_numbers(kind);
        let lossy = std::str::from_utf8(content_bytes).is_err();
        let content = String::from_utf8_lossy(content_bytes).into_owned();
        let line_id_seed = pending.lines.len();
        if !truncated
            && stored_lines < limits.max_lines
            && stored_bytes.saturating_add(content_bytes.len()) <= limits.max_bytes
        {
            stored_lines += 1;
            stored_bytes = stored_bytes.saturating_add(content_bytes.len());
            let hunk_id = pending.header.id(side);
            pending.lines.push(DiffLine {
                id: format!("{hunk_id}:l{line_id_seed}:{}", kind.as_str()),
                kind,
                old_line,
                new_line,
                content,
                encoding_lossy: lossy,
                no_newline_at_eof: false,
            });
            if lossy {
                encoding_lossy = true;
            }
        } else {
            truncated = true;
        }
    }
    if let Some(pending) = current.take() {
        finish_hunk(pending, &mut hunks);
    }

    ParsedPatch {
        hunks: hunks
            .into_iter()
            .map(|(header, lines)| DiffHunk {
                id: header.id(side),
                header: header.text,
                old_start: header.old_start,
                old_lines: header.old_lines,
                new_start: header.new_start,
                new_lines: header.new_lines,
                lines,
            })
            .collect(),
        truncated,
        total_lines,
        encoding_lossy,
    }
}

struct HunkHeader {
    text: String,
    old_start: u32,
    old_lines: u32,
    new_start: u32,
    new_lines: u32,
}

impl HunkHeader {
    fn id(&self, side: DiffSide) -> String {
        format!(
            "{}:h{}-{}-{}-{}",
            side.as_str(),
            self.old_start,
            self.old_lines,
            self.new_start,
            self.new_lines
        )
    }
}

struct PendingHunk {
    header: HunkHeader,
    lines: Vec<DiffLine>,
}

impl PendingHunk {
    fn line_numbers(&mut self, kind: DiffLineKind) -> (Option<u32>, Option<u32>) {
        let old_cursor = self.header.old_start + count_old(&self.lines);
        let new_cursor = self.header.new_start + count_new(&self.lines);
        match kind {
            DiffLineKind::Context => (Some(old_cursor), Some(new_cursor)),
            DiffLineKind::Deletion => (Some(old_cursor), None),
            DiffLineKind::Addition => (None, Some(new_cursor)),
        }
    }
}

fn count_old(lines: &[DiffLine]) -> u32 {
    lines
        .iter()
        .filter(|line| matches!(line.kind, DiffLineKind::Context | DiffLineKind::Deletion))
        .count() as u32
}

fn count_new(lines: &[DiffLine]) -> u32 {
    lines
        .iter()
        .filter(|line| matches!(line.kind, DiffLineKind::Context | DiffLineKind::Addition))
        .count() as u32
}

fn finish_hunk(pending: PendingHunk, hunks: &mut Vec<(HunkHeader, Vec<DiffLine>)>) {
    if !pending.lines.is_empty() {
        hunks.push((pending.header, pending.lines));
    }
}

fn parse_hunk_header(line: &[u8]) -> Option<HunkHeader> {
    let text = String::from_utf8_lossy(line)
        .trim_end_matches('\r')
        .to_owned();
    let rest = text.strip_prefix("@@ ")?;
    let end = rest.find(" @@")?;
    let coords = &rest[..end];
    let mut parts = coords.split_whitespace();
    let old = parts.next()?.strip_prefix('-')?;
    let new = parts.next()?.strip_prefix('+')?;
    let (old_start, old_lines) = parse_range(old)?;
    let (new_start, new_lines) = parse_range(new)?;
    Some(HunkHeader {
        text,
        old_start,
        old_lines,
        new_start,
        new_lines,
    })
}

fn parse_range(value: &str) -> Option<(u32, u32)> {
    let mut parts = value.split(',');
    let start = parts.next()?.parse().ok()?;
    let lines = match parts.next() {
        Some(count) => count.parse().ok()?,
        None => 1,
    };
    Some((start, lines))
}
