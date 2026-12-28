use std::collections::BTreeMap;

use rametto_core::EngineError;
use serde::{Deserialize, Serialize};
use specta::Type;

/// Stable machine-readable error codes shared with the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CommandErrorCode {
    /// An unexpected internal failure occurred.
    Internal,
    /// The path is not a Git repository.
    NotARepository,
    /// Bare repositories are not supported.
    BareRepository,
    /// The repository path is invalid or inaccessible.
    InvalidPath,
    /// The repository identifier is not registered.
    UnknownRepository,
    /// The object id argument is malformed.
    InvalidObjectId,
    /// The requested Git object does not exist.
    ObjectNotFound,
    /// The pagination cursor is malformed or unsupported.
    InvalidCursor,
    /// The Git CLI backend is not available.
    GitCliUnavailable,
    /// A Git CLI command failed.
    GitCommandFailed,
    /// A libgit2 operation failed.
    GitError,
    /// A filesystem operation failed.
    IoError,
    /// The requested operation is not supported.
    UnsupportedOperation,
    /// The diff used for a mutation no longer matches the repository.
    StaleDiff,
    /// The selected change cannot be applied as a partial text patch.
    PatchNotSupported,
    /// The operation is invalid for the current repository state.
    InvalidOperation,
    /// There are no staged changes to commit.
    NothingToCommit,
    /// The repository has no configured commit identity.
    IdentityMissing,
    /// A Git hook rejected the operation.
    HookFailed,
    /// A reference name is not valid.
    InvalidReferenceName,
    /// A requested reference or stash was not found.
    ReferenceNotFound,
    /// A reference or tag already exists.
    ReferenceExists,
    /// Checkout would overwrite local changes.
    CheckoutConflict,
    /// There is nothing to stash.
    StashEmpty,
    /// Remote authentication failed.
    AuthenticationFailed,
    /// Network or transport failure while contacting a remote.
    NetworkError,
    /// Push or pull was rejected because history diverged.
    NonFastForward,
    /// Requested remote does not exist.
    RemoteNotFound,
    /// A remote with this name already exists.
    RemoteExists,
    /// Supplied remote name is invalid.
    InvalidRemoteName,
    /// Supplied remote URL is invalid.
    InvalidRemoteUrl,
    /// Branch has no configured upstream tracking branch.
    NoUpstream,
    /// Operation was cancelled by the user.
    Cancelled,
    /// Uncommitted local changes prevent the operation from proceeding.
    DirtyWorkingTree,
    /// Another history operation is already in progress.
    OperationInProgress,
    /// Unresolved conflicts must be resolved before continuing.
    UnresolvedConflicts,
    /// No history operation is currently in progress.
    NoOperationInProgress,
    /// Requested path is not currently conflicted.
    ConflictNotFound,
}

/// Structured error returned by Tauri commands.
///
/// The frontend localizes from [`Self::code`]; `message` is a safe diagnostic
/// and `details` contains optional non-secret context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    /// Stable error code.
    pub code: CommandErrorCode,
    /// Safe English diagnostic message.
    pub message: String,
    /// Optional key/value context without secrets.
    pub details: Option<BTreeMap<String, String>>,
}

impl CommandError {
    /// Builds an internal error from a non-domain failure.
    #[must_use]
    pub fn internal(message: impl Into<String>) -> Self {
        Self {
            code: CommandErrorCode::Internal,
            message: message.into(),
            details: None,
        }
    }

    /// Builds an error for an unknown repository identifier.
    #[must_use]
    pub fn unknown_repository(repo_id: &str) -> Self {
        let mut details = BTreeMap::new();
        let _ = details.insert("repoId".to_owned(), repo_id.to_owned());
        Self {
            code: CommandErrorCode::UnknownRepository,
            message: format!("repository {repo_id} is not open"),
            details: Some(details),
        }
    }

    /// Maps a core engine error to a stable boundary error.
    #[must_use]
    pub fn from_engine(error: EngineError) -> Self {
        let code = match &error {
            EngineError::NotARepository => CommandErrorCode::NotARepository,
            EngineError::BareRepository => CommandErrorCode::BareRepository,
            EngineError::InvalidPath(_) => CommandErrorCode::InvalidPath,
            EngineError::InvalidObjectId(_) => CommandErrorCode::InvalidObjectId,
            EngineError::ObjectNotFound(_) => CommandErrorCode::ObjectNotFound,
            EngineError::InvalidCursor(_) => CommandErrorCode::InvalidCursor,
            EngineError::Unsupported(_) => CommandErrorCode::UnsupportedOperation,
            EngineError::StaleDiff(_) => CommandErrorCode::StaleDiff,
            EngineError::PatchNotSupported(_) => CommandErrorCode::PatchNotSupported,
            EngineError::InvalidOperation(_) => CommandErrorCode::InvalidOperation,
            EngineError::NothingToCommit => CommandErrorCode::NothingToCommit,
            EngineError::IdentityMissing => CommandErrorCode::IdentityMissing,
            EngineError::HookFailed(_) => CommandErrorCode::HookFailed,
            EngineError::InvalidReferenceName(_) => CommandErrorCode::InvalidReferenceName,
            EngineError::ReferenceNotFound(_) => CommandErrorCode::ReferenceNotFound,
            EngineError::ReferenceExists(_) => CommandErrorCode::ReferenceExists,
            EngineError::CheckoutConflict(_) => CommandErrorCode::CheckoutConflict,
            EngineError::StashEmpty => CommandErrorCode::StashEmpty,
            EngineError::AuthenticationFailed(_) => CommandErrorCode::AuthenticationFailed,
            EngineError::NetworkError(_) => CommandErrorCode::NetworkError,
            EngineError::NonFastForward(_) => CommandErrorCode::NonFastForward,
            EngineError::RemoteNotFound(_) => CommandErrorCode::RemoteNotFound,
            EngineError::RemoteExists(_) => CommandErrorCode::RemoteExists,
            EngineError::InvalidRemoteName(_) => CommandErrorCode::InvalidRemoteName,
            EngineError::InvalidRemoteUrl(_) => CommandErrorCode::InvalidRemoteUrl,
            EngineError::NoUpstream(_) => CommandErrorCode::NoUpstream,
            EngineError::Cancelled => CommandErrorCode::Cancelled,
            EngineError::DirtyWorkingTree(_) => CommandErrorCode::DirtyWorkingTree,
            EngineError::OperationInProgress(_) => CommandErrorCode::OperationInProgress,
            EngineError::UnresolvedConflicts(_) => CommandErrorCode::UnresolvedConflicts,
            EngineError::NoOperationInProgress => CommandErrorCode::NoOperationInProgress,
            EngineError::ConflictNotFound(_) => CommandErrorCode::ConflictNotFound,
            EngineError::CliUnavailable(_) => CommandErrorCode::GitCliUnavailable,
            EngineError::CommandFailed { .. } => CommandErrorCode::GitCommandFailed,
            EngineError::Git2(_) => CommandErrorCode::GitError,
            EngineError::Io(_) => CommandErrorCode::IoError,
        };
        let details = match &error {
            EngineError::InvalidObjectId(oid) | EngineError::ObjectNotFound(oid) => {
                let mut details = BTreeMap::new();
                let _ = details.insert("oid".to_owned(), oid.clone());
                Some(details)
            }
            EngineError::HookFailed(output)
            | EngineError::AuthenticationFailed(output)
            | EngineError::NetworkError(output)
            | EngineError::NonFastForward(output)
            | EngineError::DirtyWorkingTree(output)
            | EngineError::UnresolvedConflicts(output) => {
                let trimmed = output.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    let mut details = BTreeMap::new();
                    let _ = details.insert("output".to_owned(), truncate_utf8(trimmed, 4_096));
                    Some(details)
                }
            }
            _ => None,
        };
        Self {
            code,
            message: error.to_string(),
            details,
        }
    }
}

impl From<EngineError> for CommandError {
    fn from(error: EngineError) -> Self {
        Self::from_engine(error)
    }
}

fn truncate_utf8(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_owned();
    }
    let mut end = 0;
    for (index, ch) in input.char_indices() {
        let next = index + ch.len_utf8();
        if next > max_bytes {
            break;
        }
        end = next;
    }
    format!("{}…", &input[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_every_engine_error_to_a_stable_code() {
        let cases = [
            (
                EngineError::NotARepository,
                CommandErrorCode::NotARepository,
            ),
            (
                EngineError::BareRepository,
                CommandErrorCode::BareRepository,
            ),
            (
                EngineError::InvalidPath("missing".to_owned()),
                CommandErrorCode::InvalidPath,
            ),
            (
                EngineError::InvalidObjectId("bad".to_owned()),
                CommandErrorCode::InvalidObjectId,
            ),
            (
                EngineError::ObjectNotFound("bad".to_owned()),
                CommandErrorCode::ObjectNotFound,
            ),
            (
                EngineError::InvalidCursor("bad".to_owned()),
                CommandErrorCode::InvalidCursor,
            ),
            (
                EngineError::Unsupported("nope".to_owned()),
                CommandErrorCode::UnsupportedOperation,
            ),
            (
                EngineError::StaleDiff("old".to_owned()),
                CommandErrorCode::StaleDiff,
            ),
            (
                EngineError::PatchNotSupported("binary".to_owned()),
                CommandErrorCode::PatchNotSupported,
            ),
            (
                EngineError::InvalidOperation("bad".to_owned()),
                CommandErrorCode::InvalidOperation,
            ),
            (
                EngineError::NothingToCommit,
                CommandErrorCode::NothingToCommit,
            ),
            (
                EngineError::IdentityMissing,
                CommandErrorCode::IdentityMissing,
            ),
            (
                EngineError::HookFailed("rejected".to_owned()),
                CommandErrorCode::HookFailed,
            ),
            (
                EngineError::InvalidReferenceName("bad".to_owned()),
                CommandErrorCode::InvalidReferenceName,
            ),
            (
                EngineError::ReferenceNotFound("missing".to_owned()),
                CommandErrorCode::ReferenceNotFound,
            ),
            (
                EngineError::ReferenceExists("exists".to_owned()),
                CommandErrorCode::ReferenceExists,
            ),
            (
                EngineError::CheckoutConflict("conflict".to_owned()),
                CommandErrorCode::CheckoutConflict,
            ),
            (EngineError::StashEmpty, CommandErrorCode::StashEmpty),
            (
                EngineError::AuthenticationFailed("denied".to_owned()),
                CommandErrorCode::AuthenticationFailed,
            ),
            (
                EngineError::NetworkError("offline".to_owned()),
                CommandErrorCode::NetworkError,
            ),
            (
                EngineError::NonFastForward("rejected".to_owned()),
                CommandErrorCode::NonFastForward,
            ),
            (
                EngineError::RemoteNotFound("origin".to_owned()),
                CommandErrorCode::RemoteNotFound,
            ),
            (
                EngineError::RemoteExists("origin".to_owned()),
                CommandErrorCode::RemoteExists,
            ),
            (
                EngineError::InvalidRemoteName("bad".to_owned()),
                CommandErrorCode::InvalidRemoteName,
            ),
            (
                EngineError::InvalidRemoteUrl("bad".to_owned()),
                CommandErrorCode::InvalidRemoteUrl,
            ),
            (
                EngineError::NoUpstream("main".to_owned()),
                CommandErrorCode::NoUpstream,
            ),
            (EngineError::Cancelled, CommandErrorCode::Cancelled),
            (
                EngineError::DirtyWorkingTree("dirty".to_owned()),
                CommandErrorCode::DirtyWorkingTree,
            ),
            (
                EngineError::OperationInProgress("merge".to_owned()),
                CommandErrorCode::OperationInProgress,
            ),
            (
                EngineError::UnresolvedConflicts("a.txt".to_owned()),
                CommandErrorCode::UnresolvedConflicts,
            ),
            (
                EngineError::NoOperationInProgress,
                CommandErrorCode::NoOperationInProgress,
            ),
            (
                EngineError::ConflictNotFound("a.txt".to_owned()),
                CommandErrorCode::ConflictNotFound,
            ),
            (
                EngineError::CliUnavailable("missing git".to_owned()),
                CommandErrorCode::GitCliUnavailable,
            ),
            (
                EngineError::CommandFailed {
                    code: Some(128),
                    stderr: "failed".to_owned(),
                },
                CommandErrorCode::GitCommandFailed,
            ),
            (
                EngineError::Git2("libgit2 failed".to_owned()),
                CommandErrorCode::GitError,
            ),
            (
                EngineError::Io(std::io::Error::other("disk")),
                CommandErrorCode::IoError,
            ),
        ];
        for (engine_error, expected) in cases {
            let mapped = CommandError::from_engine(engine_error);
            assert_eq!(mapped.code, expected);
            assert!(!mapped.message.is_empty());
        }
    }

    #[test]
    fn object_errors_carry_oid_details() {
        let mapped = CommandError::from_engine(EngineError::InvalidObjectId("xyz".to_owned()));
        assert_eq!(
            mapped
                .details
                .as_ref()
                .and_then(|details| details.get("oid")),
            Some(&"xyz".to_owned())
        );
    }

    #[test]
    fn unknown_repository_carries_repo_id() {
        let mapped = CommandError::unknown_repository("repo-42");
        assert_eq!(mapped.code, CommandErrorCode::UnknownRepository);
        assert_eq!(
            mapped
                .details
                .as_ref()
                .and_then(|details| details.get("repoId")),
            Some(&"repo-42".to_owned())
        );
    }

    #[test]
    fn hook_failed_carries_bounded_output_details() {
        let short = CommandError::from_engine(EngineError::HookFailed("lint failed".to_owned()));
        assert_eq!(
            short
                .details
                .as_ref()
                .and_then(|details| details.get("output")),
            Some(&"lint failed".to_owned())
        );

        let huge = "x".repeat(5_000);
        let bounded = CommandError::from_engine(EngineError::HookFailed(huge));
        let output = bounded
            .details
            .as_ref()
            .and_then(|details| details.get("output"));
        assert!(output.is_some_and(|value| value.ends_with('…') && value.len() < 4_200));
    }
}
