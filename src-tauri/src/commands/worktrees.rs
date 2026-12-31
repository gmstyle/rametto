use std::path::PathBuf;

use rametto_core::{EngineError, SubmoduleStatusKind, os_string_from_bytes};
use tauri::{AppHandle, State};

use crate::{
    dto::{
        AddWorktreeRequestDto, ExternalDirectoryTargetDto, LockWorktreeRequestDto, RawPathDto,
        RemoveWorktreeRequestDto, RepoChangeOrigin, RepoChangeScope, RepoChangedEvent,
        SubmoduleInfoDto, UpdateSubmodulesRequestDto, WorktreeInfoDto,
    },
    error::CommandError,
    state::AppState,
};

use super::{emit_changed, open_repository_root, run_blocking};

fn emit_operation_change(app: &AppHandle, repo_id: &str, scopes: Vec<RepoChangeScope>) {
    emit_changed(
        app,
        &RepoChangedEvent {
            repo_id: repo_id.to_owned(),
            scopes,
            origin: RepoChangeOrigin::Operation,
        },
    );
}

/// Lists the main and linked worktrees for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn repository_worktrees(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Vec<WorktreeInfoDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let list = run_blocking("list worktrees", move || service.list_worktrees(&root)).await?;
    Ok(list.into_iter().map(WorktreeInfoDto::from).collect())
}

/// Creates a new linked worktree and returns its metadata.
///
/// # Errors
///
/// Returns `unknown_repository`, validation errors, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn add_worktree(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: AddWorktreeRequestDto,
) -> Result<WorktreeInfoDto, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let core_request = request.into_core()?;
    let service = state.service();
    let created = run_blocking("add worktree", move || {
        service.add_worktree(&root, &core_request)
    })
    .await?;
    emit_operation_change(
        &app,
        &repo_id,
        vec![RepoChangeScope::Refs, RepoChangeScope::Config],
    );
    Ok(WorktreeInfoDto::from(created))
}

/// Removes a linked worktree (never the main or currently open worktree).
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn remove_worktree(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: RemoveWorktreeRequestDto,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let core_request = request.into_core()?;
    let service = state.service();
    run_blocking("remove worktree", move || {
        service.remove_worktree(&root, &core_request)
    })
    .await?;
    emit_operation_change(
        &app,
        &repo_id,
        vec![RepoChangeScope::Refs, RepoChangeScope::Config],
    );
    Ok(())
}

/// Locks a linked worktree with an optional reason.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn lock_worktree(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: LockWorktreeRequestDto,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let core_request = request.into_core()?;
    let service = state.service();
    run_blocking("lock worktree", move || {
        service.lock_worktree(&root, &core_request)
    })
    .await?;
    emit_operation_change(&app, &repo_id, vec![RepoChangeScope::Config]);
    Ok(())
}

/// Unlocks a previously locked linked worktree.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn unlock_worktree(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    path: RawPathDto,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let decoded = path.decode()?;
    let service = state.service();
    run_blocking("unlock worktree", move || {
        service.unlock_worktree(&root, &decoded)
    })
    .await?;
    emit_operation_change(&app, &repo_id, vec![RepoChangeScope::Config]);
    Ok(())
}

/// Prunes stale worktree administrative files (`git worktree prune`).
///
/// # Errors
///
/// Returns `unknown_repository`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn prune_worktrees(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    run_blocking("prune worktrees", move || service.prune_worktrees(&root)).await?;
    emit_operation_change(&app, &repo_id, vec![RepoChangeScope::Config]);
    Ok(())
}

/// Lists submodules declared in `.gitmodules` for an open repository.
///
/// # Errors
///
/// Returns `unknown_repository`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn repository_submodules(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Vec<SubmoduleInfoDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let list = run_blocking("list submodules", move || service.list_submodules(&root)).await?;
    Ok(list.into_iter().map(SubmoduleInfoDto::from).collect())
}

/// Initializes and/or updates submodules and returns the refreshed list.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `cli_unavailable`, or an engine error.
#[tauri::command]
pub async fn update_submodules(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: UpdateSubmodulesRequestDto,
) -> Result<Vec<SubmoduleInfoDto>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let core_request = request.into_core()?;
    let service = state.service();
    let updated = run_blocking("update submodules", move || {
        service.update_submodules(&root, &core_request)
    })
    .await?;
    emit_operation_change(
        &app,
        &repo_id,
        vec![RepoChangeScope::Status, RepoChangeScope::Config],
    );
    Ok(updated.into_iter().map(SubmoduleInfoDto::from).collect())
}

/// Opens a verified linked worktree or initialized submodule directory in a terminal or file manager.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, or `invalid_operation` when the path is not a
/// known worktree or initialized submodule of the repository, or the launcher fails.
#[tauri::command]
pub async fn open_linked_directory_external(
    state: State<'_, AppState>,
    repo_id: String,
    path: RawPathDto,
    target: ExternalDirectoryTargetDto,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let decoded = path.decode()?;
    let service = state.service();
    run_blocking("open linked directory external", move || {
        let candidate = PathBuf::from(os_string_from_bytes(decoded.as_bytes()));
        let canonical = std::fs::canonicalize(&candidate).map_err(|error| {
            EngineError::InvalidPath(format!("target directory unavailable: {error}"))
        })?;
        let worktrees = service.list_worktrees(&root)?;
        let matches_worktree = worktrees.iter().any(|entry| {
            if entry.is_prunable {
                return false;
            }
            let entry_path = PathBuf::from(os_string_from_bytes(entry.path.as_bytes()));
            std::fs::canonicalize(&entry_path).is_ok_and(|c| c == canonical)
        });
        let matches_submodule = if matches_worktree {
            false
        } else {
            let submodules = service.list_submodules(&root)?;
            submodules.iter().any(|entry| {
                if entry.status == SubmoduleStatusKind::Uninitialized {
                    return false;
                }
                let entry_path =
                    PathBuf::from(os_string_from_bytes(entry.absolute_path.as_bytes()));
                std::fs::canonicalize(&entry_path).is_ok_and(|c| c == canonical)
            })
        };
        if !matches_worktree && !matches_submodule {
            return Err(EngineError::InvalidPath(
                "directory is not a linked worktree or initialized submodule of this repository"
                    .to_owned(),
            ));
        }
        match target {
            ExternalDirectoryTargetDto::Terminal => crate::external::open_in_terminal(&canonical),
            ExternalDirectoryTargetDto::FileManager => {
                crate::external::reveal_in_file_manager(&canonical, None)
            }
        }
    })
    .await
}
