//! M1 contract tests for repository state, refs, status, log and commit diff.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rametto_core::{
    ChangeKind, DiffLimits, DiffSide, EngineError, Git2Engine, GitCliEngine, GitEngine,
    RepositoryOperation, RepositoryService, RepositoryState, StatusReport,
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

    fn empty_dir() -> Self {
        let dir = tempfile::tempdir().expect("create temp dir");
        let path = dir.path().to_path_buf();
        Self { _dir: dir, path }
    }

    fn commit_file_at(&self, name: &str, contents: &str, message: &str, date: &str) -> String {
        self.commit_bytes_at(name, contents.as_bytes(), message, date)
    }

    fn commit_bytes_at(&self, name: &str, contents: &[u8], message: &str, date: &str) -> String {
        let path = self.path.join(name);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::write(&path, contents).expect("write fixture file");
        git(&self.path, &["add", "--", name], &[]);
        git(
            &self.path,
            &["commit", "-m", message],
            &[("GIT_AUTHOR_DATE", date), ("GIT_COMMITTER_DATE", date)],
        );
        git(&self.path, &["rev-parse", "HEAD"], &[])
    }

    fn commit_file(&self, name: &str, contents: &str, message: &str) -> String {
        self.commit_file_at(name, contents, message, "2026-01-01T10:00:00Z")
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

fn git_allow_fail(repo: &Path, args: &[&str], envs: &[(&str, &str)]) -> std::process::Output {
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
    command.output().expect("run git")
}

fn engines() -> [Box<dyn GitEngine>; 2] {
    [Box::new(Git2Engine::new()), Box::new(GitCliEngine::new())]
}

fn assert_contract<T: PartialEq + std::fmt::Debug>(
    label: &str,
    operation: impl Fn(&dyn GitEngine) -> Result<T, EngineError>,
    expected: &T,
) {
    for engine in engines() {
        let actual = operation(engine.as_ref())
            .unwrap_or_else(|error| panic!("{label}: {} failed: {error}", engine.backend()));
        assert_eq!(&actual, expected, "{label}: backend {}", engine.backend());
    }
}

fn assert_same<T: PartialEq + std::fmt::Debug>(
    label: &str,
    operation: impl Fn(&dyn GitEngine) -> Result<T, EngineError>,
) -> T {
    let engines = engines();
    let first = operation(engines[0].as_ref())
        .unwrap_or_else(|error| panic!("{label}: git2 failed: {error}"));
    let second = operation(engines[1].as_ref())
        .unwrap_or_else(|error| panic!("{label}: gitCli failed: {error}"));
    assert_eq!(first, second, "{label}: backends diverge");
    first
}

fn expected_error(
    label: &str,
    operation: impl Fn(&dyn GitEngine) -> Result<(), EngineError>,
    matches: impl Fn(&EngineError) -> bool,
) {
    for engine in engines() {
        let error = operation(engine.as_ref())
            .expect_err(&format!("{label}: {} must fail", engine.backend()));
        assert!(
            matches(&error),
            "{label}: backend {} returned {error:?}",
            engine.backend()
        );
    }
}

#[test]
fn repository_info_rejects_non_repositories_and_bare_repositories() {
    let empty = Fixture::empty_dir();
    expected_error(
        "non repository",
        |engine| engine.repository_info(&empty.path).map(|_| ()),
        |error| matches!(error, EngineError::NotARepository),
    );

    let bare_dir = tempfile::tempdir().expect("temp dir");
    git(bare_dir.path(), &["init", "--bare", "-b", "main"], &[]);
    expected_error(
        "bare repository",
        |engine| engine.repository_info(bare_dir.path()).map(|_| ()),
        |error| matches!(error, EngineError::BareRepository),
    );
}

#[test]
fn repository_info_discovers_root_from_subdirectory_and_linked_worktree() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("README.md", "hello\n", "initial");
    let subdir = fixture.path.join("nested").join("dir");
    fs::create_dir_all(&subdir).expect("create subdir");
    let canonical = fs::canonicalize(&fixture.path).expect("canonical root");

    for engine in engines() {
        let info = engine
            .repository_info(&subdir)
            .unwrap_or_else(|error| panic!("{} failed: {error}", engine.backend()));
        assert_eq!(info.root, canonical);
        assert_eq!(info.name, canonical.file_name().unwrap().to_string_lossy());
        assert!(info.git_dir.is_dir());
    }

    let worktree_dir = tempfile::tempdir().expect("worktree temp dir");
    let worktree_path = worktree_dir.path().join("linked");
    git(
        &fixture.path,
        &[
            "worktree",
            "add",
            "-b",
            "linked-branch",
            worktree_path.to_str().unwrap(),
        ],
        &[],
    );
    let canonical_worktree = fs::canonicalize(&worktree_path).expect("canonical worktree");
    let expected_root = canonical_worktree.clone();
    assert_contract(
        "linked worktree info",
        |engine| engine.repository_info(&worktree_path).map(|info| info.root),
        &expected_root,
    );
    let state = assert_same("linked worktree state", |engine| {
        engine.repository_state(&worktree_path)
    });
    assert_eq!(
        state.head.target,
        rametto_core::HeadTarget::Branch {
            name: "linked-branch".to_owned()
        }
    );
}

#[test]
fn service_open_validates_paths_and_canonicalizes() {
    let fixture = Fixture::init_repo();
    fixture.commit_file("README.md", "hello\n", "initial");
    let service = RepositoryService::new();
    let canonical = fs::canonicalize(&fixture.path).expect("canonical");
    let opened = service
        .open_repository(&fixture.path)
        .expect("open repository");
    assert_eq!(opened.root, canonical);
    assert_eq!(
        opened.name,
        canonical.file_name().unwrap().to_string_lossy()
    );

    let missing = fixture.path.join("does-not-exist");
    let error = service
        .open_repository(&missing)
        .expect_err("missing path must fail");
    assert!(matches!(error, EngineError::InvalidPath(_)));

    let file = fixture.path.join("README.md");
    let error = service
        .open_repository(&file)
        .expect_err("file path must fail");
    assert!(matches!(error, EngineError::InvalidPath(_)));
}

#[test]
fn repository_state_reports_unborn_branch_detached_and_operations() {
    let fixture = Fixture::init_repo();
    let expected_unborn = RepositoryState {
        head: rametto_core::HeadInfo {
            oid: None,
            target: rametto_core::HeadTarget::Branch {
                name: "main".to_owned(),
            },
        },
        operation: None,
        tracking: None,
    };
    assert_contract(
        "unborn state",
        |engine| engine.repository_state(&fixture.path),
        &expected_unborn,
    );

    let oid = fixture.commit_file("a.txt", "base\n", "base");
    let expected_branch = RepositoryState {
        head: rametto_core::HeadInfo {
            oid: Some(oid.clone()),
            target: rametto_core::HeadTarget::Branch {
                name: "main".to_owned(),
            },
        },
        operation: None,
        tracking: None,
    };
    assert_contract(
        "branch state",
        |engine| engine.repository_state(&fixture.path),
        &expected_branch,
    );

    git(&fixture.path, &["checkout", "--detach", "HEAD"], &[]);
    let expected_detached = RepositoryState {
        head: rametto_core::HeadInfo {
            oid: Some(oid),
            target: rametto_core::HeadTarget::Detached,
        },
        operation: None,
        tracking: None,
    };
    assert_contract(
        "detached state",
        |engine| engine.repository_state(&fixture.path),
        &expected_detached,
    );
}

fn conflict_fixture() -> Fixture {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("a.txt", "base\n", "base", "2026-01-01T10:00:00Z");
    git(&fixture.path, &["switch", "-c", "other"], &[]);
    fixture.commit_file_at("a.txt", "other\n", "other", "2026-01-02T10:00:00Z");
    git(&fixture.path, &["switch", "main"], &[]);
    fixture.commit_file_at("a.txt", "main\n", "main", "2026-01-03T10:00:00Z");
    fixture
}

#[test]
fn repository_state_detects_in_progress_operations() {
    let merge = conflict_fixture();
    let output = git_allow_fail(&merge.path, &["merge", "other"], &[]);
    assert!(!output.status.success());
    let state = assert_same("merge state", |engine| engine.repository_state(&merge.path));
    assert_eq!(state.operation, Some(RepositoryOperation::Merge));

    let rebase = conflict_fixture();
    let output = git_allow_fail(&rebase.path, &["rebase", "other"], &[]);
    assert!(!output.status.success());
    let state = assert_same("rebase state", |engine| {
        engine.repository_state(&rebase.path)
    });
    assert_eq!(state.operation, Some(RepositoryOperation::Rebase));

    let cherry = Fixture::init_repo();
    cherry.commit_file_at("a.txt", "base\n", "base", "2026-01-01T10:00:00Z");
    git(&cherry.path, &["switch", "-c", "other"], &[]);
    let other_oid = cherry.commit_file_at("a.txt", "other\n", "other", "2026-01-02T10:00:00Z");
    git(&cherry.path, &["switch", "main"], &[]);
    cherry.commit_file_at("a.txt", "main\n", "main", "2026-01-03T10:00:00Z");
    let output = git_allow_fail(&cherry.path, &["cherry-pick", &other_oid], &[]);
    assert!(!output.status.success());
    let state = assert_same("cherry-pick state", |engine| {
        engine.repository_state(&cherry.path)
    });
    assert_eq!(state.operation, Some(RepositoryOperation::CherryPick));

    let bisect = Fixture::init_repo();
    bisect.commit_file_at("a.txt", "one\n", "one", "2026-01-01T10:00:00Z");
    bisect.commit_file_at("a.txt", "two\n", "two", "2026-01-02T10:00:00Z");
    git(&bisect.path, &["bisect", "start", "HEAD", "HEAD~1"], &[]);
    let state = assert_same("bisect state", |engine| {
        engine.repository_state(&bisect.path)
    });
    assert_eq!(state.operation, Some(RepositoryOperation::Bisect));

    let revert = Fixture::init_repo();
    revert.commit_file_at("a.txt", "one\n", "one", "2026-01-01T10:00:00Z");
    let second = revert.commit_file_at("a.txt", "two\n", "two", "2026-01-02T10:00:00Z");
    revert.commit_file_at("a.txt", "three\n", "three", "2026-01-03T10:00:00Z");
    let output = git_allow_fail(&revert.path, &["revert", &second], &[]);
    assert!(!output.status.success());
    let state = assert_same("revert state", |engine| {
        engine.repository_state(&revert.path)
    });
    assert_eq!(state.operation, Some(RepositoryOperation::Revert));
}

#[test]
fn refs_lists_sorted_branches_remote_branches_and_tags() {
    let fixture = Fixture::init_repo();
    let first = fixture.commit_file_at("a.txt", "one\n", "one", "2026-01-01T10:00:00Z");
    let head = fixture.commit_file_at("a.txt", "two\n", "two", "2026-01-02T10:00:00Z");
    git(&fixture.path, &["branch", "feature/x", &first], &[]);
    git(&fixture.path, &["tag", "light", &first], &[]);
    git(
        &fixture.path,
        &["tag", "-a", "annotated", "-m", "annotated tag", &first],
        &[],
    );
    git(
        &fixture.path,
        &["update-ref", "refs/remotes/origin/main", &head],
        &[],
    );

    let refs = assert_same("refs", |engine| engine.refs(&fixture.path));
    let names: Vec<(&str, &str)> = refs
        .iter()
        .map(|entry| (entry.kind.as_str(), entry.name.as_str()))
        .collect();
    assert_eq!(
        names,
        vec![
            ("localBranch", "feature/x"),
            ("localBranch", "main"),
            ("remoteBranch", "origin/main"),
            ("tag", "annotated"),
            ("tag", "light"),
        ]
    );
    let head_ref = refs.iter().find(|entry| entry.name == "main").unwrap();
    assert!(head_ref.is_head);
    assert_eq!(head_ref.commit_oid.as_deref(), Some(head.as_str()));
    let annotated = refs.iter().find(|entry| entry.name == "annotated").unwrap();
    assert_eq!(annotated.commit_oid.as_deref(), Some(first.as_str()));
    assert_ne!(annotated.target_oid.as_deref(), Some(first.as_str()));
}

#[test]
fn status_reports_staged_unstaged_untracked_renamed_deleted_and_conflicted() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("keep.txt", "keep\n", "base", "2026-01-01T10:00:00Z");
    fixture.commit_file_at(
        "rename.txt",
        "rename me\n",
        "rename",
        "2026-01-01T10:00:01Z",
    );
    fixture.commit_file_at(
        "delete.txt",
        "delete me\n",
        "delete",
        "2026-01-01T10:00:02Z",
    );
    fixture.commit_file_at("both.txt", "both\n", "both", "2026-01-01T10:00:03Z");

    git(&fixture.path, &["mv", "rename.txt", "renamed.txt"], &[]);
    git(&fixture.path, &["rm", "-q", "delete.txt"], &[]);
    fs::write(fixture.path.join("both.txt"), "both staged\n").expect("write");
    git(&fixture.path, &["add", "both.txt"], &[]);
    fs::write(fixture.path.join("both.txt"), "both unstaged\n").expect("write");
    fs::write(fixture.path.join("untracked.txt"), "untracked\n").expect("write");
    fs::write(fixture.path.join(".gitignore"), "ignored.txt\n").expect("write");
    fs::write(fixture.path.join("ignored.txt"), "ignored\n").expect("write");

    let report = assert_same("status", |engine| engine.status(&fixture.path));
    assert_eq!(report.summary.staged, 3);
    assert_eq!(report.summary.unstaged, 1);
    assert_eq!(report.summary.untracked, 2);
    assert_eq!(report.summary.conflicted, 0);
    assert!(
        !report
            .entries
            .iter()
            .any(|entry| entry.path.display_lossy() == "ignored.txt")
    );

    let renamed = report
        .entries
        .iter()
        .find(|entry| entry.path.display_lossy() == "renamed.txt")
        .unwrap();
    assert_eq!(renamed.staged, Some(ChangeKind::Renamed));
    assert_eq!(
        renamed
            .original_path
            .as_ref()
            .map(|path| path.display_lossy()),
        Some("rename.txt".to_owned())
    );
    let both = report
        .entries
        .iter()
        .find(|entry| entry.path.display_lossy() == "both.txt")
        .unwrap();
    assert_eq!(both.staged, Some(ChangeKind::Modified));
    assert_eq!(both.unstaged, Some(ChangeKind::Modified));
    let untracked = report
        .entries
        .iter()
        .find(|entry| entry.path.display_lossy() == "untracked.txt")
        .unwrap();
    assert!(untracked.untracked);
    assert_eq!(untracked.unstaged, None);

    let conflict = conflict_fixture();
    let output = git_allow_fail(&conflict.path, &["merge", "other"], &[]);
    assert!(!output.status.success());
    let report: StatusReport =
        assert_same("conflict status", |engine| engine.status(&conflict.path));
    assert_eq!(report.summary.conflicted, 1);
    let entry = report
        .entries
        .iter()
        .find(|entry| entry.conflicted)
        .unwrap();
    assert_eq!(entry.path.display_lossy(), "a.txt");
    assert_eq!(entry.staged, None);
    assert_eq!(entry.unstaged, None);
}

#[cfg(unix)]
#[test]
fn status_preserves_non_utf8_paths_losslessly() {
    use std::os::unix::ffi::OsStringExt;

    let fixture = Fixture::init_repo();
    fixture.commit_file_at("base.txt", "base\n", "base", "2026-01-01T10:00:00Z");
    let non_utf8 = OsString::from_vec(b"caf\xe9.txt".to_vec());
    fs::write(fixture.path.join(&non_utf8), "latin1 name\n").expect("write");
    git(&fixture.path, &["add", "-A"], &[]);
    git(
        &fixture.path,
        &["commit", "-m", "non utf8 path"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    fs::write(fixture.path.join(&non_utf8), "changed\n").expect("write");
    let report = assert_same("non utf8 status", |engine| engine.status(&fixture.path));
    let entry = report
        .entries
        .iter()
        .find(|entry| entry.path.as_bytes() == b"caf\xe9.txt")
        .expect("raw path entry");
    assert_eq!(entry.unstaged, Some(ChangeKind::Modified));
}

#[test]
fn status_handles_symlinks_and_gitlinks() {
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::init_repo();
        fixture.commit_file_at("target.txt", "one\n", "base", "2026-01-01T10:00:00Z");
        symlink("target.txt", fixture.path.join("link")).expect("symlink");
        git(&fixture.path, &["add", "link"], &[]);
        git(
            &fixture.path,
            &["commit", "-m", "symlink"],
            &[
                ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
                ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
            ],
        );
        let report = assert_same("symlink clean status", |engine| {
            engine.status(&fixture.path)
        });
        assert!(report.entries.is_empty());
        fs::remove_file(fixture.path.join("link")).expect("remove");
        symlink("changed.txt", fixture.path.join("link")).expect("symlink");
        let report = assert_same("symlink changed status", |engine| {
            engine.status(&fixture.path)
        });
        assert_eq!(report.summary.unstaged, 1);
    }

    let fixture = Fixture::init_repo();
    fixture.commit_file_at("base.txt", "base\n", "base", "2026-01-01T10:00:00Z");
    let sub_oid = fixture.commit_file_at("sub.txt", "sub\n", "sub", "2026-01-01T10:00:01Z");
    let gitlink = format!("160000,{sub_oid},submodule");
    git(
        &fixture.path,
        &["update-index", "--add", "--cacheinfo", &gitlink],
        &[],
    );
    git(
        &fixture.path,
        &["commit", "-m", "gitlink"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    let report = assert_same("uninitialized gitlink status", |engine| {
        engine.status(&fixture.path)
    });
    assert_eq!(report.summary.unstaged, 1);
    let entry = report
        .entries
        .iter()
        .find(|entry| entry.path.display_lossy() == "submodule")
        .expect("gitlink entry");
    assert_eq!(entry.unstaged, Some(ChangeKind::Deleted));
}

#[test]
fn log_paginates_with_stable_cursor_and_lanes() {
    let fixture = Fixture::init_repo();
    let empty = assert_same("unborn log", |engine| {
        engine.log(&fixture.path, &rametto_core::LogQuery::first())
    });
    assert!(empty.commits.is_empty());
    assert!(empty.next_cursor.is_none());

    let first = fixture.commit_file_at("a.txt", "one\n", "one", "2026-01-01T10:00:00Z");
    git(&fixture.path, &["switch", "-c", "feature"], &[]);
    let feature = fixture.commit_file_at("f.txt", "feature\n", "feature", "2026-01-02T10:00:00Z");
    git(&fixture.path, &["switch", "main"], &[]);
    let main = fixture.commit_file_at("m.txt", "main\n", "main", "2026-01-03T10:00:00Z");
    git(
        &fixture.path,
        &["merge", "--no-ff", "feature", "-m", "merge feature"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-04T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-04T10:00:00Z"),
        ],
    );
    let merge = git(&fixture.path, &["rev-parse", "HEAD"], &[]);

    let query = rametto_core::LogQuery {
        cursor: rametto_core::LogCursor::start(),
        limit: 2,
        scope: rametto_core::LogScope::All,
    };
    let page1 = assert_same("log page 1", |engine| engine.log(&fixture.path, &query));
    assert_eq!(page1.commits.len(), 2);
    let cursor = page1.next_cursor.expect("next cursor");
    let query2 = rametto_core::LogQuery {
        cursor: cursor.clone(),
        limit: 2,
        scope: rametto_core::LogScope::All,
    };
    let page2 = assert_same("log page 2", |engine| engine.log(&fixture.path, &query2));
    assert_eq!(page2.commits.len(), 2);
    assert!(page2.next_cursor.is_none());

    let all_oids: Vec<String> = page1
        .commits
        .iter()
        .chain(page2.commits.iter())
        .map(|row| row.commit.oid.clone())
        .collect();
    assert_eq!(all_oids.len(), 4);
    assert_eq!(all_oids[0], merge);
    assert!(all_oids.contains(&first));
    assert!(all_oids.contains(&feature));
    assert!(all_oids.contains(&main));
    assert_eq!(page1.commits[0].lane, 0);
    assert!(page1.commits.iter().any(|row| row.commit.oid == merge));
    assert!(page1.commits[0].commit.parent_oids.len() == 2);

    let service = RepositoryService::new();
    let service_page = service
        .log(
            &fixture.path,
            Some(&cursor.encode()),
            Some(2),
            rametto_core::LogScope::All,
        )
        .expect("service log");
    assert_eq!(service_page.commits, page2.commits);
    let invalid = service
        .log(
            &fixture.path,
            Some("not-a-cursor"),
            Some(2),
            rametto_core::LogScope::All,
        )
        .expect_err("invalid cursor");
    assert!(matches!(invalid, EngineError::InvalidCursor(_)));
}

fn assert_diff_contract(
    label: &str,
    fixture: &Fixture,
    oid: &str,
    limits: &DiffLimits,
) -> rametto_core::CommitDiff {
    assert_same(label, |engine| {
        engine.commit_diff(&fixture.path, oid, limits)
    })
}

#[test]
fn commit_diff_reports_root_and_modified_files() {
    let fixture = Fixture::init_repo();
    let root = fixture.commit_file_at(
        "dir/a.txt",
        "one\ntwo\n",
        "root commit",
        "2026-01-01T10:00:00Z",
    );
    let root_diff = assert_diff_contract("root diff", &fixture, &root, &DiffLimits::default());
    assert!(root_diff.base_oid.is_none());
    assert_eq!(root_diff.files.len(), 1);
    let file = &root_diff.files[0];
    assert_eq!(file.path.display_lossy(), "dir/a.txt");
    assert_eq!(file.status.as_str(), "added");
    assert_eq!(file.side, DiffSide::Commit);
    assert_eq!(file.state_token, root);
    assert!(!file.is_binary);
    assert!(!file.truncated);
    assert_eq!(file.total_lines, Some(2));
    assert_eq!(file.hunks.len(), 1);
    assert_eq!(file.hunks[0].old_start, 0);
    assert_eq!(file.hunks[0].new_start, 1);
    assert_eq!(file.hunks[0].lines.len(), 2);
    assert_eq!(file.hunks[0].lines[0].kind.as_str(), "addition");
    assert_eq!(file.hunks[0].lines[0].content, "one");
    assert_eq!(file.hunks[0].lines[0].new_line, Some(1));
    assert_eq!(file.hunks[0].lines[0].old_line, None);

    fs::write(fixture.path.join("dir/a.txt"), "one\nchanged\nthree\n").expect("write");
    fs::write(fixture.path.join("new.txt"), "new\n").expect("write");
    fs::remove_file(fixture.path.join("dir/a.txt")).ok();
    fs::write(fixture.path.join("dir/a.txt"), "one\nchanged\nthree\n").expect("write");
    git(&fixture.path, &["add", "-A"], &[]);
    git(
        &fixture.path,
        &["commit", "-m", "modify"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    let second = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let modified = assert_diff_contract("modified diff", &fixture, &second, &DiffLimits::default());
    assert_eq!(modified.base_oid.as_deref(), Some(root.as_str()));
    assert_eq!(modified.files.len(), 2);
    let changed = modified
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "dir/a.txt")
        .unwrap();
    assert_eq!(changed.status.as_str(), "modified");
    assert!(
        changed
            .hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .any(|line| { line.kind.as_str() == "addition" && line.content == "changed" })
    );
    let added = modified
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "new.txt")
        .unwrap();
    assert_eq!(added.status.as_str(), "added");
}

#[test]
fn commit_diff_handles_renames_binary_crlf_and_missing_newline() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at(
        "rename-me.txt",
        "alpha\nbeta\ngamma\n",
        "base",
        "2026-01-01T10:00:00Z",
    );
    fixture.commit_bytes_at("bin.dat", &[0, 1, 2, 3], "binary", "2026-01-01T10:00:01Z");
    fixture.commit_bytes_at(
        "crlf.txt",
        b"one\r\ntwo\r\n",
        "crlf",
        "2026-01-01T10:00:02Z",
    );
    fixture.commit_file_at("eof.txt", "line", "eof", "2026-01-01T10:00:03Z");

    git(&fixture.path, &["mv", "rename-me.txt", "renamed.txt"], &[]);
    fs::write(fixture.path.join("bin.dat"), [0, 1, 9, 9]).expect("write");
    fs::write(fixture.path.join("crlf.txt"), b"one\r\nthree\r\n").expect("write");
    fs::write(fixture.path.join("eof.txt"), "line\n").expect("write");
    git(&fixture.path, &["add", "-A"], &[]);
    git(
        &fixture.path,
        &["commit", "-m", "changes"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    let oid = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let diff = assert_diff_contract("mixed diff", &fixture, &oid, &DiffLimits::default());
    assert_eq!(diff.files.len(), 4);

    let renamed = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "renamed.txt")
        .unwrap();
    assert_eq!(renamed.status.as_str(), "renamed");
    assert_eq!(
        renamed.old_path.as_ref().map(|path| path.display_lossy()),
        Some("rename-me.txt".to_owned())
    );

    let binary = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "bin.dat")
        .unwrap();
    assert!(binary.is_binary);
    assert!(binary.hunks.is_empty());
    assert_eq!(binary.total_lines, None);

    let crlf = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "crlf.txt")
        .unwrap();
    let lines: Vec<&str> = crlf
        .hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .map(|line| line.content.as_str())
        .collect();
    assert!(lines.contains(&"one\r"));
    assert!(lines.contains(&"three\r"));

    let eof = diff
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "eof.txt")
        .unwrap();
    let deleted = eof
        .hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .find(|line| line.kind.as_str() == "deletion")
        .unwrap();
    assert!(deleted.no_newline_at_eof);
    assert_eq!(deleted.content, "line");
}

#[test]
fn commit_diff_enforces_core_limits_and_preserves_total_lines() {
    let fixture = Fixture::init_repo();
    let lines: String = (1..=20).map(|index| format!("line {index}\n")).collect();
    fixture.commit_file_at("large.txt", "seed\n", "base", "2026-01-01T10:00:00Z");
    fs::write(fixture.path.join("large.txt"), &lines).expect("write");
    git(&fixture.path, &["add", "large.txt"], &[]);
    git(
        &fixture.path,
        &["commit", "-m", "large"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    let oid = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let limits = DiffLimits {
        max_lines: 5,
        max_bytes: 1024 * 1024,
    };
    let diff = assert_diff_contract("limited diff", &fixture, &oid, &limits);
    let file = &diff.files[0];
    assert!(file.truncated);
    assert!(file.total_lines.unwrap() > 5);
    let stored: usize = file.hunks.iter().map(|hunk| hunk.lines.len()).sum();
    assert_eq!(stored, 5);

    let byte_limits = DiffLimits {
        max_lines: 1000,
        max_bytes: 8,
    };
    let byte_diff = assert_diff_contract("byte limited diff", &fixture, &oid, &byte_limits);
    let byte_file = &byte_diff.files[0];
    assert!(byte_file.truncated);
    let bytes: usize = byte_file
        .hunks
        .iter()
        .flat_map(|hunk| &hunk.lines)
        .map(|line| line.content.len())
        .sum();
    assert!(bytes <= 8);
}

#[test]
fn commit_diff_handles_non_utf8_paths_and_lossy_content() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("base.txt", "base\n", "base", "2026-01-01T10:00:00Z");
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        let name = OsString::from_vec(b"caf\xe9.txt".to_vec());
        fs::write(fixture.path.join(&name), [0x66, 0xff, b'\n']).expect("write");
    }
    #[cfg(not(unix))]
    {
        fs::write(fixture.path.join("cafe.txt"), [0x66, 0xff, b'\n']).expect("write");
    }
    git(&fixture.path, &["add", "-A"], &[]);
    git(
        &fixture.path,
        &["commit", "-m", "non utf8"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-02T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-02T10:00:00Z"),
        ],
    );
    let oid = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    let diff = assert_diff_contract("lossy diff", &fixture, &oid, &DiffLimits::default());
    let file = &diff.files[0];
    #[cfg(unix)]
    assert_eq!(file.path.as_bytes(), b"caf\xe9.txt");
    assert!(file.encoding_lossy);
    assert!(
        file.hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .any(|line| line.encoding_lossy)
    );
}

#[test]
fn commit_diff_rejects_invalid_and_missing_commits() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("a.txt", "a\n", "a", "2026-01-01T10:00:00Z");
    expected_error(
        "invalid oid",
        |engine| {
            engine
                .commit_diff(&fixture.path, "not-an-oid", &DiffLimits::default())
                .map(|_| ())
        },
        |error| matches!(error, EngineError::InvalidObjectId(_)),
    );
    let missing = "0".repeat(40);
    expected_error(
        "missing oid",
        |engine| {
            engine
                .commit_diff(&fixture.path, &missing, &DiffLimits::default())
                .map(|_| ())
        },
        |error| matches!(error, EngineError::ObjectNotFound(_)),
    );
}

#[test]
fn shallow_clone_log_and_status_work_on_both_engines() {
    let origin = Fixture::init_repo();
    origin.commit_file_at("a.txt", "one\n", "one", "2026-01-01T10:00:00Z");
    origin.commit_file_at("a.txt", "two\n", "two", "2026-01-02T10:00:00Z");
    origin.commit_file_at("a.txt", "three\n", "three", "2026-01-03T10:00:00Z");

    let clone_dir = tempfile::tempdir().expect("temp dir");
    let clone_path = clone_dir.path().join("shallow");
    git(
        clone_dir.path(),
        &[
            "clone",
            "--quiet",
            "--depth",
            "1",
            &format!("file://{}", origin.path.display()),
            clone_path.to_str().unwrap(),
        ],
        &[],
    );

    let page = assert_same("shallow log", |engine| {
        engine.log(&clone_path, &rametto_core::LogQuery::first())
    });
    assert_eq!(page.commits.len(), 1);
    let report = assert_same("shallow status", |engine| engine.status(&clone_path));
    assert!(report.entries.is_empty());
    let diff = assert_diff_contract(
        "shallow diff",
        &Fixture {
            _dir: tempfile::tempdir().unwrap(),
            path: clone_path,
        },
        &page.commits[0].commit.oid,
        &DiffLimits::default(),
    );
    assert_eq!(diff.files.len(), 1);
}
