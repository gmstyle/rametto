//! Contract tests for visual interactive rebase (`plan`, `pick`, `reword`,
//! `edit`, `squash`, `fixup`, `drop`, conflicts, and cleanup).

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::Path;
use std::process::Command;

use rametto_core::{
    ConflictResolution, HistoryOutcome, InteractiveRebaseAction, InteractiveRebaseItem,
    InteractiveRebaseRequest, RawPath, RepositoryOperation, RepositoryService,
    ResolveConflictRequest,
};
use tempfile::TempDir;

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", "Alice")
        .env("GIT_AUTHOR_EMAIL", "alice@example.com")
        .env("GIT_COMMITTER_NAME", "Alice")
        .env("GIT_COMMITTER_EMAIL", "alice@example.com")
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn commit_file(dir: &Path, name: &str, content: &str, msg: &str) -> String {
    fs::write(dir.join(name), content).expect("write file");
    git(dir, &["add", name]);
    git(dir, &["commit", "-m", msg]);
    git(dir, &["rev-parse", "HEAD"])
}

fn setup_repo_with_spaces() -> (TempDir, std::path::PathBuf, Vec<String>) {
    let root = tempfile::tempdir().expect("tempdir");
    let repo = root.path().join("repo with spaces");
    fs::create_dir_all(&repo).expect("create repo dir");
    git(&repo, &["init", "--initial-branch", "main"]);
    git(&repo, &["config", "user.name", "Alice"]);
    git(&repo, &["config", "user.email", "alice@example.com"]);
    let c0 = commit_file(&repo, "base.txt", "base\n", "Base commit");
    let c1 = commit_file(&repo, "a.txt", "a1\n", "Add a");
    let c2 = commit_file(&repo, "b.txt", "b1\n", "Add b");
    let c3 = commit_file(&repo, "c.txt", "c1\n", "Add c");
    let c4 = commit_file(&repo, "d.txt", "d1\n", "Add d");
    let c5 = commit_file(&repo, "e.txt", "e1\n", "Add e");
    (root, repo, vec![c0, c1, c2, c3, c4, c5])
}

#[test]
fn plan_returns_oldest_first_and_detects_dirty_and_non_ancestor() {
    let (_root, repo, oids) = setup_repo_with_spaces();
    let service = RepositoryService::new();

    let plan = service
        .interactive_rebase_plan(&repo, &oids[0])
        .expect("load plan");
    assert_eq!(plan.base_commit.oid, oids[0]);
    assert_eq!(plan.head_oid, oids[5]);
    assert!(!plan.dirty_working_tree);
    assert!(!plan.has_merge_commits);
    let plan_oids: Vec<&str> = plan.commits.iter().map(|c| c.oid.as_str()).collect();
    assert_eq!(
        plan_oids,
        oids[1..].iter().map(String::as_str).collect::<Vec<_>>()
    );

    // Dirty worktree is reported.
    fs::write(repo.join("base.txt"), "modified\n").expect("modify base");
    let dirty_plan = service
        .interactive_rebase_plan(&repo, &oids[0])
        .expect("load dirty plan");
    assert!(dirty_plan.dirty_working_tree);
    git(&repo, &["checkout", "--", "base.txt"]);

    // Non-ancestor commit is rejected.
    git(&repo, &["checkout", "-b", "side", &oids[0]]);
    let side_oid = commit_file(&repo, "side.txt", "side\n", "Side commit");
    git(&repo, &["checkout", "main"]);
    assert!(service.interactive_rebase_plan(&repo, &side_oid).is_err());
}

#[test]
fn interactive_rebase_reorders_rewords_squashes_fixups_and_drops_safely() {
    let (_root, repo, oids) = setup_repo_with_spaces();
    let service = RepositoryService::new();

    let special_msg = "feat: combined $(echo PWNED) 'quotes'\n\nLine with \"double\" quotes";
    let request = InteractiveRebaseRequest {
        base_oid: oids[0].clone(),
        items: vec![
            InteractiveRebaseItem {
                oid: oids[2].clone(),
                action: InteractiveRebaseAction::Reword,
                message: Some("reworded b $(touch nope)".to_owned()),
            },
            InteractiveRebaseItem {
                oid: oids[1].clone(),
                action: InteractiveRebaseAction::Pick,
                message: None,
            },
            InteractiveRebaseItem {
                oid: oids[3].clone(),
                action: InteractiveRebaseAction::Squash,
                message: Some(special_msg.to_owned()),
            },
            InteractiveRebaseItem {
                oid: oids[4].clone(),
                action: InteractiveRebaseAction::Fixup,
                message: None,
            },
            InteractiveRebaseItem {
                oid: oids[5].clone(),
                action: InteractiveRebaseAction::Drop,
                message: None,
            },
        ],
    };

    let result = service
        .interactive_rebase(&repo, &request)
        .expect("run interactive rebase");
    assert_eq!(result.outcome, HistoryOutcome::Completed);
    assert_eq!(result.operation, None);
    assert!(!repo.join(".git/rametto-rebase").exists());
    assert!(!repo.join("e.txt").exists());
    assert!(repo.join("a.txt").exists());
    assert!(repo.join("b.txt").exists());
    assert!(repo.join("c.txt").exists());
    assert!(repo.join("d.txt").exists());

    let subjects = git(
        &repo,
        &[
            "log",
            "--reverse",
            "--format=%s",
            &format!("{}..HEAD", oids[0]),
        ],
    );
    let lines: Vec<&str> = subjects.lines().collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0], "reworded b $(touch nope)");
    assert_eq!(lines[1], "feat: combined $(echo PWNED) 'quotes'");

    let head_body = git(&repo, &["log", "-1", "--format=%B"]);
    assert!(head_body.contains("Line with \"double\" quotes"));
}

#[test]
fn interactive_rebase_edit_pauses_and_continues_with_subsequent_reword() {
    let (_root, repo, oids) = setup_repo_with_spaces();
    let service = RepositoryService::new();

    let request = InteractiveRebaseRequest {
        base_oid: oids[0].clone(),
        items: vec![
            InteractiveRebaseItem {
                oid: oids[1].clone(),
                action: InteractiveRebaseAction::Edit,
                message: None,
            },
            InteractiveRebaseItem {
                oid: oids[2].clone(),
                action: InteractiveRebaseAction::Reword,
                message: Some("Renamed B after edit".to_owned()),
            },
        ],
    };

    let paused = service
        .interactive_rebase(&repo, &request)
        .expect("start edit rebase");
    assert_eq!(paused.outcome, HistoryOutcome::Paused);
    assert_eq!(paused.operation, Some(RepositoryOperation::Rebase));
    assert!(repo.join(".git/rametto-rebase").exists());

    // Amend file during edit pause.
    fs::write(repo.join("a.txt"), "a1 amended\n").expect("amend a.txt");
    git(&repo, &["add", "a.txt"]);
    git(&repo, &["commit", "--amend", "--no-edit"]);

    let finished = service.continue_operation(&repo).expect("continue rebase");
    assert_eq!(finished.outcome, HistoryOutcome::Completed);
    assert_eq!(finished.operation, None);
    assert!(!repo.join(".git/rametto-rebase").exists());
    assert_eq!(
        fs::read_to_string(repo.join("a.txt")).expect("read a.txt"),
        "a1 amended\n"
    );
    assert_eq!(
        git(&repo, &["log", "-1", "--format=%s"]),
        "Renamed B after edit"
    );
}

#[test]
fn interactive_rebase_conflict_resolves_and_abort_cleans_state() {
    let root = tempfile::tempdir().expect("tempdir");
    let repo = root.path();
    git(repo, &["init", "--initial-branch", "main"]);
    git(repo, &["config", "user.name", "Alice"]);
    git(repo, &["config", "user.email", "alice@example.com"]);
    let c0 = commit_file(repo, "f.txt", "line0\n", "Base");
    let c1 = commit_file(repo, "f.txt", "line1\n", "One");
    let c2 = commit_file(repo, "f.txt", "line2\n", "Two");

    let service = RepositoryService::new();
    // Reorder Two before One -> conflict!
    let request = InteractiveRebaseRequest {
        base_oid: c0.clone(),
        items: vec![
            InteractiveRebaseItem {
                oid: c2.clone(),
                action: InteractiveRebaseAction::Pick,
                message: None,
            },
            InteractiveRebaseItem {
                oid: c1.clone(),
                action: InteractiveRebaseAction::Squash,
                message: Some("Squashed after conflict".to_owned()),
            },
        ],
    };

    let conflicted = service
        .interactive_rebase(repo, &request)
        .expect("run conflicting rebase");
    assert_eq!(conflicted.outcome, HistoryOutcome::Conflicted);
    assert_eq!(conflicted.operation, Some(RepositoryOperation::Rebase));
    assert!(repo.join(".git/rametto-rebase").exists());

    // Resolve and continue.
    service
        .resolve_conflict(
            repo,
            &ResolveConflictRequest {
                path: RawPath::from_bytes(b"f.txt"),
                resolution: ConflictResolution::CustomContent {
                    content: "merged\n".to_owned(),
                },
            },
        )
        .expect("resolve conflict");
    let step2 = service
        .continue_operation(repo)
        .expect("continue after pick conflict");
    let finished = if step2.outcome == HistoryOutcome::Conflicted {
        service
            .resolve_conflict(
                repo,
                &ResolveConflictRequest {
                    path: RawPath::from_bytes(b"f.txt"),
                    resolution: ConflictResolution::CustomContent {
                        content: "merged-final\n".to_owned(),
                    },
                },
            )
            .expect("resolve squash conflict");
        service
            .continue_operation(repo)
            .expect("continue after squash conflict")
    } else {
        step2
    };
    assert_eq!(finished.outcome, HistoryOutcome::Completed);
    assert!(!repo.join(".git/rametto-rebase").exists());
    assert_eq!(
        git(repo, &["log", "-1", "--format=%s"]),
        "Squashed after conflict"
    );

    // Abort cleans up rametto-rebase dir too.
    let head = git(repo, &["rev-parse", "HEAD"]);
    let c3 = commit_file(repo, "f.txt", "line3\n", "Three");
    let c4 = commit_file(repo, "f.txt", "line4\n", "Four");
    let conflict2 = service
        .interactive_rebase(
            repo,
            &InteractiveRebaseRequest {
                base_oid: head,
                items: vec![
                    InteractiveRebaseItem {
                        oid: c4,
                        action: InteractiveRebaseAction::Pick,
                        message: None,
                    },
                    InteractiveRebaseItem {
                        oid: c3,
                        action: InteractiveRebaseAction::Pick,
                        message: None,
                    },
                ],
            },
        )
        .expect("start second conflicting rebase");
    assert_eq!(conflict2.outcome, HistoryOutcome::Conflicted);
    let _ = service.abort_operation(repo).expect("abort rebase");
    assert!(!repo.join(".git/rametto-rebase").exists());
}

#[test]
fn interactive_rebase_dropping_all_commits_resets_to_base() {
    let (_root, repo, oids) = setup_repo_with_spaces();
    let service = RepositoryService::new();

    let result = service
        .interactive_rebase(
            &repo,
            &InteractiveRebaseRequest {
                base_oid: oids[0].clone(),
                items: oids[1..]
                    .iter()
                    .map(|oid| InteractiveRebaseItem {
                        oid: oid.clone(),
                        action: InteractiveRebaseAction::Drop,
                        message: None,
                    })
                    .collect(),
            },
        )
        .expect("drop all commits");
    assert_eq!(result.outcome, HistoryOutcome::Completed);
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), oids[0]);
}
