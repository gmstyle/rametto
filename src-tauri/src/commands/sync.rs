use super::*;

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

/// Pushes one tag or all local tags to one or all remotes with live progress.
///
/// # Errors
///
/// Returns `unknown_repository`, `reference_not_found`, `remote_not_found`,
/// `authentication_failed`, `network_error`, `cancelled` or an engine error.
#[tauri::command]
pub async fn push_tags(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: crate::dto::PushTagsRequestDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<SyncSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_sync_job(
        &state,
        &app,
        repo_id,
        "push tags",
        vec![RepoChangeScope::Refs],
        on_progress,
        move |service, root, cancel, progress| service.push_tags(&root, &request, cancel, progress),
    )
    .await?;
    Ok(SyncSummaryDto::from(summary))
}

/// Deletes a branch or tag on a remote with live progress.
///
/// # Errors
///
/// Returns `unknown_repository`, `remote_not_found`, `invalid_reference_name`,
/// `authentication_failed`, `network_error`, `cancelled` or an engine error.
#[tauri::command]
pub async fn delete_remote_ref(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: crate::dto::DeleteRemoteRefRequestDto,
    on_progress: tauri::ipc::Channel<SyncProgressDto>,
) -> Result<SyncSummaryDto, CommandError> {
    let request = request.into();
    let summary = run_sync_job(
        &state,
        &app,
        repo_id,
        "delete remote ref",
        vec![RepoChangeScope::Refs, RepoChangeScope::Head],
        on_progress,
        move |service, root, cancel, progress| {
            service.delete_remote_ref(&root, &request, cancel, progress)
        },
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
