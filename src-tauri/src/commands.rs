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
        DiffSideDto, EngineAvailabilityDto, EngineStatusDto, FetchRequestDto, FileDiffDto,
        HistoryOperationResultDto, InitRepositoryDto, InspectorLayoutDto, LogScopeDto,
        MergeRequestDto, PatchRequestDto, PullRequestDto, PushRequestDto, RawPathDto,
        RebaseRequestDto, RecentRepositoryDto, ReflogEntryDto, RemoteDto, RenameBranchDto,
        RenameRemoteDto, RepoChangeOrigin, RepoChangeScope, RepoChangedEvent, RepositoryDto,
        RepositoryRefDto, RepositoryStateDto, RepositoryStatusDto, ResetRequestDto,
        ResolveConflictRequestDto, RevertRequestDto, SearchPageDto, SessionDto, SessionTabDto,
        SetRemoteUrlDto, SetUpstreamDto, StashEntryDto, StashPushDto, SyncPhaseDto,
        SyncProgressDto, SyncSummaryDto, ThemePreferenceDto, UiLocaleDto, UpdateStatusDto,
        WorktreeDiffDto,
    },
    error::CommandError,
    persistence::{
        PreferencesUpdate, RecentRepository, SESSION_SCHEMA_VERSION, Session, SessionTab, Settings,
    },
    state::{AppState, OpenRepository},
    watcher::start_repository_watcher,
};

/// Returns the availability and version of the built-in Git engines.
///
/// # Errors
///
/// Returns a structured [`CommandError`] if the status cannot be collected.
#[tauri::command]
pub fn engine_status() -> Result<EngineStatusDto, CommandError> {
    let engines = engine_availability()
        .into_iter()
        .map(EngineAvailabilityDto::from)
        .collect();
    Ok(EngineStatusDto { engines })
}

/// Lists recently opened repositories, newest first.
///
/// # Errors
///
/// Returns a structured [`CommandError`] if the list cannot be read.
#[tauri::command]
pub fn recent_repositories(
    state: State<'_, AppState>,
) -> Result<Vec<RecentRepositoryDto>, CommandError> {
    Ok(state
        .recent_repositories()
        .into_iter()
        .map(recent_repository_dto)
        .collect())
}

/// Opens a local repository, registers it under an opaque id and records it as recent.
///
/// # Errors
///
/// Returns `invalid_path`, `not_a_repository`, `bare_repository` or an I/O error
/// when the path cannot be opened.
#[tauri::command]
pub async fn open_repository(
    state: State<'_, AppState>,
    app: AppHandle,
    path: RawPathDto,
) -> Result<RepositoryDto, CommandError> {
    let path = decoded_os_path(&path)?;
    let service = state.service();
    let info: RepositoryInfo =
        run_blocking("repository open", move || service.open_repository(&path)).await?;
    register_opened_repository(&state, &app, info).await
}

/// Initializes a new Git repository, registers it and opens its watcher.
///
/// # Errors
///
/// Returns `invalid_path`, `invalid_operation`, `cli_unavailable` or an I/O/Git
/// error when initialization fails.
#[tauri::command]
pub async fn init_repository(
    state: State<'_, AppState>,
    app: AppHandle,
    request: InitRepositoryDto,
) -> Result<RepositoryDto, CommandError> {
    let path = decoded_os_path(&request.path)?;
    let initial_branch = request.initial_branch;
    let service = state.service();
    let info: RepositoryInfo = run_blocking("repository init", move || {
        service.init_repository(&path, initial_branch.as_deref())
    })
    .await?;
    register_opened_repository(&state, &app, info).await
}

/// Clones a Git repository with live progress and cooperative cancellation, then opens it.
///
/// # Errors
///
/// Returns `invalid_remote_url`, `invalid_path`, `cancelled`,
/// `authentication_failed`, `network_error`, `cli_unavailable` or a Git error.
#[tauri::command]
pub async fn clone_repository(
    state: State<'_, AppState>,
    app: AppHandle,
    request: CloneRepositoryDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<RepositoryDto, CommandError> {
    let destination = decoded_os_path(&request.destination)?;
    let core_request = rametto_core::CloneRequest {
        url: request.url,
        destination,
        branch: request.branch,
        depth: request.depth,
    };
    let (job_id, cancel) = state.register_job("clone");
    let _ = on_progress.send(SyncProgressDto {
        job_id: job_id.clone(),
        phase: SyncPhaseDto::Starting,
        message: "clone starting".to_owned(),
        current: None,
        total: None,
        percent: None,
    });
    let service = state.service();
    let job_id_worker = job_id.clone();
    let progress_channel = on_progress.clone();
    let joined = tauri::async_runtime::spawn_blocking(move || {
        let mut forward = |progress: rametto_core::SyncProgress| {
            let _ = progress_channel.send(SyncProgressDto::from_core(&job_id_worker, progress));
        };
        service.clone_repository(&core_request, &cancel, &mut forward)
    })
    .await;
    state.finish_job(&job_id);
    let info = match joined {
        Ok(Ok(info)) => info,
        Ok(Err(error)) => return Err(CommandError::from_engine(error)),
        Err(error) => {
            return Err(CommandError::from_engine(EngineError::Io(
                std::io::Error::other(format!("clone task failed: {error}")),
            )));
        }
    };
    register_opened_repository(&state, &app, info).await
}

async fn register_opened_repository(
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

/// Closes an open repository and releases its filesystem watcher off the IPC thread.
///
/// # Errors
///
/// Returns `unknown_repository` when the identifier is not registered.
#[tauri::command]
pub async fn close_repository(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<(), CommandError> {
    let (removed, watcher) = state.close_repository(&repo_id);
    if !removed {
        return Err(CommandError::unknown_repository(&repo_id));
    }
    if let Some(watcher) = watcher {
        let _ = tauri::async_runtime::spawn_blocking(move || drop(watcher)).await;
    }
    Ok(())
}

/// Reads staged or unstaged working-tree diffs for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository`, `unsupported_operation` for the commit side or
/// an engine error when the diff cannot be read.
#[tauri::command]
pub async fn worktree_diff(
    state: State<'_, AppState>,
    repo_id: String,
    side: DiffSideDto,
) -> Result<WorktreeDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let limits = DiffLimits::default();
    let side = DiffSide::from(side);
    let diff = run_blocking("worktree diff", move || {
        service.worktree_diff(&root, side, &limits)
    })
    .await?;
    Ok(WorktreeDiffDto::from(diff))
}

/// Emits a focus-origin change event covering every repository scope.
///
/// # Errors
///
/// Returns `unknown_repository` when the identifier is not registered.
#[tauri::command]
pub fn focus_repository(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<(), CommandError> {
    let _ = find_repository(&state, &repo_id)?;
    let event = focus_changed_event(repo_id);
    emit_changed(&app, &event);
    Ok(())
}

/// Stages or unstages a file, hunk or selected lines.
///
/// # Errors
///
/// Returns `unknown_repository`, `stale_diff`, `patch_not_supported`,
/// `invalid_operation` or an engine error when the selection cannot be applied.
#[tauri::command]
pub async fn stage_patch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: PatchRequestDto,
) -> Result<(), CommandError> {
    let request = request.into_core()?;
    run_mutation(
        &state,
        &app,
        repo_id,
        "stage patch",
        vec![RepoChangeScope::Status],
        move |service, root| service.stage_patch(&root, &request),
    )
    .await
}

/// Stages all non-conflicted unstaged and untracked working-tree paths.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when the index cannot be updated.
#[tauri::command]
pub async fn stage_all(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "stage all",
        vec![RepoChangeScope::Status],
        move |service, root| service.stage_all(&root),
    )
    .await
}

/// Unstages all non-conflicted staged paths back to `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when the index cannot be updated.
#[tauri::command]
pub async fn unstage_all(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "unstage all",
        vec![RepoChangeScope::Status],
        move |service, root| service.unstage_all(&root),
    )
    .await
}

/// Stages the selected non-conflicted unstaged or untracked paths.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path` or an engine error when the
/// index cannot be updated.
#[tauri::command]
pub async fn stage_paths(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    paths: Vec<RawPathDto>,
) -> Result<(), CommandError> {
    let mut decoded = Vec::with_capacity(paths.len());
    for path in paths {
        decoded.push(path.decode()?);
    }
    run_mutation(
        &state,
        &app,
        repo_id,
        "stage paths",
        vec![RepoChangeScope::Status],
        move |service, root| service.stage_paths(&root, &decoded),
    )
    .await
}

/// Unstages the selected non-conflicted staged paths back to `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path` or an engine error when the
/// index cannot be updated.
#[tauri::command]
pub async fn unstage_paths(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    paths: Vec<RawPathDto>,
) -> Result<(), CommandError> {
    let mut decoded = Vec::with_capacity(paths.len());
    for path in paths {
        decoded.push(path.decode()?);
    }
    run_mutation(
        &state,
        &app,
        repo_id,
        "unstage paths",
        vec![RepoChangeScope::Status],
        move |service, root| service.unstage_paths(&root, &decoded),
    )
    .await
}

/// Discards unstaged changes or removes untracked files for the selected paths.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation` or an
/// engine error when any path cannot be discarded.
#[tauri::command]
pub async fn discard_paths(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    paths: Vec<RawPathDto>,
) -> Result<(), CommandError> {
    let mut decoded = Vec::with_capacity(paths.len());
    for path in paths {
        decoded.push(path.decode()?);
    }
    run_mutation(
        &state,
        &app,
        repo_id,
        "discard paths",
        vec![RepoChangeScope::Status],
        move |service, root| service.discard_paths(&root, &decoded),
    )
    .await
}

/// Discards unstaged changes for a path or removes an untracked file.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_operation` or an engine error when
/// the path cannot be restored.
#[tauri::command]
pub async fn discard_changes(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    path: RawPathDto,
) -> Result<(), CommandError> {
    let path = path.decode()?;
    run_mutation(
        &state,
        &app,
        repo_id,
        "discard changes",
        vec![RepoChangeScope::Status],
        move |service, root| service.discard_changes(&root, &path),
    )
    .await
}

/// Creates a commit from the index or amends `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_operation`, `nothing_to_commit`,
/// `identity_missing`, `hook_failed` or an engine error when the commit fails.
#[tauri::command]
pub async fn commit(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: CommitRequestDto,
) -> Result<CommitSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_mutation(
        &state,
        &app,
        repo_id,
        "commit",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
        ],
        move |service, root| service.commit(&root, &request),
    )
    .await?;
    Ok(CommitSummaryDto::from(summary))
}

/// Creates a local branch at a commit or `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository`, reference errors or an engine error.
#[tauri::command]
pub async fn create_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: CreateBranchDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "create branch",
        vec![RepoChangeScope::Head, RepoChangeScope::Refs],
        move |service, root| {
            service.create_branch(&root, &request.name, request.target_oid.as_deref())
        },
    )
    .await
}

/// Renames an existing local branch.
///
/// # Errors
///
/// Returns `unknown_repository`, reference errors or an engine error.
#[tauri::command]
pub async fn rename_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: RenameBranchDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "rename branch",
        vec![RepoChangeScope::Head, RepoChangeScope::Refs],
        move |service, root| service.rename_branch(&root, &request.old_name, &request.new_name),
    )
    .await
}

/// Deletes a local branch.
///
/// # Errors
///
/// Returns `unknown_repository`, reference errors or an engine error.
#[tauri::command]
pub async fn delete_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    name: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "delete branch",
        vec![RepoChangeScope::Head, RepoChangeScope::Refs],
        move |service, root| service.delete_branch(&root, &name),
    )
    .await
}

/// Checks out an existing local branch.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found`,
/// `checkout_conflict` or an engine error.
#[tauri::command]
pub async fn checkout_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    name: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "checkout branch",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.checkout_branch(&root, &name),
    )
    .await
}

/// Creates a lightweight or annotated tag.
///
/// # Errors
///
/// Returns `unknown_repository`, reference errors or an engine error.
#[tauri::command]
pub async fn create_tag(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: CreateTagDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "create tag",
        vec![RepoChangeScope::Refs],
        move |service, root| {
            service.create_tag(
                &root,
                &request.name,
                request.target_oid.as_deref(),
                request.message.as_deref(),
            )
        },
    )
    .await
}

/// Deletes an existing tag.
///
/// # Errors
///
/// Returns `unknown_repository`, reference errors or an engine error.
#[tauri::command]
pub async fn delete_tag(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    name: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "delete tag",
        vec![RepoChangeScope::Refs],
        move |service, root| service.delete_tag(&root, &name),
    )
    .await
}

/// Lists stashed states for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when the stash list fails.
#[tauri::command]
pub async fn stash_list(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Vec<StashEntryDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let entries = run_blocking("stash list", move || service.stash_list(&root)).await?;
    Ok(entries.into_iter().map(StashEntryDto::from).collect())
}

/// Reads the commit metadata and per-file diff for a stash entry.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found` or an engine error when
/// the stash diff cannot be read.
#[tauri::command]
pub async fn stash_diff(
    state: State<'_, AppState>,
    repo_id: String,
    index: u32,
) -> Result<CommitDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let limits = DiffLimits::default();
    let diff = run_blocking("stash diff", move || {
        service.stash_diff(&root, index, &limits)
    })
    .await?;
    Ok(CommitDiffDto::from(diff))
}

/// Opens the repository root in the first available terminal emulator.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path` or `invalid_operation` when no
/// terminal emulator can be launched.
#[tauri::command]
pub async fn open_in_terminal(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    run_blocking("open in terminal", move || {
        crate::external::open_in_terminal(&root)
    })
    .await
}

/// Opens the repository root or a relative file inside it in an external editor.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path` or `invalid_operation` when the
/// editor cannot be launched.
#[tauri::command]
pub async fn open_in_editor(
    state: State<'_, AppState>,
    repo_id: String,
    path: Option<RawPathDto>,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let decoded = path.map(|raw| raw.decode()).transpose()?;
    run_blocking("open in editor", move || {
        crate::external::open_in_editor(&root, decoded.as_ref())
    })
    .await
}

/// Reveals the repository root or a file's parent directory in the file manager.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path` or `invalid_operation` when the
/// file manager cannot be launched.
#[tauri::command]
pub async fn reveal_in_file_manager(
    state: State<'_, AppState>,
    repo_id: String,
    path: Option<RawPathDto>,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let decoded = path.map(|raw| raw.decode()).transpose()?;
    run_blocking("reveal in file manager", move || {
        crate::external::reveal_in_file_manager(&root, decoded.as_ref())
    })
    .await
}

/// Pushes working-tree changes to the stash stack.
///
/// # Errors
///
/// Returns `unknown_repository`, `stash_empty` or an engine error.
#[tauri::command]
pub async fn stash_push(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: StashPushDto,
) -> Result<(), CommandError> {
    let request = request.into_core()?;
    run_mutation(
        &state,
        &app,
        repo_id,
        "stash push",
        vec![
            RepoChangeScope::Status,
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Stash,
        ],
        move |service, root| service.stash_push(&root, &request),
    )
    .await
}

/// Applies a stash entry without removing it from the stack.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found`,
/// `checkout_conflict` or an engine error.
#[tauri::command]
pub async fn stash_apply(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    index: u32,
) -> Result<(), CommandError> {
    let result = run_mutation(
        &state,
        &app,
        repo_id.clone(),
        "stash apply",
        vec![RepoChangeScope::Status, RepoChangeScope::Stash],
        move |service, root| service.stash_apply(&root, index),
    )
    .await;
    if matches!(&result, Err(err) if err.code == crate::error::CommandErrorCode::UnresolvedConflicts)
    {
        emit_changed(
            &app,
            &RepoChangedEvent {
                repo_id,
                scopes: vec![RepoChangeScope::Status, RepoChangeScope::Stash],
                origin: RepoChangeOrigin::Operation,
            },
        );
    }
    result
}

/// Applies and removes a stash entry.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found`,
/// `checkout_conflict` or an engine error.
#[tauri::command]
pub async fn stash_pop(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    index: u32,
) -> Result<(), CommandError> {
    let result = run_mutation(
        &state,
        &app,
        repo_id.clone(),
        "stash pop",
        vec![
            RepoChangeScope::Status,
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Stash,
        ],
        move |service, root| service.stash_pop(&root, index),
    )
    .await;
    if matches!(&result, Err(err) if err.code == crate::error::CommandErrorCode::UnresolvedConflicts)
    {
        emit_changed(
            &app,
            &RepoChangedEvent {
                repo_id,
                scopes: vec![RepoChangeScope::Status, RepoChangeScope::Stash],
                origin: RepoChangeOrigin::Operation,
            },
        );
    }
    result
}

/// Drops a stash entry from the stack.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found` or an engine error.
#[tauri::command]
pub async fn stash_drop(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    index: u32,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "stash drop",
        vec![RepoChangeScope::Stash],
        move |service, root| service.stash_drop(&root, index),
    )
    .await
}

/// Loads one file's diff with raised bounded limits for explicit expansion.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_operation`, `object_not_found`,
/// `stale_diff` or an engine error when the full diff cannot be read.
#[tauri::command]
pub async fn load_full_file_diff(
    state: State<'_, AppState>,
    repo_id: String,
    side: DiffSideDto,
    oid: Option<String>,
    path: RawPathDto,
) -> Result<FileDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let path = path.decode()?;
    let side = DiffSide::from(side);
    let service = state.service();
    let file = run_blocking("full file diff", move || {
        service.full_file_diff(&root, side, oid.as_deref(), &path)
    })
    .await?;
    Ok(FileDiffDto::from(file))
}

/// Lists configured Git remotes for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when remotes cannot be read.
#[tauri::command]
pub async fn repository_remotes(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Vec<RemoteDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let remotes = run_blocking("repository remotes", move || service.remotes(&root)).await?;
    Ok(remotes.into_iter().map(RemoteDto::from).collect())
}

/// Adds a new Git remote.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_remote_name`, `invalid_remote_url`,
/// `remote_exists` or an engine error.
#[tauri::command]
pub async fn add_remote(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: AddRemoteDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "add remote",
        vec![RepoChangeScope::Config, RepoChangeScope::Refs],
        move |service, root| service.add_remote(&root, &request.name, &request.url),
    )
    .await
}

/// Renames an existing Git remote.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_remote_name`, `remote_not_found`,
/// `remote_exists` or an engine error.
#[tauri::command]
pub async fn rename_remote(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: RenameRemoteDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "rename remote",
        vec![
            RepoChangeScope::Config,
            RepoChangeScope::Refs,
            RepoChangeScope::Head,
        ],
        move |service, root| service.rename_remote(&root, &request.old_name, &request.new_name),
    )
    .await
}

/// Removes an existing Git remote.
///
/// # Errors
///
/// Returns `unknown_repository`, `remote_not_found` or an engine error.
#[tauri::command]
pub async fn remove_remote(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    name: String,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "remove remote",
        vec![
            RepoChangeScope::Config,
            RepoChangeScope::Refs,
            RepoChangeScope::Head,
        ],
        move |service, root| service.remove_remote(&root, &name),
    )
    .await
}

/// Updates the fetch or push URL of an existing remote.
///
/// # Errors
///
/// Returns `unknown_repository`, `remote_not_found`, `invalid_remote_url` or an
/// engine error.
#[tauri::command]
pub async fn set_remote_url(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: SetRemoteUrlDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "set remote url",
        vec![RepoChangeScope::Config],
        move |service, root| {
            service.set_remote_url(&root, &request.name, &request.url, request.push)
        },
    )
    .await
}

/// Sets or clears the upstream tracking branch for a local branch.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_reference_name`,
/// `reference_not_found` or an engine error.
#[tauri::command]
pub async fn set_upstream(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: SetUpstreamDto,
) -> Result<(), CommandError> {
    run_mutation(
        &state,
        &app,
        repo_id,
        "set upstream",
        vec![
            RepoChangeScope::Config,
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
        ],
        move |service, root| {
            service.set_upstream(&root, &request.branch, request.upstream.as_deref())
        },
    )
    .await
}

/// Fetches objects and references from one or all remotes with live progress.
///
/// # Errors
///
/// Returns `unknown_repository`, `remote_not_found`, `authentication_failed`,
/// `network_error`, `cancelled` or an engine error.
#[tauri::command]
pub async fn fetch_remote(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: FetchRequestDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<SyncSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_sync_job(
        &state,
        &app,
        repo_id,
        "fetch",
        vec![RepoChangeScope::Refs, RepoChangeScope::Head],
        on_progress,
        move |service, root, cancel, progress| service.fetch(&root, &request, cancel, progress),
    )
    .await?;
    Ok(SyncSummaryDto::from(summary))
}

/// Pulls changes into the current branch with live progress.
///
/// # Errors
///
/// Returns `unknown_repository`, `no_upstream`, `authentication_failed`,
/// `network_error`, `non_fast_forward`, `checkout_conflict`, `cancelled` or an
/// engine error.
#[tauri::command]
pub async fn pull_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: PullRequestDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<SyncSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_sync_job(
        &state,
        &app,
        repo_id,
        "pull",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        on_progress,
        move |service, root, cancel, progress| service.pull(&root, &request, cancel, progress),
    )
    .await?;
    Ok(SyncSummaryDto::from(summary))
}

/// Pushes a local branch to a remote with live progress.
///
/// # Errors
///
/// Returns `unknown_repository`, `no_upstream`, `authentication_failed`,
/// `network_error`, `non_fast_forward`, `cancelled` or an engine error.
#[tauri::command]
pub async fn push_branch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: PushRequestDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<SyncSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_sync_job(
        &state,
        &app,
        repo_id,
        "push",
        vec![RepoChangeScope::Head, RepoChangeScope::Refs],
        on_progress,
        move |service, root, cancel, progress| service.push(&root, &request, cancel, progress),
    )
    .await?;
    Ok(SyncSummaryDto::from(summary))
}

/// Requests cooperative cancellation of a running background job.
///
/// # Errors
///
/// Returns a structured error only on unexpected failures.
#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, job_id: String) -> Result<bool, CommandError> {
    Ok(state.cancel_job(&job_id))
}

/// Merges a branch, tag or commit into the current branch.
///
/// # Errors
///
/// Returns `unknown_repository`, `operation_in_progress`, `dirty_working_tree`,
/// `non_fast_forward` or an engine error when the merge fails.
#[tauri::command]
pub async fn merge_ref(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: MergeRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "merge",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.merge(&root, &request),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Rebases the current branch onto another ref or commit.
///
/// # Errors
///
/// Returns `unknown_repository`, `operation_in_progress`, `dirty_working_tree`
/// or an engine error when the rebase fails.
#[tauri::command]
pub async fn rebase_onto(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: RebaseRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "rebase",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.rebase(&root, &request),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Cherry-picks a commit onto `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository`, `operation_in_progress`, `dirty_working_tree`
/// or an engine error when cherry-pick fails.
#[tauri::command]
pub async fn cherry_pick_commit(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: CherryPickRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "cherry-pick",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.cherry_pick(&root, &request),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Reverts a commit on top of `HEAD`.
///
/// # Errors
///
/// Returns `unknown_repository`, `operation_in_progress`, `dirty_working_tree`
/// or an engine error when revert fails.
#[tauri::command]
pub async fn revert_commit(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: RevertRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "revert",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.revert(&root, &request),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Continues the currently active history operation.
///
/// # Errors
///
/// Returns `unknown_repository`, `no_operation_in_progress`,
/// `unresolved_conflicts` or an engine error.
#[tauri::command]
pub async fn continue_operation(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<HistoryOperationResultDto, CommandError> {
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "continue operation",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.continue_operation(&root),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Aborts the currently active history operation.
///
/// # Errors
///
/// Returns `unknown_repository`, `no_operation_in_progress` or an engine error.
#[tauri::command]
pub async fn abort_operation(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<HistoryOperationResultDto, CommandError> {
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "abort operation",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.abort_operation(&root),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Skips the current commit in an active rebase, cherry-pick, or revert.
///
/// # Errors
///
/// Returns `unknown_repository`, `no_operation_in_progress`,
/// `invalid_operation` or an engine error.
#[tauri::command]
pub async fn skip_operation(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<HistoryOperationResultDto, CommandError> {
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "skip operation",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.skip_operation(&root),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Resets `HEAD` to a target commit with `soft`, `mixed`, or `hard` mode.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found` or an engine error.
#[tauri::command]
pub async fn reset_head(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: ResetRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "reset",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.reset(&root, &request),
    )
    .await?;
    Ok(HistoryOperationResultDto::from(result))
}

/// Reads the `HEAD` reflog entries newest-first.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when reflog cannot be read.
#[tauri::command]
pub async fn repository_reflog(
    state: State<'_, AppState>,
    repo_id: String,
    limit: Option<u32>,
) -> Result<Vec<ReflogEntryDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let entries = run_blocking("repository reflog", move || service.reflog(&root, limit)).await?;
    Ok(entries.into_iter().map(ReflogEntryDto::from).collect())
}

/// Inspects index stages and working-tree content for a conflicted file.
///
/// # Errors
///
/// Returns `unknown_repository`, `conflict_not_found`, `invalid_path` or an
/// engine error.
#[tauri::command]
pub async fn conflict_file(
    state: State<'_, AppState>,
    repo_id: String,
    path: RawPathDto,
) -> Result<ConflictFileDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let raw_path = path.decode()?;
    let service = state.service();
    let file = run_blocking("conflict file", move || {
        service.conflict_file(&root, &raw_path)
    })
    .await?;
    Ok(ConflictFileDto::from(file))
}

/// Resolves a conflicted file using the requested strategy.
///
/// # Errors
///
/// Returns `unknown_repository`, `conflict_not_found`, `invalid_path` or an
/// engine error.
#[tauri::command]
pub async fn resolve_conflict(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: ResolveConflictRequestDto,
) -> Result<(), CommandError> {
    let request = request.into_core()?;
    run_mutation(
        &state,
        &app,
        repo_id,
        "resolve conflict",
        vec![RepoChangeScope::Status, RepoChangeScope::Operations],
        move |service, root| service.resolve_conflict(&root, &request),
    )
    .await
}

/// Searches references and commit history for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when search fails.
#[tauri::command]
pub async fn search_repository(
    state: State<'_, AppState>,
    repo_id: String,
    query: String,
    offset: u32,
    limit: u32,
) -> Result<SearchPageDto, CommandError> {
    let repository = find_repository(&state, &repo_id)?;
    let root = repository.root.clone();
    let cancel = repository.begin_search();
    let service = state.service();
    let page = run_blocking("repository search", move || {
        service.search_cancellable(&root, &query, offset, limit, &cancel)
    })
    .await?;
    Ok(SearchPageDto::from(page))
}

/// Reads persisted UI preferences.
///
/// # Errors
///
/// Returns a structured error if the settings cannot be read.
#[tauri::command]
pub fn load_app_settings(state: State<'_, AppState>) -> Result<AppSettingsDto, CommandError> {
    Ok(app_settings_dto(&state.settings()))
}

/// Normalizes and persists UI preferences.
///
/// # Errors
///
/// Returns a structured error if the settings cannot be normalized.
#[tauri::command]
pub async fn save_app_settings(
    state: State<'_, AppState>,
    settings: AppSettingsDto,
) -> Result<AppSettingsDto, CommandError> {
    let locale = settings.locale.map(|value| value.as_str().to_owned());
    let theme = settings.theme.map(|value| value.as_str().to_owned());
    let density = settings.density.map(|value| value.as_str().to_owned());
    let palette = settings.palette.map(|value| value.as_str().to_owned());
    let updated = state
        .save_preferences_persisted(PreferencesUpdate {
            locale,
            theme,
            density,
            palette,
            check_for_updates: settings.check_for_updates,
            inspector_layout: settings
                .inspector_layout
                .map(|value| value.as_str().to_owned()),
            sidebar_width: settings.sidebar_width,
            graph_split_pct: settings.graph_split_pct,
        })
        .await;
    Ok(app_settings_dto(&updated))
}

/// Returns a snapshot of local diagnostic logs, crash status and channel info.
///
/// # Errors
///
/// Returns a structured error if diagnostics cannot be assembled.
#[tauri::command]
pub fn diagnostics_summary(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<DiagnosticsSummaryDto, CommandError> {
    let logger = state.logger();
    let default_export_path = crate::diagnostics::default_export_path(&[
        app.path().document_dir().ok(),
        app.path().download_dir().ok(),
        app.path().home_dir().ok(),
        logger.log_dir(),
    ])
    .to_string_lossy()
    .into_owned();
    Ok(DiagnosticsSummaryDto {
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        os: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
        channel: crate::updates::detect_channel().into(),
        log_dir: logger
            .log_dir()
            .map(|dir| dir.to_string_lossy().into_owned()),
        default_export_path,
        telemetry_enabled: false,
        entries: logger.entries().into_iter().map(Into::into).collect(),
        last_crash: logger.read_last_crash().map(Into::into),
    })
}

/// Writes a sanitized local diagnostic report to `path`.
///
/// # Errors
///
/// Returns an I/O error if the destination cannot be written.
#[tauri::command]
pub async fn export_diagnostics_report(
    state: State<'_, AppState>,
    path: String,
) -> Result<(), CommandError> {
    let trimmed = path.trim().to_owned();
    if trimmed.is_empty() {
        return Err(CommandError::from_engine(EngineError::InvalidPath(
            "report destination path is empty".to_owned(),
        )));
    }
    let logger = state.logger();
    let channel = crate::updates::detect_channel().display_label().to_owned();
    run_blocking("export diagnostics report", move || {
        logger
            .export_report(
                std::path::Path::new(&trimmed),
                env!("CARGO_PKG_VERSION"),
                &channel,
            )
            .map_err(EngineError::Io)
    })
    .await
}

/// Clears in-memory diagnostic entries and removes local log and crash files.
///
/// # Errors
///
/// Returns an I/O error if existing log files cannot be removed.
#[tauri::command]
pub async fn clear_diagnostics_log(state: State<'_, AppState>) -> Result<(), CommandError> {
    let logger = state.logger();
    run_blocking("clear diagnostics log", move || {
        logger.clear().map_err(EngineError::Io)
    })
    .await
}

/// Performs a channel-aware, opt-in update check without unsolicited network calls.
///
/// # Errors
///
/// Returns a structured error if the check task fails.
#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateStatusDto, CommandError> {
    let result = run_blocking("check for updates", || {
        Ok(crate::updates::check_for_updates(env!("CARGO_PKG_VERSION")))
    })
    .await?;
    Ok(result.into())
}

/// Reads the persisted repository session.
///
/// # Errors
///
/// Returns a structured error if the session cannot be read.
#[tauri::command]
pub fn load_session(state: State<'_, AppState>) -> Result<SessionDto, CommandError> {
    Ok(session_dto(&state.session()))
}

/// Normalizes and persists the repository session.
///
/// # Errors
///
/// Returns a structured error if the session cannot be normalized.
#[tauri::command]
pub async fn save_session(
    state: State<'_, AppState>,
    session: SessionDto,
) -> Result<SessionDto, CommandError> {
    let session = Session {
        schema_version: SESSION_SCHEMA_VERSION,
        tabs: session
            .tabs
            .into_iter()
            .map(|tab| SessionTab {
                path: tab.path,
                name: tab.name,
            })
            .collect(),
        active_path: session.active_path,
    };
    let saved = state.save_session_persisted(session).await;
    Ok(session_dto(&saved))
}

/// Reads `HEAD` and in-progress operation state for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when state cannot be read.
#[tauri::command]
pub async fn repository_state(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<RepositoryStateDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let result = run_blocking("repository state", move || service.repository_state(&root)).await?;
    Ok(RepositoryStateDto::from(result))
}

/// Lists references of an open repository in stable order.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when refs cannot be read.
#[tauri::command]
pub async fn repository_refs(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Vec<RepositoryRefDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let refs = run_blocking("repository refs", move || service.refs(&root)).await?;
    Ok(refs.into_iter().map(RepositoryRefDto::from).collect())
}

/// Reads working-tree and index status for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when status cannot be read.
#[tauri::command]
pub async fn repository_status(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<RepositoryStatusDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let status = run_blocking("repository status", move || service.status(&root)).await?;
    Ok(RepositoryStatusDto::from(status))
}

/// Reads one paginated commit log page for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_cursor` or an engine error when the
/// history cannot be read.
#[tauri::command]
pub async fn repository_log(
    state: State<'_, AppState>,
    repo_id: String,
    cursor: Option<String>,
    limit: Option<u32>,
    scope: Option<LogScopeDto>,
) -> Result<CommitLogPageDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let log_scope = scope.map_or(rametto_core::LogScope::All, Into::into);
    let page = run_blocking("repository log", move || {
        service.log(&root, cursor.as_deref(), limit, log_scope)
    })
    .await?;
    Ok(CommitLogPageDto::from(page))
}

/// Reads commit metadata and its diff against the first parent.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_object_id`, `object_not_found` or an
/// engine error when the diff cannot be read.
#[tauri::command]
pub async fn commit_diff(
    state: State<'_, AppState>,
    repo_id: String,
    oid: String,
) -> Result<CommitDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let limits = DiffLimits::default();
    let diff = run_blocking("commit diff", move || {
        service.commit_diff(&root, &oid, &limits)
    })
    .await?;
    Ok(CommitDiffDto::from(diff))
}

/// Settle window during which watcher events stay suppressed after a mutation.
const MUTATION_SETTLE: Duration = Duration::from_millis(400);

async fn run_mutation<T, F>(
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

async fn run_sync_job<F>(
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

fn open_repository_root(
    state: &State<'_, AppState>,
    repo_id: &str,
) -> Result<PathBuf, CommandError> {
    find_repository(state, repo_id).map(|repository| repository.root)
}

fn emit_changed(app: &AppHandle, event: &RepoChangedEvent) {
    if let Err(error) = event.emit(app) {
        eprintln!("rametto: failed to emit repository change event: {error}");
    }
}

fn focus_changed_event(repo_id: String) -> RepoChangedEvent {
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

fn app_settings_dto(settings: &Settings) -> AppSettingsDto {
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

fn session_dto(session: &Session) -> SessionDto {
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

fn find_repository(state: &AppState, repo_id: &str) -> Result<OpenRepository, CommandError> {
    state
        .repository(repo_id)
        .ok_or_else(|| CommandError::unknown_repository(repo_id))
}

fn repository_dto(repository: &OpenRepository) -> RepositoryDto {
    let root = RawPath::from_os_path(&repository.root);
    RepositoryDto {
        repo_id: repository.repo_id.clone(),
        name: repository.name.clone(),
        root: RawPathDto::from(&root),
    }
}

fn recent_repository_dto(entry: RecentRepository) -> RecentRepositoryDto {
    let path = RawPath::from_bytes(entry.path.into_bytes());
    RecentRepositoryDto {
        path: RawPathDto::from(&path),
        name: entry.name,
        last_opened_at: entry.last_opened_at,
    }
}

fn decoded_os_path(path: &RawPathDto) -> Result<PathBuf, CommandError> {
    let raw = path.decode()?;
    Ok(PathBuf::from(os_string_from_bytes(raw.as_bytes())))
}

async fn run_blocking<T, F>(label: &'static str, operation: F) -> Result<T, CommandError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, EngineError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| CommandError::internal(format!("{label} task failed: {error}")))?
        .map_err(CommandError::from_engine)
}

fn current_unix_seconds() -> i64 {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs());
    i64::try_from(seconds).unwrap_or(i64::MAX)
}

impl From<EngineAvailability> for EngineAvailabilityDto {
    fn from(availability: EngineAvailability) -> Self {
        Self {
            backend: BackendDto::from(availability.backend),
            available: availability.available,
            version: availability.version,
        }
    }
}

impl From<BackendKind> for BackendDto {
    fn from(backend: BackendKind) -> Self {
        match backend {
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
