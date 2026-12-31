//! Contract tests for Block 1.1 branch and tag ergonomics.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;

use rametto_core::{
    DeleteRemoteRefRequest, EngineError, Git2Engine, GitCliEngine, GitEngine, PushTagsRequest,
    RefKind, RemoteRefKind, RepositoryService,
};
use tempfile::TempDir;

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Rametto Test")
        .env("GIT_AUTHOR_EMAIL", "test@rametto.invalid")
        .env("GIT_COMMITTER_NAME", "Rametto Test")
        .env("GIT_COMMITTER_EMAIL", "test@rametto.invalid")
        .env("GIT_AUTHOR_DATE", "1700000000 +0000")
        .env("GIT_COMMITTER_DATE", "1700000000 +0000")
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn init_repo_with_identity(dir: &Path) {
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.name", "Rametto Test"]);
    git(dir, &["config", "user.email", "test@rametto.invalid"]);
    fs::write(dir.join("README.md"), "initial\n").expect("write README");
    git(dir, &["add", "README.md"]);
    git(dir, &["commit", "-m", "Initial commit"]);
}

#[test]
fn refs_exposes_annotated_tag_metadata_with_engine_parity() {
    let temp = TempDir::new().expect("tempdir");
    init_repo_with_identity(temp.path());
    git(temp.path(), &["tag", "v0.1.0"]);
    git(
        temp.path(),
        &[
            "tag",
            "-a",
            "v0.2.0",
            "-m",
            "Release v0.2.0\n\nSecond paragraph",
        ],
    );

    let git2_refs = Git2Engine.refs(temp.path()).expect("git2 refs");
    let cli_refs = GitCliEngine::new().refs(temp.path()).expect("cli refs");

    let git2_tags: Vec<_> = git2_refs
        .into_iter()
        .filter(|entry| entry.kind == RefKind::Tag)
        .collect();
    let cli_tags: Vec<_> = cli_refs
        .into_iter()
        .filter(|entry| entry.kind == RefKind::Tag)
        .collect();

    assert_eq!(git2_tags, cli_tags);
    let light = git2_tags
        .iter()
        .find(|entry| entry.name == "v0.1.0")
        .expect("lightweight tag");
    assert!(!light.is_annotated);
    assert_eq!(light.tag_message, None);
    assert!(light.tagger_date.is_some());

    let annotated = git2_tags
        .iter()
        .find(|entry| entry.name == "v0.2.0")
        .expect("annotated tag");
    assert!(annotated.is_annotated);
    assert_eq!(annotated.tag_message.as_deref(), Some("Release v0.2.0"));
    assert_eq!(annotated.tagger_date, Some(1_700_000_000));
}

#[test]
fn create_branch_with_options_tracks_upstream_and_rolls_back_on_conflict() {
    let temp = TempDir::new().expect("tempdir");
    let bare = temp.path().join("origin.git");
    let repo = temp.path().join("work");
    fs::create_dir_all(&repo).expect("create work dir");
    git(
        temp.path(),
        &["init", "--bare", bare.to_str().expect("utf8")],
    );
    init_repo_with_identity(&repo);
    git(
        &repo,
        &["remote", "add", "origin", bare.to_str().expect("utf8")],
    );
    git(&repo, &["push", "-u", "origin", "main"]);

    // Create a second commit on a remote-tracking branch and check main back out.
    git(&repo, &["checkout", "-b", "feature/login"]);
    fs::write(repo.join("login.txt"), "login\n").expect("write login");
    git(&repo, &["add", "login.txt"]);
    git(&repo, &["commit", "-m", "Add login"]);
    let feature_oid = git(&repo, &["rev-parse", "HEAD"]);
    git(&repo, &["push", "origin", "feature/login"]);
    git(&repo, &["checkout", "main"]);
    git(&repo, &["branch", "-D", "feature/login"]);
    git(&repo, &["fetch", "origin"]);

    let service = RepositoryService::new();
    service
        .create_branch_with_options(
            &repo,
            "feature/login",
            Some(&feature_oid),
            true,
            Some("origin/feature/login"),
        )
        .expect("create branch with tracking and checkout");

    assert_eq!(
        git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "feature/login"
    );
    assert_eq!(
        git(&repo, &["rev-parse", "--abbrev-ref", "@{upstream}"]),
        "origin/feature/login"
    );

    // Trigger checkout conflict with an untracked file colliding with main's state.
    git(&repo, &["checkout", "main"]);
    fs::write(repo.join("login.txt"), "untracked conflict\n").expect("write conflict file");
    let err = service
        .create_branch_with_options(&repo, "conflict-branch", Some(&feature_oid), true, None)
        .expect_err("checkout conflict expected");
    assert!(matches!(err, EngineError::CheckoutConflict(_)));
    let branches = git(&repo, &["branch", "--list", "conflict-branch"]);
    assert!(
        branches.is_empty(),
        "branch should be rolled back on checkout conflict"
    );
}

#[test]
fn push_tags_and_delete_remote_ref_work_against_bare_remotes() {
    let temp = TempDir::new().expect("tempdir");
    let origin = temp.path().join("origin.git");
    let mirror = temp.path().join("mirror.git");
    let repo = temp.path().join("work");
    fs::create_dir_all(&repo).expect("create work dir");

    git(
        temp.path(),
        &["init", "--bare", origin.to_str().expect("utf8")],
    );
    git(
        temp.path(),
        &["init", "--bare", mirror.to_str().expect("utf8")],
    );
    init_repo_with_identity(&repo);
    git(
        &repo,
        &["remote", "add", "origin", origin.to_str().expect("utf8")],
    );
    git(
        &repo,
        &["remote", "add", "mirror", mirror.to_str().expect("utf8")],
    );
    git(&repo, &["push", "-u", "origin", "main"]);
    git(&repo, &["checkout", "-b", "topic"]);
    fs::write(repo.join("topic.txt"), "topic\n").expect("write topic");
    git(&repo, &["add", "topic.txt"]);
    git(&repo, &["commit", "-m", "Topic commit"]);
    git(&repo, &["push", "origin", "topic"]);
    git(&repo, &["tag", "v1.0.0", "main"]);
    git(&repo, &["tag", "v1.1.0", "topic"]);

    let service = RepositoryService::new();
    let cancel = AtomicBool::new(false);

    // Push only v1.0.0 to origin.
    service
        .push_tags(
            &repo,
            &PushTagsRequest {
                remote: Some("origin".to_owned()),
                tag_name: Some("v1.0.0".to_owned()),
            },
            &cancel,
            &mut |_| {},
        )
        .expect("push single tag");
    let origin_tags = git(&origin, &["tag", "--list"]);
    assert_eq!(origin_tags, "v1.0.0");
    assert!(git(&mirror, &["tag", "--list"]).is_empty());

    // Push all tags to all remotes.
    service
        .push_tags(
            &repo,
            &PushTagsRequest {
                remote: None,
                tag_name: None,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("push all tags to all remotes");
    assert_eq!(git(&origin, &["tag", "--list"]), "v1.0.0\nv1.1.0");
    assert_eq!(git(&mirror, &["tag", "--list"]), "v1.0.0\nv1.1.0");

    // Delete single remote tag on origin.
    service
        .delete_remote_ref(
            &repo,
            &DeleteRemoteRefRequest {
                remote: "origin".to_owned(),
                kind: RemoteRefKind::Tag,
                name: "v1.1.0".to_owned(),
            },
            &cancel,
            &mut |_| {},
        )
        .expect("delete remote tag");
    assert_eq!(git(&origin, &["tag", "--list"]), "v1.0.0");
    assert_eq!(git(&repo, &["tag", "--list"]), "v1.0.0\nv1.1.0");

    // Delete remote branch on origin.
    service
        .delete_remote_ref(
            &repo,
            &DeleteRemoteRefRequest {
                remote: "origin".to_owned(),
                kind: RemoteRefKind::Branch,
                name: "topic".to_owned(),
            },
            &cancel,
            &mut |_| {},
        )
        .expect("delete remote branch");
    assert!(git(&origin, &["branch", "--list", "topic"]).is_empty());

    // Reject flag-like / invalid names.
    let err = service
        .push_tags(
            &repo,
            &PushTagsRequest {
                remote: Some("origin".to_owned()),
                tag_name: Some("--delete".to_owned()),
            },
            &cancel,
            &mut |_| {},
        )
        .expect_err("invalid tag name");
    assert!(matches!(err, EngineError::InvalidReferenceName(_)));
}
