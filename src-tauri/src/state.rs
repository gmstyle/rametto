//! Managed application state: open repositories, coordinators and settings.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};

use rametto_core::{RepositoryInfo, RepositoryService};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

use crate::diagnostics::DiagnosticLogger;
use crate::persistence::{
    PreferencesUpdate, RecentRepository, Session, SessionLoad, Settings, SettingsLoad,
    load_session, load_settings, save_session, save_settings, session_path as session_file_path,
    settings_path,
};
use crate::watcher::RepositoryWatcher;

/// Per-repository serialization gate for mutating operations.
///
/// Reads never acquire this gate; they open independent repository handles.
/// The coordinator also tracks active mutations and the post-mutation settle
/// window observed by the filesystem watcher.
#[derive(Debug)]
pub struct RepositoryCoordinator {
    gate: Arc<AsyncMutex<()>>,
    active_mutations: AtomicUsize,
    suppress_until: Mutex<Option<Instant>>,
}

impl RepositoryCoordinator {
    /// Creates a new coordinator with an unlocked gate.
    #[must_use]
    pub fn new() -> Self {
        Self {
            gate: Arc::new(AsyncMutex::new(())),
            active_mutations: AtomicUsize::new(0),
            suppress_until: Mutex::new(None),
        }
    }

    /// Acquires an owned FIFO permit for one mutating operation.
    pub async fn acquire_mutation(&self) -> OwnedMutexGuard<()> {
        self.gate.clone().lock_owned().await
    }

    /// Marks a local mutation as in flight, withholding watcher events.
    pub fn begin_suppression(&self) {
        self.active_mutations.fetch_add(1, Ordering::SeqCst);
    }

    /// Ends suppression for one mutation and keeps a settle window once no
    /// mutations remain in flight.
    pub fn end_suppression(&self, settle: Duration) {
        let mut previous = self.active_mutations.load(Ordering::SeqCst);
        loop {
            let next = previous.saturating_sub(1);
            match self.active_mutations.compare_exchange_weak(
                previous,
                next,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(actual) => previous = actual,
            }
        }
        if previous <= 1 {
            let mut guard = self
                .suppress_until
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(Instant::now() + settle);
        }
    }

    /// Suppresses watcher events for at least `duration` from now.
    #[cfg(test)]
    pub fn suppress_for(&self, duration: Duration) {
        let mut guard = self
            .suppress_until
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(Instant::now() + duration);
    }

    /// Clears any active suppression window.
    #[cfg(test)]
    pub fn clear_suppression(&self) {
        self.active_mutations.store(0, Ordering::SeqCst);
        let mut guard = self
            .suppress_until
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = None;
    }

    /// Whether watcher events must currently be withheld.
    #[must_use]
    pub fn is_suppressed(&self) -> bool {
        if self.active_mutations.load(Ordering::SeqCst) > 0 {
            return true;
        }
        let mut guard = self
            .suppress_until
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match *guard {
            Some(until) if Instant::now() < until => true,
            Some(_) => {
                *guard = None;
                false
            }
            None => false,
        }
    }
}

impl Default for RepositoryCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

/// An open repository registered under an opaque shell-owned identifier.
#[derive(Debug, Clone)]
pub struct OpenRepository {
    /// Opaque identifier used by repository commands.
    pub repo_id: String,
    /// Canonical working-tree root.
    pub root: PathBuf,
    /// Git directory of the repository.
    pub git_dir: PathBuf,
    /// Display name derived from the root.
    pub name: String,
    /// Mutation coordinator for this repository.
    pub coordinator: Arc<RepositoryCoordinator>,
    /// Active search cancellation token, replaced on each new search.
    active_search: Arc<Mutex<Option<Arc<AtomicBool>>>>,
    /// Active commit-filter cancellation token, replaced on each new filter scan.
    active_filter: Arc<Mutex<Option<Arc<AtomicBool>>>>,
}

impl OpenRepository {
    /// Cancels any previous in-flight search for this repository and returns a
    /// fresh cancellation token for the new search.
    #[must_use]
    pub fn begin_search(&self) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .active_search
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = guard.replace(token.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
        token
    }

    /// Cancels any in-flight search for this repository.
    pub fn cancel_search(&self) {
        let mut guard = self
            .active_search
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = guard.take() {
            previous.store(true, Ordering::Relaxed);
        }
    }

    /// Cancels any previous in-flight commit filter for this repository and
    /// returns a fresh cancellation token for the new scan.
    #[must_use]
    pub fn begin_filter(&self) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .active_filter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = guard.replace(token.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
        token
    }

    /// Cancels any in-flight commit filter for this repository.
    pub fn cancel_filter(&self) {
        let mut guard = self
            .active_filter
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(previous) = guard.take() {
            previous.store(true, Ordering::Relaxed);
        }
    }
}

/// Settings snapshot ready to be written off the async runtime.
#[derive(Debug, Clone)]
pub struct SettingsSnapshot {
    /// Destination settings file.
    pub path: PathBuf,
    /// Settings to serialize atomically.
    pub settings: Settings,
}

/// Session snapshot ready to be written off the async runtime.
#[derive(Debug, Clone)]
pub struct SessionSnapshot {
    /// Destination session file.
    pub path: PathBuf,
    /// Session to serialize atomically.
    pub session: Session,
}

struct AppInner {
    settings: Settings,
    settings_writable: bool,
    session: Session,
    session_writable: bool,
    repositories: HashMap<String, OpenRepository>,
    roots: HashMap<PathBuf, String>,
    next_repository_number: u64,
}

struct ActiveJob {
    repo_id: String,
    cancel: Arc<AtomicBool>,
}

/// Application state managed by Tauri.
pub struct AppState {
    service: RepositoryService,
    settings_path: PathBuf,
    session_path: PathBuf,
    logger: DiagnosticLogger,
    inner: RwLock<AppInner>,
    settings_write_gate: AsyncMutex<()>,
    session_write_gate: AsyncMutex<()>,
    watchers: Mutex<HashMap<String, RepositoryWatcher>>,
    jobs: Mutex<HashMap<String, ActiveJob>>,
    next_job_number: AtomicU64,
    pending_update: Arc<AsyncMutex<Option<tauri_plugin_updater::Update>>>,
    update_installed: Arc<AtomicBool>,
}

impl AppState {
    /// Loads settings and session from the sibling files of `settings_path`.
    ///
    /// Returns the state and an optional non-fatal startup diagnostic.
    #[cfg(test)]
    #[must_use]
    pub fn load(settings_path: PathBuf) -> (Self, Option<String>) {
        let log_dir = settings_path
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join("logs");
        Self::load_with_log_dir(settings_path, log_dir)
    }

    /// Loads settings and session using an explicit diagnostic log directory.
    #[must_use]
    pub fn load_with_log_dir(settings_path: PathBuf, log_dir: PathBuf) -> (Self, Option<String>) {
        let loaded_settings = load_settings(&settings_path);
        let session_path = session_file_path(
            settings_path
                .parent()
                .unwrap_or_else(|| std::path::Path::new(".")),
        );
        let loaded_session = load_session(&session_path);
        let diagnostics = [
            loaded_settings.diagnostic.clone(),
            loaded_session.diagnostic.clone(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        let diagnostic = (!diagnostics.is_empty()).then(|| diagnostics.join("; "));
        let state = Self::from_load(
            settings_path,
            session_path,
            DiagnosticLogger::new(log_dir),
            loaded_settings,
            loaded_session,
        );
        (state, diagnostic)
    }

    /// Loads settings and session from the default filenames in `config_dir`
    /// and writes diagnostics to `log_dir`.
    #[must_use]
    pub fn load_from_dirs(
        config_dir: &std::path::Path,
        log_dir: PathBuf,
    ) -> (Self, Option<String>) {
        Self::load_with_log_dir(settings_path(config_dir), log_dir)
    }

    /// Returns a clone of the shared local diagnostic logger.
    #[must_use]
    pub fn logger(&self) -> DiagnosticLogger {
        self.logger.clone()
    }

    fn from_load(
        settings_path: PathBuf,
        session_path: PathBuf,
        logger: DiagnosticLogger,
        loaded_settings: SettingsLoad,
        loaded_session: SessionLoad,
    ) -> Self {
        Self {
            service: RepositoryService::new(),
            settings_path,
            session_path,
            logger,
            inner: RwLock::new(AppInner {
                settings: loaded_settings.settings,
                settings_writable: loaded_settings.writable,
                session: loaded_session.session,
                session_writable: loaded_session.writable,
                repositories: HashMap::new(),
                roots: HashMap::new(),
                next_repository_number: 0,
            }),
            settings_write_gate: AsyncMutex::new(()),
            session_write_gate: AsyncMutex::new(()),
            watchers: Mutex::new(HashMap::new()),
            jobs: Mutex::new(HashMap::new()),
            next_job_number: AtomicU64::new(0),
            pending_update: Arc::new(AsyncMutex::new(None)),
            update_installed: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Stores or clears the pending signed update returned by `tauri-plugin-updater`.
    pub async fn set_pending_update(&self, update: Option<tauri_plugin_updater::Update>) {
        *self.pending_update.lock().await = update;
    }

    /// Takes the pending signed update, clearing the cached slot.
    pub async fn take_pending_update(&self) -> Option<tauri_plugin_updater::Update> {
        self.pending_update.lock().await.take()
    }

    /// Records whether a downloaded update has been installed and awaits restart.
    pub fn mark_update_installed(&self, installed: bool) {
        self.update_installed.store(installed, Ordering::SeqCst);
    }

    /// Whether a downloaded update has been installed and awaits restart.
    #[cfg(test)]
    #[must_use]
    pub fn is_update_installed(&self) -> bool {
        self.update_installed.load(Ordering::SeqCst)
    }

    /// Returns a clone of the shared repository service.
    #[must_use]
    pub fn service(&self) -> RepositoryService {
        self.service.clone()
    }

    /// Returns the in-memory application settings.
    #[must_use]
    pub fn settings(&self) -> Settings {
        self.read_inner().settings.clone()
    }

    /// Returns the in-memory repository session.
    #[must_use]
    pub fn session(&self) -> Session {
        self.read_inner().session.clone()
    }

    /// Returns the remembered recent repositories, newest first.
    #[must_use]
    pub fn recent_repositories(&self) -> Vec<RecentRepository> {
        self.read_inner().settings.recent_repositories.clone()
    }

    /// Returns an open repository by identifier.
    #[must_use]
    pub fn repository(&self, repo_id: &str) -> Option<OpenRepository> {
        self.read_inner().repositories.get(repo_id).cloned()
    }

    /// Registers a watcher for an open repository, stopping any previous one.
    pub fn replace_watcher(&self, repo_id: &str, watcher: RepositoryWatcher) {
        let previous = {
            let mut watchers = self
                .watchers
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            watchers.insert(repo_id.to_owned(), watcher)
        };
        drop(previous);
    }

    /// Registers a cancellable background job associated with `repo_id`.
    #[must_use]
    pub fn register_job(&self, repo_id: &str) -> (String, Arc<AtomicBool>) {
        let number = self.next_job_number.fetch_add(1, Ordering::Relaxed) + 1;
        let job_id = format!("job-{number}");
        let cancel = Arc::new(AtomicBool::new(false));
        let mut jobs = self
            .jobs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = jobs.insert(
            job_id.clone(),
            ActiveJob {
                repo_id: repo_id.to_owned(),
                cancel: cancel.clone(),
            },
        );
        (job_id, cancel)
    }

    /// Signals cancellation for a running job. Returns `true` if the job was active.
    #[must_use]
    pub fn cancel_job(&self, job_id: &str) -> bool {
        let jobs = self
            .jobs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(job) = jobs.get(job_id) {
            job.cancel.store(true, Ordering::Relaxed);
            true
        } else {
            false
        }
    }

    /// Removes a completed job from the registry.
    pub fn finish_job(&self, job_id: &str) {
        let mut jobs = self
            .jobs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _ = jobs.remove(job_id);
    }

    /// Signals cancellation for every active job belonging to `repo_id`.
    pub fn cancel_jobs_for_repo(&self, repo_id: &str) {
        let jobs = self
            .jobs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for job in jobs.values() {
            if job.repo_id == repo_id {
                job.cancel.store(true, Ordering::Relaxed);
            }
        }
    }

    /// Removes an open repository from the state and returns its watcher so
    /// the caller can stop it off the async runtime thread.
    pub fn close_repository(&self, repo_id: &str) -> (bool, Option<RepositoryWatcher>) {
        self.cancel_jobs_for_repo(repo_id);
        let watcher = {
            let mut watchers = self
                .watchers
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            watchers.remove(repo_id)
        };
        let removed_repo = {
            let mut inner = self.write_inner();
            match inner.repositories.remove(repo_id) {
                Some(repository) => {
                    inner.roots.remove(&repository.root);
                    Some(repository)
                }
                None => None,
            }
        };
        if let Some(repository) = &removed_repo {
            repository.cancel_search();
            repository.cancel_filter();
        }
        (removed_repo.is_some(), watcher)
    }

    /// Updates UI preferences in memory and returns a persistence snapshot
    /// when the settings file may be overwritten.
    #[must_use]
    pub fn update_preferences(
        &self,
        update: PreferencesUpdate,
    ) -> (Settings, Option<SettingsSnapshot>) {
        let mut inner = self.write_inner();
        inner.settings.set_preferences(update);
        let snapshot = inner.settings_writable.then(|| SettingsSnapshot {
            path: self.settings_path.clone(),
            settings: inner.settings.clone(),
        });
        (inner.settings.clone(), snapshot)
    }

    /// Normalizes the session in memory and returns a persistence snapshot
    /// when the session file may be overwritten.
    #[must_use]
    pub fn update_session(&self, mut session: Session) -> (Session, Option<SessionSnapshot>) {
        session.normalize();
        let mut inner = self.write_inner();
        inner.session = session.clone();
        let snapshot = inner.session_writable.then(|| SessionSnapshot {
            path: self.session_path.clone(),
            session: session.clone(),
        });
        (session, snapshot)
    }

    /// Updates the session and persists it atomically when writable.
    pub async fn save_session_persisted(&self, session: Session) -> Session {
        let _guard = self.session_write_gate.lock().await;
        let (session, snapshot) = self.update_session(session);
        if let Some(snapshot) = snapshot {
            let result = tauri::async_runtime::spawn_blocking(move || {
                save_session(&snapshot.path, &snapshot.session)
            })
            .await;
            match result {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("rametto: failed to persist session: {error}"),
                Err(error) => eprintln!("rametto: session save task failed: {error}"),
            }
        }
        session
    }

    /// Saves updated preferences atomically when writable.
    pub async fn save_preferences_persisted(&self, update: PreferencesUpdate) -> Settings {
        let _guard = self.settings_write_gate.lock().await;
        let (settings, snapshot) = self.update_preferences(update);
        if let Some(snapshot) = snapshot {
            self.write_settings_snapshot(snapshot).await;
        }
        settings
    }

    async fn write_settings_snapshot(&self, snapshot: SettingsSnapshot) {
        let result = tauri::async_runtime::spawn_blocking(move || {
            save_settings(&snapshot.path, &snapshot.settings)
        })
        .await;
        match result {
            Ok(Ok(())) => {}
            Ok(Err(error)) => eprintln!("rametto: failed to persist settings: {error}"),
            Err(error) => eprintln!("rametto: settings save task failed: {error}"),
        }
    }

    /// Registers an opened repository and records it in recent repositories.
    ///
    /// Returns the repository handle and an optional settings snapshot that the
    /// caller may persist asynchronously. Reopening the same canonical root
    /// reuses its existing repository id.
    #[must_use]
    pub fn register_repository(
        &self,
        info: RepositoryInfo,
        now: i64,
    ) -> (OpenRepository, Option<SettingsSnapshot>) {
        let mut inner = self.write_inner();
        let existing = inner
            .roots
            .get(&info.root)
            .and_then(|repo_id| inner.repositories.get(repo_id))
            .cloned();
        let repository = match existing {
            Some(repository) => repository,
            None => {
                inner.next_repository_number += 1;
                let repo_id = format!("repo-{}", inner.next_repository_number);
                let repository = OpenRepository {
                    repo_id: repo_id.clone(),
                    root: info.root.clone(),
                    git_dir: info.git_dir.clone(),
                    name: info.name.clone(),
                    coordinator: Arc::new(RepositoryCoordinator::new()),
                    active_search: Arc::new(Mutex::new(None)),
                    active_filter: Arc::new(Mutex::new(None)),
                };
                inner
                    .repositories
                    .insert(repo_id.clone(), repository.clone());
                inner.roots.insert(info.root.clone(), repo_id);
                repository
            }
        };
        inner.settings.record_recent_repository(
            info.root.to_string_lossy().into_owned(),
            info.name.clone(),
            now,
        );
        let snapshot = inner.settings_writable.then(|| SettingsSnapshot {
            path: self.settings_path.clone(),
            settings: inner.settings.clone(),
        });
        (repository, snapshot)
    }

    /// Registers a repository and persists the updated settings atomically.
    ///
    /// Persistence failures are non-fatal and leave the in-memory state usable.
    pub async fn register_repository_persisted(
        &self,
        info: RepositoryInfo,
        now: i64,
    ) -> OpenRepository {
        let _guard = self.settings_write_gate.lock().await;
        let (repository, snapshot) = self.register_repository(info, now);
        if let Some(snapshot) = snapshot {
            self.write_settings_snapshot(snapshot).await;
        }
        repository
    }

    fn read_inner(&self) -> RwLockReadGuard<'_, AppInner> {
        self.inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn write_inner(&self) -> RwLockWriteGuard<'_, AppInner> {
        self.inner
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::persistence::{SessionTab, load_settings};

    fn repository_info(root: PathBuf, name: &str) -> RepositoryInfo {
        RepositoryInfo {
            git_dir: root.join(".git"),
            root,
            name: name.to_owned(),
        }
    }

    #[test]
    fn register_reuses_ids_per_canonical_root_and_records_recent() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let (state, diagnostic) = AppState::load(path.clone());
        assert!(diagnostic.is_none());

        let root_a = PathBuf::from("/tmp/repo-a");
        let (first, snapshot) =
            state.register_repository(repository_info(root_a.clone(), "a"), 100);
        assert_eq!(first.repo_id, "repo-1");
        assert!(snapshot.is_some());
        save_settings(&path, &snapshot.unwrap().settings).expect("save settings");

        let (again, snapshot) = state.register_repository(repository_info(root_a, "a"), 200);
        assert_eq!(again.repo_id, "repo-1");
        save_settings(&path, &snapshot.unwrap().settings).expect("save settings");
        let (other, snapshot) =
            state.register_repository(repository_info(PathBuf::from("/tmp/b"), "b"), 300);
        assert_eq!(other.repo_id, "repo-2");
        save_settings(&path, &snapshot.unwrap().settings).expect("save settings");
        assert!(state.repository("repo-1").is_some());
        assert!(state.repository("repo-2").is_some());
        assert!(state.repository("missing").is_none());

        let recent = state.recent_repositories();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].path, "/tmp/b");
        assert_eq!(recent[1].path, "/tmp/repo-a");
        assert_eq!(recent[1].last_opened_at, 200);

        let reloaded = load_settings(&path);
        assert_eq!(reloaded.settings.recent_repositories.len(), 2);
        assert_eq!(reloaded.settings.recent_repositories[1].last_opened_at, 200);
    }

    #[test]
    fn newer_settings_file_is_not_overwritten_by_registration() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let original = br#"{"schemaVersion":99,"recentRepositories":[]}"#;
        std::fs::write(&path, original).unwrap();

        let (state, diagnostic) = AppState::load(path.clone());
        assert!(diagnostic.is_some());
        let (_, snapshot) =
            state.register_repository(repository_info(PathBuf::from("/tmp/repo"), "repo"), 100);
        assert!(snapshot.is_none());
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[test]
    fn coordinator_suppression_gate_holds_until_settled() {
        let coordinator = RepositoryCoordinator::new();
        assert!(!coordinator.is_suppressed());
        coordinator.begin_suppression();
        assert!(coordinator.is_suppressed());
        coordinator.begin_suppression();
        coordinator.end_suppression(Duration::from_millis(1));
        assert!(
            coordinator.is_suppressed(),
            "suppression must stay active while another mutation is still in flight"
        );
        coordinator.end_suppression(Duration::from_secs(60));
        assert!(coordinator.is_suppressed());
        coordinator.clear_suppression();
        assert!(!coordinator.is_suppressed());

        coordinator.suppress_for(Duration::from_millis(20));
        assert!(coordinator.is_suppressed());
        std::thread::sleep(Duration::from_millis(40));
        assert!(!coordinator.is_suppressed());
    }

    #[test]
    fn session_and_preferences_update_memory_for_newer_files_without_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let settings_file = settings_path(dir.path());
        let session_file = crate::persistence::session_path(dir.path());
        let newer_settings = br#"{"schemaVersion":99,"recentRepositories":[]}"#;
        let newer_session = br#"{"schemaVersion":99,"tabs":[]}"#;
        std::fs::write(&settings_file, newer_settings).unwrap();
        std::fs::write(&session_file, newer_session).unwrap();

        let (state, diagnostic) = AppState::load(settings_file.clone());
        assert!(diagnostic.is_some());
        let (settings, settings_snapshot) = state.update_preferences(PreferencesUpdate {
            locale: Some("it".to_owned()),
            theme: Some("dark".to_owned()),
            palette: Some("teal".to_owned()),
            check_for_updates: Some(true),
            ..PreferencesUpdate::default()
        });
        assert_eq!(settings.locale.as_deref(), Some("it"));
        assert!(settings_snapshot.is_none());
        let (session, session_snapshot) = state.update_session(Session {
            schema_version: 1,
            tabs: vec![SessionTab {
                path: "/tmp/repo".to_owned(),
                name: "repo".to_owned(),
            }],
            active_path: Some("/tmp/repo".to_owned()),
        });
        assert!(session_snapshot.is_none());
        assert_eq!(session.tabs.len(), 1);
        assert_eq!(state.session().active_path.as_deref(), Some("/tmp/repo"));
        assert_eq!(state.settings().theme.as_deref(), Some("dark"));
        assert_eq!(std::fs::read(&settings_file).unwrap(), newer_settings);
        assert_eq!(std::fs::read(&session_file).unwrap(), newer_session);
    }

    #[test]
    fn job_registry_registers_cancels_finishes_and_cleans_up_on_close() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = AppState::load(settings_path(dir.path()));
        let (repository, _) =
            state.register_repository(repository_info(dir.path().to_path_buf(), "repo"), 1);

        let (job_id, cancel) = state.register_job(&repository.repo_id);
        assert!(!cancel.load(Ordering::Relaxed));
        assert!(state.cancel_job(&job_id));
        assert!(cancel.load(Ordering::Relaxed));
        assert!(!state.cancel_job("missing-job"));
        state.finish_job(&job_id);
        assert!(!state.cancel_job(&job_id));

        let (_job_id_2, cancel_2) = state.register_job(&repository.repo_id);
        let (removed, watcher) = state.close_repository(&repository.repo_id);
        assert!(removed);
        drop(watcher);
        assert!(cancel_2.load(Ordering::Relaxed));
    }

    #[test]
    fn update_installed_flag_toggles() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = AppState::load(settings_path(dir.path()));
        assert!(!state.is_update_installed());
        state.mark_update_installed(true);
        assert!(state.is_update_installed());
        state.mark_update_installed(false);
        assert!(!state.is_update_installed());
    }
}
