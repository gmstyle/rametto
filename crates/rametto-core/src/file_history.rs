//! Domain models and pure parsers for file history (`git log --follow`) and
//! line-level blame (`git blame --porcelain`).

use std::collections::HashMap;

use crate::util::short_oid;
use crate::{CommitSummary, FileChangeKind, RawPath};

/// Default page size for file history queries.
pub const DEFAULT_FILE_HISTORY_LIMIT: u32 = 50;
/// Maximum page size allowed for file history queries.
pub const MAX_FILE_HISTORY_LIMIT: u32 = 200;
/// Maximum number of lines returned from `git blame`.
pub const DEFAULT_MAX_BLAME_LINES: usize = 20_000;
/// Maximum cumulative content bytes returned from `git blame`.
pub const DEFAULT_MAX_BLAME_BYTES: usize = 4 * 1024 * 1024;

/// `git log --follow --name-status -z` record format prefix.
pub const FILE_HISTORY_FORMAT: &str =
    "--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s%x1f%B%x1f";

/// One commit touching a file (following renames).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileHistoryEntry {
    /// Commit metadata.
    pub commit: CommitSummary,
    /// File path as recorded in this commit.
    pub path: RawPath,
    /// Previous path when the file was renamed or copied in this commit.
    pub previous_path: Option<RawPath>,
    /// Change kind recorded for the file in this commit.
    pub status: FileChangeKind,
}

/// Paginated file history result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileHistoryPage {
    /// Returned history entries, newest first.
    pub entries: Vec<FileHistoryEntry>,
    /// Offset to pass for the next page, when more entries exist.
    pub next_offset: Option<u32>,
}

/// One annotated source line returned by `git blame --porcelain`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlameLine {
    /// 1-based line number in the blamed revision or working tree file.
    pub line_number: u32,
    /// Full 40-hex commit object id (or all zeroes for uncommitted changes).
    pub commit_oid: String,
    /// Abbreviated commit object id.
    pub short_oid: String,
    /// Author name for the commit.
    pub author_name: String,
    /// Author email for the commit (without angle brackets).
    pub author_email: String,
    /// Author Unix timestamp in seconds.
    pub authored_at: i64,
    /// Commit summary line.
    pub summary: String,
    /// Whether this commit is a blame boundary commit.
    pub is_boundary: bool,
    /// Whether this line has uncommitted local edits.
    pub is_uncommitted: bool,
    /// Line text content without trailing line ending.
    pub content: String,
}

/// Full blame output for a single file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileBlame {
    /// Path that was blamed.
    pub path: RawPath,
    /// Optional revision that was blamed (`None` means working tree).
    pub revision: Option<String>,
    /// Annotated lines in file order.
    pub lines: Vec<BlameLine>,
    /// Whether the file was detected as binary.
    pub is_binary: bool,
    /// Whether output was truncated by line or byte limits.
    pub truncated: bool,
    /// Whether any line contained invalid UTF-8 bytes decoded lossily.
    pub encoding_lossy: bool,
    /// Whether this path currently exists as a tracked file in the working tree.
    pub worktree_available: bool,
}

/// Parses raw `git log --follow --name-status -z` output using [`FILE_HISTORY_FORMAT`].
#[must_use]
pub fn parse_file_history_log(bytes: &[u8], fallback_path: &RawPath) -> Vec<FileHistoryEntry> {
    let mut entries = Vec::new();
    for raw_record in bytes.split(|byte| *byte == 0x1e) {
        if raw_record.is_empty() {
            continue;
        }
        let mut fields = raw_record.split(|byte| *byte == 0x1f);
        let (
            Some(oid_b),
            Some(parents_b),
            Some(author_name_b),
            Some(author_email_b),
            Some(authored_at_b),
            Some(committed_at_b),
            Some(summary_b),
            Some(message_b),
        ) = (
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
            fields.next(),
        )
        else {
            continue;
        };

        let oid = String::from_utf8_lossy(oid_b).trim().to_owned();
        if oid.is_empty() {
            continue;
        }
        let parent_oids: Vec<String> = String::from_utf8_lossy(parents_b)
            .split_whitespace()
            .map(ToOwned::to_owned)
            .collect();
        let authored_at = String::from_utf8_lossy(authored_at_b)
            .trim()
            .parse::<i64>()
            .unwrap_or(0);
        let committed_at = String::from_utf8_lossy(committed_at_b)
            .trim()
            .parse::<i64>()
            .unwrap_or(0);
        let summary = String::from_utf8_lossy(summary_b).trim_end().to_owned();
        let message = String::from_utf8_lossy(message_b).trim_end().to_owned();
        let commit = CommitSummary {
            short_oid: short_oid(&oid),
            oid,
            parent_oids,
            author_name: String::from_utf8_lossy(author_name_b).into_owned(),
            author_email: String::from_utf8_lossy(author_email_b).into_owned(),
            authored_at,
            committed_at,
            summary,
            message,
        };

        let rest = fields.next().unwrap_or(&[]);
        let trimmed_rest = trim_leading_delimiters(rest);
        let tokens: Vec<&[u8]> = trimmed_rest
            .split(|byte| *byte == 0)
            .filter(|token| !token.is_empty())
            .collect();

        let (status, path, previous_path) =
            if tokens.len() >= 3 && (tokens[0].starts_with(b"R") || tokens[0].starts_with(b"C")) {
                let kind = if tokens[0].starts_with(b"C") {
                    FileChangeKind::Copied
                } else {
                    FileChangeKind::Renamed
                };
                (
                    kind,
                    RawPath::from_bytes(tokens[2]),
                    Some(RawPath::from_bytes(tokens[1])),
                )
            } else if tokens.len() >= 2 {
                let kind = parse_name_status_kind(tokens[0]);
                (kind, RawPath::from_bytes(tokens[1]), None)
            } else {
                (FileChangeKind::Modified, fallback_path.clone(), None)
            };

        entries.push(FileHistoryEntry {
            commit,
            path,
            previous_path,
            status,
        });
    }
    entries
}

#[derive(Debug, Default, Clone)]
struct BlameCommitMeta {
    author_name: String,
    author_email: String,
    authored_at: i64,
    summary: String,
    is_boundary: bool,
}

/// Parses `git blame --porcelain` output with line and byte limits.
#[must_use]
pub fn parse_blame_porcelain(
    bytes: &[u8],
    max_lines: usize,
    max_bytes: usize,
) -> (Vec<BlameLine>, bool, bool) {
    let mut meta_by_oid: HashMap<String, BlameCommitMeta> = HashMap::new();
    let mut lines = Vec::new();
    let mut total_bytes = 0usize;
    let mut truncated = false;
    let mut encoding_lossy = false;

    let mut current_oid: Option<String> = None;
    let mut current_line_no: u32 = 0;

    for raw_line in bytes.split(|byte| *byte == b'\n') {
        if raw_line.is_empty() && current_oid.is_none() {
            continue;
        }
        if let Some(content_bytes) = raw_line.strip_prefix(b"\t") {
            let content_bytes = content_bytes.strip_suffix(b"\r").unwrap_or(content_bytes);
            if lines.len() >= max_lines || total_bytes + content_bytes.len() > max_bytes {
                truncated = true;
                break;
            }
            let content = match std::str::from_utf8(content_bytes) {
                Ok(text) => text.to_owned(),
                Err(_) => {
                    encoding_lossy = true;
                    String::from_utf8_lossy(content_bytes).into_owned()
                }
            };
            total_bytes = total_bytes.saturating_add(content_bytes.len() + 1);
            if let Some(oid) = current_oid.take() {
                let meta = meta_by_oid.get(&oid).cloned().unwrap_or_default();
                let is_uncommitted = !oid.is_empty() && oid.bytes().all(|byte| byte == b'0');
                lines.push(BlameLine {
                    line_number: current_line_no,
                    short_oid: short_oid(&oid),
                    commit_oid: oid,
                    author_name: meta.author_name,
                    author_email: meta.author_email,
                    authored_at: meta.authored_at,
                    summary: meta.summary,
                    is_boundary: meta.is_boundary,
                    is_uncommitted,
                    content,
                });
            }
            continue;
        }

        let line_text = String::from_utf8_lossy(raw_line);
        if current_oid.is_none() {
            let mut parts = line_text.split_whitespace();
            if let (Some(oid), Some(_orig), Some(final_no)) =
                (parts.next(), parts.next(), parts.next())
                && oid.len() >= 40
                && oid.bytes().all(|byte| byte.is_ascii_hexdigit())
                && let Ok(line_number) = final_no.parse::<u32>()
            {
                current_oid = Some(oid.to_owned());
                current_line_no = line_number;
                meta_by_oid.entry(oid.to_owned()).or_default();
            }
            continue;
        }

        if let Some(oid) = current_oid.as_ref() {
            let meta = meta_by_oid.entry(oid.clone()).or_default();
            if let Some(value) = line_text.strip_prefix("author ") {
                meta.author_name = value.to_owned();
            } else if let Some(value) = line_text.strip_prefix("author-mail ") {
                meta.author_email = value
                    .trim()
                    .trim_start_matches('<')
                    .trim_end_matches('>')
                    .to_owned();
            } else if let Some(value) = line_text.strip_prefix("author-time ") {
                meta.authored_at = value.trim().parse::<i64>().unwrap_or(0);
            } else if let Some(value) = line_text.strip_prefix("summary ") {
                meta.summary = value.to_owned();
            } else if line_text == "boundary" {
                meta.is_boundary = true;
            }
        }
    }

    (lines, truncated, encoding_lossy)
}

fn trim_leading_delimiters(mut bytes: &[u8]) -> &[u8] {
    while let Some((&first, rest)) = bytes.split_first() {
        if first == 0 || first == b'\n' || first == b'\r' {
            bytes = rest;
        } else {
            break;
        }
    }
    bytes
}

fn parse_name_status_kind(token: &[u8]) -> FileChangeKind {
    match token.first().copied() {
        Some(b'A') => FileChangeKind::Added,
        Some(b'D') => FileChangeKind::Deleted,
        Some(b'R') => FileChangeKind::Renamed,
        Some(b'C') => FileChangeKind::Copied,
        Some(b'T') => FileChangeKind::TypeChange,
        _ => FileChangeKind::Modified,
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_file_history_records_including_renames() {
        let mut raw = Vec::new();
        raw.push(0x1e);
        raw.extend_from_slice(
            b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\x1fbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\x1fAlice\x1falice@example.com\x1f1700000002\x1f1700000002\x1fRename file\x1fRename file\n\nbody\x1f\n",
        );
        raw.extend_from_slice(b"R100\0old.txt\0new.txt\0");
        raw.push(0x1e);
        raw.extend_from_slice(
            b"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\x1f\x1fBob\x1fbob@example.com\x1f1700000001\x1f1700000001\x1fAdd file\x1fAdd file\x1f\n",
        );
        raw.extend_from_slice(b"A\0old.txt\0");

        let entries = parse_file_history_log(&raw, &RawPath::from_bytes(b"new.txt"));
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].status, FileChangeKind::Renamed);
        assert_eq!(entries[0].path.as_bytes(), b"new.txt");
        assert_eq!(
            entries[0].previous_path.as_ref().map(RawPath::as_bytes),
            Some(&b"old.txt"[..])
        );
        assert_eq!(entries[0].commit.summary, "Rename file");
        assert_eq!(entries[1].status, FileChangeKind::Added);
        assert_eq!(entries[1].path.as_bytes(), b"old.txt");
        assert_eq!(entries[1].previous_path, None);
    }

    #[test]
    fn parses_blame_porcelain_with_repeated_commits_and_uncommitted() {
        let raw = concat!(
            "1111111111111111111111111111111111111111 1 1 2\n",
            "author Alice\n",
            "author-mail <alice@example.com>\n",
            "author-time 1700000001\n",
            "summary Initial\n",
            "boundary\n",
            "filename src/lib.rs\n",
            "\tline one\n",
            "1111111111111111111111111111111111111111 2 2\n",
            "\tline two\n",
            "0000000000000000000000000000000000000000 3 3 1\n",
            "author Not Committed Yet\n",
            "author-mail <not.committed.yet>\n",
            "author-time 1700000010\n",
            "summary Version of src/lib.rs\n",
            "filename src/lib.rs\n",
            "\tline three\n",
        );

        let (lines, truncated, lossy) = parse_blame_porcelain(raw.as_bytes(), 100, 10_000);
        assert!(!truncated);
        assert!(!lossy);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0].author_name, "Alice");
        assert_eq!(lines[0].author_email, "alice@example.com");
        assert!(lines[0].is_boundary);
        assert!(!lines[0].is_uncommitted);
        assert_eq!(lines[1].author_name, "Alice");
        assert_eq!(lines[1].line_number, 2);
        assert!(lines[2].is_uncommitted);
        assert_eq!(lines[2].content, "line three");

        let (capped, was_truncated, _) = parse_blame_porcelain(raw.as_bytes(), 2, 10_000);
        assert!(was_truncated);
        assert_eq!(capped.len(), 2);
    }
}
