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
