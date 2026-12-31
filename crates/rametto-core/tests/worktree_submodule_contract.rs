//! Contract tests for Git worktrees and submodules.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Command;

use rametto_core::{
    AddWorktreeRequest, EngineError, LockWorktreeRequest, RawPath, RemoveWorktreeRequest,
    RepositoryService, SubmoduleStatusKind, UpdateSubmodulesRequest, WorktreeBranchMode,
    path_bytes,
};

fn git(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Tester")
        .env("GIT_AUTHOR_EMAIL", "tester@example.com")
        .env("GIT_COMMITTER_NAME", "Tester")
        .env("GIT_COMMITTER_EMAIL", "tester@example.com")
        .output()
        .expect("git command should run");
    assert!(
        output.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn init_repo(dir: &Path) {
    std::fs::create_dir_all(dir).expect("create repo dir");
    git(dir, &["init", "-b", "main"]);
    std::fs::write(dir.join("README.md"), "# demo\n").expect("write readme");
    git(dir, &["add", "."]);
    git(dir, &["commit", "-m", "initial"]);
}

#[test]
fn worktrees_lifecycle_list_add_lock_unlock_remove_and_prune() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let main = tmp.path().join("main-repo");
    init_repo(&main);
    git(&main, &["branch", "existing-br"]);

    let service = RepositoryService::new();

    let initial = service.list_worktrees(&main).expect("list main worktree");
    assert_eq!(initial.len(), 1);
    assert!(initial[0].is_main);
    assert!(initial[0].is_current);
    assert_eq!(initial[0].branch.as_deref(), Some("main"));

    // Add worktree with new branch.
    let wt_new = tmp.path().join("wt-new");
    let created_new = service
        .add_worktree(
            &main,
            &AddWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_new)),
                mode: WorktreeBranchMode::NewBranch {
                    branch: "feat-wt".to_owned(),
                    start_point: None,
                },
            },
        )
        .expect("add new-branch worktree");
    assert_eq!(created_new.branch.as_deref(), Some("feat-wt"));
    assert!(!created_new.is_main);
    assert!(!created_new.is_current);

    // Add worktree with existing branch.
    let wt_existing = tmp.path().join("wt-existing");
    let created_existing = service
        .add_worktree(
            &main,
            &AddWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_existing)),
                mode: WorktreeBranchMode::Existing {
                    branch: "existing-br".to_owned(),
                },
            },
        )
        .expect("add existing-branch worktree");
    assert_eq!(created_existing.branch.as_deref(), Some("existing-br"));

    // Add detached worktree.
    let wt_detached = tmp.path().join("wt-detached");
    let created_detached = service
        .add_worktree(
            &main,
            &AddWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_detached)),
                mode: WorktreeBranchMode::Detached { target: None },
            },
        )
        .expect("add detached worktree");
    assert!(created_detached.is_detached);
    assert_eq!(created_detached.branch, None);

    // Opening a linked worktree flips `is_current`.
    let opened_wt = service.open_repository(&wt_new).expect("open linked wt");
    assert_eq!(
        std::fs::canonicalize(&opened_wt.root).unwrap(),
        std::fs::canonicalize(&wt_new).unwrap()
    );
    let from_linked = service
        .list_worktrees(&wt_new)
        .expect("list from linked wt");
    assert_eq!(from_linked.len(), 4);
    assert!(
        from_linked
            .iter()
            .any(|wt| wt.is_current && wt.branch.as_deref() == Some("feat-wt"))
    );

    // Cannot remove main or current worktree.
    assert!(matches!(
        service.remove_worktree(
            &main,
            &RemoveWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&main)),
                force: false,
            }
        ),
        Err(EngineError::InvalidOperation(_))
    ));
    assert!(matches!(
        service.remove_worktree(
            &wt_new,
            &RemoveWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_new)),
                force: false,
            }
        ),
        Err(EngineError::InvalidOperation(_))
    ));

    // Lock blocks removal until unlocked.
    service
        .lock_worktree(
            &main,
            &LockWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_existing)),
                reason: Some("keep around".to_owned()),
            },
        )
        .expect("lock worktree");
    let locked_list = service.list_worktrees(&main).expect("list locked");
    let locked_entry = locked_list
        .iter()
        .find(|wt| wt.branch.as_deref() == Some("existing-br"))
        .expect("locked entry");
    assert!(locked_entry.is_locked);
    assert_eq!(locked_entry.lock_reason.as_deref(), Some("keep around"));
    assert!(
        service
            .remove_worktree(
                &main,
                &RemoveWorktreeRequest {
                    path: RawPath::from_bytes(path_bytes(&wt_existing)),
                    force: false,
                }
            )
            .is_err()
    );
    service
        .unlock_worktree(&main, &RawPath::from_bytes(path_bytes(&wt_existing)))
        .expect("unlock worktree");

    // Dirty worktree requires force removal.
    std::fs::write(wt_existing.join("dirty.txt"), "changes\n").expect("write dirty file");
    assert!(
        service
            .remove_worktree(
                &main,
                &RemoveWorktreeRequest {
                    path: RawPath::from_bytes(path_bytes(&wt_existing)),
                    force: false,
                }
            )
            .is_err()
    );
    service
        .remove_worktree(
            &main,
            &RemoveWorktreeRequest {
                path: RawPath::from_bytes(path_bytes(&wt_existing)),
                force: true,
            },
        )
        .expect("force remove dirty worktree");

    // Deleting a directory manually marks it prunable; prune cleans it up.
    std::fs::remove_dir_all(&wt_detached).expect("remove detached dir");
    let before_prune = service.list_worktrees(&main).expect("list before prune");
    assert!(before_prune.iter().any(|wt| wt.is_prunable));
    service.prune_worktrees(&main).expect("prune worktrees");
    let after_prune = service.list_worktrees(&main).expect("list after prune");
    assert_eq!(after_prune.len(), 2);
}

#[test]
fn submodules_list_init_update_and_dirty_detection() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let plain = tmp.path().join("plain");
    init_repo(&plain);
    let service = RepositoryService::new();
    assert!(
        service
            .list_submodules(&plain)
            .expect("empty submodules")
            .is_empty()
    );

    let sub_src = tmp.path().join("sub-src");
    init_repo(&sub_src);

    let parent = tmp.path().join("parent");
    init_repo(&parent);
    git(
        &parent,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            &sub_src.to_string_lossy(),
            "deps/sub",
        ],
    );
    git(&parent, &["commit", "-m", "add submodule"]);

    let parent_clone = tmp.path().join("parent-clone");
    git(
        tmp.path(),
        &[
            "clone",
            &parent.to_string_lossy(),
            &parent_clone.to_string_lossy(),
        ],
    );
    let uninit = service
        .list_submodules(&parent_clone)
        .expect("list uninitialized");
    assert_eq!(uninit.len(), 1);
    assert_eq!(uninit[0].status, SubmoduleStatusKind::Uninitialized);
    assert!(!uninit[0].is_dirty);

    // Git requires `protocol.file.allow=always` in global/command config for initial file:// clone.
    // Perform the initial local clone via Git CLI in this test, then exercise `service.update_submodules`.
    git(
        &parent_clone,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "update",
            "--init",
            "--recursive",
        ],
    );

    let initialized = service
        .update_submodules(
            &parent_clone,
            &UpdateSubmodulesRequest {
                paths: vec![RawPath::from_bytes(b"deps/sub")],
                init: true,
                recursive: true,
            },
        )
        .expect("update initialized submodule");
    assert_eq!(initialized.len(), 1);
    assert_eq!(initialized[0].status, SubmoduleStatusKind::Clean);
    assert!(!initialized[0].is_dirty);

    // Opening the initialized submodule as its own repository works.
    let sub_path = parent_clone.join("deps/sub");
    let opened = service.open_repository(&sub_path).expect("open submodule");
    assert_eq!(opened.name, "sub");

    // Uncommitted change marks submodule dirty.
    std::fs::write(sub_path.join("README.md"), "# dirty\n").expect("dirty sub");
    let dirty = service
        .list_submodules(&parent_clone)
        .expect("list dirty submodule");
    assert!(dirty[0].is_dirty);

    // Committing inside submodule marks its status Modified.
    git(&sub_path, &["add", "."]);
    git(&sub_path, &["commit", "-m", "advance submodule"]);
    let modified = service
        .list_submodules(&parent_clone)
        .expect("list modified submodule");
    assert_eq!(modified[0].status, SubmoduleStatusKind::Modified);
}
