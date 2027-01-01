//! M2 contract tests for graph geometry and working-tree diffs.

#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use rametto_core::{
    DiffLimits, DiffSide, EngineError, Git2Engine, GitCliEngine, GitEngine, LogCursor, LogQuery,
    RepositoryService, WorktreeDiff,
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

    fn commit_file_at(&self, name: &str, contents: &str, message: &str, date: &str) -> String {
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

fn assert_same_worktree_diff(
    label: &str,
    fixture: &Fixture,
    side: DiffSide,
    limits: &DiffLimits,
) -> WorktreeDiff {
    let engines = engines();
    let first = engines[0]
        .worktree_diff(&fixture.path, side, limits)
        .unwrap_or_else(|error| panic!("{label}: git2 failed: {error}"));
    let second = engines[1]
        .worktree_diff(&fixture.path, side, limits)
        .unwrap_or_else(|error| panic!("{label}: gitCli failed: {error}"));
    assert_eq!(first, second, "{label}: backends diverge");
    first
}

#[test]
fn graph_geometry_is_stable_across_pages_and_merge_rows() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("a.txt", "one\n", "base", "2026-01-01T10:00:00Z");
    git(&fixture.path, &["switch", "-c", "feature"], &[]);
    fixture.commit_file_at("feature.txt", "f1\n", "feature 1", "2026-01-02T10:00:00Z");
    fixture.commit_file_at("feature.txt", "f2\n", "feature 2", "2026-01-03T10:00:00Z");
    git(&fixture.path, &["switch", "main"], &[]);
    fixture.commit_file_at("main.txt", "m1\n", "main 1", "2026-01-04T10:00:00Z");
    git(&fixture.path, &["switch", "-c", "second"], &[]);
    fixture.commit_file_at("second.txt", "s1\n", "second 1", "2026-01-05T10:00:00Z");
    git(&fixture.path, &["switch", "main"], &[]);
    git(
        &fixture.path,
        &["merge", "--no-ff", "feature", "-m", "merge feature"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-06T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-06T10:00:00Z"),
        ],
    );
    let merge_oid = git(&fixture.path, &["rev-parse", "HEAD"], &[]);
    git(
        &fixture.path,
        &["merge", "--no-ff", "second", "-m", "merge second"],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-07T10:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-07T10:00:00Z"),
        ],
    );

    let engines = engines();
    let full = engines[0]
        .log(
            &fixture.path,
            &LogQuery {
                cursor: LogCursor::start(),
                limit: 50,
                scope: rametto_core::LogScope::All,
            },
        )
        .expect("full log");
    assert_eq!(full.commits.len(), 7);
    assert!(full.commits.iter().any(|row| row.lane > 0));
    assert!(full.commits.iter().any(|row| row.graph.lane_count >= 2));

    for engine in &engines {
        let mut cursor = LogCursor::start();
        let mut paged = Vec::new();
        loop {
            let page = engine
                .log(
                    &fixture.path,
                    &LogQuery {
                        cursor: cursor.clone(),
                        limit: 2,
                        scope: rametto_core::LogScope::All,
                    },
                )
                .expect("paged log");
            paged.extend(page.commits);
            match page.next_cursor {
                Some(next) => cursor = next,
                None => break,
            }
        }
        assert_eq!(paged, full.commits, "paging must not change geometry");

        for pair in paged.windows(2) {
            let current = &pair[0];
            let next = &pair[1];
            assert_eq!(
                current.graph.lanes_after, next.graph.lanes_before,
                "lane frontier must continue between rows"
            );
            assert!(current.graph.lane_count > current.graph.lane);
            assert!(
                current
                    .graph
                    .lanes_before
                    .iter()
                    .all(|lane| *lane < current.graph.lane_count)
            );
            assert!(
                current
                    .graph
                    .lanes_after
                    .iter()
                    .all(|lane| *lane < current.graph.lane_count)
            );
            assert!(
                current
                    .graph
                    .parent_lanes
                    .iter()
                    .all(|lane| *lane < current.graph.lane_count)
            );
        }

        let merge = paged
            .iter()
            .find(|row| row.commit.oid == merge_oid)
            .expect("merge row");
        assert_eq!(merge.graph.parent_lanes.len(), 2);
        assert!(merge.graph.lane_count >= 2);

        let root = paged
            .iter()
            .find(|row| row.commit.parent_oids.is_empty())
            .expect("root row");
        assert!(root.graph.parent_lanes.is_empty());
        assert!(!root.graph.lanes_after.contains(&root.lane));
    }

    let service = RepositoryService::new();
    let page = service
        .log(&fixture.path, None, Some(50), rametto_core::LogScope::All)
        .expect("service log");
    assert_eq!(page.commits, full.commits);
}

#[test]
fn worktree_diff_staged_reports_head_to_index_and_unborn_repo() {
    let unborn = Fixture::init_repo();
    fs::write(unborn.path.join("first.txt"), "one\ntwo\n").expect("write");
    fs::write(unborn.path.join("bin.dat"), [0, 1, 2, 3]).expect("write");
    git(&unborn.path, &["add", "-A"], &[]);

    let staged = assert_same_worktree_diff(
        "unborn staged diff",
        &unborn,
        DiffSide::Staged,
        &DiffLimits::default(),
    );
    assert_eq!(staged.side, DiffSide::Staged);
    assert!(staged.base_oid.is_none());
    assert_eq!(staged.files.len(), 2);
    let text = staged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "first.txt")
        .expect("added text file");
    assert_eq!(text.status.as_str(), "added");
    assert_eq!(text.side, DiffSide::Staged);
    assert_eq!(text.total_lines, Some(2));
    assert_eq!(text.hunks.len(), 1);
    assert_eq!(text.hunks[0].lines[0].content, "one");
    let binary = staged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "bin.dat")
        .expect("added binary file");
    assert!(binary.is_binary);

    let fixture = Fixture::init_repo();
    let base = fixture.commit_file_at(
        "a.txt",
        "alpha\nbeta\ngamma\n",
        "base",
        "2026-01-01T10:00:00Z",
    );
    fs::write(fixture.path.join("a.txt"), "alpha\nchanged\ngamma\n").expect("write");
    git(&fixture.path, &["add", "a.txt"], &[]);
    fs::write(fixture.path.join("new.txt"), "new\n").expect("write");
    git(&fixture.path, &["add", "new.txt"], &[]);

    let staged = assert_same_worktree_diff(
        "staged diff",
        &fixture,
        DiffSide::Staged,
        &DiffLimits::default(),
    );
    assert_eq!(staged.base_oid.as_deref(), Some(base.as_str()));
    assert_eq!(staged.files.len(), 2);
    let modified = staged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "a.txt")
        .expect("modified file");
    assert_eq!(modified.status.as_str(), "modified");
    assert!(
        modified
            .hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .any(|line| line.kind.as_str() == "addition" && line.content == "changed")
    );
    let added = staged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "new.txt")
        .expect("added file");
    assert_eq!(added.status.as_str(), "added");
}

#[test]
fn worktree_diff_unstaged_reports_modified_deleted_untracked_and_binary() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("tracked.txt", "one\ntwo\n", "base", "2026-01-01T10:00:00Z");
    fixture.commit_file_at("gone.txt", "gone\n", "gone", "2026-01-01T10:00:01Z");
    fixture.commit_bytes_at("bin.dat", &[0, 1, 2], "bin", "2026-01-01T10:00:02Z");

    fs::write(fixture.path.join("tracked.txt"), "one\nchanged\n").expect("write");
    fs::remove_file(fixture.path.join("gone.txt")).expect("remove");
    fs::write(fixture.path.join("untracked.txt"), "u1\nu2\n").expect("write");
    fs::create_dir_all(fixture.path.join("nested")).expect("mkdir");
    fs::write(fixture.path.join("nested/inner.txt"), "inner\n").expect("write");
    fs::write(fixture.path.join("bin.dat"), [0, 9, 9]).expect("write");
    // Staged changes must not appear on the unstaged side.
    git(&fixture.path, &["add", "tracked.txt"], &[]);
    fs::write(fixture.path.join("tracked.txt"), "one\nchanged again\n").expect("write");

    let unstaged = assert_same_worktree_diff(
        "unstaged diff",
        &fixture,
        DiffSide::Unstaged,
        &DiffLimits::default(),
    );
    assert_eq!(unstaged.side, DiffSide::Unstaged);
    assert_eq!(unstaged.files.len(), 5);
    let tracked = unstaged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "tracked.txt")
        .expect("modified tracked file");
    assert_eq!(tracked.status.as_str(), "modified");
    assert!(
        tracked
            .hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .any(|line| line.kind.as_str() == "addition" && line.content == "changed again")
    );
    let deleted = unstaged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "gone.txt")
        .expect("deleted file");
    assert_eq!(deleted.status.as_str(), "deleted");
    let untracked = unstaged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "untracked.txt")
        .expect("untracked file");
    assert_eq!(untracked.status.as_str(), "added");
    assert_eq!(untracked.total_lines, Some(2));
    let nested = unstaged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "nested/inner.txt")
        .expect("nested untracked file");
    assert_eq!(nested.status.as_str(), "added");
    let binary = unstaged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "bin.dat")
        .expect("binary file");
    assert!(binary.is_binary);
}

#[test]
fn worktree_diff_detects_staged_renames_and_enforces_limits() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at(
        "old-name.txt",
        "alpha\nbeta\ngamma\ndelta\n",
        "base",
        "2026-01-01T10:00:00Z",
    );
    git(&fixture.path, &["mv", "old-name.txt", "new-name.txt"], &[]);
    let staged = assert_same_worktree_diff(
        "staged rename",
        &fixture,
        DiffSide::Staged,
        &DiffLimits::default(),
    );
    let renamed = staged
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "new-name.txt")
        .expect("renamed file");
    assert_eq!(renamed.status.as_str(), "renamed");
    assert_eq!(
        renamed.old_path.as_ref().map(|path| path.display_lossy()),
        Some("old-name.txt".to_owned())
    );

    let lines: String = (1..=20).map(|index| format!("line {index}\n")).collect();
    fs::write(fixture.path.join("new-name.txt"), &lines).expect("write");
    git(&fixture.path, &["add", "new-name.txt"], &[]);
    let limits = DiffLimits {
        max_lines: 4,
        max_bytes: 1024 * 1024,
    };
    let limited =
        assert_same_worktree_diff("limited worktree diff", &fixture, DiffSide::Staged, &limits);
    let file = limited
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "new-name.txt")
        .expect("modified renamed file");
    assert!(file.truncated);
    assert!(file.total_lines.unwrap() > 4);
    let stored: usize = file.hunks.iter().map(|hunk| hunk.lines.len()).sum();
    assert_eq!(stored, 4);
}

#[test]
fn worktree_diff_rejects_commit_side_and_non_repositories() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at("a.txt", "a\n", "a", "2026-01-01T10:00:00Z");
    for engine in engines() {
        let error = engine
            .worktree_diff(&fixture.path, DiffSide::Commit, &DiffLimits::default())
            .expect_err("commit side must be rejected");
        assert!(
            matches!(error, EngineError::Unsupported(_)),
            "unexpected error: {error:?}"
        );
    }
    let service = RepositoryService::new();
    let error = service
        .worktree_diff(&fixture.path, DiffSide::Commit, &DiffLimits::default())
        .expect_err("service must reject commit side");
    assert!(matches!(error, EngineError::Unsupported(_)));

    let empty = tempfile::tempdir().expect("temp dir");
    let error = Git2Engine::new()
        .worktree_diff(empty.path(), DiffSide::Staged, &DiffLimits::default())
        .expect_err("non-repository must fail");
    assert!(matches!(error, EngineError::NotARepository));
}

#[test]
fn all_scope_shows_every_branch_even_on_older_head() {
    let fixture = Fixture::init_repo();
    fixture.commit_file_at(
        "base.txt",
        "base\n",
        "Initial commit",
        "2026-01-01T10:00:00Z",
    );
    git(&fixture.path, &["checkout", "-b", "old-idea"], &[]);
    fixture.commit_file_at(
        "idea.txt",
        "idea\n",
        "Update greeting",
        "2026-01-02T10:00:00Z",
    );
    git(&fixture.path, &["checkout", "main"], &[]);
    fixture.commit_file_at(
        "main.txt",
        "main\n",
        "Main progress",
        "2026-01-03T10:00:00Z",
    );
    git(&fixture.path, &["checkout", "-b", "feature/graph"], &[]);
    fixture.commit_file_at(
        "graph.txt",
        "graph\n",
        "Add graph module",
        "2026-01-04T10:00:00Z",
    );
    // Switch back to the older branch: `All` must still show all 4 commits.
    git(&fixture.path, &["checkout", "old-idea"], &[]);

    let git2 = Git2Engine::new();
    let cli = GitCliEngine::new();
    let all_query = LogQuery::for_scope(LogCursor::start(), 50, rametto_core::LogScope::All);
    let head_query = LogQuery::for_scope(LogCursor::start(), 50, rametto_core::LogScope::Head);

    let git2_all = git2.log(&fixture.path, &all_query).expect("git2 all");
    let cli_all = cli.log(&fixture.path, &all_query).expect("cli all");
    assert_eq!(git2_all.commits.len(), 4);
    assert_eq!(
        git2_all
            .commits
            .iter()
            .map(|r| r.commit.summary.as_str())
            .collect::<Vec<_>>(),
        cli_all
            .commits
            .iter()
            .map(|r| r.commit.summary.as_str())
            .collect::<Vec<_>>(),
    );
    for pair in git2_all.commits.windows(2) {
        assert_eq!(pair[0].graph.lanes_after, pair[1].graph.lanes_before);
    }

    let git2_head = git2.log(&fixture.path, &head_query).expect("git2 head");
    let cli_head = cli.log(&fixture.path, &head_query).expect("cli head");
    assert_eq!(git2_head.commits.len(), 2);
    assert_eq!(cli_head.commits.len(), 2);
}

#[test]
fn linear_commits_with_identical_timestamps_keep_topological_order_and_single_lane() {
    let fixture = Fixture::init_repo();
    let base = fixture.commit_file_at("a.txt", "1\n", "base", "2026-01-01T10:00:00Z");
    let middle =
        fixture.commit_file_at("a.txt", "2\n", "same-second parent", "2026-01-01T10:00:01Z");
    let release =
        fixture.commit_file_at("a.txt", "3\n", "same-second child", "2026-01-01T10:00:01Z");
    let tip = fixture.commit_file_at("a.txt", "4\n", "latest", "2026-01-01T10:05:00Z");

    let query = LogQuery::for_scope(LogCursor::start(), 50, rametto_core::LogScope::All);
    for engine in engines() {
        let page = engine.log(&fixture.path, &query).expect("log");
        let oids: Vec<&str> = page
            .commits
            .iter()
            .map(|row| row.commit.oid.as_str())
            .collect();
        assert_eq!(
            oids,
            vec![
                tip.as_str(),
                release.as_str(),
                middle.as_str(),
                base.as_str()
            ],
            "{:?}: child must appear before parent even when timestamps match",
            engine.backend()
        );
        for row in &page.commits {
            assert_eq!(row.lane, 0);
            assert_eq!(row.graph.lane_count, 1);
        }
    }
}
