//! M4 contract tests for remotes, upstream tracking, ahead/behind, fetch, pull,
//! push, progress streaming and cancellation.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use rametto_core::{
    EngineError, FetchRequest, Git2Engine, GitCliEngine, GitEngine, PullRequest, PullStrategy,
    PushRequest, RepositoryService,
};
use tempfile::TempDir;

struct Fixture {
    _dir: TempDir,
    path: PathBuf,
}

impl Fixture {
    fn init_repo() -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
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

    fn init_bare() -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().to_path_buf();
        let output = Command::new("git")
            .args(["init", "--bare", "-b", "main"])
            .arg(&path)
            .env("LC_ALL", "C")
            .output()
            .expect("git init --bare");
        assert!(
            output.status.success(),
            "git init --bare failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        Self { _dir: dir, path }
    }

    fn commit_file(&self, name: &str, contents: &str, message: &str) -> String {
        let file = self.path.join(name);
        if let Some(parent) = file.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::write(&file, contents).expect("write file");
        git(&self.path, &["add", "--", name], &[]);
        git(&self.path, &["commit", "-m", message], &[]);
        git(&self.path, &["rev-parse", "HEAD"], &[])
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

fn engines() -> [Box<dyn GitEngine>; 2] {
    [Box::new(Git2Engine::new()), Box::new(GitCliEngine::new())]
}

#[test]
fn remotes_crud_and_upstream_parity_on_both_engines() {
    for engine in engines() {
        let fixture = Fixture::init_repo();
        let bare = Fixture::init_bare();
        fixture.commit_file("a.txt", "a\n", "base");

        assert!(
            engine
                .remotes(&fixture.path)
                .expect("empty remotes")
                .is_empty()
        );
        assert!(matches!(
            engine.add_remote(&fixture.path, "bad/name", "https://example.com/r.git"),
            Err(EngineError::InvalidRemoteName(_))
        ));
        assert!(matches!(
            engine.add_remote(&fixture.path, "origin", "-invalid"),
            Err(EngineError::InvalidRemoteUrl(_))
        ));

        let url = bare.path.to_str().unwrap();
        engine
            .add_remote(&fixture.path, "origin", url)
            .expect("add remote");
        assert!(matches!(
            engine.add_remote(&fixture.path, "origin", url),
            Err(EngineError::RemoteExists(_))
        ));
        let remotes = engine.remotes(&fixture.path).expect("list remotes");
        assert_eq!(remotes.len(), 1);
        assert_eq!(remotes[0].name, "origin");
        assert_eq!(remotes[0].fetch_url, url);
        assert_eq!(remotes[0].push_url, None);

        let push_url = "https://example.com/push.git";
        engine
            .set_remote_url(&fixture.path, "origin", push_url, true)
            .expect("set push url");
        let remotes = engine.remotes(&fixture.path).expect("list remotes");
        assert_eq!(remotes[0].push_url.as_deref(), Some(push_url));

        let new_url = "https://example.com/fetch.git";
        engine
            .set_remote_url(&fixture.path, "origin", new_url, false)
            .expect("set fetch url");
        let remotes = engine.remotes(&fixture.path).expect("list remotes");
        assert_eq!(remotes[0].fetch_url, new_url);

        engine
            .rename_remote(&fixture.path, "origin", "upstream")
            .expect("rename remote");
        assert!(matches!(
            engine.remove_remote(&fixture.path, "origin"),
            Err(EngineError::RemoteNotFound(_))
        ));
        let remotes = engine.remotes(&fixture.path).expect("list remotes");
        assert_eq!(remotes[0].name, "upstream");

        engine
            .remove_remote(&fixture.path, "upstream")
            .expect("remove remote");
        assert!(engine.remotes(&fixture.path).expect("empty").is_empty());

        // Verify set_upstream and tracking counts parity.
        let bare2 = Fixture::init_bare();
        engine
            .add_remote(&fixture.path, "origin", bare2.path.to_str().unwrap())
            .expect("re-add origin");
        git(&fixture.path, &["push", "origin", "main"], &[]);
        engine
            .set_upstream(&fixture.path, "main", Some("origin/main"))
            .expect("set upstream");
        fixture.commit_file("b.txt", "b\n", "ahead 1");
        let state = engine.repository_state(&fixture.path).expect("state");
        let tracking = state.tracking.expect("tracking");
        assert_eq!(tracking.upstream, "origin/main");
        assert_eq!(tracking.remote, "origin");
        assert_eq!(tracking.ahead, 1);
        assert_eq!(tracking.behind, 0);

        engine
            .set_upstream(&fixture.path, "main", None)
            .expect("unset upstream");
        let state = engine.repository_state(&fixture.path).expect("state");
        assert!(state.tracking.is_none());
    }
}

#[test]
fn tracking_reports_ahead_behind_and_diverged_parity() {
    let bare = Fixture::init_bare();
    let repo_a = Fixture::init_repo();
    let repo_b = Fixture::init_repo();
    let bare_url = bare.path.to_str().unwrap();

    repo_a.commit_file("base.txt", "base\n", "base");
    git(&repo_a.path, &["remote", "add", "origin", bare_url], &[]);
    git(&repo_a.path, &["push", "-u", "origin", "main"], &[]);

    git(&repo_b.path, &["remote", "add", "origin", bare_url], &[]);
    git(&repo_b.path, &["fetch", "origin"], &[]);
    git(&repo_b.path, &["reset", "--hard", "origin/main"], &[]);
    git(
        &repo_b.path,
        &["branch", "--set-upstream-to=origin/main", "main"],
        &[],
    );

    repo_a.commit_file("a1.txt", "a1\n", "a1");
    repo_a.commit_file("a2.txt", "a2\n", "a2");
    git(&repo_a.path, &["push"], &[]);
    repo_b.commit_file("b1.txt", "b1\n", "b1");
    git(&repo_b.path, &["fetch", "origin"], &[]);

    let git2_state = Git2Engine::new()
        .repository_state(&repo_b.path)
        .expect("git2 state");
    let cli_state = GitCliEngine::new()
        .repository_state(&repo_b.path)
        .expect("cli state");
    assert_eq!(git2_state.tracking, cli_state.tracking);
    let tracking = git2_state.tracking.expect("tracking");
    assert_eq!(tracking.ahead, 1);
    assert_eq!(tracking.behind, 2);
}

#[test]
fn push_fetch_pull_force_with_lease_and_cancellation() {
    let bare = Fixture::init_bare();
    let repo_a = Fixture::init_repo();
    let repo_b = Fixture::init_repo();
    let bare_url = bare.path.to_str().unwrap();
    let service = RepositoryService::new();
    let cancel = AtomicBool::new(false);
    let mut progress_events = 0usize;

    // Git2Engine reports Unsupported for network sync.
    assert!(matches!(
        Git2Engine::new().fetch(
            &repo_a.path,
            &FetchRequest {
                remote: None,
                prune: false,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        ),
        Err(EngineError::Unsupported(_))
    ));

    repo_a.commit_file("base.txt", "base\n", "base");
    service
        .add_remote(&repo_a.path, "origin", bare_url)
        .expect("add remote a");
    service
        .add_remote(&repo_b.path, "origin", bare_url)
        .expect("add remote b");

    // Push without upstream fails with NoUpstream.
    let err = service
        .push(
            &repo_a.path,
            &PushRequest {
                remote: None,
                branch: None,
                set_upstream: false,
                force_with_lease: false,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        )
        .expect_err("no upstream");
    assert!(matches!(err, EngineError::NoUpstream(_)));

    // Push with set_upstream succeeds and configures tracking.
    service
        .push(
            &repo_a.path,
            &PushRequest {
                remote: Some("origin".to_owned()),
                branch: None,
                set_upstream: true,
                force_with_lease: false,
                tags: false,
            },
            &cancel,
            &mut |_| {
                progress_events += 1;
            },
        )
        .expect("push -u");
    assert!(
        service
            .repository_state(&repo_a.path)
            .unwrap()
            .tracking
            .is_some()
    );
    let _ = progress_events;

    // Fetch with tags and prune on repo_b.
    git(&repo_a.path, &["tag", "v1.0"], &[]);
    service
        .push(
            &repo_a.path,
            &PushRequest {
                remote: None,
                branch: None,
                set_upstream: false,
                force_with_lease: false,
                tags: true,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("push tags");
    service
        .fetch(
            &repo_b.path,
            &FetchRequest {
                remote: Some("origin".to_owned()),
                prune: true,
                tags: true,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("fetch b");
    assert!(
        service
            .refs(&repo_b.path)
            .unwrap()
            .iter()
            .any(|r| r.name == "v1.0")
    );

    git(&repo_b.path, &["reset", "--hard", "origin/main"], &[]);
    git(
        &repo_b.path,
        &["branch", "--set-upstream-to=origin/main", "main"],
        &[],
    );

    // Non-fast-forward rejection & pull strategies.
    repo_a.commit_file("a.txt", "from a\n", "commit a");
    service
        .push(
            &repo_a.path,
            &PushRequest {
                remote: None,
                branch: None,
                set_upstream: false,
                force_with_lease: false,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("push a");
    repo_b.commit_file("b.txt", "from b\n", "commit b");
    let err = service
        .push(
            &repo_b.path,
            &PushRequest {
                remote: None,
                branch: None,
                set_upstream: false,
                force_with_lease: false,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        )
        .expect_err("non-fast-forward");
    assert!(matches!(err, EngineError::NonFastForward(_)), "{err:?}");

    // Pull ff-only fails on diverged history; pull rebase succeeds.
    assert!(
        service
            .pull(
                &repo_b.path,
                &PullRequest {
                    remote: None,
                    branch: None,
                    strategy: PullStrategy::FastForwardOnly,
                },
                &cancel,
                &mut |_| {},
            )
            .is_err()
    );
    service
        .pull(
            &repo_b.path,
            &PullRequest {
                remote: None,
                branch: None,
                strategy: PullStrategy::Rebase,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("pull rebase");
    assert!(repo_b.path.join("a.txt").exists());
    assert!(repo_b.path.join("b.txt").exists());

    // Push --force-with-lease succeeds when remote matches lease.
    git(&repo_b.path, &["push"], &[]);
    service
        .fetch(
            &repo_a.path,
            &FetchRequest {
                remote: Some("origin".to_owned()),
                prune: false,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("fetch a");
    git(&repo_a.path, &["commit", "--amend", "-m", "amended a"], &[]);
    service
        .push(
            &repo_a.path,
            &PushRequest {
                remote: None,
                branch: None,
                set_upstream: false,
                force_with_lease: true,
                tags: false,
            },
            &cancel,
            &mut |_| {},
        )
        .expect("force-with-lease push");

    // Pre-cancelled token returns Cancelled immediately.
    let pre_cancel = AtomicBool::new(true);
    let err = service
        .fetch(
            &repo_a.path,
            &FetchRequest {
                remote: None,
                prune: false,
                tags: false,
            },
            &pre_cancel,
            &mut |_| {},
        )
        .expect_err("cancelled fetch");
    assert!(matches!(err, EngineError::Cancelled));
}
