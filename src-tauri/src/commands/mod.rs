mod diff;
mod history;
mod mutations;
mod repository;
mod settings;
mod sync;
mod worktrees;

pub use diff::*;
pub use history::*;
pub use mutations::*;
pub use repository::*;
pub use settings::*;
pub use sync::*;
pub use worktrees::*;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rametto_core::{
    BackendKind, DiffLimits, DiffSide, EngineAvailability, EngineError, RawPath, RepositoryInfo,
    RepositoryService, engine_availability, os_string_from_bytes,
};
use tauri::{AppHandle, Manager as _, State};
use tauri_specta::Event as _;

use crate::{
    dto::{
        AddRemoteDto, AppSettingsDto, BackendDto, CherryPickRequestDto, CloneRepositoryDto,
        ColorPaletteDto, CommitDiffDto, CommitLogPageDto, CommitRequestDto, CommitSummaryDto,
        ConflictFileDto, CreateBranchDto, CreateTagDto, DensityDto, DiagnosticsSummaryDto,
        DiffSideDto, EngineAvailabilityDto, EngineStatusDto, FetchRequestDto, FileBlameDto,
        FileDiffDto, FileHistoryPageDto, HistoryOperationResultDto, InitRepositoryDto,
        InspectorLayoutDto, InteractiveRebasePlanDto, InteractiveRebaseRequestDto, LogScopeDto,
        MergeRequestDto, PatchRequestDto, PullRequestDto, PushRequestDto, RangeDiffDto, RawPathDto,
        RebaseRequestDto, RecentRepositoryDto, ReflogEntryDto, RemoteDto, RenameBranchDto,
        RenameRemoteDto, RepoChangeOrigin, RepoChangeScope, RepoChangedEvent, RepositoryDto,
        RepositoryRefDto, RepositoryStateDto, RepositoryStatusDto, ResetRequestDto,
        ResolveConflictRequestDto, RevertRequestDto, SearchPageDto, SessionDto, SessionTabDto,
        SetRemoteUrlDto, SetUpstreamDto, StashEntryDto, StashPushDto, SyncPhaseDto,
        SyncProgressDto, SyncSummaryDto, ThemePreferenceDto, UiLocaleDto, UpdateProgressDto,
        UpdateProgressStageDto, UpdateStatusDto, WorktreeDiffDto,
    },
    error::CommandError,
    persistence::{
        PreferencesUpdate, RecentRepository, SESSION_SCHEMA_VERSION, Session, SessionTab, Settings,
    },
    state::{AppState, OpenRepository},
    watcher::start_repository_watcher,
};

pub(super) const MUTATION_SETTLE: Duration = Duration::from_millis(400);

pub(super) async fn register_opened_repository(
    state: &State<'_, AppState>,
    app: &AppHandle,
    info: RepositoryInfo,
) -> Result<RepositoryDto, CommandError> {
    let now = current_unix_seconds();
    let repository = state.register_repository_persisted(info, now).await;
    let emit_app = app.clone();
    let emit: Arc<dyn Fn(RepoChangedEvent) + Send + Sync> = Arc::new(move |event| {
        emit_changed(&emit_app, &event);
    });
    let watcher = start_repository_watcher(
        repository.repo_id.clone(),
        repository.root.clone(),
        repository.git_dir.clone(),
        repository.coordinator.clone(),
        state.logger(),
        emit,
    );
    state.replace_watcher(&repository.repo_id, watcher);
    let event = RepoChangedEvent {
        repo_id: repository.repo_id.clone(),
        scopes: vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        origin: RepoChangeOrigin::Operation,
    };
    emit_changed(app, &event);
    Ok(repository_dto(&repository))
}

pub(super) async fn run_mutation<T, F>(
    state: &State<'_, AppState>,
    app: &AppHandle,
    repo_id: String,
    label: &'static str,
    scopes: Vec<RepoChangeScope>,
    operation: F,
) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce(RepositoryService, PathBuf) -> Result<T, EngineError> + Send + 'static,
{
    let repository = find_repository(state, &repo_id)?;
    let root = repository.root;
    let coordinator = repository.coordinator;
    let _permit = coordinator.acquire_mutation().await;
    coordinator.begin_suppression();
    let service = state.service();
    let joined = tauri::async_runtime::spawn_blocking(move || operation(service, root)).await;
    coordinator.end_suppression(MUTATION_SETTLE);
    drop(_permit);
    let result =
        joined.map_err(|error| CommandError::internal(format!("{label} task failed: {error}")))?;
    let value = result.map_err(CommandError::from_engine)?;
    let event = RepoChangedEvent {
        repo_id,
        scopes,
        origin: RepoChangeOrigin::Operation,
    };
    emit_changed(app, &event);
    Ok(value)
}

pub(super) async fn run_sync_job<F>(
    state: &State<'_, AppState>,
    app: &AppHandle,
    repo_id: String,
    label: &'static str,
    scopes: Vec<RepoChangeScope>,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
    operation: F,
) -> Result<rametto_core::SyncSummary, CommandError>
where
    F: FnOnce(
            RepositoryService,
            PathBuf,
            &std::sync::atomic::AtomicBool,
            &mut dyn FnMut(rametto_core::SyncProgress),
        ) -> Result<rametto_core::SyncSummary, EngineError>
        + Send
        + 'static,
{
    let repository = find_repository(state, &repo_id)?;
    let root = repository.root;
    let coordinator = repository.coordinator;
    let (job_id, cancel) = state.register_job(&repo_id);
    let _ = on_progress.send(SyncProgressDto {
        job_id: job_id.clone(),
        phase: SyncPhaseDto::Starting,
        message: format!("{label} starting"),
        current: None,
        total: None,
        percent: None,
    });
    let _permit = coordinator.acquire_mutation().await;
    coordinator.begin_suppression();
    let service = state.service();
    let job_id_worker = job_id.clone();
    let progress_channel = on_progress.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let mut forward = |progress: rametto_core::SyncProgress| {
            let _ = progress_channel.send(SyncProgressDto::from_core(&job_id_worker, progress));
        };
        operation(service, root, &cancel, &mut forward)
    })
    .await;
    coordinator.end_suppression(MUTATION_SETTLE);
    drop(_permit);
    state.finish_job(&job_id);
    let result =
        joined.map_err(|error| CommandError::internal(format!("{label} task failed: {error}")))?;
    let summary = result.map_err(CommandError::from_engine)?;
    let _ = on_progress.send(SyncProgressDto {
        job_id,
        phase: SyncPhaseDto::Done,
        message: summary.message.clone(),
        current: None,
        total: None,
        percent: Some(100),
    });
    let event = RepoChangedEvent {
        repo_id,
        scopes,
        origin: RepoChangeOrigin::Operation,
    };
    emit_changed(app, &event);
    Ok(summary)
}

pub(super) fn open_repository_root(
    state: &State<'_, AppState>,
    repo_id: &str,
) -> Result<PathBuf, CommandError> {
    find_repository(state, repo_id).map(|repository| repository.root)
}

pub(super) fn emit_changed(app: &AppHandle, event: &RepoChangedEvent) {
    if let Err(error) = event.emit(app) {
        eprintln!("rametto: failed to emit repository change event: {error}");
    }
}

pub(super) fn focus_changed_event(repo_id: String) -> RepoChangedEvent {
    RepoChangedEvent {
        repo_id,
        scopes: vec![
            RepoChangeScope::Status,
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Stash,
            RepoChangeScope::Operations,
            RepoChangeScope::Config,
        ],
        origin: RepoChangeOrigin::Focus,
    }
}

pub(super) fn app_settings_dto(settings: &Settings) -> AppSettingsDto {
    AppSettingsDto {
        locale: settings.locale.as_deref().and_then(UiLocaleDto::parse),
        theme: settings
            .theme
            .as_deref()
            .and_then(ThemePreferenceDto::parse),
        density: settings.density.as_deref().and_then(DensityDto::parse),
        palette: settings.palette.as_deref().and_then(ColorPaletteDto::parse),
        check_for_updates: settings.check_for_updates,
        inspector_layout: settings
            .inspector_layout
            .as_deref()
            .and_then(InspectorLayoutDto::parse),
        sidebar_width: settings.sidebar_width,
        graph_split_pct: settings.graph_split_pct,
    }
}

pub(super) fn session_dto(session: &Session) -> SessionDto {
    SessionDto {
        tabs: session
            .tabs
            .iter()
            .map(|tab| SessionTabDto {
                path: tab.path.clone(),
                name: tab.name.clone(),
            })
            .collect(),
        active_path: session.active_path.clone(),
    }
}

pub(super) fn find_repository(
    state: &AppState,
    repo_id: &str,
) -> Result<OpenRepository, CommandError> {
    state
        .repository(repo_id)
        .ok_or_else(|| CommandError::unknown_repository(repo_id))
}

pub(super) fn repository_dto(repository: &OpenRepository) -> RepositoryDto {
    let root = RawPath::from_os_path(&repository.root);
    RepositoryDto {
        repo_id: repository.repo_id.clone(),
        name: repository.name.clone(),
        root: RawPathDto::from(&root),
    }
}

pub(super) fn recent_repository_dto(entry: RecentRepository) -> RecentRepositoryDto {
    let path = RawPath::from_bytes(entry.path.into_bytes());
    RecentRepositoryDto {
        path: RawPathDto::from(&path),
        name: entry.name,
        last_opened_at: entry.last_opened_at,
    }
}

pub(super) fn decoded_os_path(path: &RawPathDto) -> Result<PathBuf, CommandError> {
    let raw = path.decode()?;
    Ok(PathBuf::from(os_string_from_bytes(raw.as_bytes())))
}

pub(super) async fn run_blocking<T, F>(label: &'static str, operation: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, EngineError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| CommandError::internal(format!("{label} task failed: {error}")))?
        .map_err(CommandError::from_engine)
}

pub(super) fn current_unix_seconds() -> i64 {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs());
    i64::try_from(seconds).unwrap_or(i64::MAX)
}

impl From<EngineAvailability> for EngineAvailabilityDto {
    fn from(availability: EngineAvailability) -> Self {
        Self {
            backend: availability.backend.into(),
            available: availability.available,
            version: availability.version,
        }
    }
}

impl From<BackendKind> for BackendDto {
    fn from(kind: BackendKind) -> Self {
        match kind {
            BackendKind::Git2 => Self::Git2,
            BackendKind::GitCli => Self::GitCli,
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::error::CommandErrorCode;

    #[test]
    fn engine_status_maps_core_availability() {
        let status = match engine_status() {
            Ok(status) => status,
            Err(error) => panic!("engine status failed: {error:?}"),
        };
        assert_eq!(status.engines.len(), 2);
        assert!(
            status
                .engines
                .iter()
                .any(|entry| matches!(entry.backend, BackendDto::Git2))
        );
    }

    #[test]
    fn decoded_os_path_reports_invalid_encoding() {
        let dto = RawPathDto {
            display: "bad".to_owned(),
            bytes_base64: "***".to_owned(),
        };
        let error = decoded_os_path(&dto).expect_err("must reject invalid base64");
        assert_eq!(error.code, CommandErrorCode::InvalidPath);
    }

    #[test]
    fn decoded_os_path_preserves_raw_bytes() {
        let raw = RawPath::from_bytes(vec![b'a', 0x80, b'b']);
        let dto = RawPathDto::from(&raw);
        let path = decoded_os_path(&dto).expect("decode path");
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            assert_eq!(path.as_os_str().as_bytes(), raw.as_bytes());
        }
        #[cfg(not(unix))]
        {
            assert!(!path.as_os_str().is_empty());
        }
    }

    #[test]
    fn unknown_repository_is_reported_with_stable_code() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = AppState::load(crate::persistence::settings_path(dir.path()));
        let error = find_repository(&state, "missing").expect_err("unknown repo");
        assert_eq!(error.code, CommandErrorCode::UnknownRepository);
    }

    #[test]
    fn recent_repository_dto_uses_raw_path_shape() {
        let dto = recent_repository_dto(RecentRepository {
            path: "/tmp/demo".to_owned(),
            name: "demo".to_owned(),
            last_opened_at: 42,
        });
        assert_eq!(dto.path.display, "/tmp/demo");
        assert_eq!(dto.name, "demo");
        assert_eq!(dto.last_opened_at, 42);
        assert!(!dto.path.bytes_base64.is_empty());
    }

    #[test]
    fn focus_event_covers_every_scope_with_focus_origin() {
        let event = focus_changed_event("repo-1".to_owned());
        assert_eq!(event.origin, RepoChangeOrigin::Focus);
        assert_eq!(event.repo_id, "repo-1");
        assert_eq!(
            event.scopes,
            vec![
                RepoChangeScope::Status,
                RepoChangeScope::Head,
                RepoChangeScope::Refs,
                RepoChangeScope::Stash,
                RepoChangeScope::Operations,
                RepoChangeScope::Config,
            ]
        );
    }

    #[test]
    fn app_settings_dto_maps_known_values_and_drops_unknown() {
        let settings = Settings {
            locale: Some("it".to_owned()),
            theme: Some("sepia".to_owned()),
            density: Some("compact".to_owned()),
            palette: Some("copper".to_owned()),
            check_for_updates: Some(true),
            ..Settings::default()
        };
        let dto = app_settings_dto(&settings);
        assert_eq!(dto.locale, Some(UiLocaleDto::It));
        assert_eq!(dto.theme, None);
        assert_eq!(dto.density, Some(DensityDto::Compact));
        assert_eq!(dto.palette, Some(ColorPaletteDto::Copper));
        assert_eq!(dto.check_for_updates, Some(true));
    }

    #[test]
    fn session_dto_maps_tabs_and_active_path() {
        let session = Session {
            schema_version: SESSION_SCHEMA_VERSION,
            tabs: vec![SessionTab {
                path: "/repo".to_owned(),
                name: "repo".to_owned(),
            }],
            active_path: Some("/repo".to_owned()),
        };
        let dto = session_dto(&session);
        assert_eq!(dto.tabs[0].path, "/repo");
        assert_eq!(dto.active_path.as_deref(), Some("/repo"));
    }

    #[test]
    fn close_repository_removes_state_and_reports_unknown_repositories() {
        let dir = tempfile::tempdir().unwrap();
        let (state, _) = AppState::load(crate::persistence::settings_path(dir.path()));
        let (repository, _) = state.register_repository(
            RepositoryInfo {
                root: dir.path().to_path_buf(),
                git_dir: dir.path().join(".git"),
                name: "demo".to_owned(),
            },
            1,
        );
        assert!(state.repository(&repository.repo_id).is_some());
        let (removed, watcher) = state.close_repository(&repository.repo_id);
        assert!(removed);
        drop(watcher);
        assert!(state.repository(&repository.repo_id).is_none());
        let (removed_again, _) = state.close_repository(&repository.repo_id);
        assert!(!removed_again);
        let error = find_repository(&state, &repository.repo_id)
            .expect_err("closed repository must be unknown");
        assert_eq!(error.code, CommandErrorCode::UnknownRepository);
    }
}
