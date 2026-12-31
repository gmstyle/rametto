//! Synchronization domain models, validation, progress parsing and redaction.

use std::path::PathBuf;

use crate::EngineError;

/// Request to clone a Git repository into a destination directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CloneRequest {
    /// Remote URL or local repository path to clone from.
    pub url: String,
    /// Destination directory where the repository will be cloned.
    pub destination: PathBuf,
    /// Optional branch or tag name to check out (`--branch`).
    pub branch: Option<String>,
    /// Optional shallow clone depth (`--depth`).
    pub depth: Option<u32>,
}

/// Configured Git remote metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteInfo {
    /// Remote short name, for example `origin`.
    pub name: String,
    /// Fetch URL configured for the remote.
    pub fetch_url: String,
    /// Distinct push URL when configured differently from `fetch_url`.
    pub push_url: Option<String>,
}

/// Upstream tracking state for the current branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchTracking {
    /// Upstream branch name, for example `origin/main`.
    pub upstream: String,
    /// Remote name owning the upstream branch, for example `origin`.
    pub remote: String,
    /// Commits reachable from `HEAD` but not from the upstream branch.
    pub ahead: u32,
    /// Commits reachable from the upstream branch but not from `HEAD`.
    pub behind: u32,
}

/// Request to fetch objects and refs from one or all remotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchRequest {
    /// Specific remote to fetch, or `None` to fetch all remotes.
    pub remote: Option<String>,
    /// Whether to prune deleted remote-tracking branches.
    pub prune: bool,
    /// Whether to fetch all tags.
    pub tags: bool,
}

/// Integration strategy used by `pull`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PullStrategy {
    /// Only advance when fast-forward is possible (`--ff-only`).
    FastForwardOnly,
    /// Merge upstream changes (`--no-rebase`).
    Merge,
    /// Rebase local commits onto upstream (`--rebase`).
    Rebase,
}

impl PullStrategy {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FastForwardOnly => "fastForwardOnly",
            Self::Merge => "merge",
            Self::Rebase => "rebase",
        }
    }
}

/// Request to pull changes into the current branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PullRequest {
    /// Explicit remote name, or `None` to use the configured upstream.
    pub remote: Option<String>,
    /// Explicit remote branch name, or `None` to use the configured upstream.
    pub branch: Option<String>,
    /// Integration strategy.
    pub strategy: PullStrategy,
}

/// Request to push a local branch (and optionally tags) to a remote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushRequest {
    /// Explicit remote name, or `None` to use the configured upstream.
    pub remote: Option<String>,
    /// Explicit local branch name, or `None` for the checked-out branch.
    pub branch: Option<String>,
    /// Whether to configure upstream tracking (`--set-upstream`).
    pub set_upstream: bool,
    /// Whether to pass `--force-with-lease`.
    pub force_with_lease: bool,
    /// Whether to pass `--tags`.
    pub tags: bool,
}

/// Request to push one tag or all tags to one or all remotes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PushTagsRequest {
    /// Explicit remote name, or `None` to push to every configured remote.
    pub remote: Option<String>,
    /// Specific tag name to push, or `None` to push all local tags (`--tags`).
    pub tag_name: Option<String>,
}

/// Category of a remote reference targeted for deletion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteRefKind {
    /// Remote branch under `refs/heads/`.
    Branch,
    /// Remote tag under `refs/tags/`.
    Tag,
}

/// Request to delete a branch or tag on a configured remote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeleteRemoteRefRequest {
    /// Remote name owning the ref to delete.
    pub remote: String,
    /// Whether `name` refers to a branch or a tag.
    pub kind: RemoteRefKind,
    /// Short branch or tag name (without `refs/heads/` or `refs/tags/`).
    pub name: String,
}

/// Coarse progress phase parsed from Git stderr output.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncPhase {
    /// Command is starting.
    Starting,
    /// Enumerating or counting objects.
    Counting,
    /// Compressing objects before transfer.
    Compressing,
    /// Receiving or unpacking objects.
    Receiving,
    /// Resolving delta objects.
    Resolving,
    /// Writing objects to the remote.
    Writing,
    /// Updating references.
    UpdatingRefs,
    /// Operation finished successfully.
    Done,
}

impl SyncPhase {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Counting => "counting",
            Self::Compressing => "compressing",
            Self::Receiving => "receiving",
            Self::Resolving => "resolving",
            Self::Writing => "writing",
            Self::UpdatingRefs => "updatingRefs",
            Self::Done => "done",
        }
    }
}

/// Structured progress event emitted during sync operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncProgress {
    /// Active phase.
    pub phase: SyncPhase,
    /// Redacted human-readable status line.
    pub message: String,
    /// Current item count when reported by Git.
    pub current: Option<u32>,
    /// Total item count when reported by Git.
    pub total: Option<u32>,
    /// Completion percentage (0..=100) when reported by Git.
    pub percent: Option<u8>,
}

/// Summary returned when a fetch, pull or push finishes successfully.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncSummary {
    /// Remote targeted by the operation, when single-remote.
    pub remote: Option<String>,
    /// Number of references updated (best effort).
    pub updated_refs: u32,
    /// Redacted summary message.
    pub message: String,
}

/// Validates a Git remote name.
///
/// # Errors
///
/// Returns [`EngineError::InvalidRemoteName`] for empty, padded, flag-like or
/// ref-invalid remote names.
pub fn validate_remote_name(name: &str) -> Result<(), EngineError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed != name
        || trimmed.starts_with('-')
        || trimmed.contains('/')
        || !git2::Reference::is_valid_name(&format!("refs/remotes/{trimmed}/HEAD"))
    {
        return Err(EngineError::InvalidRemoteName(name.to_owned()));
    }
    Ok(())
}

/// Validates a Git remote URL or local filesystem path.
///
/// # Errors
///
/// Returns [`EngineError::InvalidRemoteUrl`] for empty, padded, flag-like or
/// control-character-containing values.
pub fn validate_remote_url(url: &str) -> Result<(), EngineError> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed != url
        || trimmed.starts_with('-')
        || trimmed.chars().any(char::is_control)
    {
        return Err(EngineError::InvalidRemoteUrl(redact_url_credentials(url)));
    }
    Ok(())
}

/// Redacts embedded `user:pass@` credentials in URLs so secrets never leak.
#[must_use]
pub fn redact_url_credentials(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut remaining = text;

    while let Some(scheme_pos) = remaining.find("://") {
        let after_scheme = scheme_pos + 3;
        output.push_str(&remaining[..after_scheme]);
        let rest = &remaining[after_scheme..];

        // Authority ends at the first path/query/fragment/whitespace/quote delimiter.
        let authority_end = rest
            .find(|ch: char| {
                ch.is_whitespace() || matches!(ch, '/' | '?' | '#' | '\'' | '"' | ')' | ']' | '>')
            })
            .unwrap_or(rest.len());
        let authority = &rest[..authority_end];

        if let Some(at_pos) = authority.rfind('@') {
            let userinfo = &authority[..at_pos];
            if userinfo.contains(':') {
                output.push_str("***");
                output.push_str(&authority[at_pos..]);
            } else {
                output.push_str(authority);
            }
        } else {
            output.push_str(authority);
        }
        remaining = &rest[authority_end..];
    }
    output.push_str(remaining);
    output
}

/// Parses a single stderr progress line emitted by Git with `--progress`.
#[must_use]
pub fn parse_git_progress_line(line: &str) -> Option<SyncProgress> {
    let cleaned = line.trim();
    if cleaned.is_empty() {
        return None;
    }
    let body = cleaned
        .strip_prefix("remote:")
        .map(str::trim)
        .unwrap_or(cleaned);
    let lower = body.to_lowercase();

    let phase = if lower.starts_with("enumerating objects") || lower.starts_with("counting objects")
    {
        SyncPhase::Counting
    } else if lower.starts_with("compressing objects") {
        SyncPhase::Compressing
    } else if lower.starts_with("receiving objects") || lower.starts_with("unpacking objects") {
        SyncPhase::Receiving
    } else if lower.starts_with("resolving deltas") {
        SyncPhase::Resolving
    } else if lower.starts_with("writing objects") {
        SyncPhase::Writing
    } else if body.contains(" -> ")
        && (lower.starts_with("from ")
            || lower.starts_with("to ")
            || body.starts_with('[')
            || body.starts_with('*')
            || body.starts_with('+')
            || body.starts_with('-'))
    {
        SyncPhase::UpdatingRefs
    } else {
        return None;
    };

    let percent = parse_percent(body);
    let (current, total) = parse_counts(body);
    Some(SyncProgress {
        phase,
        message: redact_url_credentials(body),
        current,
        total,
        percent,
    })
}

fn parse_percent(body: &str) -> Option<u8> {
    let pct_pos = body.find('%')?;
    let before = &body[..pct_pos];
    let digits: String = before
        .chars()
        .rev()
        .take_while(char::is_ascii_digit)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u8>().ok().map(|value| value.min(100))
}

fn parse_counts(body: &str) -> (Option<u32>, Option<u32>) {
    let Some(open) = body.find('(') else {
        return (None, None);
    };
    let Some(rel_close) = body[open + 1..].find(')') else {
        return (None, None);
    };
    let inside = &body[open + 1..open + 1 + rel_close];
    let Some((left, right)) = inside.split_once('/') else {
        return (None, None);
    };
    let current = left.trim().parse::<u32>().ok();
    let total = right.trim().parse::<u32>().ok();
    if current.is_some() && total.is_some() {
        (current, total)
    } else {
        (None, None)
    }
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod tests {
    use super::*;

    #[test]
    fn validates_remote_names_and_urls() {
        assert!(validate_remote_name("origin").is_ok());
        assert!(validate_remote_name("upstream-2").is_ok());
        assert!(validate_remote_name("").is_err());
        assert!(validate_remote_name(" origin ").is_err());
        assert!(validate_remote_name("-flag").is_err());
        assert!(validate_remote_name("bad/name").is_err());

        assert!(validate_remote_url("https://example.com/org/repo.git").is_ok());
        assert!(validate_remote_url("git@github.com:org/repo.git").is_ok());
        assert!(validate_remote_url("/tmp/bare.git").is_ok());
        assert!(validate_remote_url("").is_err());
        assert!(validate_remote_url("-flag").is_err());
        assert!(validate_remote_url("https://example.com\nfoo").is_err());
    }

    #[test]
    fn redacts_credentials_embedded_in_urls() {
        assert_eq!(
            redact_url_credentials(
                "fatal: unable to access 'https://alice:s3cr3t@example.com/r.git/'"
            ),
            "fatal: unable to access 'https://***@example.com/r.git/'"
        );
        assert_eq!(
            redact_url_credentials("ssh://git@github.com/org/repo.git"),
            "ssh://git@github.com/org/repo.git"
        );
        assert_eq!(
            redact_url_credentials("http://user:p@ss@host.test/repo"),
            "http://***@host.test/repo"
        );
        assert_eq!(redact_url_credentials("no url here"), "no url here");
    }

    #[test]
    fn parses_git_progress_lines() {
        let counting = parse_git_progress_line("remote: Enumerating objects: 42, done.")
            .expect("counting progress");
        assert_eq!(counting.phase, SyncPhase::Counting);
        assert_eq!(counting.current, None);
        assert_eq!(counting.percent, None);

        let compressing = parse_git_progress_line("remote: Compressing objects:  75% (3/4)")
            .expect("compressing progress");
        assert_eq!(compressing.phase, SyncPhase::Compressing);
        assert_eq!(compressing.percent, Some(75));
        assert_eq!(compressing.current, Some(3));
        assert_eq!(compressing.total, Some(4));

        let receiving =
            parse_git_progress_line("Receiving objects: 100% (12/12), 1.5 KiB | 1.5 MiB/s, done.")
                .expect("receiving progress");
        assert_eq!(receiving.phase, SyncPhase::Receiving);
        assert_eq!(receiving.percent, Some(100));
        assert_eq!(receiving.current, Some(12));
        assert_eq!(receiving.total, Some(12));

        let resolving =
            parse_git_progress_line("Resolving deltas:  50% (2/4)").expect("resolving progress");
        assert_eq!(resolving.phase, SyncPhase::Resolving);
        assert_eq!(resolving.percent, Some(50));

        let writing =
            parse_git_progress_line("Writing objects:  33% (1/3)").expect("writing progress");
        assert_eq!(writing.phase, SyncPhase::Writing);
        assert_eq!(writing.percent, Some(33));

        assert!(parse_git_progress_line("Everything up-to-date").is_none());
        assert!(parse_git_progress_line("   ").is_none());
    }
}
