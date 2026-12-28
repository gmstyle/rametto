//! Contract tests for the Git engines against real temporary repositories.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rametto_core::{
    BackendKind, EngineError, Git2Engine, GitCliEngine, GitEngine, HeadInfo, HeadTarget,
    engine_availability,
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

    fn empty_dir() -> Self {
        let dir = tempfile::tempdir().expect("create temp dir");
        let path = dir.path().to_path_buf();
        Self { _dir: dir, path }
    }

    fn commit_file(&self, name: &str, contents: &str, message: &str) -> String {
        fs::write(self.path.join(name), contents).expect("write fixture file");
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

fn assert_head_contract(repository: &Path, expected: &HeadInfo) {
    for engine in engines() {
        let actual = engine
            .head_info(repository)
            .unwrap_or_else(|error| panic!("{} failed: {error}", engine.backend()));
        assert_eq!(&actual, expected, "backend {}", engine.backend());
    }
}

#[test]
fn unborn_repository_reports_symbolic_branch_without_commit() {
    let fixture = Fixture::init_repo();
    let expected = HeadInfo {
        oid: None,
        target: HeadTarget::Branch {
            name: "main".to_owned(),
        },
    };
    assert!(expected.is_unborn());
    assert_head_contract(&fixture.path, &expected);
}

#[test]
fn initial_commit_reports_branch_and_commit_id() {
    let fixture = Fixture::init_repo();
    let oid = fixture.commit_file("README.md", "hello\n", "initial commit");
    let expected = HeadInfo {
        oid: Some(oid),
        target: HeadTarget::Branch {
            name: "main".to_owned(),
        },
    };
    assert_head_contract(&fixture.path, &expected);
}

#[test]
fn switched_branch_is_reported_with_the_same_commit() {
    let fixture = Fixture::init_repo();
    let oid = fixture.commit_file("README.md", "hello\n", "initial commit");
    run_git(&fixture.path, &["switch", "-c", "feature/contract"]);
    let expected = HeadInfo {
        oid: Some(oid),
        target: HeadTarget::Branch {
            name: "feature/contract".to_owned(),
        },
    };
    assert_head_contract(&fixture.path, &expected);
}

#[test]
fn detached_head_is_reported_as_detached() {
    let fixture = Fixture::init_repo();
    let oid = fixture.commit_file("README.md", "hello\n", "initial commit");
    run_git(&fixture.path, &["checkout", "--detach", "HEAD"]);
    let expected = HeadInfo {
        oid: Some(oid),
        target: HeadTarget::Detached,
    };
    assert_head_contract(&fixture.path, &expected);
}

#[test]
fn non_repository_path_returns_not_a_repository_from_both_engines() {
    let fixture = Fixture::empty_dir();
    for engine in engines() {
        let error = engine
            .head_info(&fixture.path)
            .expect_err("non-repository path must fail");
        assert!(
            matches!(error, EngineError::NotARepository),
            "backend {} returned {error:?}",
            engine.backend()
        );
    }
}

#[test]
fn missing_git_executable_is_reported_as_cli_unavailable() {
    let fixture = Fixture::init_repo();
    let engine = GitCliEngine::with_program("rametto-definitely-missing-git");
    let error = engine
        .head_info(&fixture.path)
        .expect_err("missing executable must fail");
    assert!(matches!(error, EngineError::CliUnavailable(_)));
}

#[test]
fn engine_availability_reports_libgit2_and_cli_versions() {
    let availability = engine_availability();
    let git2 = availability
        .iter()
        .find(|entry| entry.backend == BackendKind::Git2)
        .expect("git2 availability");
    assert!(git2.available);
    assert!(git2.version.as_deref().is_some_and(|v| !v.is_empty()));

    let cli = availability
        .iter()
        .find(|entry| entry.backend == BackendKind::GitCli)
        .expect("cli availability");
    assert!(cli.available, "Git CLI is required for core contract tests");
    assert!(cli.version.as_deref().is_some_and(|v| !v.is_empty()));
}

#[test]
fn engines_declare_head_info_capability() {
    for engine in engines() {
        let capabilities = engine.capabilities();
        assert!(capabilities.supports_head_info);
        match engine.backend() {
            BackendKind::Git2 => {
                assert!(!capabilities.supports_network);
                assert!(!capabilities.supports_history_writes);
            }
            BackendKind::GitCli => {
                assert!(capabilities.supports_network);
                assert!(capabilities.supports_history_writes);
            }
        }
    }
}
