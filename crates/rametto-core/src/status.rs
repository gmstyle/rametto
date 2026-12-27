use crate::RawPath;

/// Working-tree or index change kind for a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeKind {
    /// Path was added.
    Added,
    /// Path was modified.
    Modified,
    /// Path was deleted.
    Deleted,
    /// Path was renamed.
    Renamed,
    /// Path was copied.
    Copied,
    /// Path type changed (for example file to symlink).
    TypeChange,
    /// Any other change kind.
    Other,
}

impl ChangeKind {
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

/// One path reported by repository status.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusEntry {
    /// Current path of the entry (or the old path for deletions).
    pub path: RawPath,
    /// Previous path for renames and copies.
    pub original_path: Option<RawPath>,
    /// Staged change in `HEAD -> index`.
    pub staged: Option<ChangeKind>,
    /// Unstaged change in `index -> working tree`.
    pub unstaged: Option<ChangeKind>,
    /// The path is untracked.
    pub untracked: bool,
    /// The path has unresolved conflicts.
    pub conflicted: bool,
}

/// Counts derived from the status entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StatusSummary {
    /// Number of entries with a staged change.
    pub staged: u32,
    /// Number of entries with an unstaged change.
    pub unstaged: u32,
    /// Number of untracked entries.
    pub untracked: u32,
    /// Number of conflicted entries.
    pub conflicted: u32,
}

/// Complete working-tree status report.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusReport {
    /// Aggregate counts by category.
    pub summary: StatusSummary,
    /// Sorted status entries.
    pub entries: Vec<StatusEntry>,
}

impl StatusReport {
    /// Builds a report and its summary from entries already in final order.
    #[must_use]
    pub fn from_entries(mut entries: Vec<StatusEntry>) -> Self {
        entries.sort_by(|left, right| {
            left.path
                .as_bytes()
                .cmp(right.path.as_bytes())
                .then_with(|| match (&left.original_path, &right.original_path) {
                    (Some(a), Some(b)) => a.as_bytes().cmp(b.as_bytes()),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => std::cmp::Ordering::Equal,
                })
        });

        let mut summary = StatusSummary::default();
        for entry in &entries {
            if entry.staged.is_some() {
                summary.staged += 1;
            }
            if entry.unstaged.is_some() {
                summary.unstaged += 1;
            }
            if entry.untracked {
                summary.untracked += 1;
            }
            if entry.conflicted {
                summary.conflicted += 1;
            }
        }

        Self { summary, entries }
    }
}
