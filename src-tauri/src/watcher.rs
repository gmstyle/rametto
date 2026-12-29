//! Bounded filesystem watching, path-to-scope mapping and debounce for open
//! repositories.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher as _};
use rametto_core::resolve_common_git_dir;

use crate::diagnostics::DiagnosticLogger;
use crate::dto::{RepoChangeOrigin, RepoChangeScope, RepoChangedEvent};
use crate::state::RepositoryCoordinator;

/// Debounce window used to coalesce bursty filesystem events.
pub const WATCH_DEBOUNCE: Duration = Duration::from_millis(250);
/// Upper bound on directories registered per working tree.
pub const MAX_WORKTREE_WATCH_DIRS: usize = 2000;
/// Polling interval used while watcher output is suppressed.
const SUPPRESS_POLL: Duration = Duration::from_millis(50);

const SCOPE_ORDER: [RepoChangeScope; 6] = [
    RepoChangeScope::Status,
    RepoChangeScope::Head,
    RepoChangeScope::Refs,
    RepoChangeScope::Stash,
    RepoChangeScope::Operations,
    RepoChangeScope::Config,
];

/// Deduplicates scopes and orders them deterministically.
#[must_use]
pub fn coalesce_scopes(scopes: impl IntoIterator<Item = RepoChangeScope>) -> Vec<RepoChangeScope> {
    let collected: Vec<RepoChangeScope> = scopes.into_iter().collect();
    SCOPE_ORDER
        .into_iter()
        .filter(|scope| collected.contains(scope))
        .collect()
}

/// Maps a path relative to the Git directory to affected change scopes.
#[must_use]
pub fn map_git_path(relative: &Path) -> Vec<RepoChangeScope> {
    let raw = relative.to_string_lossy().replace('\\', "/");
    let path = raw.trim_start_matches("./").trim_matches('/');
    if path == "HEAD" || path == "logs/HEAD" {
        return vec![RepoChangeScope::Head];
    }
    if path == "index" {
        return vec![RepoChangeScope::Status];
    }
    let ref_path = path.strip_prefix("logs/").unwrap_or(path);
    if ref_path == "packed-refs" || ref_path.starts_with("refs/") {
        let mut scopes = vec![RepoChangeScope::Refs, RepoChangeScope::Head];
        if ref_path == "refs/stash" || ref_path.starts_with("refs/stash/") {
            scopes.push(RepoChangeScope::Stash);
        }
        return coalesce_scopes(scopes);
    }
    if is_operation_path(path) {
        return vec![RepoChangeScope::Operations];
    }
    if path == "config" {
        return vec![RepoChangeScope::Config];
    }
    Vec::new()
}

fn is_operation_path(path: &str) -> bool {
    matches!(
        path,
        "MERGE_HEAD"
            | "MERGE_MODE"
            | "MERGE_MSG"
            | "CHERRY_PICK_HEAD"
            | "REVERT_HEAD"
            | "REBASE_HEAD"
            | "BISECT_LOG"
            | "BISECT_START"
            | "rebase-merge"
            | "rebase-apply"
            | "sequencer"
    ) || path.starts_with("rebase-merge/")
        || path.starts_with("rebase-apply/")
        || path.starts_with("sequencer/")
}

/// Maps absolute event paths to coalesced scopes using both the repository
/// `git_dir` and its resolved `common_dir` (for linked worktrees).
#[must_use]
pub fn scopes_for_paths_with_common_dir(
    git_dir: &Path,
    common_dir: &Path,
    paths: impl IntoIterator<Item = PathBuf>,
) -> Vec<RepoChangeScope> {
    let mut scopes = Vec::new();
    for path in paths {
        if let Ok(relative) = path.strip_prefix(git_dir) {
            scopes.extend(map_git_path(relative));
        } else if common_dir != git_dir
            && let Ok(relative) = path.strip_prefix(common_dir)
        {
            scopes.extend(map_git_path(relative));
        } else if path != git_dir && path != common_dir {
            scopes.push(RepoChangeScope::Status);
        }
    }
    coalesce_scopes(scopes)
}

/// Maps absolute event paths to coalesced scopes.
///
/// Paths inside the Git directory are classified by metadata kind; any other
/// path belongs to the working tree and therefore affects status.
#[cfg(test)]
#[must_use]
pub fn scopes_for_paths(
    git_dir: &Path,
    paths: impl IntoIterator<Item = PathBuf>,
) -> Vec<RepoChangeScope> {
    let common_dir = resolve_common_git_dir(git_dir);
    scopes_for_paths_with_common_dir(git_dir, &common_dir, paths)
}

enum WatchCommand {
    Event(Event),
    Stop,
}

/// Handle owning the watcher thread for one open repository.
///
/// Dropping the handle stops the thread and releases all filesystem watches.
pub struct RepositoryWatcher {
    stop: Sender<WatchCommand>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for RepositoryWatcher {
    fn drop(&mut self) {
        let _ = self.stop.send(WatchCommand::Stop);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Starts bounded watching for a repository and emits coalesced change events.
#[must_use]
pub fn start_repository_watcher(
    repo_id: String,
    root: PathBuf,
    git_dir: PathBuf,
    coordinator: Arc<RepositoryCoordinator>,
    logger: DiagnosticLogger,
    emit: Arc<dyn Fn(RepoChangedEvent) + Send + Sync>,
) -> RepositoryWatcher {
    let (sender, receiver) = mpsc::channel::<WatchCommand>();
    let thread_sender = sender.clone();
    let thread = thread::Builder::new()
        .name(format!("rametto-watch-{repo_id}"))
        .spawn(move || {
            let callback_sender = thread_sender.clone();
            let mut watcher =
                match notify::recommended_watcher(move |result: notify::Result<Event>| {
                    if let Ok(event) = result {
                        let _ = callback_sender.send(WatchCommand::Event(event));
                    }
                }) {
                    Ok(watcher) => watcher,
                    Err(error) => {
                        logger.warn(
                            "watcher",
                            format!("watcher unavailable for {repo_id}: {error}"),
                        );
                        return;
                    }
                };
            let common_dir = resolve_common_git_dir(&git_dir);
            for diagnostic in register_watches(&mut watcher, &root, &git_dir, &common_dir) {
                logger.warn("watcher", diagnostic);
            }
            run_watch_loop(repo_id, git_dir, common_dir, coordinator, emit, receiver);
        })
        .map_err(|error| eprintln!("rametto: unable to start watcher thread: {error}"))
        .ok();
    RepositoryWatcher {
        stop: sender,
        thread,
    }
}

fn register_watches(
    watcher: &mut RecommendedWatcher,
    root: &Path,
    git_dir: &Path,
    common_dir: &Path,
) -> Vec<String> {
    let mut diagnostics = Vec::new();
    let mut register = |path: &Path, mode: RecursiveMode| {
        if let Err(error) = watcher.watch(path, mode) {
            diagnostics.push(format!("unable to watch {}: {error}", path.display()));
        }
    };
    register(git_dir, RecursiveMode::NonRecursive);
    for subdirectory in ["refs", "logs", "rebase-merge", "rebase-apply"] {
        let path = git_dir.join(subdirectory);
        if path.is_dir() {
            register(&path, RecursiveMode::Recursive);
        }
    }
    if common_dir != git_dir {
        register(common_dir, RecursiveMode::NonRecursive);
        for subdirectory in ["refs", "logs"] {
            let path = common_dir.join(subdirectory);
            if path.is_dir() {
                register(&path, RecursiveMode::Recursive);
            }
        }
    }
    for directory in collect_worktree_dirs(root) {
        register(&directory, RecursiveMode::NonRecursive);
    }
    diagnostics
}

fn collect_worktree_dirs(root: &Path) -> Vec<PathBuf> {
    let walker = WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .parents(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_name().to_string_lossy() == ".git" {
                return false;
            }
            match entry.file_type() {
                Some(kind) if kind.is_dir() => !entry.path().join(".git").exists(),
                _ => true,
            }
        })
        .build();

    let mut directories = Vec::new();
    for entry in walker {
        match entry {
            Ok(entry) if entry.file_type().is_some_and(|kind| kind.is_dir()) => {
                directories.push(entry.path().to_path_buf());
                if directories.len() >= MAX_WORKTREE_WATCH_DIRS {
                    break;
                }
            }
            Ok(_) => {}
            Err(error) => eprintln!("rametto: working tree walk error: {error}"),
        }
    }
    directories
}

fn run_watch_loop(
    repo_id: String,
    git_dir: PathBuf,
    common_dir: PathBuf,
    coordinator: Arc<RepositoryCoordinator>,
    emit: Arc<dyn Fn(RepoChangedEvent) + Send + Sync>,
    receiver: mpsc::Receiver<WatchCommand>,
) {
    let mut pending: Vec<RepoChangeScope> = Vec::new();
    let mut deadline: Option<Instant> = None;

    loop {
        let now = Instant::now();
        if let Some(at) = deadline
            && now >= at
        {
            if coordinator.is_suppressed() {
                deadline = Some(now + SUPPRESS_POLL);
            } else {
                let scopes = coalesce_scopes(pending.drain(..));
                deadline = None;
                if !scopes.is_empty() {
                    emit(RepoChangedEvent {
                        repo_id: repo_id.clone(),
                        scopes,
                        origin: RepoChangeOrigin::Watcher,
                    });
                }
                continue;
            }
        }

        let command = match deadline {
            Some(at) => {
                let wait = at
                    .saturating_duration_since(Instant::now())
                    .max(Duration::from_millis(1));
                match receiver.recv_timeout(wait) {
                    Ok(command) => Some(command),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            None => match receiver.recv() {
                Ok(command) => Some(command),
                Err(_) => break,
            },
        };

        match command {
            Some(WatchCommand::Stop) => break,
            Some(WatchCommand::Event(event)) => {
                if matches!(event.kind, EventKind::Access(_)) {
                    continue;
                }
                let scopes = scopes_for_paths_with_common_dir(&git_dir, &common_dir, event.paths);
                if !scopes.is_empty() {
                    pending.extend(scopes);
                    deadline = Some(Instant::now() + WATCH_DEBOUNCE);
                }
            }
            None => {}
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    fn git_dir() -> PathBuf {
        PathBuf::from("/repo/.git")
    }

    #[test]
    fn maps_git_metadata_paths_to_scopes() {
        assert_eq!(map_git_path(Path::new("HEAD")), vec![RepoChangeScope::Head]);
        assert_eq!(
            map_git_path(Path::new("index")),
            vec![RepoChangeScope::Status]
        );
        assert_eq!(
            map_git_path(Path::new("packed-refs")),
            vec![RepoChangeScope::Head, RepoChangeScope::Refs]
        );
        assert_eq!(
            map_git_path(Path::new("refs/heads/main")),
            vec![RepoChangeScope::Head, RepoChangeScope::Refs]
        );
        assert_eq!(
            map_git_path(Path::new("refs/stash")),
            vec![
                RepoChangeScope::Head,
                RepoChangeScope::Refs,
                RepoChangeScope::Stash
            ]
        );
        assert_eq!(
            map_git_path(Path::new("logs/refs/heads/main")),
            vec![RepoChangeScope::Head, RepoChangeScope::Refs]
        );
        assert_eq!(
            map_git_path(Path::new("MERGE_HEAD")),
            vec![RepoChangeScope::Operations]
        );
        assert_eq!(
            map_git_path(Path::new("rebase-merge/head-name")),
            vec![RepoChangeScope::Operations]
        );
        assert_eq!(
            map_git_path(Path::new("config")),
            vec![RepoChangeScope::Config]
        );
        assert!(map_git_path(Path::new("objects/ab/cdef")).is_empty());
        assert!(map_git_path(Path::new("hooks/pre-commit")).is_empty());
    }

    #[test]
    fn coalesces_scopes_deterministically_and_dedupes() {
        assert_eq!(
            coalesce_scopes([
                RepoChangeScope::Config,
                RepoChangeScope::Status,
                RepoChangeScope::Head,
                RepoChangeScope::Status,
            ]),
            vec![
                RepoChangeScope::Status,
                RepoChangeScope::Head,
                RepoChangeScope::Config
            ]
        );
        assert!(coalesce_scopes([]).is_empty());
    }

    #[test]
    fn classifies_event_paths_inside_and_outside_git_dir() {
        let git_dir = git_dir();
        let scopes = scopes_for_paths(
            &git_dir,
            [
                git_dir.join("HEAD"),
                git_dir.join("refs/heads/main"),
                PathBuf::from("/repo/src/main.rs"),
                PathBuf::from("/repo/.gitignore"),
                git_dir.join("objects/ab/cdef"),
                git_dir.clone(),
            ],
        );
        assert_eq!(
            scopes,
            vec![
                RepoChangeScope::Status,
                RepoChangeScope::Head,
                RepoChangeScope::Refs
            ]
        );
    }

    #[test]
    fn worktree_walk_skips_git_ignored_and_nested_repositories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::create_dir_all(root.join("ignored")).unwrap();
        std::fs::create_dir_all(root.join("nested/.git")).unwrap();
        std::fs::write(root.join(".gitignore"), "ignored/\n").unwrap();

        let dirs = collect_worktree_dirs(root);
        assert!(dirs.contains(&root.to_path_buf()));
        assert!(dirs.contains(&root.join("src")));
        assert!(!dirs.contains(&root.join(".git")));
        assert!(!dirs.contains(&root.join("ignored")));
        assert!(!dirs.contains(&root.join("nested")));
    }

    #[test]
    fn classifies_linked_worktree_common_dir_paths_as_metadata() {
        let git_dir = PathBuf::from("/repo/.git/worktrees/feature");
        let common_dir = PathBuf::from("/repo/.git");
        let scopes = scopes_for_paths_with_common_dir(
            &git_dir,
            &common_dir,
            [
                git_dir.join("HEAD"),
                common_dir.join("refs/heads/main"),
                common_dir.join("packed-refs"),
            ],
        );
        assert_eq!(scopes, vec![RepoChangeScope::Head, RepoChangeScope::Refs]);
    }
}
