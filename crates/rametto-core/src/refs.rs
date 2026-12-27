/// Kind of a Git reference exposed to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum RefKind {
    /// Branch under `refs/heads/`.
    LocalBranch,
    /// Remote-tracking branch under `refs/remotes/`.
    RemoteBranch,
    /// Tag under `refs/tags/`.
    Tag,
    /// Any other reference.
    Other,
}

impl RefKind {
    /// Stable identifier shared with the IPC layer.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LocalBranch => "localBranch",
            Self::RemoteBranch => "remoteBranch",
            Self::Tag => "tag",
            Self::Other => "other",
        }
    }
}

/// A reference read from the repository.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefInfo {
    /// Short name for branches and tags; full name for other refs.
    pub name: String,
    /// Full reference name, for example `refs/heads/main`.
    pub full_name: String,
    /// Reference category.
    pub kind: RefKind,
    /// Object id the reference points to, when resolvable.
    pub target_oid: Option<String>,
    /// Peeled commit id when the reference ultimately points to a commit.
    pub commit_oid: Option<String>,
    /// Whether `HEAD` is attached to this branch.
    pub is_head: bool,
}

impl RefInfo {
    /// Sorts references in the stable order used by the UI.
    pub fn sort(items: &mut [Self]) {
        items.sort_by(|left, right| {
            left.kind
                .cmp(&right.kind)
                .then_with(|| left.full_name.cmp(&right.full_name))
        });
    }
}

/// Validates a local branch name.
pub(crate) fn validate_branch_name(name: &str) -> Result<(), crate::EngineError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed != name
        || trimmed == "HEAD"
        || trimmed.starts_with('-')
        || !git2::Reference::is_valid_name(&format!("refs/heads/{trimmed}"))
    {
        return Err(crate::EngineError::InvalidReferenceName(name.to_owned()));
    }
    Ok(())
}

/// Validates a tag name.
pub(crate) fn validate_tag_name(name: &str) -> Result<(), crate::EngineError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed != name
        || trimmed.starts_with('-')
        || !git2::Reference::is_valid_name(&format!("refs/tags/{trimmed}"))
    {
        return Err(crate::EngineError::InvalidReferenceName(name.to_owned()));
    }
    Ok(())
}
