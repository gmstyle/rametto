use super::*;
use crate::dto::{
    CommitFilterRequestDto, CommitSignatureDto, FilteredCommitsPageDto, RepositoryGitConfigDto,
    UpdateRepositoryGitConfigDto,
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

/// Filters commit history by text, author, pathspec, and pickaxe (`-S`) with
/// cooperative cancellation.
///
/// # Errors
///
/// Returns `unknown_repository`, `cancelled`, `invalid_path`,
/// `invalid_operation`, `cli_unavailable`, or a Git error.
#[tauri::command]
pub async fn filter_commits(
    state: State<'_, AppState>,
    repo_id: String,
    request: CommitFilterRequestDto,
) -> Result<FilteredCommitsPageDto, CommandError> {
    let repository = find_repository(&state, &repo_id)?;
    let root = repository.root.clone();
    let cancel = repository.begin_filter();
    let core_query = rametto_core::CommitFilterQuery::from(request);
    let service = state.service();
    let page = run_blocking("filter commits", move || {
        service.filter_commits_cancellable(&root, &core_query, &cancel)
    })
    .await?;
    Ok(FilteredCommitsPageDto::from(page))
}

/// Cancels any active commit-filter scan for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository` when the identifier is not registered.
#[tauri::command]
pub fn cancel_commit_filter(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<(), CommandError> {
    let repository = find_repository(&state, &repo_id)?;
    repository.cancel_filter();
    Ok(())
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

/// Opens an external `https://` URL in the system default browser.
///
/// # Errors
///
/// Returns `invalid_remote_url` for non-HTTPS or malformed URLs, or
/// `invalid_operation` when the browser launcher cannot start.
#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), CommandError> {
    run_blocking("open external url", move || {
        crate::external::open_external_url(&url)
    })
    .await
}

/// Reads and verifies the cryptographic signature (if any) of a single commit.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_object_id`, `cli_unavailable` or an engine error.
#[tauri::command]
pub async fn commit_signature(
    state: State<'_, AppState>,
    repo_id: String,
    oid: String,
) -> Result<CommitSignatureDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let signature = run_blocking("commit signature", move || {
        service.commit_signature(&root, &oid)
    })
    .await?;
    Ok(CommitSignatureDto::from(signature))
}

/// Reads local and effective Git identity and signing configuration for a repository.
///
/// # Errors
///
/// Returns `unknown_repository`, `cli_unavailable` or an engine error.
#[tauri::command]
pub async fn repository_git_config(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<RepositoryGitConfigDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let config = run_blocking("repository git config", move || {
        service.repository_git_config(&root)
    })
    .await?;
    Ok(RepositoryGitConfigDto::from(config))
}

/// Updates Git identity and signing configuration in local or global scope.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_operation`, `cli_unavailable` or an engine error.
#[tauri::command]
pub async fn update_repository_git_config(
    state: State<'_, AppState>,
    repo_id: String,
    request: UpdateRepositoryGitConfigDto,
) -> Result<RepositoryGitConfigDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let request = request.into();
    let config = run_blocking("update repository git config", move || {
        service.update_repository_git_config(&root, &request)
    })
    .await?;
    Ok(RepositoryGitConfigDto::from(config))
}
