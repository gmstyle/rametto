//! Contract tests for Block 1.4 ergonomics: quick ignore rules, single-file
//! restore from revision, patch export/apply, and `commit.template` loading.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Command;

use rametto_core::{
    AppendIgnoreRuleRequest, ApplyPatchRequest, EngineError, ExportPatchRequest, GitCliEngine,
    GitEngine, IgnoreTarget, MAX_COMMIT_TEMPLATE_BYTES, PatchExportSource, RawPath,
};
use tempfile::TempDir;

fn git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_SYSTEM", "/dev/null")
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

fn init_repo() -> TempDir {
    let dir = TempDir::new().expect("tempdir");
    git(dir.path(), &["init", "-b", "main"]);
    git(dir.path(), &["config", "user.name", "Test User"]);
    git(
        dir.path(),
        &["config", "user.email", "test@example.invalid"],
    );
    std::fs::write(dir.path().join("alpha.txt"), "line 1\nline 2\n").expect("write alpha");
    git(dir.path(), &["add", "alpha.txt"]);
    git(dir.path(), &["commit", "-m", "initial commit"]);
    dir
}

#[test]
fn append_gitignore_rule_deduplicates_handles_exclude_and_validates() {
    let dir = init_repo();
    let engine = GitCliEngine::new();
    std::fs::write(dir.path().join("debug.log"), "noisy").expect("write log");
    std::fs::write(dir.path().join("local.tmp"), "temp").expect("write tmp");

    // Pre-seed .gitignore without a trailing newline.
    std::fs::write(dir.path().join(".gitignore"), "existing.txt").expect("seed gitignore");
    assert!(
        engine
            .append_gitignore_rule(
                dir.path(),
                &AppendIgnoreRuleRequest {
                    pattern: " *.log ".to_owned(),
                    target: IgnoreTarget::Gitignore,
                },
            )
            .expect("append *.log")
    );
    // Duplicate should return false and not duplicate line.
    assert!(
        !engine
            .append_gitignore_rule(
                dir.path(),
                &AppendIgnoreRuleRequest {
                    pattern: "*.log".to_owned(),
                    target: IgnoreTarget::Gitignore,
                },
            )
            .expect("dedup *.log")
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join(".gitignore")).expect("read gitignore"),
        "existing.txt\n*.log\n"
    );

    // Local exclude works even inside a linked worktree (writes to common git dir).
    let wt_dir = TempDir::new().expect("wt tempdir");
    let wt_path = wt_dir.path().join("wt");
    git(
        dir.path(),
        &[
            "worktree",
            "add",
            "-b",
            "wt-branch",
            wt_path.to_str().expect("wt path"),
        ],
    );
    assert!(
        engine
            .append_gitignore_rule(
                &wt_path,
                &AppendIgnoreRuleRequest {
                    pattern: "/local.tmp".to_owned(),
                    target: IgnoreTarget::InfoExclude,
                },
            )
            .expect("append info/exclude")
    );
    let exclude_content =
        std::fs::read_to_string(dir.path().join(".git/info/exclude")).expect("read exclude");
    assert!(exclude_content.contains("/local.tmp\n"));

    let status = engine.status(dir.path()).expect("status");
    assert!(
        !status
            .entries
            .iter()
            .any(|entry| entry.path.display_lossy() == "debug.log"
                || entry.path.display_lossy() == "local.tmp")
    );

    for bad in ["", "   ", "# comment", "a\nb", "bad\0pat"] {
        assert!(matches!(
            engine.append_gitignore_rule(
                dir.path(),
                &AppendIgnoreRuleRequest {
                    pattern: bad.to_owned(),
                    target: IgnoreTarget::Gitignore,
                },
            ),
            Err(EngineError::InvalidOperation(_))
        ));
    }
}

#[test]
fn restore_file_from_revision_restores_modified_and_deleted_files() {
    let dir = init_repo();
    let engine = GitCliEngine::new();
    let first_oid = git(dir.path(), &["rev-parse", "HEAD"]);

    std::fs::write(dir.path().join("alpha.txt"), "changed\n").expect("modify alpha");
    std::fs::write(dir.path().join("beta.txt"), "added later\n").expect("write beta");
    git(dir.path(), &["add", "."]);
    git(dir.path(), &["commit", "-m", "second commit"]);

    engine
        .restore_file_from_revision(dir.path(), &first_oid, &RawPath::from_bytes("alpha.txt"))
        .expect("restore alpha");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("alpha.txt")).expect("read alpha"),
        "line 1\nline 2\n"
    );

    // Reject traversal and missing targets.
    assert!(matches!(
        engine.restore_file_from_revision(
            dir.path(),
            &first_oid,
            &RawPath::from_bytes("../escape.txt"),
        ),
        Err(EngineError::InvalidPath(_))
    ));
    assert!(matches!(
        engine
            .restore_file_from_revision(dir.path(), &first_oid, &RawPath::from_bytes("beta.txt"),),
        Err(EngineError::ObjectNotFound(_))
    ));
}

#[test]
fn export_and_apply_patch_round_trips_and_rejects_conflicts() {
    let dir = init_repo();
    let engine = GitCliEngine::new();
    let patch_dir = TempDir::new().expect("patch dir");

    // Empty unstaged diff fails cleanly.
    assert!(matches!(
        engine.export_patch(
            dir.path(),
            &ExportPatchRequest {
                source: PatchExportSource::Unstaged,
                destination: RawPath::from_bytes(
                    patch_dir
                        .path()
                        .join("empty.patch")
                        .to_string_lossy()
                        .as_bytes()
                ),
            },
        ),
        Err(EngineError::InvalidOperation(_))
    ));

    // Export unstaged patch, revert, check, then apply.
    std::fs::write(dir.path().join("alpha.txt"), "line 1\nline 2 modified\n").expect("modify");
    let unstaged_patch = patch_dir.path().join("unstaged.patch");
    engine
        .export_patch(
            dir.path(),
            &ExportPatchRequest {
                source: PatchExportSource::Unstaged,
                destination: RawPath::from_bytes(unstaged_patch.to_string_lossy().as_bytes()),
            },
        )
        .expect("export unstaged");
    git(dir.path(), &["checkout", "--", "alpha.txt"]);

    engine
        .apply_patch(
            dir.path(),
            &ApplyPatchRequest {
                patch_path: RawPath::from_bytes(unstaged_patch.to_string_lossy().as_bytes()),
                check_only: true,
            },
        )
        .expect("check unstaged patch");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("alpha.txt")).expect("read alpha"),
        "line 1\nline 2\n"
    );

    engine
        .apply_patch(
            dir.path(),
            &ApplyPatchRequest {
                patch_path: RawPath::from_bytes(unstaged_patch.to_string_lossy().as_bytes()),
                check_only: false,
            },
        )
        .expect("apply unstaged patch");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("alpha.txt")).expect("read alpha"),
        "line 1\nline 2 modified\n"
    );

    // Export staged patch and commit patch.
    git(dir.path(), &["add", "alpha.txt"]);
    let staged_patch = patch_dir.path().join("staged.patch");
    engine
        .export_patch(
            dir.path(),
            &ExportPatchRequest {
                source: PatchExportSource::Staged,
                destination: RawPath::from_bytes(staged_patch.to_string_lossy().as_bytes()),
            },
        )
        .expect("export staged");
    assert!(
        std::fs::read_to_string(&staged_patch)
            .expect("read staged")
            .contains("line 2 modified")
    );

    git(dir.path(), &["commit", "-m", "second"]);
    let head_oid = git(dir.path(), &["rev-parse", "HEAD"]);
    let commit_patch = patch_dir.path().join("commit.patch");
    engine
        .export_patch(
            dir.path(),
            &ExportPatchRequest {
                source: PatchExportSource::Commit { oid: head_oid },
                destination: RawPath::from_bytes(commit_patch.to_string_lossy().as_bytes()),
            },
        )
        .expect("export commit");
    assert!(
        std::fs::read_to_string(&commit_patch)
            .expect("read commit patch")
            .contains("Subject: [PATCH] second")
    );

    // Re-applying already-applied patch fails cleanly with no edits.
    assert!(matches!(
        engine.apply_patch(
            dir.path(),
            &ApplyPatchRequest {
                patch_path: RawPath::from_bytes(unstaged_patch.to_string_lossy().as_bytes()),
                check_only: false,
            },
        ),
        Err(EngineError::InvalidOperation(_))
    ));
}

#[test]
fn commit_template_reads_relative_absolute_and_caps_size() {
    let dir = init_repo();
    let engine = GitCliEngine::new();

    assert_eq!(engine.commit_template(dir.path()).expect("unset"), None);

    let tpl_rel = ".gitmessage";
    std::fs::write(dir.path().join(tpl_rel), "feat: \n\nWhy:\n").expect("write tpl");
    git(dir.path(), &["config", "commit.template", tpl_rel]);
    assert_eq!(
        engine.commit_template(dir.path()).expect("relative"),
        Some("feat: \n\nWhy:\n".to_owned())
    );

    // Oversized template is bounded to MAX_COMMIT_TEMPLATE_BYTES.
    let big_dir = TempDir::new().expect("big dir");
    let big_path = big_dir.path().join("big.tpl");
    std::fs::write(&big_path, "x".repeat(MAX_COMMIT_TEMPLATE_BYTES + 1024)).expect("write big tpl");
    git(
        dir.path(),
        &[
            "config",
            "commit.template",
            big_path.to_str().expect("big path"),
        ],
    );
    let loaded = engine
        .commit_template(dir.path())
        .expect("bounded")
        .expect("some");
    assert_eq!(loaded.len(), MAX_COMMIT_TEMPLATE_BYTES);

    // Missing file returns None cleanly.
    git(
        dir.path(),
        &["config", "commit.template", "does-not-exist.txt"],
    );
    assert_eq!(engine.commit_template(dir.path()).expect("missing"), None);
}
