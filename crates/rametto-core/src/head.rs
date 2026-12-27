/// The state of a repository's `HEAD`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeadInfo {
    /// The commit `HEAD` resolves to, or `None` for an unborn branch.
    pub oid: Option<String>,
    /// Whether `HEAD` is attached to a branch or detached.
    pub target: HeadTarget,
}

impl HeadInfo {
    /// Returns `true` when `HEAD` points to a branch without commits yet.
    #[must_use]
    pub const fn is_unborn(&self) -> bool {
        self.oid.is_none()
    }
}

/// Where `HEAD` points.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeadTarget {
    /// `HEAD` is a symbolic ref to a local branch (short name).
    Branch {
        /// Short branch name, for example `main`.
        name: String,
    },
    /// `HEAD` points directly to a commit.
    Detached,
}
