use super::*;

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

/// Reads the aggregated diff between two resolved revisions (`base_ref` -> `head_ref`).
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_reference_name`, `reference_not_found`
/// or an engine error when either revision cannot be resolved or read.
#[tauri::command]
pub async fn compare_revisions(
    state: State<'_, AppState>,
    repo_id: String,
    base_ref: String,
    head_ref: String,
) -> Result<RangeDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let limits = DiffLimits::default();
    let diff = run_blocking("compare revisions", move || {
        service.compare_revisions(&root, &base_ref, &head_ref, &limits)
    })
    .await?;
    Ok(RangeDiffDto::from(diff))
}

/// Loads one file's diff from a revision comparison with raised bounded limits.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_reference_name`, `reference_not_found`,
/// `object_not_found` or an engine error when the full diff cannot be read.
#[tauri::command]
pub async fn load_full_compare_file_diff(
    state: State<'_, AppState>,
    repo_id: String,
    base_ref: String,
    head_ref: String,
    path: RawPathDto,
) -> Result<FileDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let path = path.decode()?;
    let service = state.service();
    let file = run_blocking("full compare file diff", move || {
        service.full_compare_file_diff(&root, &base_ref, &head_ref, &path)
    })
    .await?;
    Ok(FileDiffDto::from(file))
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

/// Reads paginated history for a single file, following renames.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation`,
/// `cli_unavailable` or an engine error when history cannot be read.
#[tauri::command]
pub async fn file_history(
    state: State<'_, AppState>,
    repo_id: String,
    path: RawPathDto,
    revision: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<FileHistoryPageDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let path = path.decode()?;
    let service = state.service();
    let limit = limit.unwrap_or(rametto_core::DEFAULT_FILE_HISTORY_LIMIT);
    let offset = offset.unwrap_or(0);
    let page = run_blocking("file history", move || {
        service.file_history(&root, &path, revision.as_deref(), limit, offset)
    })
    .await?;
    Ok(FileHistoryPageDto::from(page))
}

/// Reads the diff of a single file within a commit against its first parent.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_object_id`, `object_not_found`,
/// `cli_unavailable` or an engine error when the diff cannot be read.
#[tauri::command]
pub async fn file_commit_diff(
    state: State<'_, AppState>,
    repo_id: String,
    oid: String,
    path: RawPathDto,
) -> Result<FileDiffDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let path = path.decode()?;
    let service = state.service();
    let limits = DiffLimits::default();
    let file = run_blocking("file commit diff", move || {
        service.file_commit_diff(&root, &oid, &path, &limits)
    })
    .await?;
    Ok(FileDiffDto::from(file))
}

/// Computes line-level blame annotations for a tracked file.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `object_not_found`,
/// `invalid_operation`, `cli_unavailable` or an engine error on failure.
#[tauri::command]
pub async fn file_blame(
    state: State<'_, AppState>,
    repo_id: String,
    path: RawPathDto,
    revision: Option<String>,
) -> Result<FileBlameDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let path = path.decode()?;
    let service = state.service();
    let blame = run_blocking("file blame", move || {
        service.file_blame(&root, &path, revision.as_deref())
    })
    .await?;
    Ok(FileBlameDto::from(blame))
}
