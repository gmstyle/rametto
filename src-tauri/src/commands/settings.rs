use super::*;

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

/// Performs a channel-aware, opt-in update check using either the local test
/// manifest (`RAMETTO_UPDATE_MANIFEST_FILE`) or `tauri-plugin-updater`.
///
/// # Errors
///
/// Returns a structured error if the check task fails.
#[tauri::command]
pub async fn check_for_updates(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<UpdateStatusDto, CommandError> {
    let channel = crate::updates::detect_channel();
    let current_version = env!("CARGO_PKG_VERSION");

    if let Some(path) = std::env::var_os(crate::updates::UPDATE_MANIFEST_FILE_ENV) {
        state.set_pending_update(None).await;
        let result = run_blocking("check for updates", move || {
            Ok(crate::updates::check_manifest_file(
                current_version,
                channel,
                &path,
            ))
        })
        .await?;
        return Ok(result.into());
    }

    use tauri_plugin_updater::UpdaterExt as _;

    let updater = match app.updater() {
        Ok(updater) => updater,
        Err(error) => {
            state.set_pending_update(None).await;
            state
                .logger()
                .warn("updater", format!("Failed to initialize updater: {error}"));
            return Ok(
                crate::updates::error_result(current_version, channel, error.to_string()).into(),
            );
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let result = crate::updates::from_tauri_update(current_version, channel, Some(&update));
            if channel.can_auto_update() {
                state.set_pending_update(Some(update)).await;
            } else {
                state.set_pending_update(None).await;
            }
            state.logger().info(
                "updater",
                format!(
                    "Update {} available on channel {}.",
                    result.latest_version.as_deref().unwrap_or("unknown"),
                    channel.as_str()
                ),
            );
            Ok(result.into())
        }
        Ok(None) => {
            state.set_pending_update(None).await;
            Ok(crate::updates::from_tauri_update(current_version, channel, None).into())
        }
        Err(error) => {
            state.set_pending_update(None).await;
            state
                .logger()
                .warn("updater", format!("Update check failed: {error}"));
            Ok(crate::updates::error_result(current_version, channel, error.to_string()).into())
        }
    }
}

/// Downloads, verifies and installs the pending signed update for auto-update
/// channels (AppImage and Windows installer), streaming progress over `on_progress`.
///
/// # Errors
///
/// Returns `unsupported_operation` on package-manager channels,
/// `invalid_operation` when no update is available or installation fails.
#[tauri::command]
pub async fn install_update(
    state: State<'_, AppState>,
    app: AppHandle,
    on_progress: tauri::ipc::Channel<UpdateProgressDto>,
) -> Result<(), CommandError> {
    let channel = crate::updates::detect_channel();
    if !channel.can_auto_update() {
        return Err(CommandError::from_engine(EngineError::Unsupported(
            "in-app self-update is not supported on this distribution channel".to_owned(),
        )));
    }

    use tauri_plugin_updater::UpdaterExt as _;

    let update = match state.take_pending_update().await {
        Some(update) => update,
        None => {
            let updater = app.updater().map_err(|error| {
                CommandError::from_engine(EngineError::InvalidOperation(error.to_string()))
            })?;
            updater
                .check()
                .await
                .map_err(|error| {
                    CommandError::from_engine(EngineError::InvalidOperation(error.to_string()))
                })?
                .ok_or_else(|| {
                    CommandError::from_engine(EngineError::InvalidOperation(
                        "no update available to install".to_owned(),
                    ))
                })?
        }
    };

    let mut downloaded: u64 = 0;
    let progress_channel = on_progress.clone();
    let finish_channel = on_progress.clone();
    let result = update
        .download_and_install(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                let _ = progress_channel.send(UpdateProgressDto {
                    stage: UpdateProgressStageDto::Downloading,
                    downloaded_bytes: downloaded,
                    total_bytes: content_length,
                });
            },
            move || {
                let _ = finish_channel.send(UpdateProgressDto {
                    stage: UpdateProgressStageDto::Installing,
                    downloaded_bytes: downloaded,
                    total_bytes: None,
                });
            },
        )
        .await;

    match result {
        Ok(()) => {
            state.mark_update_installed(true);
            let _ = on_progress.send(UpdateProgressDto {
                stage: UpdateProgressStageDto::Installed,
                downloaded_bytes: downloaded,
                total_bytes: None,
            });
            state
                .logger()
                .info("updater", "Signed update installed; awaiting restart.");
            Ok(())
        }
        Err(error) => {
            state
                .logger()
                .warn("updater", format!("Update installation failed: {error}"));
            Err(CommandError::from_engine(EngineError::InvalidOperation(
                error.to_string(),
            )))
        }
    }
}

/// Requests a clean restart of the desktop application (e.g. after installing
/// a signed update).
///
/// # Errors
///
/// Returns a structured error only if the restart request cannot be dispatched.
#[tauri::command]
pub fn restart_app(state: State<'_, AppState>, app: AppHandle) -> Result<(), CommandError> {
    state
        .logger()
        .info("updater", "Restarting application to apply update.");
    app.request_restart();
    Ok(())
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
