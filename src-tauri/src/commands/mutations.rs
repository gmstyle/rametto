use super::*;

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
    let scopes = if request.checkout {
        vec![
            RepoChangeScope::Head,
            RepoChangeScope::Refs,
            RepoChangeScope::Status,
            RepoChangeScope::Operations,
        ]
    } else {
        vec![RepoChangeScope::Head, RepoChangeScope::Refs]
    };
    run_mutation(
        &state,
        &app,
        repo_id,
        "create branch",
        scopes,
        move |service, root| {
            service.create_branch_with_options(
                &root,
                &request.name,
                request.target_oid.as_deref(),
                request.checkout,
                request.track_upstream.as_deref(),
            )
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

/// Appends a validated, deduplicated ignore rule to `.gitignore` or `.git/info/exclude`.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_operation`, `io_error` or an engine error.
#[tauri::command]
pub async fn append_gitignore_rule(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: crate::dto::AppendIgnoreRuleDto,
) -> Result<bool, CommandError> {
    let request = request.into();
    run_mutation(
        &state,
        &app,
        repo_id,
        "append gitignore rule",
        vec![RepoChangeScope::Status],
        move |service, root| service.append_gitignore_rule(&root, &request),
    )
    .await
}

/// Restores a single file in the working tree from the specified revision.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_reference_name`, `reference_not_found`,
/// `invalid_path`, `object_not_found` or an engine error.
#[tauri::command]
pub async fn restore_file_from_revision(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    revision: String,
    path: RawPathDto,
) -> Result<(), CommandError> {
    let path = path.decode()?;
    run_mutation(
        &state,
        &app,
        repo_id,
        "restore file from revision",
        vec![RepoChangeScope::Status],
        move |service, root| service.restore_file_from_revision(&root, &revision, &path),
    )
    .await
}

/// Exports a commit or working-tree diff into a `.patch` file.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_object_id`, `invalid_path`,
/// `invalid_operation`, `io_error` or an engine error.
#[tauri::command]
pub async fn export_patch(
    state: State<'_, AppState>,
    repo_id: String,
    request: crate::dto::ExportPatchRequestDto,
) -> Result<(), CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let request = request.into_core()?;
    let service = state.service();
    run_blocking("export patch", move || {
        service.export_patch(&root, &request)
    })
    .await?;
    Ok(())
}

/// Validates (via `git apply --check`) and optionally applies a `.patch` file.
///
/// # Errors
///
/// Returns `unknown_repository`, `invalid_path`, `invalid_operation` or an engine error.
#[tauri::command]
pub async fn apply_patch(
    state: State<'_, AppState>,
    app: AppHandle,
    repo_id: String,
    request: crate::dto::ApplyPatchRequestDto,
) -> Result<(), CommandError> {
    let request = request.into_core()?;
    if request.check_only {
        let root = open_repository_root(&state, &repo_id)?;
        let service = state.service();
        run_blocking("check patch", move || service.apply_patch(&root, &request)).await?;
        return Ok(());
    }
    run_mutation(
        &state,
        &app,
        repo_id,
        "apply patch",
        vec![RepoChangeScope::Status],
        move |service, root| service.apply_patch(&root, &request),
    )
    .await
}

/// Reads the configured `commit.template` file (bounded to 64 KiB), or returns `None`.
///
/// # Errors
///
/// Returns `unknown_repository` or an engine error when reading fails.
#[tauri::command]
pub async fn commit_template(
    state: State<'_, AppState>,
    repo_id: String,
) -> Result<Option<String>, CommandError> {
    let root = open_repository_root(&state, &repo_id)?;
    let service = state.service();
    let template = run_blocking("commit template", move || service.commit_template(&root)).await?;
    Ok(template)
}
