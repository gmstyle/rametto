//! Contract tests for M5 history sequencing, reset, reflog and conflict resolution.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rametto_core::{
    CherryPickRequest, ConflictKind, ConflictResolution, EngineError, Git2Engine, GitCliEngine,
    GitEngine, GitRouter, HistoryOutcome, MergeRequest, MergeStrategy, RawPath, RebaseRequest,
    RepositoryOperation, ResetMode, ResetRequest, ResolveConflictRequest, RevertRequest,
};
use tempfile::TempDir;

struct Fixture {
    _dir: TempDir,
    path: PathBuf,
}

impl Fixture {
    fn init_repo() -> Self {
        let dir = tempfile::tempdir().expect("create temp dir");
        let path = dir.path().to_path_buf();
        run_git(&path, &["init", "-b", "main"]);
        run_git(&path, &["config", "user.name", "Rametto Tests"]);
        run_git(&path, &["config", "user.email", "tests@rametto.invalid"]);
        run_git(&path, &["config", "commit.gpgsign", "false"]);
        Self { _dir: dir, path }
    }

    fn commit_file(&self, name: &str, contents: &str, message: &str) -> String {
        let file = self.path.join(name);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).expect("create parent dir");
        }
        fs::write(file, contents).expect("write fixture file");
        run_git(&self.path, &["add", name]);
        run_git(&self.path, &["commit", "-m", message]);
        run_git(&self.path, &["rev-parse", "HEAD"])
    }

    fn commit_bytes(&self, name: &str, contents: &[u8], message: &str) -> String {
        let file = self.path.join(name);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).expect("create parent dir");
        }
        fs::write(file, contents).expect("write fixture bytes");
        run_git(&self.path, &["add", name]);
        run_git(&self.path, &["commit", "-m", message]);
        run_git(&self.path, &["rev-parse", "HEAD"])
    }
}

fn run_git(repository: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(repository)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn engines() -> [Box<dyn GitEngine>; 2] {
    [Box::new(Git2Engine::new()), Box::new(GitCliEngine::new())]
}

#[test]
fn reset_modes_and_invalid_target_match_across_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        let first = fixture.commit_file("file.txt", "one\n", "first");
        let second = fixture.commit_file("file.txt", "two\n", "second");
        assert_ne!(first, second);

        // Soft reset keeps staged change.
        let soft = engine
            .reset(
                &fixture.path,
                &ResetRequest {
                    target: first.clone(),
                    mode: ResetMode::Soft,
                },
            )
            .unwrap();
        assert_eq!(soft.outcome, HistoryOutcome::Completed);
        assert_eq!(soft.previous_head_oid.as_deref(), Some(second.as_str()));
        assert_eq!(soft.head_oid.as_deref(), Some(first.as_str()));
        let status = engine.status(&fixture.path).unwrap();
        assert_eq!(status.summary.staged, 1);

        // Mixed reset unstages change while keeping worktree content.
        let _ = engine
            .reset(
                &fixture.path,
                &ResetRequest {
                    target: second.clone(),
                    mode: ResetMode::Soft,
                },
            )
            .unwrap();
        let _ = engine
            .reset(
                &fixture.path,
                &ResetRequest {
                    target: first.clone(),
                    mode: ResetMode::Mixed,
                },
            )
            .unwrap();
        let status = engine.status(&fixture.path).unwrap();
        assert_eq!(status.summary.staged, 0);
        assert_eq!(status.summary.unstaged, 1);
        assert_eq!(
            fs::read_to_string(fixture.path.join("file.txt")).unwrap(),
            "two\n"
        );

        // Hard reset discards worktree changes.
        let _ = engine
            .reset(
                &fixture.path,
                &ResetRequest {
                    target: first.clone(),
                    mode: ResetMode::Hard,
                },
            )
            .unwrap();
        let status = engine.status(&fixture.path).unwrap();
        assert_eq!(status.summary.unstaged, 0);
        assert_eq!(
            fs::read_to_string(fixture.path.join("file.txt")).unwrap(),
            "one\n"
        );

        // Invalid target fails cleanly.
        let err = engine
            .reset(
                &fixture.path,
                &ResetRequest {
                    target: "does-not-exist-branch".to_owned(),
                    mode: ResetMode::Mixed,
                },
            )
            .unwrap_err();
        assert!(matches!(err, EngineError::ReferenceNotFound(_)));
    }
}

#[test]
fn reflog_reports_unborn_empty_and_populated_entries_across_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        let unborn = engine.reflog(&fixture.path, 20).unwrap();
        assert!(unborn.is_empty());

        let first = fixture.commit_file("a.txt", "a\n", "first commit");
        let second = fixture.commit_file("a.txt", "b\n", "second commit");
        let entries = engine.reflog(&fixture.path, 10).unwrap();
        assert!(entries.len() >= 2);
        assert_eq!(entries[0].index, 0);
        assert_eq!(entries[0].selector, "HEAD@{0}");
        assert_eq!(entries[0].new_oid, second);
        assert_eq!(entries[0].old_oid.as_deref(), Some(first.as_str()));
        assert!(entries[0].message.contains("second commit"));
    }
}

#[test]
fn conflict_file_and_resolution_match_across_engines() {
    let raw_conflict = RawPath::from_bytes(b"shared.txt");
    let raw_del = RawPath::from_bytes(b"deleted.txt");
    let raw_bin = RawPath::from_bytes(b"image.bin");

    for engine in engines() {
        // Both modified: inspect + resolve ours, theirs, custom, mark resolved.
        for resolution in [
            ConflictResolution::Ours,
            ConflictResolution::Theirs,
            ConflictResolution::CustomContent {
                content: "merged line\n".to_owned(),
            },
            ConflictResolution::MarkResolved,
        ] {
            let fixture = Fixture::init_repo();
            fixture.commit_file("shared.txt", "base\n", "base");
            run_git(&fixture.path, &["switch", "-c", "feature"]);
            fixture.commit_file("shared.txt", "theirs\n", "feature edit");
            run_git(&fixture.path, &["switch", "main"]);
            fixture.commit_file("shared.txt", "ours\n", "main edit");

            let merge_out = Command::new("git")
                .arg("-C")
                .arg(&fixture.path)
                .args(["merge", "feature"])
                .output()
                .unwrap();
            assert!(!merge_out.status.success());

            let inspected = engine.conflict_file(&fixture.path, &raw_conflict).unwrap();
            assert_eq!(inspected.kind, ConflictKind::BothModified);
            assert_eq!(
                inspected.base.as_ref().and_then(|s| s.content.as_deref()),
                Some("base\n")
            );
            assert_eq!(
                inspected.ours.as_ref().and_then(|s| s.content.as_deref()),
                Some("ours\n")
            );
            assert_eq!(
                inspected.theirs.as_ref().and_then(|s| s.content.as_deref()),
                Some("theirs\n")
            );
            assert!(inspected.has_conflict_markers);
            assert_eq!(inspected.hunks.len(), 1);

            let expected = match &resolution {
                ConflictResolution::Ours => Some("ours\n".to_owned()),
                ConflictResolution::Theirs => Some("theirs\n".to_owned()),
                ConflictResolution::CustomContent { content } => Some(content.clone()),
                ConflictResolution::MarkResolved => None,
            };

            engine
                .resolve_conflict(
                    &fixture.path,
                    &ResolveConflictRequest {
                        path: raw_conflict.clone(),
                        resolution,
                    },
                )
                .unwrap();

            let status = engine.status(&fixture.path).unwrap();
            assert_eq!(status.summary.conflicted, 0);
            if let Some(expected_text) = expected {
                assert_eq!(
                    fs::read_to_string(fixture.path.join("shared.txt")).unwrap(),
                    expected_text
                );
            }
        }

        // Modify/delete conflict resolved to deleted side removes index conflict & file.
        let del_fixture = Fixture::init_repo();
        del_fixture.commit_file("deleted.txt", "base\n", "base");
        run_git(&del_fixture.path, &["switch", "-c", "feature"]);
        run_git(&del_fixture.path, &["rm", "deleted.txt"]);
        run_git(&del_fixture.path, &["commit", "-m", "delete file"]);
        run_git(&del_fixture.path, &["switch", "main"]);
        del_fixture.commit_file("deleted.txt", "modified\n", "modify file");
        let merge_out = Command::new("git")
            .arg("-C")
            .arg(&del_fixture.path)
            .args(["merge", "feature"])
            .output()
            .unwrap();
        assert!(!merge_out.status.success());

        let del_info = engine.conflict_file(&del_fixture.path, &raw_del).unwrap();
        assert_eq!(del_info.kind, ConflictKind::DeletedByThem);
        engine
            .resolve_conflict(
                &del_fixture.path,
                &ResolveConflictRequest {
                    path: raw_del.clone(),
                    resolution: ConflictResolution::Theirs,
                },
            )
            .unwrap();
        assert!(!del_fixture.path.join("deleted.txt").exists());
        assert_eq!(
            engine.status(&del_fixture.path).unwrap().summary.conflicted,
            0
        );

        // Binary conflict reports binary stages cleanly.
        let bin_fixture = Fixture::init_repo();
        bin_fixture.commit_bytes("image.bin", b"\x89PNG\0base", "base bin");
        run_git(&bin_fixture.path, &["switch", "-c", "feature"]);
        bin_fixture.commit_bytes("image.bin", b"\x89PNG\0theirs", "theirs bin");
        run_git(&bin_fixture.path, &["switch", "main"]);
        bin_fixture.commit_bytes("image.bin", b"\x89PNG\0ours", "ours bin");
        let merge_out = Command::new("git")
            .arg("-C")
            .arg(&bin_fixture.path)
            .args(["merge", "feature"])
            .output()
            .unwrap();
        assert!(!merge_out.status.success());
        let bin_info = engine.conflict_file(&bin_fixture.path, &raw_bin).unwrap();
        assert!(bin_info.ours.as_ref().is_some_and(|s| s.is_binary));
        assert!(bin_info.theirs.as_ref().is_some_and(|s| s.is_binary));

        // Non-conflicted path returns ConflictNotFound.
        let clean = Fixture::init_repo();
        clean.commit_file("ok.txt", "ok\n", "ok");
        let err = engine
            .conflict_file(&clean.path, &RawPath::from_bytes(b"ok.txt"))
            .unwrap_err();
        assert!(matches!(err, EngineError::ConflictNotFound(_)));
    }
}

#[test]
fn git2_reports_unsupported_for_sequencing_operations() {
    let engine = Git2Engine::new();
    let fixture = Fixture::init_repo();
    let oid = fixture.commit_file("a.txt", "a\n", "init");
    assert!(matches!(
        engine.merge(
            &fixture.path,
            &MergeRequest {
                target: "main".to_owned(),
                strategy: MergeStrategy::Default,
                message: None,
            }
        ),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.rebase(
            &fixture.path,
            &RebaseRequest {
                onto: "main".to_owned(),
            }
        ),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.cherry_pick(
            &fixture.path,
            &CherryPickRequest {
                commit_oid: oid.clone(),
                no_commit: false,
                mainline: None,
            }
        ),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.revert(
            &fixture.path,
            &RevertRequest {
                commit_oid: oid,
                no_commit: false,
                mainline: None,
            }
        ),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.continue_operation(&fixture.path),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.abort_operation(&fixture.path),
        Err(EngineError::Unsupported(_))
    ));
    assert!(matches!(
        engine.skip_operation(&fixture.path),
        Err(EngineError::Unsupported(_))
    ));
}

#[test]
fn router_and_cli_merge_strategies_conflict_continue_and_abort() {
    let router = GitRouter::new();
    let fixture = Fixture::init_repo();
    fixture.commit_file("file.txt", "base\n", "base");

    // Already up to date.
    let same = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "main".to_owned(),
                strategy: MergeStrategy::Default,
                message: None,
            },
        )
        .unwrap();
    assert_eq!(same.outcome, HistoryOutcome::AlreadyUpToDate);

    // Fast-forward merge.
    run_git(&fixture.path, &["switch", "-c", "ff"]);
    fixture.commit_file("ff.txt", "ff\n", "ff commit");
    run_git(&fixture.path, &["switch", "main"]);
    let ff = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "ff".to_owned(),
                strategy: MergeStrategy::Default,
                message: None,
            },
        )
        .unwrap();
    assert_eq!(ff.outcome, HistoryOutcome::FastForward);

    // No-ff merge commit with custom message.
    run_git(&fixture.path, &["switch", "-c", "noff"]);
    fixture.commit_file("noff.txt", "noff\n", "noff commit");
    run_git(&fixture.path, &["switch", "main"]);
    let noff = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "noff".to_owned(),
                strategy: MergeStrategy::NoFastForward,
                message: Some("Merge noff branch".to_owned()),
            },
        )
        .unwrap();
    assert_eq!(noff.outcome, HistoryOutcome::Completed);

    // Diverged branch: ff-only fails, conflict pauses, resolve + continue completes.
    run_git(&fixture.path, &["switch", "-c", "conflict"]);
    fixture.commit_file("file.txt", "theirs\n", "theirs edit");
    run_git(&fixture.path, &["switch", "main"]);
    fixture.commit_file("file.txt", "ours\n", "ours edit");

    let ff_only_err = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "conflict".to_owned(),
                strategy: MergeStrategy::FastForwardOnly,
                message: None,
            },
        )
        .unwrap_err();
    assert!(matches!(ff_only_err, EngineError::NonFastForward(_)));

    let conflicted = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "conflict".to_owned(),
                strategy: MergeStrategy::Default,
                message: None,
            },
        )
        .unwrap();
    assert_eq!(conflicted.outcome, HistoryOutcome::Conflicted);
    assert_eq!(conflicted.operation, Some(RepositoryOperation::Merge));
    assert_eq!(conflicted.conflicted_paths.len(), 1);

    // Guard errors during merge.
    assert!(matches!(
        router.continue_operation(&fixture.path),
        Err(EngineError::UnresolvedConflicts(_))
    ));
    assert!(matches!(
        router.skip_operation(&fixture.path),
        Err(EngineError::InvalidOperation(_))
    ));
    assert!(matches!(
        router.rebase(
            &fixture.path,
            &RebaseRequest {
                onto: "conflict".to_owned(),
            }
        ),
        Err(EngineError::OperationInProgress(_))
    ));

    // Abort restores clean state.
    let aborted = router.abort_operation(&fixture.path).unwrap();
    assert_eq!(aborted.outcome, HistoryOutcome::Completed);
    assert_eq!(aborted.operation, None);

    // No operation in progress guard.
    assert!(matches!(
        router.abort_operation(&fixture.path),
        Err(EngineError::NoOperationInProgress)
    ));

    // Squash merge stages changes without committing.
    run_git(&fixture.path, &["switch", "-c", "squash"]);
    fixture.commit_file("squash.txt", "sq\n", "sq commit");
    run_git(&fixture.path, &["switch", "main"]);
    let squashed = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "squash".to_owned(),
                strategy: MergeStrategy::Squash,
                message: None,
            },
        )
        .unwrap();
    assert_eq!(squashed.outcome, HistoryOutcome::Completed);
    assert_eq!(router.status(&fixture.path).unwrap().summary.staged, 1);
    run_git(&fixture.path, &["reset", "--hard", "HEAD"]);

    // Merge conflict -> resolve -> continue completes.
    let _ = router
        .merge(
            &fixture.path,
            &MergeRequest {
                target: "conflict".to_owned(),
                strategy: MergeStrategy::Default,
                message: None,
            },
        )
        .unwrap();
    router
        .resolve_conflict(
            &fixture.path,
            &ResolveConflictRequest {
                path: RawPath::from_bytes(b"file.txt"),
                resolution: ConflictResolution::CustomContent {
                    content: "both\n".to_owned(),
                },
            },
        )
        .unwrap();
    let continued = router.continue_operation(&fixture.path).unwrap();
    assert_eq!(continued.outcome, HistoryOutcome::Completed);
    assert_eq!(continued.operation, None);
}

#[test]
fn cli_rebase_cherry_pick_and_revert_flows() {
    let router = GitRouter::new();
    let fixture = Fixture::init_repo();
    fixture.commit_file("file.txt", "base\n", "base");

    // Rebase conflict -> resolve -> continue, and skip/abort.
    run_git(&fixture.path, &["switch", "-c", "topic"]);
    let topic_oid = fixture.commit_file("file.txt", "topic\n", "topic edit");
    run_git(&fixture.path, &["switch", "main"]);
    let main_oid = fixture.commit_file("file.txt", "main\n", "main edit");
    run_git(&fixture.path, &["switch", "topic"]);

    let rebased = router
        .rebase(
            &fixture.path,
            &RebaseRequest {
                onto: "main".to_owned(),
            },
        )
        .unwrap();
    assert_eq!(rebased.outcome, HistoryOutcome::Conflicted);
    assert_eq!(rebased.operation, Some(RepositoryOperation::Rebase));
    let skipped = router.skip_operation(&fixture.path).unwrap();
    assert_eq!(skipped.outcome, HistoryOutcome::Completed);
    assert_eq!(skipped.head_oid.as_deref(), Some(main_oid.as_str()));

    // Cherry-pick conflict with --no-commit leaves no sequencer state; reset cleans up.
    run_git(&fixture.path, &["switch", "main"]);
    let picked_nc = router
        .cherry_pick(
            &fixture.path,
            &CherryPickRequest {
                commit_oid: topic_oid.clone(),
                no_commit: true,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(picked_nc.outcome, HistoryOutcome::Conflicted);
    let _ = router
        .reset(
            &fixture.path,
            &ResetRequest {
                target: "HEAD".to_owned(),
                mode: ResetMode::Hard,
            },
        )
        .unwrap();

    // Cherry-pick conflict without --no-commit creates CHERRY_PICK_HEAD and can abort.
    let picked = router
        .cherry_pick(
            &fixture.path,
            &CherryPickRequest {
                commit_oid: topic_oid,
                no_commit: false,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(picked.outcome, HistoryOutcome::Conflicted);
    assert_eq!(picked.operation, Some(RepositoryOperation::CherryPick));
    let _ = router.abort_operation(&fixture.path).unwrap();

    // Clean cherry-pick of an unrelated commit, then revert it.
    run_git(&fixture.path, &["switch", "-c", "extra"]);
    let extra_oid = fixture.commit_file("extra.txt", "hello\n", "add extra");
    run_git(&fixture.path, &["switch", "main"]);
    let cp = router
        .cherry_pick(
            &fixture.path,
            &CherryPickRequest {
                commit_oid: extra_oid,
                no_commit: false,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(cp.outcome, HistoryOutcome::Completed);
    assert!(fixture.path.join("extra.txt").exists());

    let rev = router
        .revert(
            &fixture.path,
            &RevertRequest {
                commit_oid: cp.head_oid.unwrap(),
                no_commit: false,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(rev.outcome, HistoryOutcome::Completed);
    assert!(!fixture.path.join("extra.txt").exists());

    // Cherry-pick a merge commit using mainline parent 1.
    run_git(&fixture.path, &["switch", "-c", "side"]);
    fixture.commit_file("side.txt", "side\n", "side commit");
    run_git(&fixture.path, &["switch", "main"]);
    run_git(
        &fixture.path,
        &["merge", "--no-ff", "-m", "merge side", "side"],
    );
    let merge_oid = run_git(&fixture.path, &["rev-parse", "HEAD"]);
    let revert_merge = router
        .revert(
            &fixture.path,
            &RevertRequest {
                commit_oid: merge_oid,
                no_commit: false,
                mainline: Some(1),
            },
        )
        .unwrap();
    assert_eq!(revert_merge.outcome, HistoryOutcome::Completed);
    assert!(!fixture.path.join("side.txt").exists());
}

#[test]
fn reset_keep_cleanly_undoes_revert_and_cherry_pick_and_protects_dirty_files() {
    let router = GitRouter::new();
    let fixture = Fixture::init_repo();
    let base_oid = fixture.commit_file("base.txt", "base\n", "base");
    let note_oid = fixture.commit_file("local-note.txt", "note\n", "add note");

    // Side branch commit to cherry-pick.
    run_git(&fixture.path, &["switch", "-c", "side"]);
    let cherry_oid = fixture.commit_file("cherry.txt", "cherry\n", "add cherry");
    run_git(&fixture.path, &["switch", "main"]);

    // Revert note_oid (deletes local-note.txt), then undo via reset --keep.
    let rev = router
        .revert(
            &fixture.path,
            &RevertRequest {
                commit_oid: note_oid.clone(),
                no_commit: false,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(rev.outcome, HistoryOutcome::Completed);
    assert!(!fixture.path.join("local-note.txt").exists());

    router
        .reset(
            &fixture.path,
            &ResetRequest {
                target: note_oid.clone(),
                mode: ResetMode::Keep,
            },
        )
        .unwrap();
    assert!(fixture.path.join("local-note.txt").exists());
    assert_eq!(
        std::fs::read_to_string(fixture.path.join("local-note.txt")).unwrap(),
        "note\n"
    );
    assert!(run_git(&fixture.path, &["status", "--porcelain"]).is_empty());

    // Cherry-pick cherry_oid (adds cherry.txt), keep an unrelated edit, then undo via reset --keep.
    let cp = router
        .cherry_pick(
            &fixture.path,
            &CherryPickRequest {
                commit_oid: cherry_oid,
                no_commit: false,
                mainline: None,
            },
        )
        .unwrap();
    assert_eq!(cp.outcome, HistoryOutcome::Completed);
    assert!(fixture.path.join("cherry.txt").exists());

    std::fs::write(fixture.path.join("base.txt"), "unrelated local edit\n").unwrap();
    router
        .reset(
            &fixture.path,
            &ResetRequest {
                target: note_oid.clone(),
                mode: ResetMode::Keep,
            },
        )
        .unwrap();
    assert!(!fixture.path.join("cherry.txt").exists());
    assert_eq!(
        std::fs::read_to_string(fixture.path.join("base.txt")).unwrap(),
        "unrelated local edit\n"
    );

    // If a file changed between HEAD and target is locally dirty, reset --keep refuses safely.
    std::fs::write(fixture.path.join("local-note.txt"), "dirty edit\n").unwrap();
    let err = router
        .reset(
            &fixture.path,
            &ResetRequest {
                target: base_oid,
                mode: ResetMode::Keep,
            },
        )
        .unwrap_err();
    assert!(
        matches!(err, EngineError::DirtyWorkingTree(_)),
        "expected DirtyWorkingTree, got {err:?}"
    );
}
