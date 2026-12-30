//! Contract tests for file history (`--follow`), per-commit file diff, and blame.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::process::Command;

use rametto_core::{DiffLimits, FileChangeKind, RawPath, RepositoryService};
use tempfile::TempDir;

fn git(dir: &std::path::Path, args: &[&str], author_name: &str, author_email: &str) -> String {
    let output = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_AUTHOR_NAME", author_name)
        .env("GIT_AUTHOR_EMAIL", author_email)
        .env("GIT_COMMITTER_NAME", author_name)
        .env("GIT_COMMITTER_EMAIL", author_email)
        .output()
        .expect("spawn git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn setup_repo() -> (TempDir, String, String, String) {
    let dir = tempfile::tempdir().expect("tempdir");
    git(
        dir.path(),
        &["init", "--initial-branch", "main"],
        "Alice",
        "alice@example.com",
    );
    fs::write(dir.path().join("old.txt"), "alpha\nbeta\n").expect("write old.txt");
    git(
        dir.path(),
        &["add", "old.txt"],
        "Alice",
        "alice@example.com",
    );
    git(
        dir.path(),
        &["commit", "-m", "Add old.txt"],
        "Alice",
        "alice@example.com",
    );
    let c1 = git(
        dir.path(),
        &["rev-parse", "HEAD"],
        "Alice",
        "alice@example.com",
    );

    fs::write(dir.path().join("old.txt"), "alpha\nbeta updated\ngamma\n").expect("update old.txt");
    git(dir.path(), &["add", "old.txt"], "Bob", "bob@example.com");
    git(
        dir.path(),
        &["commit", "-m", "Update old.txt"],
        "Bob",
        "bob@example.com",
    );
    let c2 = git(dir.path(), &["rev-parse", "HEAD"], "Bob", "bob@example.com");

    git(
        dir.path(),
        &["mv", "old.txt", "new.txt"],
        "Alice",
        "alice@example.com",
    );
    git(
        dir.path(),
        &["commit", "-m", "Rename old to new"],
        "Alice",
        "alice@example.com",
    );
    let c3 = git(
        dir.path(),
        &["rev-parse", "HEAD"],
        "Alice",
        "alice@example.com",
    );

    fs::write(dir.path().join("blob.bin"), [0u8, 159, 146, 150, 0, 1]).expect("write bin");
    git(
        dir.path(),
        &["add", "blob.bin"],
        "Alice",
        "alice@example.com",
    );
    git(
        dir.path(),
        &["commit", "-m", "Add binary"],
        "Alice",
        "alice@example.com",
    );

    (dir, c1, c2, c3)
}

#[test]
fn file_history_follows_renames_paginates_and_loads_file_diff() {
    let (dir, c1, c2, c3) = setup_repo();
    let service = RepositoryService::new();
    let new_path = RawPath::from_bytes(b"new.txt");

    let page1 = service
        .file_history(dir.path(), &new_path, None, 1, 0)
        .expect("page 1");
    assert_eq!(page1.entries.len(), 1);
    assert_eq!(page1.next_offset, Some(1));
    assert_eq!(page1.entries[0].commit.oid, c3);
    assert_eq!(page1.entries[0].status, FileChangeKind::Renamed);
    assert_eq!(page1.entries[0].path.as_bytes(), b"new.txt");
    assert_eq!(
        page1.entries[0]
            .previous_path
            .as_ref()
            .map(RawPath::as_bytes),
        Some(&b"old.txt"[..])
    );

    let page2 = service
        .file_history(dir.path(), &new_path, None, 5, 1)
        .expect("page 2");
    assert_eq!(page2.entries.len(), 2);
    assert_eq!(page2.next_offset, None);
    assert_eq!(page2.entries[0].commit.oid, c2);
    assert_eq!(page2.entries[0].path.as_bytes(), b"old.txt");
    assert_eq!(page2.entries[1].commit.oid, c1);

    let rename_diff = service
        .file_commit_diff(dir.path(), &c3, &new_path, &DiffLimits::default())
        .expect("rename file diff");
    assert_eq!(rename_diff.status, FileChangeKind::Renamed);

    let edit_diff = service
        .file_commit_diff(
            dir.path(),
            &c2,
            &page2.entries[0].path,
            &DiffLimits::default(),
        )
        .expect("edit file diff");
    assert_eq!(edit_diff.status, FileChangeKind::Modified);
    assert!(!edit_diff.hunks.is_empty());
}

#[test]
fn file_blame_reports_authors_revisions_uncommitted_and_binary() {
    let (dir, c1, c2, c3) = setup_repo();
    let service = RepositoryService::new();
    let new_path = RawPath::from_bytes(b"new.txt");
    let old_path = RawPath::from_bytes(b"old.txt");
    let bin_path = RawPath::from_bytes(b"blob.bin");

    let old_blame = service
        .file_blame(dir.path(), &old_path, Some(&c2))
        .expect("blame at c2");
    assert!(!old_blame.is_binary);
    assert!(!old_blame.worktree_available);
    assert_eq!(old_blame.lines.len(), 3);
    assert_eq!(old_blame.lines[0].author_name, "Alice");
    assert_eq!(old_blame.lines[0].commit_oid, c1);
    assert_eq!(old_blame.lines[1].author_name, "Bob");
    assert_eq!(old_blame.lines[1].commit_oid, c2);

    let new_blame_at_c3 = service
        .file_blame(dir.path(), &new_path, Some(&c3))
        .expect("blame at c3");
    assert!(new_blame_at_c3.worktree_available);

    fs::write(
        dir.path().join("new.txt"),
        "alpha\nbeta updated\ngamma\nuncommitted line\n",
    )
    .expect("edit worktree");
    let wt_blame = service
        .file_blame(dir.path(), &new_path, None)
        .expect("worktree blame");
    assert!(wt_blame.worktree_available);
    assert_eq!(wt_blame.lines.len(), 4);
    assert!(!wt_blame.lines[0].is_uncommitted);
    assert!(wt_blame.lines[3].is_uncommitted);
    assert_eq!(wt_blame.lines[3].content, "uncommitted line");

    let bin_blame = service
        .file_blame(dir.path(), &bin_path, None)
        .expect("binary blame");
    assert!(bin_blame.is_binary);
    assert!(bin_blame.lines.is_empty());
}
