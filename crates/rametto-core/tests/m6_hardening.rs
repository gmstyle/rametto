//! Integration tests for M6 large-repository performance hardening.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use git2::{Oid, Repository, Signature, Time};
use rametto_core::{
    DiffLimits, Git2Engine, GitCliEngine, GitEngine, LogCursor, LogQuery, RepositoryService,
};
use tempfile::TempDir;

const COMMIT_COUNT: usize = 2_500;
const BASE_TIME: i64 = 1_700_000_000;

fn signature(name: &str, email: &str, seconds: i64) -> Signature<'static> {
    Signature::new(name, email, &Time::new(seconds, 0)).expect("signature")
}

fn write_single_file_commit(
    repo: &Repository,
    file_name: &str,
    content: &str,
    message: &str,
    author: &Signature<'_>,
    parents: &[Oid],
) -> Oid {
    let mut tree_builder = repo.treebuilder(None).expect("treebuilder");
    let blob = repo.blob(content.as_bytes()).expect("blob");
    tree_builder
        .insert(file_name, blob, 0o100644)
        .expect("insert");
    let tree_oid = tree_builder.write().expect("write tree");
    let tree = repo.find_tree(tree_oid).expect("find tree");
    let parent_commits = parents
        .iter()
        .map(|oid| repo.find_commit(*oid).expect("find parent"))
        .collect::<Vec<_>>();
    let parent_refs = parent_commits.iter().collect::<Vec<_>>();
    repo.commit(None, author, author, message, &tree, &parent_refs)
        .expect("commit")
}

fn build_large_repo() -> (TempDir, String, String) {
    let dir = TempDir::new().expect("tempdir");
    let repo = Repository::init(dir.path()).expect("init repo");
    let mut main_tip = None::<Oid>;
    let mut tail_oid = String::new();
    let mut merge_count = 0usize;
    let mut topic_tip = None::<Oid>;

    for index in 0..COMMIT_COUNT {
        let timestamp = BASE_TIME + index as i64 * 60;
        let author = if index == 7 {
            signature("Needle Author", "needle@example.test", timestamp)
        } else {
            signature("Rametto Bench", "bench@example.test", timestamp)
        };
        let message = if index == 12 {
            "Early needle milestone commit\n\nDetailed searchable body".to_owned()
        } else {
            format!("Commit {index:04}")
        };
        let parents = match main_tip {
            Some(oid) => vec![oid],
            None => Vec::new(),
        };
        let oid = write_single_file_commit(
            &repo,
            "history.txt",
            &format!("revision {index}\n"),
            &message,
            &author,
            &parents,
        );
        if index == 5 {
            tail_oid = oid.to_string();
        }
        main_tip = Some(oid);

        // Periodically fork and merge a topic branch to exercise lane allocation and trimming.
        if index > 0 && index % 250 == 0 {
            let topic_author = signature("Topic Dev", "topic@example.test", timestamp + 10);
            let branch_oid = write_single_file_commit(
                &repo,
                "topic.txt",
                &format!("topic {index}\n"),
                &format!("Topic branch commit {index}"),
                &topic_author,
                &[oid],
            );
            topic_tip = Some(branch_oid);
            merge_count += 1;
        }
        if let Some(branch_oid) = topic_tip.take()
            && index % 250 == 1
        {
            let merge_author = signature("Rametto Bench", "bench@example.test", timestamp + 20);
            let merged = write_single_file_commit(
                &repo,
                "history.txt",
                &format!("merged {merge_count}\n"),
                &format!("Merge topic {merge_count}"),
                &merge_author,
                &[oid, branch_oid],
            );
            main_tip = Some(merged);
        }
    }

    let head = main_tip.expect("head commit");
    repo.reference("refs/heads/main", head, true, "set main")
        .expect("main ref");
    repo.set_head("refs/heads/main").expect("set head");

    // Add a large file on disk to verify default diff limits and full-diff recovery.
    let large_lines = (0..6_000)
        .map(|i| format!("line-{i:05} payload content for truncation test\n"))
        .collect::<String>();
    fs::write(dir.path().join("large.txt"), large_lines).expect("write large file");

    (dir, tail_oid, head.to_string())
}

fn collect_pages(engine: &dyn GitEngine, path: &Path, pages: usize) -> Vec<String> {
    let mut cursor = LogCursor::start();
    let mut seen = Vec::new();
    for _ in 0..pages {
        let page = engine
            .log(
                path,
                &LogQuery {
                    cursor: cursor.clone(),
                    limit: 100,
                    scope: rametto_core::LogScope::All,
                },
            )
            .expect("log page");
        assert!(!page.commits.is_empty());
        if let Some(next) = page.next_cursor {
            assert!(
                !matches!(next.lanes.last(), Some(None)),
                "cursor lanes should trim trailing free slots"
            );
            cursor = next;
        } else {
            seen.extend(page.commits.into_iter().map(|row| row.commit.oid));
            break;
        }
        seen.extend(page.commits.into_iter().map(|row| row.commit.oid));
    }
    seen
}

#[test]
fn large_repo_pagination_search_cancellation_and_diff_limits() {
    let (dir, tail_oid, head_oid) = build_large_repo();
    let git2 = Git2Engine::new();
    let cli = GitCliEngine::new();

    // Multi-page pagination parity across both engines with trimmed cursors.
    let git2_oids = collect_pages(&git2, dir.path(), 5);
    let cli_oids = collect_pages(&cli, dir.path(), 5);
    assert_eq!(git2_oids.len(), 500);
    assert_eq!(git2_oids, cli_oids);
    assert_eq!(git2_oids[0], head_oid);

    // Search near the tail of history by message, author and SHA prefix.
    let cancel = AtomicBool::new(false);
    let (msg_git2, more_git2) = git2
        .search_commits(dir.path(), "early needle milestone", 0, 10, &cancel)
        .expect("git2 message search");
    let (msg_cli, more_cli) = cli
        .search_commits(dir.path(), "early needle milestone", 0, 10, &cancel)
        .expect("cli message search");
    assert!(!more_git2 && !more_cli);
    assert_eq!(msg_git2.len(), 1);
    assert_eq!(msg_git2[0].oid, msg_cli[0].oid);

    let (author_git2, _) = git2
        .search_commits(dir.path(), "needle@example.test", 0, 10, &cancel)
        .expect("git2 author search");
    let (author_cli, _) = cli
        .search_commits(dir.path(), "needle@example.test", 0, 10, &cancel)
        .expect("cli author search");
    assert_eq!(author_git2.len(), 1);
    assert_eq!(author_git2[0].oid, author_cli[0].oid);

    let short_tail = &tail_oid[..10];
    let (sha_git2, _) = git2
        .search_commits(dir.path(), short_tail, 0, 10, &cancel)
        .expect("git2 sha search");
    assert_eq!(sha_git2.len(), 1);
    assert_eq!(sha_git2[0].oid, tail_oid);

    // Pre-cancelled search exits immediately with no results.
    let cancelled = AtomicBool::new(true);
    let (empty, more) = git2
        .search_commits(dir.path(), "commit", 0, 20, &cancelled)
        .expect("cancelled search");
    assert!(empty.is_empty());
    assert!(!more);

    // Large untracked file truncates under default limits and recovers with full diff.
    let service = RepositoryService::new();
    let truncated = service
        .worktree_diff(
            dir.path(),
            rametto_core::DiffSide::Unstaged,
            &DiffLimits::default(),
        )
        .expect("truncated worktree diff");
    let large_entry = truncated
        .files
        .iter()
        .find(|file| file.path.display_lossy() == "large.txt")
        .expect("large.txt entry");
    assert!(large_entry.truncated);

    let full = service
        .full_file_diff(
            dir.path(),
            rametto_core::DiffSide::Unstaged,
            None,
            &large_entry.path,
        )
        .expect("full file diff");
    assert!(!full.truncated);
    assert!(full.hunks.iter().map(|h| h.lines.len()).sum::<usize>() >= 6_000);
}
