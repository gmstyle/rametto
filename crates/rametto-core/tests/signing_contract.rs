//! Contract tests for repository Git config management, SSH commit signing,
//! and signature verification.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::Path;
use std::process::Command;

use rametto_core::{
    CommitRequest, ConfigScope, RepositoryService, SignatureStatus, SigningFormat,
    UpdateRepositoryGitConfigRequest,
};

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn has_ssh_keygen() -> bool {
    Command::new("ssh-keygen").arg("-?").output().is_ok()
}

#[test]
fn reads_updates_and_unsets_local_git_config() {
    let dir = tempfile::tempdir().expect("tempdir");
    git(dir.path(), &["init", "--initial-branch", "main"]);
    let service = RepositoryService::new();

    let updated = service
        .update_repository_git_config(
            dir.path(),
            &UpdateRepositoryGitConfigRequest {
                scope: ConfigScope::Local,
                user_name: Some("Alice Dev".to_owned()),
                user_email: Some("alice@example.com".to_owned()),
                signing_format: Some(SigningFormat::Ssh),
                signing_key: Some("/tmp/fake.pub".to_owned()),
                commit_gpgsign: Some(true),
                tag_gpgsign: Some(false),
                ssh_allowed_signers: Some("/tmp/allowed_signers".to_owned()),
            },
        )
        .expect("update local config");

    assert_eq!(updated.local_user_name.as_deref(), Some("Alice Dev"));
    assert_eq!(
        updated.local_user_email.as_deref(),
        Some("alice@example.com")
    );
    assert_eq!(updated.local_signing_format, Some(SigningFormat::Ssh));
    assert_eq!(updated.effective_signing_format, SigningFormat::Ssh);
    assert_eq!(updated.local_signing_key.as_deref(), Some("/tmp/fake.pub"));
    assert_eq!(updated.local_commit_gpgsign, Some(true));
    assert!(updated.effective_commit_gpgsign);
    assert_eq!(updated.local_tag_gpgsign, Some(false));
    assert!(!updated.effective_tag_gpgsign);
    assert_eq!(
        updated.local_ssh_allowed_signers.as_deref(),
        Some("/tmp/allowed_signers")
    );

    // Unset values cleanly.
    let cleared = service
        .update_repository_git_config(
            dir.path(),
            &UpdateRepositoryGitConfigRequest {
                scope: ConfigScope::Local,
                user_name: Some("Alice Dev".to_owned()),
                user_email: Some("alice@example.com".to_owned()),
                signing_format: None,
                signing_key: None,
                commit_gpgsign: None,
                tag_gpgsign: None,
                ssh_allowed_signers: None,
            },
        )
        .expect("clear local signing config");
    assert_eq!(cleared.local_signing_key, None);
    assert_eq!(cleared.local_commit_gpgsign, None);
    assert_eq!(cleared.local_ssh_allowed_signers, None);
}

#[test]
fn signs_commits_with_ssh_and_verifies_via_allowed_signers() {
    if !has_ssh_keygen() {
        return;
    }
    let dir = tempfile::tempdir().expect("tempdir");
    let repo = dir.path().join("repo");
    fs::create_dir_all(&repo).expect("mkdir repo");
    git(&repo, &["init", "--initial-branch", "main"]);

    let key_path = dir.path().join("id_ed25519");
    let keygen = Command::new("ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-C",
            "alice@example.com",
            "-f",
        ])
        .arg(&key_path)
        .output()
        .expect("run ssh-keygen");
    assert!(
        keygen.status.success(),
        "ssh-keygen failed: {}",
        String::from_utf8_lossy(&keygen.stderr)
    );
    let pub_path = dir.path().join("id_ed25519.pub");
    let pub_contents = fs::read_to_string(&pub_path).expect("read pubkey");
    let allowed_signers = dir.path().join("allowed_signers");
    fs::write(
        &allowed_signers,
        format!("alice@example.com {pub_contents}"),
    )
    .expect("write allowed_signers");

    let service = RepositoryService::new();
    service
        .update_repository_git_config(
            &repo,
            &UpdateRepositoryGitConfigRequest {
                scope: ConfigScope::Local,
                user_name: Some("Alice".to_owned()),
                user_email: Some("alice@example.com".to_owned()),
                signing_format: Some(SigningFormat::Ssh),
                signing_key: Some(pub_path.to_string_lossy().into_owned()),
                commit_gpgsign: Some(true),
                tag_gpgsign: None,
                ssh_allowed_signers: None,
            },
        )
        .expect("configure ssh signing");

    // Automatic signing via commit.gpgsign = true (sign: None triggers CLI fallback).
    fs::write(repo.join("a.txt"), "hello\n").expect("write a.txt");
    git(&repo, &["add", "a.txt"]);
    let signed = service
        .commit(
            &repo,
            &CommitRequest {
                message: "Signed commit\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect("commit signed");

    // Without allowedSignersFile, Git reports CannotVerify (or missing trust).
    let unverified = service
        .commit_signature(&repo, &signed.oid)
        .expect("verify without allowed_signers");
    assert_eq!(unverified.format, Some(SigningFormat::Ssh));
    assert_ne!(unverified.status, SignatureStatus::Unsigned);

    // Explicit opt-out creates an unsigned commit even when commit.gpgsign = true.
    fs::write(repo.join("b.txt"), "world\n").expect("write b.txt");
    git(&repo, &["add", "b.txt"]);
    let unsigned = service
        .commit(
            &repo,
            &CommitRequest {
                message: "Unsigned commit\n".to_owned(),
                amend: false,
                sign: Some(false),
            },
        )
        .expect("commit unsigned");
    let unsigned_sig = service
        .commit_signature(&repo, &unsigned.oid)
        .expect("verify unsigned");
    assert_eq!(unsigned_sig.status, SignatureStatus::Unsigned);

    // Configure allowedSignersFile and verify Good SSH signature.
    service
        .update_repository_git_config(
            &repo,
            &UpdateRepositoryGitConfigRequest {
                scope: ConfigScope::Local,
                user_name: Some("Alice".to_owned()),
                user_email: Some("alice@example.com".to_owned()),
                signing_format: Some(SigningFormat::Ssh),
                signing_key: Some(pub_path.to_string_lossy().into_owned()),
                commit_gpgsign: Some(true),
                tag_gpgsign: None,
                ssh_allowed_signers: Some(allowed_signers.to_string_lossy().into_owned()),
            },
        )
        .expect("set allowed signers");

    let verified = service
        .commit_signature(&repo, &signed.oid)
        .expect("verify with allowed_signers");
    assert_eq!(verified.status, SignatureStatus::Good);
    assert_eq!(verified.format, Some(SigningFormat::Ssh));
    assert_eq!(verified.signer.as_deref(), Some("alice@example.com"));
}
