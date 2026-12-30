use super::*;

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

/// Loads the read-only snapshot used to populate the visual interactive rebase dialog.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_object_id`, `reference_not_found`,
/// `invalid_operation`, `cli_unavailable` or an engine error.
#[tauri::command]
pub async fn interactive_rebase_plan(
    state: State<'_, AppState>,
    repo_id: String,
    base_oid: String,
) -> Result<InteractiveRebasePlanDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let plan = run_blocking("interactive rebase plan", move || {
        service.interactive_rebase_plan(&root, &base_oid)
    })
    .await?;
    Ok(InteractiveRebasePlanDto::from(plan))
}

/// Executes a visual interactive rebase on top of `request.base_oid`.
///
/// # Errors
///
/// Returns `unknown_repository`, `operation_in_progress`, `invalid_object_id`,
/// `invalid_operation`, `cli_unavailable` or an engine error.
#[tauri::command]
pub async fn interactive_rebase(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: InteractiveRebaseRequestDto,
) -> Result<HistoryOperationResultDto, CommandError> {
    let request = request.into();
    let result = run_mutation(
        &state,
        &app,
        repo_id,
        "interactive rebase",
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ],
        move |service, root| service.interactive_rebase(&root, &request),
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
