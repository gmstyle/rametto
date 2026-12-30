//! Domain models and pure parsers for Git commit signing (GPG / SSH / X.509),
//! signature verification, and repository Git identity/signing configuration.

use crate::EngineError;

/// Maximum bytes retained from raw GPG/SSH verification output.
pub const MAX_SIGNATURE_OUTPUT_BYTES: usize = 4 * 1024;
/// Maximum number of local SSH public keys discovered from `~/.ssh`.
pub const MAX_DISCOVERED_SSH_KEYS: usize = 32;

/// Cryptographic signing format configured via `gpg.format`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SigningFormat {
    /// OpenPGP / GPG (`gpg.format = openpgp`).
    OpenPgp,
    /// OpenSSH (`gpg.format = ssh`).
    Ssh,
    /// X.509 / S/MIME (`gpg.format = x509`).
    X509,
}

impl SigningFormat {
    /// Canonical value written to `gpg.format`.
    #[must_use]
    pub const fn as_git_value(self) -> &'static str {
        match self {
            Self::OpenPgp => "openpgp",
            Self::Ssh => "ssh",
            Self::X509 => "x509",
        }
    }

    /// Parses a `gpg.format` value case-insensitively.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "openpgp" | "gpg" => Some(Self::OpenPgp),
            "ssh" => Some(Self::Ssh),
            "x509" => Some(Self::X509),
            _ => None,
        }
    }
}

/// Verification outcome mapped from Git's `%G?` placeholder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignatureStatus {
    /// Commit carries no cryptographic signature (`N`).
    Unsigned,
    /// Valid signature with trusted key (`G`).
    Good,
    /// Invalid or tampered signature (`B`).
    Bad,
    /// Valid signature, but key validity is unknown (`U`).
    GoodUnknownValidity,
    /// Valid signature that has expired (`X`).
    GoodExpired,
    /// Valid signature made by an expired key (`Y`).
    GoodExpiredKey,
    /// Valid signature made by a revoked key (`R`).
    GoodRevokedKey,
    /// Signature present, but could not be verified locally (`E`).
    CannotVerify,
}

/// Signature metadata and verification result for a single commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommitSignature {
    /// Verification status.
    pub status: SignatureStatus,
    /// Detected signing format, when signed.
    pub format: Option<SigningFormat>,
    /// Signer name/identity reported by Git (`%GS`).
    pub signer: Option<String>,
    /// Key ID used to sign (`%GK`).
    pub key: Option<String>,
    /// Primary key fingerprint (`%GF`).
    pub fingerprint: Option<String>,
    /// Trust level string reported by Git (`%GT`).
    pub trust_level: Option<String>,
    /// Bounded raw verification message (`%GG`).
    pub raw_output: Option<String>,
}

impl CommitSignature {
    /// Returns an unsigned placeholder result.
    #[must_use]
    pub const fn unsigned() -> Self {
        Self {
            status: SignatureStatus::Unsigned,
            format: None,
            signer: None,
            key: None,
            fingerprint: None,
            trust_level: None,
            raw_output: None,
        }
    }
}

/// Local signing key discovered on the user's machine (best-effort, public metadata only).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalSigningKey {
    /// Key format (`openpgp` or `ssh`).
    pub format: SigningFormat,
    /// Value suitable for `user.signingkey` (key ID or path to `.pub`).
    pub value: String,
    /// Human-readable label shown in the picker.
    pub label: String,
}

/// Git configuration write scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigScope {
    /// Repository-local `.git/config`.
    Local,
    /// User-global `~/.gitconfig`.
    Global,
}

/// Snapshot of local and effective Git identity and signing configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepositoryGitConfig {
    /// Repository-local `user.name`.
    pub local_user_name: Option<String>,
    /// Repository-local `user.email`.
    pub local_user_email: Option<String>,
    /// Effective `user.name` (local overriding global/system).
    pub effective_user_name: Option<String>,
    /// Effective `user.email` (local overriding global/system).
    pub effective_user_email: Option<String>,
    /// Repository-local `gpg.format`.
    pub local_signing_format: Option<SigningFormat>,
    /// Effective `gpg.format` (defaults to `OpenPgp` when unset in Git).
    pub effective_signing_format: SigningFormat,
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
    pub discovered_keys: Vec<LocalSigningKey>,
}

/// Request to update Git identity and signing keys for a scope.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateRepositoryGitConfigRequest {
    /// Target Git configuration scope (`local` or `global`).
    pub scope: ConfigScope,
    /// Value for `user.name` (`None` unsets in the target scope).
    pub user_name: Option<String>,
    /// Value for `user.email` (`None` unsets in the target scope).
    pub user_email: Option<String>,
    /// Value for `gpg.format` (`None` unsets in the target scope).
    pub signing_format: Option<SigningFormat>,
    /// Value for `user.signingkey` (`None` unsets in the target scope).
    pub signing_key: Option<String>,
    /// Value for `commit.gpgsign` (`None` unsets in the target scope).
    pub commit_gpgsign: Option<bool>,
    /// Value for `tag.gpgSign` (`None` unsets in the target scope).
    pub tag_gpgsign: Option<bool>,
    /// Value for `gpg.ssh.allowedSignersFile` (`None` unsets in the target scope).
    pub ssh_allowed_signers: Option<String>,
}

/// Parses `git log -1 --format=%G?%x1f%GS%x1f%GK%x1f%GF%x1f%GT%x1f%GG` output
/// and optionally inspects the raw commit object to identify the signing format.
#[must_use]
pub fn parse_commit_signature(log_output: &[u8], raw_commit: &[u8]) -> CommitSignature {
    let text = String::from_utf8_lossy(log_output);
    let mut parts = text.splitn(6, '\u{1f}');
    let code = parts.next().unwrap_or("").trim();
    let status = match code {
        "G" => SignatureStatus::Good,
        "B" => SignatureStatus::Bad,
        "U" => SignatureStatus::GoodUnknownValidity,
        "X" => SignatureStatus::GoodExpired,
        "Y" => SignatureStatus::GoodExpiredKey,
        "R" => SignatureStatus::GoodRevokedKey,
        "E" => SignatureStatus::CannotVerify,
        _ => return CommitSignature::unsigned(),
    };

    let opt_trim = |value: Option<&str>| -> Option<String> {
        value
            .map(str::trim)
            .filter(|trimmed| !trimmed.is_empty())
            .map(ToOwned::to_owned)
    };
    let signer = opt_trim(parts.next());
    let key = opt_trim(parts.next());
    let fingerprint = opt_trim(parts.next());
    let trust_level = opt_trim(parts.next());
    let raw_output =
        opt_trim(parts.next()).map(|raw| truncate_utf8(&raw, MAX_SIGNATURE_OUTPUT_BYTES));

    let format = detect_signing_format(raw_commit);

    CommitSignature {
        status,
        format,
        signer,
        key,
        fingerprint,
        trust_level,
        raw_output,
    }
}

/// Detects signing format from the raw commit header (`gpgsig`).
#[must_use]
pub fn detect_signing_format(raw_commit: &[u8]) -> Option<SigningFormat> {
    if raw_commit.is_empty() {
        return None;
    }
    let text = String::from_utf8_lossy(raw_commit);
    if text.contains("BEGIN SSH SIGNATURE") {
        Some(SigningFormat::Ssh)
    } else if text.contains("BEGIN PGP SIGNATURE") {
        Some(SigningFormat::OpenPgp)
    } else if text.contains("BEGIN SIGNED MESSAGE") || text.contains("BEGIN PKCS7") {
        Some(SigningFormat::X509)
    } else {
        None
    }
}

/// Parses `gpg --batch --list-secret-keys --keyid-format=long --with-colons` output.
#[must_use]
pub fn parse_gpg_secret_keys(colons_output: &str) -> Vec<LocalSigningKey> {
    let mut keys = Vec::new();
    let mut current_key_id: Option<String> = None;
    let mut current_fpr: Option<String> = None;
    let mut current_uid: Option<String> = None;

    let flush = |keys: &mut Vec<LocalSigningKey>,
                 key_id: &mut Option<String>,
                 fpr: &mut Option<String>,
                 uid: &mut Option<String>| {
        if let Some(id) = key_id.take() {
            let value = fpr.take().unwrap_or_else(|| id.clone());
            let label = match uid.take() {
                Some(name) if !name.is_empty() => format!("{name} ({id})"),
                _ => id,
            };
            keys.push(LocalSigningKey {
                format: SigningFormat::OpenPgp,
                value,
                label,
            });
        } else {
            *fpr = None;
            *uid = None;
        }
    };

    for line in colons_output.lines() {
        let fields: Vec<&str> = line.split(':').collect();
        match fields.first().copied() {
            Some("sec") => {
                flush(
                    &mut keys,
                    &mut current_key_id,
                    &mut current_fpr,
                    &mut current_uid,
                );
                current_key_id = fields
                    .get(4)
                    .copied()
                    .filter(|value| !value.is_empty())
                    .map(ToOwned::to_owned);
            }
            Some("fpr") if current_key_id.is_some() && current_fpr.is_none() => {
                current_fpr = fields
                    .get(9)
                    .copied()
                    .filter(|value| !value.is_empty())
                    .map(ToOwned::to_owned);
            }
            Some("uid") if current_key_id.is_some() && current_uid.is_none() => {
                current_uid = fields
                    .get(9)
                    .copied()
                    .filter(|value| !value.is_empty())
                    .map(ToOwned::to_owned);
            }
            _ => {}
        }
    }
    flush(
        &mut keys,
        &mut current_key_id,
        &mut current_fpr,
        &mut current_uid,
    );
    keys
}

/// Formats a display label for a discovered SSH public key file.
#[must_use]
pub fn parse_ssh_public_key_label(file_name: &str, content: &str) -> String {
    let first_line = content.lines().next().unwrap_or("").trim();
    let mut parts = first_line.splitn(3, char::is_whitespace);
    let key_type = parts.next().unwrap_or("");
    let _blob = parts.next();
    let comment = parts.next().map(str::trim).unwrap_or("");
    if !comment.is_empty() {
        format!("{file_name} — {comment}")
    } else if !key_type.is_empty() {
        format!("{file_name} ({key_type})")
    } else {
        file_name.to_owned()
    }
}

/// Validates a single-line Git config value to prevent newline/NUL injection.
///
/// # Errors
///
/// Returns [`EngineError::InvalidOperation`] if `value` contains NUL, CR, or LF.
pub fn validate_git_config_value(value: &str) -> Result<(), EngineError> {
    if value
        .bytes()
        .any(|byte| byte == 0 || byte == b'\n' || byte == b'\r')
    {
        return Err(EngineError::InvalidOperation(
            "git config value must not contain newlines or NUL bytes".to_owned(),
        ));
    }
    Ok(())
}

fn truncate_utf8(input: &str, max_bytes: usize) -> String {
    if input.len() <= max_bytes {
        return input.to_owned();
    }
    let mut end = max_bytes;
    while !input.is_char_boundary(end) && end > 0 {
        end -= 1;
    }
    input[..end].to_owned()
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn parses_unsigned_and_signed_commit_metadata() {
        let unsigned = parse_commit_signature(b"N\x1f\x1f\x1f\x1f\x1f\n", b"");
        assert_eq!(unsigned.status, SignatureStatus::Unsigned);
        assert_eq!(unsigned.format, None);

        let ssh_raw =
            b"tree abc\ngpgsig -----BEGIN SSH SIGNATURE-----\n ...\n -----END SSH SIGNATURE-----\n";
        let good = parse_commit_signature(
            b"G\x1fAlice <alice@example.com>\x1fSHA256:xyz\x1fFPR123\x1f\x1fGood \"git\" signature\n",
            ssh_raw,
        );
        assert_eq!(good.status, SignatureStatus::Good);
        assert_eq!(good.format, Some(SigningFormat::Ssh));
        assert_eq!(good.signer.as_deref(), Some("Alice <alice@example.com>"));
        assert_eq!(good.key.as_deref(), Some("SHA256:xyz"));
        assert_eq!(good.fingerprint.as_deref(), Some("FPR123"));
        assert_eq!(good.raw_output.as_deref(), Some("Good \"git\" signature"));

        let gpg_raw = b"tree abc\ngpgsig -----BEGIN PGP SIGNATURE-----\n";
        let cannot_verify =
            parse_commit_signature(b"E\x1f\x1fDEAD\x1f\x1f\x1fNo public key\n", gpg_raw);
        assert_eq!(cannot_verify.status, SignatureStatus::CannotVerify);
        assert_eq!(cannot_verify.format, Some(SigningFormat::OpenPgp));
    }

    #[test]
    fn parses_gpg_secret_keys_and_ssh_labels() {
        let colons = concat!(
            "sec:u:255:22:ABCDEF0123456789:1700000000:::u:::scESC::::::ed25519:::\n",
            "fpr:::::::::1111222233334444555566667777888899990000:\n",
            "uid:u::::1700000000::HASH::Alice <alice@example.com>::::::::::0:\n",
            "sec:u:4096:1:1234567890ABCDEF:1700000001:::u:::scESC::::::rsa4096:::\n",
            "fpr:::::::::AAAABBBBCCCCDDDDEEEEFFFF00001111222233334444:\n",
        );
        let keys = parse_gpg_secret_keys(colons);
        assert_eq!(keys.len(), 2);
        assert_eq!(keys[0].value, "1111222233334444555566667777888899990000");
        assert_eq!(
            keys[0].label,
            "Alice <alice@example.com> (ABCDEF0123456789)"
        );
        assert_eq!(keys[1].label, "1234567890ABCDEF");

        assert_eq!(
            parse_ssh_public_key_label("id_ed25519.pub", "ssh-ed25519 AAAAC3Nza alice@laptop\n"),
            "id_ed25519.pub — alice@laptop"
        );
        assert_eq!(
            parse_ssh_public_key_label("id_ed25519.pub", "ssh-ed25519 AAAAC3Nza\n"),
            "id_ed25519.pub (ssh-ed25519)"
        );
    }

    #[test]
    fn validates_git_config_values() {
        assert!(validate_git_config_value("Alice Smith").is_ok());
        assert!(validate_git_config_value("bad\nvalue").is_err());
        assert!(validate_git_config_value("bad\rvalue").is_err());
        assert!(validate_git_config_value("bad\0value").is_err());
    }
}
