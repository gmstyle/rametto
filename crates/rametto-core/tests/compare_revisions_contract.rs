//! Contract tests verifying `compare_revisions` parity across Git backends.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Command;

use rametto_core::{
    DiffLimits, EngineError, FileChangeKind, Git2Engine, GitCliEngine, GitEngine, RawPath,
    RepositoryService,
};
use tempfile::TempDir;

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .expect("git should run");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn setup_repo() -> (TempDir, String, String) {
    let dir = TempDir::new().expect("temp dir");
    let root = dir.path();
    git(root, &["init", "-b", "main"]);
    git(root, &["config", "user.name", "Contract Tester"]);
    git(root, &["config", "user.email", "tester@rametto.invalid"]);

    std::fs::write(root.join("alpha.txt"), "one\ntwo\nthree\n").unwrap();
    std::fs::write(root.join("remove.txt"), "gone soon\n").unwrap();
    std::fs::write(root.join("old_name.txt"), "renamed body\nline 2\nline 3\n").unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "-m", "Base commit"]);
    let base_oid = git(root, &["rev-parse", "HEAD"]);
    git(root, &["tag", "v1.0"]);

    std::fs::write(root.join("alpha.txt"), "one\ntwo updated\nthree\n").unwrap();
    std::fs::remove_file(root.join("remove.txt")).unwrap();
    std::fs::rename(root.join("old_name.txt"), root.join("new_name.txt")).unwrap();
    std::fs::write(root.join("added.txt"), "brand new\n").unwrap();
    std::fs::write(root.join("blob.bin"), [0u8, 1, 2, 3, 255]).unwrap();
    git(root, &["add", "-A"]);
    git(root, &["commit", "-m", "Head commit"]);
    let head_oid = git(root, &["rev-parse", "HEAD"]);

    (dir, base_oid, head_oid)
}

#[test]
fn compare_revisions_matches_across_engines_and_handles_swap() {
    let (dir, base_oid, head_oid) = setup_repo();
    let root = dir.path();
    let limits = DiffLimits::default();
    let engines: [&dyn GitEngine; 2] = [&Git2Engine::new(), &GitCliEngine::new()];

    let mut snapshots = Vec::new();
    for engine in engines {
        let range = engine
            .compare_revisions(root, "v1.0", "HEAD", &limits)
            .expect("compare v1.0..HEAD");
        assert_eq!(range.base.oid, base_oid);
        assert_eq!(range.head.oid, head_oid);

        let mut summary: Vec<(String, Option<String>, FileChangeKind, bool)> = range
            .files
            .iter()
            .map(|file| {
                (
                    file.path.display_lossy(),
                    file.old_path.as_ref().map(RawPath::display_lossy),
                    file.status,
                    file.is_binary,
                )
            })
            .collect();
        summary.sort_by(|a, b| a.0.cmp(&b.0));

        assert_eq!(
            summary,
            vec![
                ("added.txt".to_owned(), None, FileChangeKind::Added, false),
                (
                    "alpha.txt".to_owned(),
                    None,
                    FileChangeKind::Modified,
                    false
                ),
                ("blob.bin".to_owned(), None, FileChangeKind::Added, true),
                (
                    "new_name.txt".to_owned(),
                    Some("old_name.txt".to_owned()),
                    FileChangeKind::Renamed,
                    false
                ),
                (
                    "remove.txt".to_owned(),
                    None,
                    FileChangeKind::Deleted,
                    false
                ),
            ]
        );
        for file in &range.files {
            assert_eq!(file.state_token, format!("{base_oid}..{head_oid}"));
            assert_eq!(file.base_oid.as_deref(), Some(base_oid.as_str()));
        }
        snapshots.push(summary);

        let same = engine
            .compare_revisions(root, "HEAD", "main", &limits)
            .expect("compare identical revisions");
        assert!(same.files.is_empty());

        let swapped = engine
            .compare_revisions(root, &head_oid, &base_oid, &limits)
            .expect("compare swapped");
        let added = swapped
            .files
            .iter()
            .find(|file| file.path.display_lossy() == "remove.txt")
            .expect("remove.txt becomes added on swap");
        assert_eq!(added.status, FileChangeKind::Added);
        let deleted = swapped
            .files
            .iter()
            .find(|file| file.path.display_lossy() == "added.txt")
            .expect("added.txt becomes deleted on swap");
        assert_eq!(deleted.status, FileChangeKind::Deleted);
    }

    assert_eq!(snapshots[0], snapshots[1]);
}

#[test]
fn compare_revisions_rejects_invalid_and_missing_revisions_on_both_engines() {
    let (dir, _base_oid, _head_oid) = setup_repo();
    let root = dir.path();
    let limits = DiffLimits::default();
    let engines: [&dyn GitEngine; 2] = [&Git2Engine::new(), &GitCliEngine::new()];

    for engine in engines {
        let invalid = engine.compare_revisions(root, "--option", "HEAD", &limits);
        assert!(matches!(invalid, Err(EngineError::InvalidReferenceName(_))));

        let missing = engine.compare_revisions(root, "refs/heads/does-not-exist", "HEAD", &limits);
        assert!(matches!(missing, Err(EngineError::ReferenceNotFound(_))));
    }
}

#[test]
fn full_compare_file_diff_expands_truncated_entry() {
    let (dir, base_oid, head_oid) = setup_repo();
    let root = dir.path();
    let big_content: String = (0..120).map(|i| format!("line {i:03}\n")).collect();
    std::fs::write(root.join("big.txt"), &big_content).unwrap();
    git(root, &["add", "big.txt"]);
    git(root, &["commit", "-m", "Add big file"]);
    let new_head = git(root, &["rev-parse", "HEAD"]);
    assert_ne!(new_head, head_oid);

    let service = RepositoryService::new();
    let tight = DiffLimits {
        max_lines: 10,
        max_bytes: 1024,
    };
    let truncated_range = service
        .compare_revisions(root, &base_oid, &new_head, &tight)
        .expect("compare with tight limits");
    let truncated_file = truncated_range
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "big.txt")
        .expect("big.txt present");
    assert!(truncated_file.truncated);

    let expanded = service
        .full_compare_file_diff(
            root,
            &base_oid,
            &new_head,
            &RawPath::from_bytes(b"big.txt".to_vec()),
        )
        .expect("expanded full compare diff");
    assert!(!expanded.truncated);
    let line_count: usize = expanded.hunks.iter().map(|hunk| hunk.lines.len()).sum();
    assert_eq!(line_count, 120);
}
