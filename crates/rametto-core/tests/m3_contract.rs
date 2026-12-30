//! M3 contract tests for local writes, refs, stash and search.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rametto_core::{
    CommitRequest, DiffLimits, DiffSide, EngineError, Git2Engine, GitCliEngine, GitEngine,
    PatchRequest, RepositoryService, StashPushRequest, build_patch,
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
        git(&path, &["init", "-b", "main"], &[]);
        git(&path, &["config", "user.name", "Rametto Tests"], &[]);
        git(
            &path,
            &["config", "user.email", "tests@rametto.invalid"],
            &[],
        );
        git(&path, &["config", "commit.gpgsign", "false"], &[]);
        Self { _dir: dir, path }
    }

    fn commit_file(&self, name: &str, contents: &str, message: &str) -> String {
        let path = self.path.join(name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::write(&path, contents).expect("write fixture file");
        git(&self.path, &["add", "--", name], &[]);
        git(&self.path, &["commit", "-m", message], &[]);
        git(&self.path, &["rev-parse", "HEAD"], &[])
    }

    fn write(&self, name: &str, contents: &str) {
        let path = self.path.join(name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::write(&path, contents).expect("write fixture file");
    }
}

fn git(repo: &Path, args: &[&str], envs: &[(&str, &str)]) -> String {
    let mut command = Command::new("git");
    command
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0");
    for (key, value) in envs {
        command.env(key, value);
    }
    let output = command.output().expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn git_bytes(repo: &Path, args: &[&str]) -> Vec<u8> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("LC_ALL", "C")
        .output()
        .expect("run git");
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

fn engines() -> [Box<dyn GitEngine>; 2] {
    [Box::new(Git2Engine::new()), Box::new(GitCliEngine::new())]
}

fn apply_request(engine: &dyn GitEngine, fixture: &Fixture, request: &PatchRequest) {
    let diff = engine
        .worktree_diff(&fixture.path, request.side, &DiffLimits::default())
        .expect("worktree diff");
    let file = diff
        .files
        .iter()
        .find(|file| file.path == request.path)
        .expect("file in diff");
    assert_eq!(file.state_token, request.state_token);
    if request.hunk_id.is_none() && request.line_ids.is_empty() {
        match request.side {
            DiffSide::Unstaged => engine
                .stage_path(&fixture.path, &request.path, file.old_path.as_ref())
                .expect("stage path"),
            DiffSide::Staged => engine
                .unstage_path(&fixture.path, &request.path, file.old_path.as_ref())
                .expect("unstage path"),
            DiffSide::Commit => panic!("commit side"),
        }
        return;
    }
    let patch =
        build_patch(file, request.hunk_id.as_deref(), &request.line_ids).expect("build patch");
    let untracked = engine
        .status(&fixture.path)
        .expect("status")
        .entries
        .iter()
        .any(|entry| entry.untracked && entry.path == request.path);
    engine
        .apply_index_patch(&fixture.path, &patch, &request.path, untracked)
        .expect("apply patch");
}

fn worktree_file(
    engine: &dyn GitEngine,
    fixture: &Fixture,
    side: DiffSide,
    path: &str,
) -> rametto_core::FileDiff {
    let diff = engine
        .worktree_diff(&fixture.path, side, &DiffLimits::default())
        .expect("worktree diff");
    diff.files
        .iter()
        .find(|file| file.path.display_lossy() == path)
        .cloned()
        .expect("file present")
}

#[test]
fn stage_unstage_file_hunk_and_line_on_both_engines() {
    for (index, engine) in engines().iter().enumerate() {
        let fixture = Fixture::init_repo();
        let base: String = (1..=20).map(|n| format!("line{n}\n")).collect();
        fixture.commit_file("sample.txt", &base, "base");
        let mut changed: Vec<String> = (1..=20).map(|n| format!("line{n}")).collect();
        changed[1] = "LINE2".to_owned();
        changed[18] = "LINE19".to_owned();
        let changed: String = changed
            .into_iter()
            .map(|line| format!("{line}\n"))
            .collect();
        fixture.write("sample.txt", &changed);

        let file = worktree_file(engine.as_ref(), &fixture, DiffSide::Unstaged, "sample.txt");
        assert_eq!(file.hunks.len(), 2, "fixture should have two hunks");
        let first_hunk = file.hunks[0].id.clone();
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: file.path.clone(),
            state_token: file.state_token.clone(),
            hunk_id: Some(first_hunk.clone()),
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let staged = String::from_utf8(git_bytes(&fixture.path, &["show", ":sample.txt"]))
            .expect("utf8 index");
        assert!(staged.contains("LINE2\n"));
        assert!(staged.contains("line5\n"));
        assert!(!staged.contains("LINE19"));
        assert!(staged.contains("line19\n"));
        let remaining = worktree_file(engine.as_ref(), &fixture, DiffSide::Unstaged, "sample.txt");
        assert!(remaining.hunks.iter().all(|hunk| hunk.id != first_hunk));

        let hunk_id = remaining.hunks[0].id.clone();
        let addition_id = remaining.hunks[0]
            .lines
            .iter()
            .find(|line| line.kind == rametto_core::DiffLineKind::Addition)
            .expect("addition line")
            .id
            .clone();
        let deletion_id = remaining.hunks[0]
            .lines
            .iter()
            .find(|line| line.kind == rametto_core::DiffLineKind::Deletion)
            .expect("deletion line")
            .id
            .clone();
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: remaining.path.clone(),
            state_token: remaining.state_token.clone(),
            hunk_id: Some(hunk_id),
            line_ids: vec![deletion_id, addition_id],
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let staged = String::from_utf8(git_bytes(&fixture.path, &["show", ":sample.txt"]))
            .expect("utf8 index");
        assert_eq!(staged, changed, "engine {index}: second hunk staged");

        let staged_diff = worktree_file(engine.as_ref(), &fixture, DiffSide::Staged, "sample.txt");
        assert_eq!(staged_diff.hunks.len(), 2);
        let first_hunk = &staged_diff.hunks[0];
        let deletion_id = first_hunk
            .lines
            .iter()
            .find(|line| line.kind == rametto_core::DiffLineKind::Deletion)
            .expect("staged deletion")
            .id
            .clone();
        let addition_id = first_hunk
            .lines
            .iter()
            .find(|line| line.kind == rametto_core::DiffLineKind::Addition)
            .expect("staged addition")
            .id
            .clone();
        let request = PatchRequest {
            side: DiffSide::Staged,
            path: staged_diff.path.clone(),
            state_token: staged_diff.state_token.clone(),
            hunk_id: Some(first_hunk.id.clone()),
            line_ids: vec![deletion_id, addition_id],
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let partially_unstaged =
            String::from_utf8(git_bytes(&fixture.path, &["show", ":sample.txt"]))
                .expect("utf8 index");
        assert!(partially_unstaged.contains("line2\n"));
        assert!(!partially_unstaged.contains("LINE2"));
        assert!(partially_unstaged.contains("LINE19\n"));

        let staged_diff = worktree_file(engine.as_ref(), &fixture, DiffSide::Staged, "sample.txt");
        let request = PatchRequest {
            side: DiffSide::Staged,
            path: staged_diff.path.clone(),
            state_token: staged_diff.state_token.clone(),
            hunk_id: Some(staged_diff.hunks[0].id.clone()),
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        assert_eq!(
            git_bytes(&fixture.path, &["show", ":sample.txt"]),
            git_bytes(&fixture.path, &["show", "HEAD:sample.txt"]),
            "engine {index}: unstaging a hunk restores HEAD"
        );

        let unstaged = worktree_file(engine.as_ref(), &fixture, DiffSide::Unstaged, "sample.txt");
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: unstaged.path.clone(),
            state_token: unstaged.state_token.clone(),
            hunk_id: None,
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let staged_diff = worktree_file(engine.as_ref(), &fixture, DiffSide::Staged, "sample.txt");
        let request = PatchRequest {
            side: DiffSide::Staged,
            path: staged_diff.path.clone(),
            state_token: staged_diff.state_token.clone(),
            hunk_id: None,
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        assert_eq!(
            git_bytes(&fixture.path, &["show", ":sample.txt"]),
            git_bytes(&fixture.path, &["show", "HEAD:sample.txt"]),
            "engine {index}: whole-file stage and unstage restores HEAD"
        );
    }
}

#[test]
fn stage_partial_lines_of_untracked_file_and_preserve_crlf_no_newline() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("base.txt", "base\n", "base");
        fixture.write("new.txt", "one\r\ntwo\r\nthree");
        let file = worktree_file(engine.as_ref(), &fixture, DiffSide::Unstaged, "new.txt");
        let addition = file.hunks[0]
            .lines
            .iter()
            .find(|line| line.content.trim_end_matches('\r') == "two")
            .expect("line two")
            .id
            .clone();
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: file.path.clone(),
            state_token: file.state_token.clone(),
            hunk_id: Some(file.hunks[0].id.clone()),
            line_ids: vec![addition],
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let staged = git_bytes(&fixture.path, &["show", ":new.txt"]);
        assert_eq!(staged, b"two\r\n");
        let status = engine.status(&fixture.path).expect("status");
        let entry = status
            .entries
            .iter()
            .find(|entry| entry.path.display_lossy() == "new.txt")
            .expect("new.txt in status");
        assert!(entry.staged.is_some());
        assert!(entry.unstaged.is_some());

        let file = worktree_file(engine.as_ref(), &fixture, DiffSide::Unstaged, "new.txt");
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: file.path.clone(),
            state_token: file.state_token.clone(),
            hunk_id: None,
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        assert_eq!(
            git_bytes(&fixture.path, &["show", ":new.txt"]),
            b"one\r\ntwo\r\nthree"
        );
    }

    let fixture = Fixture::init_repo();
    fixture.commit_file("crlf.txt", "one\r\ntwo", "base");
    fixture.write("crlf.txt", "one\r\nTWO");
    let engine = Git2Engine::new();
    let file = worktree_file(&engine, &fixture, DiffSide::Unstaged, "crlf.txt");
    let request = PatchRequest {
        side: DiffSide::Unstaged,
        path: file.path.clone(),
        state_token: file.state_token.clone(),
        hunk_id: Some(file.hunks[0].id.clone()),
        line_ids: Vec::new(),
    };
    let patch = build_patch(&file, request.hunk_id.as_deref(), &request.line_ids).expect("patch");
    assert!(String::from_utf8_lossy(&patch).contains("\\ No newline at end of file"));
    apply_request(&engine, &fixture, &request);
    assert_eq!(
        git_bytes(&fixture.path, &["show", ":crlf.txt"]),
        b"one\r\nTWO"
    );
}

#[test]
fn discard_changes_restores_tracked_and_removes_untracked() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("tracked.txt", "original\n", "base");
        fixture.write("tracked.txt", "modified\n");
        fixture.write("untracked.txt", "new\n");

        engine
            .discard_path(
                &fixture.path,
                &rametto_core::RawPath::from_bytes(b"tracked.txt".to_vec()),
                false,
            )
            .expect("discard tracked");
        assert_eq!(
            fs::read_to_string(fixture.path.join("tracked.txt")).expect("read file"),
            "original\n"
        );
        engine
            .discard_path(
                &fixture.path,
                &rametto_core::RawPath::from_bytes(b"untracked.txt".to_vec()),
                true,
            )
            .expect("discard untracked");
        assert!(!fixture.path.join("untracked.txt").exists());
        let status = engine.status(&fixture.path).expect("status");
        assert!(status.entries.is_empty());
    }
}

#[test]
fn commit_amend_identity_and_hooks() {
    let fixture = Fixture::init_repo();
    let service = RepositoryService::new();
    fixture.write("file.txt", "content\n");
    git(&fixture.path, &["add", "--", "file.txt"], &[]);

    let error = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "   ".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect_err("empty message must fail");
    assert!(matches!(error, EngineError::InvalidOperation(_)));

    let commit = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "Add file\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect("commit");
    assert_eq!(commit.summary, "Add file");
    let first_oid = commit.oid.clone();

    fixture.write("file.txt", "updated\n");
    git(&fixture.path, &["add", "--", "file.txt"], &[]);
    let amended = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "Add file amended\n".to_owned(),
                amend: true,
                sign: None,
            },
        )
        .expect("amend");
    assert_eq!(amended.summary, "Add file amended");
    assert_ne!(amended.oid, first_oid);
    assert!(amended.parent_oids.is_empty());
    assert_eq!(
        git(&fixture.path, &["rev-list", "--count", "HEAD"], &[]),
        "1"
    );

    let error = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "Nothing new\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect_err("nothing to commit");
    assert!(matches!(error, EngineError::NothingToCommit));

    fixture.write("hook.txt", "hook\n");
    git(&fixture.path, &["add", "--", "hook.txt"], &[]);
    let hook = fixture.path.join(".git/hooks/pre-commit");
    fs::write(&hook, "#!/bin/sh\necho 'hook rejected' >&2\nexit 1\n").expect("write hook");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mut permissions = fs::metadata(&hook).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&hook, permissions).expect("chmod hook");
    }
    let error = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "With hook\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect_err("hook must fail");
    assert!(matches!(error, EngineError::HookFailed(_)), "{error:?}");
    fs::write(
        &hook,
        "#!/bin/sh\necho ran > \"$PWD/.git/hook-ran\"\nexit 0\n",
    )
    .expect("write passing hook");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mut permissions = fs::metadata(&hook).expect("metadata").permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&hook, permissions).expect("chmod hook");
    }
    let commit = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "With passing hook\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect("CLI fallback should run passing hook");
    assert_eq!(commit.summary, "With passing hook");
    assert!(fixture.path.join(".git/hook-ran").exists());
    fs::remove_file(&hook).expect("remove hook");

    let no_identity = Fixture::init_repo();
    git(&no_identity.path, &["config", "user.name", ""], &[]);
    git(&no_identity.path, &["config", "user.email", ""], &[]);
    no_identity.write("file.txt", "content\n");
    git(&no_identity.path, &["add", "--", "file.txt"], &[]);
    let error = service
        .commit(
            &no_identity.path,
            &CommitRequest {
                message: "No identity\n".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect_err("identity must be required");
    assert!(matches!(error, EngineError::IdentityMissing), "{error:?}");
}

#[test]
fn branch_tag_checkout_contract_on_both_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        let base_oid = fixture.commit_file("base.txt", "base\n", "base");

        engine
            .create_branch(&fixture.path, "feature", Some(&base_oid))
            .expect("create branch");
        let error = engine
            .create_branch(&fixture.path, "feature", None)
            .expect_err("duplicate");
        assert!(matches!(error, EngineError::ReferenceExists(_)));
        let error = engine
            .create_branch(&fixture.path, "bad name", None)
            .expect_err("invalid");
        assert!(matches!(error, EngineError::InvalidReferenceName(_)));

        engine
            .rename_branch(&fixture.path, "feature", "renamed")
            .expect("rename");
        let refs = engine.refs(&fixture.path).expect("refs");
        assert!(refs.iter().any(|r| r.name == "renamed"));
        assert!(!refs.iter().any(|r| r.name == "feature"));
        let error = engine
            .checkout_branch(&fixture.path, "missing")
            .expect_err("missing");
        assert!(matches!(error, EngineError::ReferenceNotFound(_)));
        engine
            .checkout_branch(&fixture.path, "renamed")
            .expect("checkout");
        assert_eq!(
            engine.head_info(&fixture.path).expect("head").target,
            rametto_core::HeadTarget::Branch {
                name: "renamed".to_owned()
            }
        );
        let error = engine
            .delete_branch(&fixture.path, "renamed")
            .expect_err("delete current");
        assert!(matches!(error, EngineError::InvalidOperation(_)));
        engine
            .create_branch(&fixture.path, "other", Some(&base_oid))
            .expect("other");
        engine
            .delete_branch(&fixture.path, "other")
            .expect("delete");
        let error = engine
            .delete_branch(&fixture.path, "other")
            .expect_err("delete missing");
        assert!(matches!(error, EngineError::ReferenceNotFound(_)));

        engine
            .create_tag(&fixture.path, "v1.0", Some(&base_oid), None)
            .expect("lightweight tag");
        engine
            .create_tag(
                &fixture.path,
                "v1.0-ann",
                Some(&base_oid),
                Some("Release 1"),
            )
            .expect("annotated tag");
        let error = engine
            .create_tag(&fixture.path, "v1.0", Some(&base_oid), None)
            .expect_err("duplicate tag");
        assert!(matches!(error, EngineError::ReferenceExists(_)));
        let refs = engine.refs(&fixture.path).expect("refs");
        assert_eq!(
            refs.iter()
                .filter(|r| r.kind == rametto_core::RefKind::Tag)
                .count(),
            2
        );
        engine
            .delete_tag(&fixture.path, "v1.0")
            .expect("delete tag");
        let error = engine
            .delete_tag(&fixture.path, "v1.0")
            .expect_err("missing tag");
        assert!(matches!(error, EngineError::ReferenceNotFound(_)));

        let conflict_fixture = Fixture::init_repo();
        conflict_fixture.commit_file("base.txt", "base\n", "base");
        git(&conflict_fixture.path, &["switch", "-c", "other"], &[]);
        conflict_fixture.commit_file("base.txt", "other\n", "other change");
        git(&conflict_fixture.path, &["switch", "main"], &[]);
        conflict_fixture.write("base.txt", "local change\n");
        let error = engine
            .checkout_branch(&conflict_fixture.path, "other")
            .expect_err("checkout conflict");
        assert!(
            matches!(error, EngineError::CheckoutConflict(_)),
            "{error:?}"
        );
    }
}

#[test]
fn stash_push_list_apply_pop_and_drop_on_both_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("file.txt", "base\n", "base");
        let request = StashPushRequest {
            message: None,
            include_untracked: false,
            paths: Vec::new(),
        };
        let error = engine
            .stash_push(&fixture.path, &request)
            .expect_err("clean stash");
        assert!(matches!(error, EngineError::StashEmpty));

        fixture.write("file.txt", "changed\n");
        fixture.write("new.txt", "untracked\n");
        let request = StashPushRequest {
            message: Some("work in progress".to_owned()),
            include_untracked: true,
            paths: Vec::new(),
        };
        engine
            .stash_push(&fixture.path, &request)
            .expect("stash push");
        assert_eq!(
            fs::read_to_string(fixture.path.join("file.txt")).expect("read"),
            "base\n"
        );
        assert!(!fixture.path.join("new.txt").exists());
        let entries = engine.stash_list(&fixture.path).expect("stash list");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].index, 0);
        assert!(entries[0].message.contains("work in progress"));

        engine.stash_apply(&fixture.path, 0).expect("stash apply");
        assert_eq!(
            fs::read_to_string(fixture.path.join("file.txt")).expect("read"),
            "changed\n"
        );
        assert!(fixture.path.join("new.txt").exists());
        git(&fixture.path, &["checkout", "--", "file.txt"], &[]);
        fs::remove_file(fixture.path.join("new.txt")).expect("remove applied untracked");
        engine.stash_pop(&fixture.path, 0).expect("stash pop");
        assert_eq!(
            fs::read_to_string(fixture.path.join("file.txt")).expect("read"),
            "changed\n"
        );
        assert!(fixture.path.join("new.txt").exists());
        let entries = engine.stash_list(&fixture.path).expect("stash list");
        assert!(entries.is_empty());
        let error = engine
            .stash_apply(&fixture.path, 0)
            .expect_err("missing stash");
        assert!(matches!(error, EngineError::ReferenceNotFound(_)));

        // Clean the working tree before creating another stash to drop.
        git(&fixture.path, &["checkout", "--", "file.txt"], &[]);
        fs::remove_file(fixture.path.join("new.txt")).expect("remove untracked");
        fixture.write("file.txt", "again\n");
        engine
            .stash_push(
                &fixture.path,
                &StashPushRequest {
                    message: None,
                    include_untracked: false,
                    paths: Vec::new(),
                },
            )
            .expect("second stash");
        engine.stash_drop(&fixture.path, 0).expect("stash drop");
        assert!(
            engine
                .stash_list(&fixture.path)
                .expect("stash list")
                .is_empty()
        );
    }
}

#[test]
fn service_stage_patch_validates_tokens_and_partial_capabilities() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("file.txt", "one\n", "base");
    fixture.write("file.txt", "two\n");
    let service = RepositoryService::new();
    let diff = service
        .worktree_diff(&fixture.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect("diff");
    let file = &diff.files[0];
    let error = service
        .stage_patch(
            &fixture.path,
            &PatchRequest {
                side: DiffSide::Unstaged,
                path: file.path.clone(),
                state_token: "stale-token".to_owned(),
                hunk_id: None,
                line_ids: Vec::new(),
            },
        )
        .expect_err("stale token");
    assert!(matches!(error, EngineError::StaleDiff(_)));
    fixture.write("file.txt", "three\n");
    let error = service
        .stage_patch(
            &fixture.path,
            &PatchRequest {
                side: DiffSide::Unstaged,
                path: file.path.clone(),
                state_token: file.state_token.clone(),
                hunk_id: None,
                line_ids: Vec::new(),
            },
        )
        .expect_err("changed diff must be stale");
    assert!(matches!(error, EngineError::StaleDiff(_)));
    fixture.write("file.txt", "two\n");
    let diff = service
        .worktree_diff(&fixture.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect("diff");
    let file = &diff.files[0];
    let error = service
        .stage_patch(
            &fixture.path,
            &PatchRequest {
                side: DiffSide::Commit,
                path: file.path.clone(),
                state_token: file.state_token.clone(),
                hunk_id: None,
                line_ids: Vec::new(),
            },
        )
        .expect_err("commit side");
    assert!(matches!(error, EngineError::Unsupported(_)));

    fixture.write("binary.bin", "\0binary");
    let diff = service
        .worktree_diff(&fixture.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect("diff");
    let binary = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "binary.bin")
        .expect("binary file");
    let error = service
        .stage_patch(
            &fixture.path,
            &PatchRequest {
                side: DiffSide::Unstaged,
                path: binary.path.clone(),
                state_token: binary.state_token.clone(),
                hunk_id: Some("hunk".to_owned()),
                line_ids: Vec::new(),
            },
        )
        .expect_err("binary partial");
    assert!(matches!(error, EngineError::PatchNotSupported(_)));

    let large_contents: String = (1..=5_100).map(|n| format!("line {n}\n")).collect();
    fixture.write("large.txt", &large_contents);
    let diff = service
        .worktree_diff(&fixture.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect("large diff");
    let large = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "large.txt")
        .expect("large file");
    assert!(large.truncated);
    let error = service
        .stage_patch(
            &fixture.path,
            &PatchRequest {
                side: DiffSide::Unstaged,
                path: large.path.clone(),
                state_token: large.state_token.clone(),
                hunk_id: Some(large.hunks[0].id.clone()),
                line_ids: Vec::new(),
            },
        )
        .expect_err("truncated partial");
    assert!(matches!(error, EngineError::PatchNotSupported(_)));

    let error = service
        .discard_changes(
            &fixture.path,
            &rametto_core::RawPath::from_bytes(b"missing.txt".to_vec()),
        )
        .expect_err("discard missing");
    assert!(matches!(error, EngineError::InvalidOperation(_)));
}

#[test]
fn search_matches_refs_commits_and_paginates() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("a.txt", "a\n", "Initial import");
    git(&fixture.path, &["switch", "-c", "feature/search"], &[]);
    git(&fixture.path, &["switch", "main"], &[]);
    fixture.commit_file("b.txt", "b\n", "Add search endpoint");
    git(&fixture.path, &["tag", "v1.0"], &[]);
    let service = RepositoryService::new();

    let page = service
        .search(&fixture.path, "feature", 0, 10)
        .expect("ref search");
    assert!(
        page.results
            .iter()
            .any(|result| result.title == "feature/search"
                && result.kind == rametto_core::SearchResultKind::LocalBranch)
    );

    let page = service
        .search(&fixture.path, "search endpoint", 0, 10)
        .expect("commit search");
    assert!(page.results.iter().any(|result| {
        result.kind == rametto_core::SearchResultKind::Commit
            && result.title == "Add search endpoint"
    }));

    let page = service
        .search(&fixture.path, "TESTS@RAMETTO", 0, 10)
        .expect("author search");
    assert_eq!(page.results.len(), 2);

    let head = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let page = service
        .search(&fixture.path, &head[..7], 0, 10)
        .expect("sha search");
    assert_eq!(page.results[0].oid, head);

    let first = service
        .search(&fixture.path, "tests@rametto", 0, 1)
        .expect("first page");
    assert_eq!(first.results.len(), 1);
    assert_eq!(first.next_offset, Some(1));
    let second = service
        .search(&fixture.path, "tests@rametto", 1, 1)
        .expect("second page");
    assert_eq!(second.results.len(), 1);
    assert_ne!(second.results[0].oid, first.results[0].oid);
    assert_eq!(second.next_offset, None);

    let empty = service.search(&fixture.path, "   ", 0, 10).expect("empty");
    assert!(empty.results.is_empty());
    assert_eq!(empty.next_offset, None);

    let cancel = std::sync::atomic::AtomicBool::new(true);
    let cancelled = service
        .search_cancellable(&fixture.path, "tests@rametto", 0, 10, &cancel)
        .expect("cancelled search");
    assert!(cancelled.results.is_empty());
    assert_eq!(cancelled.next_offset, None);
}

#[test]
fn search_finds_commits_on_non_head_branches_for_both_engines() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("a.txt", "a\n", "Initial import");
    git(&fixture.path, &["switch", "-c", "dogfood-cp"], &[]);
    let side_oid = fixture.commit_file("cherry.txt", "cherry\n", "Cherry pick me");
    git(&fixture.path, &["switch", "main"], &[]);

    let git2 = Git2Engine::new();
    let cli = GitCliEngine::new();
    let cancel = std::sync::atomic::AtomicBool::new(false);

    for (name, engine) in [
        ("git2", &git2 as &dyn GitEngine),
        ("cli", &cli as &dyn GitEngine),
    ] {
        let (by_msg, _) = engine
            .search_commits(&fixture.path, "cherry pick me", 0, 10, &cancel)
            .unwrap_or_else(|err| panic!("{name} message search failed: {err:?}"));
        assert_eq!(
            by_msg.len(),
            1,
            "{name} should find non-HEAD commit by message"
        );
        assert_eq!(by_msg[0].oid, side_oid);

        let (by_oid, _) = engine
            .search_commits(&fixture.path, &side_oid[..7], 0, 10, &cancel)
            .unwrap_or_else(|err| panic!("{name} oid search failed: {err:?}"));
        assert_eq!(by_oid.len(), 1, "{name} should find non-HEAD commit by oid");
        assert_eq!(by_oid[0].oid, side_oid);

        let (by_author, _) = engine
            .search_commits(&fixture.path, "tests@rametto", 0, 10, &cancel)
            .unwrap_or_else(|err| panic!("{name} author search failed: {err:?}"));
        assert_eq!(
            by_author.len(),
            2,
            "{name} should include commits across branches"
        );
    }
}

#[test]
fn stage_and_unstage_hunk_for_path_with_spaces_on_both_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        let base: String = (1..=10).map(|n| format!("line{n}\n")).collect();
        fixture.commit_file("dir/my file.txt", &base, "base");
        let changed = base.replace("line2\n", "LINE2\n");
        fixture.write("dir/my file.txt", &changed);

        let file = worktree_file(
            engine.as_ref(),
            &fixture,
            DiffSide::Unstaged,
            "dir/my file.txt",
        );
        let request = PatchRequest {
            side: DiffSide::Unstaged,
            path: file.path.clone(),
            state_token: file.state_token.clone(),
            hunk_id: Some(file.hunks[0].id.clone()),
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &request);
        let staged = String::from_utf8(git_bytes(&fixture.path, &["show", ":dir/my file.txt"]))
            .expect("utf8 staged");
        assert!(staged.contains("LINE2\n"));

        let staged_file = worktree_file(
            engine.as_ref(),
            &fixture,
            DiffSide::Staged,
            "dir/my file.txt",
        );
        let unstage_req = PatchRequest {
            side: DiffSide::Staged,
            path: staged_file.path.clone(),
            state_token: staged_file.state_token.clone(),
            hunk_id: Some(staged_file.hunks[0].id.clone()),
            line_ids: Vec::new(),
        };
        apply_request(engine.as_ref(), &fixture, &unstage_req);
        let unstaged_again =
            String::from_utf8(git_bytes(&fixture.path, &["show", ":dir/my file.txt"]))
                .expect("utf8 index");
        assert_eq!(unstaged_again, base);
    }
}

#[test]
fn amend_preserves_original_author_and_rejects_unborn_on_both_engines() {
    for engine in engines() {
        let unborn = Fixture::init_repo();
        let error = engine
            .commit(
                &unborn.path,
                &CommitRequest {
                    message: "amend unborn".to_owned(),
                    amend: true,
                    sign: None,
                },
            )
            .expect_err("amend on unborn must fail");
        assert!(matches!(error, EngineError::InvalidOperation(_)));

        let fixture = Fixture::init_repo();
        fs::write(fixture.path.join("a.txt"), "one\n").expect("write");
        git(&fixture.path, &["add", "a.txt"], &[]);
        git(
            &fixture.path,
            &["commit", "-m", "original"],
            &[
                ("GIT_AUTHOR_NAME", "Original Author"),
                ("GIT_AUTHOR_EMAIL", "original@example.test"),
                ("GIT_AUTHOR_DATE", "2020-01-02T03:04:05Z"),
            ],
        );
        let orig = git(&fixture.path, &["log", "-1", "--format=%an|%ae|%at"], &[]);

        fs::write(fixture.path.join("a.txt"), "two\n").expect("write");
        git(&fixture.path, &["add", "a.txt"], &[]);
        let amended = engine
            .commit(
                &fixture.path,
                &CommitRequest {
                    message: "amended".to_owned(),
                    amend: true,
                    sign: None,
                },
            )
            .expect("amend commit");
        let after = format!(
            "{}|{}|{}",
            amended.author_name, amended.author_email, amended.authored_at
        );
        assert_eq!(after, orig);
    }
}

#[test]
fn core_hooks_path_and_external_filter_fallback_work() {
    let fixture = Fixture::init_repo();
    let hooks_dir = fixture.path.join("custom-hooks");
    fs::create_dir_all(&hooks_dir).expect("mkdir hooks");
    let hook = hooks_dir.join("pre-commit");
    fs::write(
        &hook,
        "#!/bin/sh\necho 'custom hook rejected' >&2\nexit 1\n",
    )
    .expect("write hook");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mut perms = fs::metadata(&hook).expect("meta").permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&hook, perms).expect("chmod");
    }
    git(
        &fixture.path,
        &["config", "core.hooksPath", "custom-hooks"],
        &[],
    );
    fixture.write("a.txt", "hello\n");
    git(&fixture.path, &["add", "a.txt"], &[]);
    let service = RepositoryService::new();
    let error = service
        .commit(
            &fixture.path,
            &CommitRequest {
                message: "should fail".to_owned(),
                amend: false,
                sign: None,
            },
        )
        .expect_err("custom hook should reject");
    match error {
        EngineError::HookFailed(output) => assert!(output.contains("custom hook rejected")),
        other => panic!("expected HookFailed, got {other:?}"),
    }

    let filtered = Fixture::init_repo();
    filtered.commit_file("a.txt", "hello\n", "base");
    filtered.write(".gitattributes", "*.flt filter=upper\n");
    git(
        &filtered.path,
        &["config", "filter.upper.clean", "tr a-z A-Z"],
        &[],
    );
    git(&filtered.path, &["add", ".gitattributes"], &[]);
    filtered.write("demo.flt", "abc\n");
    let error = Git2Engine::new()
        .worktree_diff(&filtered.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect_err("git2 must defer external filter to CLI");
    assert!(matches!(error, EngineError::Unsupported(_)));
    let diff = service
        .worktree_diff(&filtered.path, DiffSide::Unstaged, &DiffLimits::default())
        .expect("router falls back to CLI");
    assert!(
        diff.files
            .iter()
            .any(|file| file.path.display_lossy() == "demo.flt")
    );
}

#[test]
fn checkout_cli_does_not_guess_remote_branch() {
    let origin = Fixture::init_repo();
    origin.commit_file("a.txt", "a\n", "base");
    git(&origin.path, &["switch", "-c", "remote-only"], &[]);
    origin.commit_file("r.txt", "r\n", "remote");
    git(&origin.path, &["switch", "main"], &[]);

    let clone_dir = tempfile::tempdir().expect("tempdir");
    let clone_path = clone_dir.path().join("clone");
    let output = Command::new("git")
        .args([
            "clone",
            origin.path.to_str().unwrap(),
            clone_path.to_str().unwrap(),
        ])
        .output()
        .expect("clone");
    assert!(output.status.success());

    let error = GitCliEngine::new()
        .checkout_branch(&clone_path, "remote-only")
        .expect_err("checkout must not DWIM remote-only branch");
    assert!(
        matches!(error, EngineError::ReferenceNotFound(_)),
        "{error:?}"
    );
}

#[test]
fn untracked_executable_partial_staging_and_rollback_on_bad_patch() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("base.txt", "base\n", "base");
    let script = fixture.path.join("run.sh");
    fs::write(&script, "#!/bin/sh\necho one\necho two\n").expect("write script");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mut perms = fs::metadata(&script).expect("meta").permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&script, perms).expect("chmod");
    }
    let engine = Git2Engine::new();
    let bad_err = engine.apply_index_patch(
        &fixture.path,
        b"not a valid patch",
        &rametto_core::RawPath::from_bytes(b"run.sh".to_vec()),
        true,
    );
    assert!(matches!(bad_err, Err(EngineError::PatchNotSupported(_))));
    let staged_after_bad = git(&fixture.path, &["ls-files", "--stage", "run.sh"], &[]);
    assert!(
        staged_after_bad.is_empty(),
        "invalid patch must not dirty index"
    );

    let file = worktree_file(&engine, &fixture, DiffSide::Unstaged, "run.sh");
    let line_id = file.hunks[0].lines[0].id.clone();
    let patch = build_patch(&file, Some(&file.hunks[0].id), &[line_id]).expect("patch");
    engine
        .apply_index_patch(&fixture.path, &patch, &file.path, true)
        .expect("apply partial");
    let mode_line = git(&fixture.path, &["ls-files", "--stage", "run.sh"], &[]);
    #[cfg(unix)]
    assert!(
        mode_line.starts_with("100755 "),
        "expected executable mode, got {mode_line}"
    );
}

#[test]
fn full_file_diff_returns_beyond_default_limit() {
    let fixture = Fixture::init_repo();
    let big: String = (1..=5_100).map(|n| format!("line {n}\n")).collect();
    fixture.commit_file("big.txt", &big, "big file");
    let oid = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let service = RepositoryService::new();
    let truncated = service
        .commit_diff(&fixture.path, &oid, &DiffLimits::default())
        .expect("default commit diff");
    assert!(truncated.files[0].truncated);

    let full = service
        .full_file_diff(
            &fixture.path,
            DiffSide::Commit,
            Some(&oid),
            &truncated.files[0].path,
        )
        .expect("full diff");
    assert!(!full.truncated);
    let stored: usize = full.hunks.iter().map(|hunk| hunk.lines.len()).sum();
    assert_eq!(stored, 5_100);
}

#[test]
fn cross_branch_stash_apply_succeeds_cleanly_and_reports_conflicts() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("shared.txt", "line1\nline2\n", "base");
    git(&fixture.path, &["checkout", "-b", "other"], &[]);
    fixture.commit_file("other.txt", "other branch\n", "other commit");
    git(&fixture.path, &["checkout", "main"], &[]);

    let service = RepositoryService::new();
    fixture.write("shared.txt", "line1\nline2\nstashed line\n");
    service
        .stash_push(
            &fixture.path,
            &StashPushRequest {
                message: Some("cross-branch work".to_owned()),
                include_untracked: false,
                paths: Vec::new(),
            },
        )
        .expect("stash push");

    // Clean cross-branch apply on diverged branch.
    git(&fixture.path, &["checkout", "other"], &[]);
    service.stash_apply(&fixture.path, 0).expect("stash apply");
    assert!(
        fs::read_to_string(fixture.path.join("shared.txt"))
            .expect("read shared")
            .contains("stashed line")
    );

    // Reset and commit a conflicting edit on `other`, then verify UnresolvedConflicts.
    git(&fixture.path, &["checkout", "--", "shared.txt"], &[]);
    fixture.commit_file("shared.txt", "line1\nline2\nconflicting line\n", "conflict");
    let err = service
        .stash_apply(&fixture.path, 0)
        .expect_err("expected conflict");
    assert!(
        matches!(err, EngineError::UnresolvedConflicts(_)),
        "expected UnresolvedConflicts, got {err:?}"
    );
    let status = service
        .status(&fixture.path)
        .expect("status after conflict");
    assert_eq!(status.summary.conflicted, 1);
    assert_eq!(service.stash_list(&fixture.path).expect("stashes").len(), 1);
}

#[test]
fn stage_all_and_unstage_all_handle_modified_deleted_and_untracked_without_touching_conflicts() {
    for (index, engine) in engines().iter().enumerate() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("keep.txt", "keep\n", "base");
        fixture.commit_file("remove.txt", "remove\n", "add remove");
        fixture.commit_file("conflict.txt", "base\n", "add conflict");

        // Create a real merge conflict on conflict.txt.
        git(&fixture.path, &["checkout", "-b", "side"], &[]);
        fixture.commit_file("conflict.txt", "side\n", "side edit");
        git(&fixture.path, &["checkout", "main"], &[]);
        fixture.commit_file("conflict.txt", "main\n", "main edit");
        let merge = Command::new("git")
            .arg("-C")
            .arg(&fixture.path)
            .args(["merge", "side"])
            .output()
            .expect("run merge");
        assert!(!merge.status.success(), "expected conflict");

        // Modify, delete, and add untracked files alongside the conflict.
        fixture.write("keep.txt", "modified\n");
        fs::remove_file(fixture.path.join("remove.txt")).expect("delete file");
        fixture.write("new.txt", "untracked\n");

        engine.stage_all(&fixture.path).expect("stage_all");
        let after_stage = engine.status(&fixture.path).expect("status after stage");
        assert_eq!(
            after_stage.summary.conflicted, 1,
            "engine {index}: conflict must stay conflicted"
        );
        assert_eq!(after_stage.summary.untracked, 0);
        assert_eq!(after_stage.summary.unstaged, 0);
        assert_eq!(after_stage.summary.staged, 3);

        engine.unstage_all(&fixture.path).expect("unstage_all");
        let after_unstage = engine.status(&fixture.path).expect("status after unstage");
        assert_eq!(
            after_unstage.summary.conflicted, 1,
            "engine {index}: conflict must remain after unstage_all"
        );
        assert_eq!(after_unstage.summary.staged, 0);
        assert_eq!(after_unstage.summary.unstaged, 2);
        assert_eq!(after_unstage.summary.untracked, 1);
    }
}

#[test]
fn stash_diff_includes_tracked_and_untracked_files() {
    for (index, engine) in engines().iter().enumerate() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("tracked.txt", "line1\n", "base");
        fixture.write("tracked.txt", "line1\nline2\n");
        fixture.write("extra.txt", "brand new\n");

        engine
            .stash_push(
                &fixture.path,
                &StashPushRequest {
                    message: Some("preview test".to_owned()),
                    include_untracked: true,
                    paths: Vec::new(),
                },
            )
            .expect("stash push");

        let diff = engine
            .stash_diff(&fixture.path, 0, &DiffLimits::default())
            .expect("stash_diff");
        let names: Vec<String> = diff.files.iter().map(|f| f.path.display_lossy()).collect();
        assert!(
            names.contains(&"tracked.txt".to_owned()),
            "engine {index}: missing tracked.txt in {names:?}"
        );
        assert!(
            names.contains(&"extra.txt".to_owned()),
            "engine {index}: missing extra.txt in {names:?}"
        );
        assert!(
            matches!(
                engine.stash_diff(&fixture.path, 99, &DiffLimits::default()),
                Err(EngineError::ReferenceNotFound(_))
            ),
            "engine {index}: missing stash must return ReferenceNotFound"
        );
    }
}

#[test]
fn stage_unstage_and_discard_selected_paths_leave_unselected_files_untouched() {
    for (index, engine) in engines().iter().enumerate() {
        let fixture = Fixture::init_repo();
        fixture.commit_file("a.txt", "a\n", "base a");
        fixture.commit_file("b.txt", "b\n", "base b");
        fixture.commit_file("c.txt", "c\n", "base c");

        fixture.write("a.txt", "a-mod\n");
        fixture.write("b.txt", "b-mod\n");
        fixture.write("c.txt", "c-mod\n");
        fixture.write("u1.txt", "u1\n");
        fixture.write("u2.txt", "u2\n");

        let a = rametto_core::RawPath::from_bytes(b"a.txt".to_vec());
        let b = rametto_core::RawPath::from_bytes(b"b.txt".to_vec());
        let u1 = rametto_core::RawPath::from_bytes(b"u1.txt".to_vec());

        engine
            .stage_paths(&fixture.path, &[a.clone(), u1.clone()])
            .expect("stage_paths");
        let after_stage = engine.status(&fixture.path).expect("status after stage");
        assert_eq!(after_stage.summary.staged, 2, "engine {index}");
        assert_eq!(after_stage.summary.unstaged, 2, "engine {index}");
        assert_eq!(after_stage.summary.untracked, 1, "engine {index}");

        engine
            .unstage_paths(&fixture.path, std::slice::from_ref(&a))
            .expect("unstage_paths");
        let after_unstage = engine.status(&fixture.path).expect("status after unstage");
        assert_eq!(after_unstage.summary.staged, 1, "engine {index}");
        assert_eq!(after_unstage.summary.unstaged, 3, "engine {index}");

        engine
            .discard_paths(&fixture.path, &[a, b])
            .expect("discard_paths");
        assert_eq!(
            fs::read_to_string(fixture.path.join("a.txt")).expect("read a"),
            "a\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.path.join("b.txt")).expect("read b"),
            "b\n"
        );
        assert_eq!(
            fs::read_to_string(fixture.path.join("c.txt")).expect("read c"),
            "c-mod\n"
        );
        assert!(fixture.path.join("u1.txt").exists());
        assert!(fixture.path.join("u2.txt").exists());
    }
}

#[test]
fn stash_push_with_selected_paths_stashes_only_selected_tracked_and_untracked_files() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("keep.txt", "keep\n", "base keep");
    fixture.commit_file("stash_me.txt", "old\n", "base stash_me");

    fixture.write("keep.txt", "keep-dirty\n");
    fixture.write("stash_me.txt", "new\n");
    fixture.write("new_keep.txt", "stay\n");
    fixture.write("new_stash.txt", "go\n");

    let service = RepositoryService::new();
    let stash_me = rametto_core::RawPath::from_bytes(b"stash_me.txt".to_vec());
    let new_stash = rametto_core::RawPath::from_bytes(b"new_stash.txt".to_vec());

    service
        .stash_push(
            &fixture.path,
            &StashPushRequest {
                message: Some("partial stash".to_owned()),
                include_untracked: true,
                paths: vec![stash_me, new_stash],
            },
        )
        .expect("partial stash_push");

    assert_eq!(
        fs::read_to_string(fixture.path.join("stash_me.txt")).expect("read stash_me"),
        "old\n"
    );
    assert!(!fixture.path.join("new_stash.txt").exists());
    assert_eq!(
        fs::read_to_string(fixture.path.join("keep.txt")).expect("read keep"),
        "keep-dirty\n"
    );
    assert!(fixture.path.join("new_keep.txt").exists());

    let diff = service
        .stash_diff(&fixture.path, 0, &DiffLimits::default())
        .expect("stash_diff");
    let names: Vec<String> = diff.files.iter().map(|f| f.path.display_lossy()).collect();
    assert!(names.contains(&"stash_me.txt".to_owned()));
    assert!(names.contains(&"new_stash.txt".to_owned()));
    assert!(!names.contains(&"keep.txt".to_owned()));
    assert!(!names.contains(&"new_keep.txt".to_owned()));
}
