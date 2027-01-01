//! Contract tests for advanced commit filtering and pickaxe (`-S`) support.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::path::Path;
use std::process::Command;
use std::sync::atomic::AtomicBool;

use rametto_core::{CommitFilterQuery, EngineError, GitCliEngine, LogScope};
use tempfile::TempDir;

fn run_git(repo: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("LC_ALL", "C")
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

fn commit_as(repo: &Path, name: &str, email: &str, message: &str) {
    run_git(repo, &["add", "-A"]);
    run_git(
        repo,
        &[
            "-c",
            &format!("user.name={name}"),
            "-c",
            &format!("user.email={email}"),
            "commit",
            "-m",
            message,
        ],
    );
}

fn setup_repo() -> TempDir {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    run_git(root, &["init", "-b", "main"]);

    std::fs::create_dir_all(root.join("src")).expect("mkdir src");
    std::fs::write(root.join("README.md"), "alpha intro\n").expect("write readme");
    commit_as(root, "A.B", "ab@example.com", "Initial README");

    std::fs::write(
        root.join("src/app.rs"),
        "fn main() { let flag = \"--flag-token\"; println!(\"{flag}\"); }\n",
    )
    .expect("write app.rs");
    commit_as(root, "Alice Smith", "alice@example.com", "Add flag token");

    std::fs::write(root.join("src/app.rs"), "fn main() {}\n").expect("update app.rs");
    commit_as(
        root,
        "Alice Smith",
        "alice@example.com",
        "Remove flag token",
    );

    std::fs::write(root.join("README.md"), "beta intro\n").expect("update readme");
    commit_as(root, "Bob Jones", "bob@example.com", "Update README beta");

    // Side branch commit not reachable from HEAD
    run_git(root, &["checkout", "-b", "side"]);
    std::fs::write(
        root.join("src/side.rs"),
        "const SIDE_KEY: &str = \"secret-side\";\n",
    )
    .expect("write side.rs");
    commit_as(
        root,
        "Alice Smith",
        "alice@example.com",
        "Add side branch work",
    );
    run_git(root, &["checkout", "main"]);

    dir
}

#[test]
fn filters_by_literal_author_path_and_pickaxe() {
    let dir = setup_repo();
    let engine = GitCliEngine::new();
    let cancel = AtomicBool::new(false);

    // Literal dot in author name must NOT match "Alice Smith" or "Bob Jones".
    let dot_author = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                author: Some("a.b".to_owned()),
                scope: LogScope::All,
                limit: 50,
                ..Default::default()
            },
            &cancel,
        )
        .expect("author filter");
    let dot_summaries: Vec<&str> = dot_author
        .commits
        .iter()
        .map(|c| c.summary.as_str())
        .collect();
    assert_eq!(dot_summaries, vec!["Initial README"]);

    // Pickaxe with leading dash token matches add + remove commits.
    let pickaxe = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                pickaxe: Some("--FLAG-TOKEN".to_owned()),
                scope: LogScope::Head,
                limit: 50,
                ..Default::default()
            },
            &cancel,
        )
        .expect("pickaxe filter");
    let pickaxe_summaries: Vec<&str> = pickaxe.commits.iter().map(|c| c.summary.as_str()).collect();
    assert_eq!(
        pickaxe_summaries,
        vec!["Remove flag token", "Add flag token"]
    );

    // Path filter scopes to README.md commits only.
    let by_path = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                path: Some("README.md".to_owned()),
                scope: LogScope::All,
                limit: 50,
                ..Default::default()
            },
            &cancel,
        )
        .expect("path filter");
    let path_summaries: Vec<&str> = by_path.commits.iter().map(|c| c.summary.as_str()).collect();
    assert_eq!(path_summaries, vec!["Update README beta", "Initial README"]);
}

#[test]
fn supports_combined_filters_scopes_and_pagination() {
    let dir = setup_repo();
    let engine = GitCliEngine::new();
    let cancel = AtomicBool::new(false);

    // Scope::All sees side branch commit, Scope::Head does not.
    let all_side = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                author: Some("alice".to_owned()),
                path: Some("src".to_owned()),
                pickaxe: Some("secret-side".to_owned()),
                text: Some("side branch".to_owned()),
                scope: LogScope::All,
                limit: 50,
                ..Default::default()
            },
            &cancel,
        )
        .expect("all scope combined filter");
    assert_eq!(all_side.commits.len(), 1);
    assert_eq!(all_side.commits[0].summary, "Add side branch work");

    let head_side = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                author: Some("alice".to_owned()),
                path: Some("src".to_owned()),
                pickaxe: Some("secret-side".to_owned()),
                text: Some("side branch".to_owned()),
                scope: LogScope::Head,
                limit: 50,
                ..Default::default()
            },
            &cancel,
        )
        .expect("head scope combined filter");
    assert!(head_side.commits.is_empty());

    // Pagination over Alice's commits in Scope::All (3 total).
    let page1 = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                author: Some("Alice".to_owned()),
                scope: LogScope::All,
                offset: 0,
                limit: 2,
                ..Default::default()
            },
            &cancel,
        )
        .expect("page 1");
    assert_eq!(page1.commits.len(), 2);
    assert_eq!(page1.next_offset, Some(2));

    let page2 = engine
        .filter_commits(
            dir.path(),
            &CommitFilterQuery {
                author: Some("Alice".to_owned()),
                scope: LogScope::All,
                offset: 2,
                limit: 2,
                ..Default::default()
            },
            &cancel,
        )
        .expect("page 2");
    assert_eq!(page2.commits.len(), 1);
    assert_eq!(page2.next_offset, None);
}

#[test]
fn validates_paths_control_chars_and_cancellation() {
    let dir = setup_repo();
    let engine = GitCliEngine::new();

    let cancelled = engine.filter_commits(
        dir.path(),
        &CommitFilterQuery {
            author: Some("Alice".to_owned()),
            limit: 50,
            ..Default::default()
        },
        &AtomicBool::new(true),
    );
    assert!(matches!(cancelled, Err(EngineError::Cancelled)));

    let parent_escape = engine.filter_commits(
        dir.path(),
        &CommitFilterQuery {
            path: Some("../escape.rs".to_owned()),
            limit: 50,
            ..Default::default()
        },
        &AtomicBool::new(false),
    );
    assert!(matches!(parent_escape, Err(EngineError::InvalidPath(_))));

    let abs_path = engine.filter_commits(
        dir.path(),
        &CommitFilterQuery {
            path: Some("/etc/passwd".to_owned()),
            limit: 50,
            ..Default::default()
        },
        &AtomicBool::new(false),
    );
    assert!(matches!(abs_path, Err(EngineError::InvalidPath(_))));

    let control_char = engine.filter_commits(
        dir.path(),
        &CommitFilterQuery {
            pickaxe: Some("bad\nvalue".to_owned()),
            limit: 50,
            ..Default::default()
        },
        &AtomicBool::new(false),
    );
    assert!(matches!(
        control_char,
        Err(EngineError::InvalidOperation(_))
    ));
}
