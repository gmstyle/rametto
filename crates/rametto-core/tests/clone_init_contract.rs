//! Contract tests for repository initialization and cloning.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::io::Read as _;
use std::net::TcpListener;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use rametto_core::{CloneRequest, EngineError, HeadTarget, RepositoryService, SyncPhase};
use tempfile::TempDir;

fn make_source_repo() -> TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    let run = |args: &[&str]| {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir.path())
            .env("GIT_AUTHOR_NAME", "Rametto Test")
            .env("GIT_AUTHOR_EMAIL", "test@rametto.invalid")
            .env("GIT_COMMITTER_NAME", "Rametto Test")
            .env("GIT_COMMITTER_EMAIL", "test@rametto.invalid")
            .status()
            .expect("spawn git");
        assert!(status.success(), "git {args:?} failed");
    };
    run(&["init", "--initial-branch", "main"]);
    fs::write(dir.path().join("README.md"), "hello\n").expect("write readme");
    run(&["add", "README.md"]);
    run(&["commit", "-m", "Initial commit"]);
    run(&["checkout", "-b", "feature"]);
    fs::write(dir.path().join("feature.txt"), "feat\n").expect("write feature");
    run(&["add", "feature.txt"]);
    run(&["commit", "-m", "Feature commit"]);
    run(&["checkout", "main"]);
    dir
}

#[test]
fn init_repository_creates_unborn_repo_with_initial_branch() {
    let temp = tempfile::tempdir().expect("tempdir");
    let target = temp.path().join("new-repo");
    let service = RepositoryService::new();

    let info = service
        .init_repository(&target, Some("trunk"))
        .expect("init repository");
    assert_eq!(info.root, fs::canonicalize(&target).expect("canonical"));

    let state = service
        .repository_state(&info.root)
        .expect("repository state");
    assert!(state.head.is_unborn());
    assert_eq!(
        state.head.target,
        HeadTarget::Branch {
            name: "trunk".to_owned(),
        }
    );

    let err = service
        .init_repository(&target, Some("main"))
        .expect_err("re-init must fail");
    assert!(matches!(err, EngineError::InvalidOperation(_)));
}

#[test]
fn clone_repository_clones_with_progress_branch_and_depth() {
    let source = make_source_repo();
    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("cloned");
    let service = RepositoryService::new();
    let cancel = AtomicBool::new(false);
    let mut phases = Vec::new();

    let info = service
        .clone_repository(
            &CloneRequest {
                url: format!("file://{}", source.path().display()),
                destination: dest.clone(),
                branch: Some("feature".to_owned()),
                depth: Some(1),
            },
            &cancel,
            &mut |progress| phases.push(progress.phase),
        )
        .expect("clone repository");

    assert_eq!(info.root, fs::canonicalize(&dest).expect("canonical"));
    assert!(dest.join("feature.txt").exists());
    assert_eq!(phases.first().copied(), Some(SyncPhase::Starting));
    assert_eq!(phases.last().copied(), Some(SyncPhase::Done));

    let state = service
        .repository_state(&info.root)
        .expect("repository state");
    assert!(!state.head.is_unborn());
    assert_eq!(
        state.head.target,
        HeadTarget::Branch {
            name: "feature".to_owned(),
        }
    );
}

#[test]
fn clone_repository_validates_inputs_and_cancellation() {
    let source = make_source_repo();
    let temp = tempfile::tempdir().expect("tempdir");
    let service = RepositoryService::new();

    let err = service
        .clone_repository(
            &CloneRequest {
                url: "--upload-pack=evil".to_owned(),
                destination: temp.path().join("bad-url"),
                branch: None,
                depth: None,
            },
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .expect_err("flag-like URL must fail");
    assert!(matches!(err, EngineError::InvalidRemoteUrl(_)));

    let non_empty = temp.path().join("non-empty");
    fs::create_dir_all(&non_empty).expect("mkdir");
    fs::write(non_empty.join("file.txt"), "data").expect("write");
    let err = service
        .clone_repository(
            &CloneRequest {
                url: format!("file://{}", source.path().display()),
                destination: non_empty,
                branch: None,
                depth: None,
            },
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .expect_err("non-empty destination must fail");
    assert!(matches!(err, EngineError::InvalidPath(_)));

    let err = service
        .clone_repository(
            &CloneRequest {
                url: format!("file://{}", source.path().display()),
                destination: temp.path().join("cancelled"),
                branch: None,
                depth: None,
            },
            &AtomicBool::new(true),
            &mut |_| {},
        )
        .expect_err("pre-cancelled clone must fail");
    assert!(matches!(err, EngineError::Cancelled));
}

#[test]
fn clone_repository_cancels_http_helper_promptly_and_cleans_destination() {
    let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
        return;
    };
    let Ok(addr) = listener.local_addr() else {
        return;
    };
    let stop_server = Arc::new(AtomicBool::new(false));
    let stop_server_thread = Arc::clone(&stop_server);
    let server = thread::spawn(move || {
        let _ = listener.set_nonblocking(true);
        while !stop_server_thread.load(Ordering::Relaxed) {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 1024];
                let _ = stream.read(&mut req);
                while !stop_server_thread.load(Ordering::Relaxed) {
                    thread::sleep(Duration::from_millis(25));
                }
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    });

    let temp = tempfile::tempdir().expect("tempdir");
    let dest = temp.path().join("stalled-http-clone");
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_trigger = Arc::clone(&cancel);
    let trigger = thread::spawn(move || {
        thread::sleep(Duration::from_millis(250));
        cancel_trigger.store(true, Ordering::Relaxed);
    });

    let started = Instant::now();
    let service = RepositoryService::new();
    let result = service.clone_repository(
        &CloneRequest {
            url: format!("http://{addr}/repo.git"),
            destination: dest.clone(),
            branch: None,
            depth: None,
        },
        &cancel,
        &mut |_| {},
    );
    let elapsed = started.elapsed();

    let _ = trigger.join();
    stop_server.store(true, Ordering::Relaxed);
    let _ = server.join();

    assert!(
        matches!(result, Err(EngineError::Cancelled)),
        "expected Cancelled, got {result:?}"
    );
    assert!(
        elapsed < Duration::from_secs(5),
        "cancellation took too long: {elapsed:?}"
    );
    assert!(
        !dest.exists(),
        "partial destination directory should be removed after cancel"
    );
}
