//! Rametto desktop shell library.

mod commands;
mod diagnostics;
mod dto;
mod error;
mod external;
mod persistence;
mod state;
mod updates;
mod watcher;

use std::path::Path;

use specta_typescript::Typescript;
use tauri::Manager as _;
use tauri_specta::{Builder, ErrorHandlingMode, collect_commands, collect_events};

use crate::state::AppState;

/// Builds the typed IPC registry shared by the runtime and binding export.
#[must_use]
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::engine_status,
            commands::recent_repositories,
            commands::open_repository,
            commands::init_repository,
            commands::clone_repository,
            commands::close_repository,
            commands::repository_state,
            commands::repository_refs,
            commands::repository_status,
            commands::repository_log,
            commands::commit_diff,
            commands::compare_revisions,
            commands::load_full_compare_file_diff,
            commands::worktree_diff,
            commands::load_full_file_diff,
            commands::file_history,
            commands::file_commit_diff,
            commands::file_blame,
            commands::focus_repository,
            commands::stage_patch,
            commands::stage_all,
            commands::unstage_all,
            commands::stage_paths,
            commands::unstage_paths,
            commands::discard_paths,
            commands::discard_changes,
            commands::commit,
            commands::create_branch,
            commands::rename_branch,
            commands::delete_branch,
            commands::checkout_branch,
            commands::create_tag,
            commands::delete_tag,
            commands::stash_list,
            commands::stash_diff,
            commands::stash_push,
            commands::stash_apply,
            commands::stash_pop,
            commands::stash_drop,
            commands::open_in_terminal,
            commands::open_in_editor,
            commands::reveal_in_file_manager,
            commands::open_external_url,
            commands::commit_signature,
            commands::repository_git_config,
            commands::update_repository_git_config,
            commands::repository_worktrees,
            commands::add_worktree,
            commands::remove_worktree,
            commands::lock_worktree,
            commands::unlock_worktree,
            commands::prune_worktrees,
            commands::repository_submodules,
            commands::update_submodules,
            commands::open_linked_directory_external,
            commands::repository_remotes,
            commands::add_remote,
            commands::rename_remote,
            commands::remove_remote,
            commands::set_remote_url,
            commands::set_upstream,
            commands::fetch_remote,
            commands::pull_branch,
            commands::push_branch,
            commands::push_tags,
            commands::delete_remote_ref,
            commands::append_gitignore_rule,
            commands::restore_file_from_revision,
            commands::export_patch,
            commands::apply_patch,
            commands::commit_template,
            commands::cancel_job,
            commands::merge_ref,
            commands::rebase_onto,
            commands::interactive_rebase_plan,
            commands::interactive_rebase,
            commands::cherry_pick_commit,
            commands::revert_commit,
            commands::continue_operation,
            commands::abort_operation,
            commands::skip_operation,
            commands::reset_head,
            commands::repository_reflog,
            commands::conflict_file,
            commands::resolve_conflict,
            commands::search_repository,
            commands::filter_commits,
            commands::cancel_commit_filter,
            commands::load_session,
            commands::save_session,
            commands::load_app_settings,
            commands::save_app_settings,
            commands::diagnostics_summary,
            commands::export_diagnostics_report,
            commands::clear_diagnostics_log,
            commands::check_for_updates,
            commands::install_update,
            commands::restart_app,
        ])
        .events(collect_events![dto::RepoChangedEvent])
        .error_handling(ErrorHandlingMode::Result)
        // Timestamps are Unix seconds and stay well below Number.MAX_SAFE_INTEGER.
        .dangerously_cast_bigints_to_number()
}

/// Exports the generated TypeScript bindings to `path`.
///
/// # Errors
///
/// Returns an error if the command registry is invalid or the destination
/// cannot be written.
pub fn export_bindings(path: &Path) -> Result<(), specta_typescript::Error> {
    specta_builder().export(Typescript::default(), path)
}

/// Runs the Rametto desktop application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(debug_assertions)]
    {
        let bindings_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/lib/bindings.ts");
        if let Err(error) = export_bindings(&bindings_path) {
            eprintln!("failed to export TypeScript bindings: {error}");
        }
    }

    let builder = specta_builder();
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app)?;
            let config_dir = app.path().app_config_dir()?;
            let log_dir = app
                .path()
                .app_log_dir()
                .unwrap_or_else(|_| config_dir.join("logs"));
            diagnostics::install_panic_hook(log_dir.clone());
            let (state, diagnostic) = AppState::load_from_dirs(&config_dir, log_dir);
            let logger = state.logger();
            logger.info(
                "startup",
                format!(
                    "Rametto {} started on {}/{} ({})",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS,
                    std::env::consts::ARCH,
                    updates::detect_channel().as_str()
                ),
            );
            if let Some(diagnostic) = diagnostic {
                logger.warn("persistence", &diagnostic);
                eprintln!("rametto: {diagnostic}");
            }
            app.manage(state);

            // Safety net: ensure the main window is shown even if frontend boot stalls.
            if let Some(window) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                });
            }

            Ok(())
        })
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("failed to run Rametto: {error}");
        std::process::exit(1);
    }
}
