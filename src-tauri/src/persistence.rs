//! Versioned atomic persistence for non-secret application settings.

use std::fs::{self, File};
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Current settings schema version written by this application.
pub const SETTINGS_SCHEMA_VERSION: u32 = 1;
/// Maximum number of recent repositories retained.
pub const MAX_RECENT_REPOSITORIES: usize = 20;
/// Current session schema version written by this application.
pub const SESSION_SCHEMA_VERSION: u32 = 1;
/// Maximum number of repository tabs persisted in the session.
pub const MAX_SESSION_TABS: usize = 32;

/// One remembered repository entry stored in `settings.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepository {
    /// Canonical repository root path.
    pub path: String,
    /// Display name of the repository.
    pub name: String,
    /// Last time the repository was opened, in Unix seconds.
    pub last_opened_at: i64,
}

/// Non-secret persistent application settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// Schema version of this document.
    pub schema_version: u32,
    /// Explicit UI locale override, when set.
    #[serde(default)]
    pub locale: Option<String>,
    /// Explicit theme override, when set.
    #[serde(default)]
    pub theme: Option<String>,
    /// Explicit density override, when set.
    #[serde(default)]
    pub density: Option<String>,
    /// Explicit color palette override, when set.
    #[serde(default)]
    pub palette: Option<String>,
    /// Opt-in automatic update check preference (defaults to `false`).
    #[serde(default)]
    pub check_for_updates: Option<bool>,
    /// Preferred commit inspector layout (`bottom` or `right`).
    #[serde(default)]
    pub inspector_layout: Option<String>,
    /// Preferred left sidebar width in pixels (`176..=380`).
    #[serde(default)]
    pub sidebar_width: Option<u32>,
    /// Preferred graph pane percentage (`24..=78`).
    #[serde(default)]
    pub graph_split_pct: Option<u32>,
    /// Recently opened repositories, newest first.
    #[serde(default)]
    pub recent_repositories: Vec<RecentRepository>,
}

/// Normalized preference patch applied to [`Settings`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PreferencesUpdate {
    /// Explicit UI locale override, when set.
    pub locale: Option<String>,
    /// Explicit theme override, when set.
    pub theme: Option<String>,
    /// Explicit density override, when set.
    pub density: Option<String>,
    /// Explicit color palette override, when set.
    pub palette: Option<String>,
    /// Opt-in automatic update check preference.
    pub check_for_updates: Option<bool>,
    /// Preferred commit inspector layout (`bottom` or `right`).
    pub inspector_layout: Option<String>,
    /// Preferred left sidebar width in pixels (`176..=380`).
    pub sidebar_width: Option<u32>,
    /// Preferred graph pane percentage (`24..=78`).
    pub graph_split_pct: Option<u32>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            schema_version: SETTINGS_SCHEMA_VERSION,
            locale: None,
            theme: None,
            density: None,
            palette: None,
            check_for_updates: None,
            inspector_layout: None,
            sidebar_width: None,
            graph_split_pct: None,
            recent_repositories: Vec::new(),
        }
    }
}

impl Settings {
    /// Records a repository as the most recently opened entry.
    pub fn record_recent_repository(&mut self, path: String, name: String, now: i64) {
        self.recent_repositories.retain(|entry| entry.path != path);
        self.recent_repositories.insert(
            0,
            RecentRepository {
                path,
                name,
                last_opened_at: now,
            },
        );
        self.recent_repositories.truncate(MAX_RECENT_REPOSITORIES);
    }

    /// Replaces UI preferences with normalized values.
    pub fn set_preferences(&mut self, update: PreferencesUpdate) {
        self.locale = update.locale;
        self.theme = update.theme;
        self.density = update.density;
        self.palette = update.palette;
        self.check_for_updates = update.check_for_updates;
        self.inspector_layout = update.inspector_layout;
        self.sidebar_width = update.sidebar_width;
        self.graph_split_pct = update.graph_split_pct;
        self.normalize_preferences();
    }

    fn normalize_preferences(&mut self) {
        self.locale = canonical_value(self.locale.take(), &["en", "it", "es", "fr"]);
        self.theme = canonical_value(self.theme.take(), &["light", "dark"]);
        self.density = canonical_value(self.density.take(), &["comfortable", "compact"]);
        self.palette = canonical_value(
            self.palette.take(),
            &["cobalt", "teal", "ink", "copper", "forest"],
        );
        self.inspector_layout = canonical_value(self.inspector_layout.take(), &["bottom", "right"]);
        self.sidebar_width = self.sidebar_width.map(|width| width.clamp(176, 380));
        self.graph_split_pct = self.graph_split_pct.map(|pct| pct.clamp(24, 78));
    }

    /// Drops invalid entries, deduplicates by path and enforces the cap.
    fn normalize(&mut self) {
        let mut seen = std::collections::HashSet::new();
        let mut cleaned = Vec::with_capacity(self.recent_repositories.len());
        for mut entry in self.recent_repositories.drain(..) {
            let path = entry.path.trim().to_owned();
            let name = entry.name.trim().to_owned();
            if path.is_empty() || name.is_empty() || !seen.insert(path.clone()) {
                continue;
            }
            entry.path = path;
            entry.name = name;
            cleaned.push(entry);
            if cleaned.len() == MAX_RECENT_REPOSITORIES {
                break;
            }
        }
        self.recent_repositories = cleaned;
        self.normalize_preferences();
    }
}

fn canonical_value(value: Option<String>, allowed: &[&str]) -> Option<String> {
    let trimmed = value?.trim().to_owned();
    allowed.contains(&trimmed.as_str()).then_some(trimmed)
}

/// One repository tab remembered in `session.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionTab {
    /// Canonical repository root path.
    pub path: String,
    /// Display name of the repository.
    pub name: String,
}

/// Persisted window session of open repository tabs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// Schema version of this document.
    pub schema_version: u32,
    /// Open repository tabs in tab order.
    #[serde(default)]
    pub tabs: Vec<SessionTab>,
    /// Path of the active tab, when set.
    #[serde(default)]
    pub active_path: Option<String>,
}

impl Default for Session {
    fn default() -> Self {
        Self {
            schema_version: SESSION_SCHEMA_VERSION,
            tabs: Vec::new(),
            active_path: None,
        }
    }
}

impl Session {
    /// Drops invalid entries, deduplicates paths (first wins), caps tabs and
    /// keeps `active_path` only when it refers to a stored tab.
    pub fn normalize(&mut self) {
        let mut seen = std::collections::HashSet::new();
        let mut cleaned = Vec::with_capacity(self.tabs.len());
        for tab in self.tabs.drain(..) {
            let path = tab.path.trim().to_owned();
            let name = tab.name.trim().to_owned();
            if path.is_empty() || name.is_empty() || !seen.insert(path.clone()) {
                continue;
            }
            cleaned.push(SessionTab { path, name });
            if cleaned.len() == MAX_SESSION_TABS {
                break;
            }
        }
        self.tabs = cleaned;
        self.active_path = self
            .active_path
            .take()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .filter(|value| self.tabs.iter().any(|tab| tab.path == *value));
    }
}

/// Outcome of loading a session from disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionLoad {
    /// Session to use in memory.
    pub session: Session,
    /// Non-fatal diagnostic for corrupt or newer files.
    pub diagnostic: Option<String>,
    /// Whether the on-disk file may be overwritten by this version.
    pub writable: bool,
}

/// Outcome of loading settings from disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsLoad {
    /// Settings to use in memory.
    pub settings: Settings,
    /// Non-fatal diagnostic for corrupt or newer files.
    pub diagnostic: Option<String>,
    /// Whether the on-disk file may be overwritten by this version.
    pub writable: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SchemaProbe {
    schema_version: u32,
}

fn probe_newer_schema(bytes: &[u8], supported: u32) -> Option<u32> {
    let probe: SchemaProbe = serde_json::from_slice(bytes).ok()?;
    (probe.schema_version > supported).then_some(probe.schema_version)
}

/// Loads settings from `path`, recovering non-fatally from corruption.
#[must_use]
pub fn load_settings(path: &Path) -> SettingsLoad {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return SettingsLoad {
                settings: Settings::default(),
                diagnostic: None,
                writable: true,
            };
        }
        Err(error) => {
            return SettingsLoad {
                settings: Settings::default(),
                diagnostic: Some(format!("unable to read settings: {error}")),
                writable: false,
            };
        }
    };

    if let Some(version) = probe_newer_schema(&bytes, SETTINGS_SCHEMA_VERSION) {
        return SettingsLoad {
            settings: Settings::default(),
            diagnostic: Some(format!(
                "settings schema version {version} is newer than supported version {SETTINGS_SCHEMA_VERSION}"
            )),
            writable: false,
        };
    }

    let parsed: Result<Settings, _> = serde_json::from_slice(&bytes);
    match parsed {
        Ok(mut settings) if settings.schema_version == SETTINGS_SCHEMA_VERSION => {
            settings.normalize();
            SettingsLoad {
                settings,
                diagnostic: None,
                writable: true,
            }
        }
        Ok(_) | Err(_) => recover_corrupt_settings(path),
    }
}

fn recover_corrupt_settings(path: &Path) -> SettingsLoad {
    let corrupt = corrupt_path(path, "settings.json");
    let preserved = fs::rename(path, &corrupt).is_ok();
    let defaults = Settings::default();
    let mut writable = true;
    let mut diagnostic = if preserved {
        format!(
            "settings were corrupt and preserved as {}",
            corrupt.display()
        )
    } else {
        "settings were corrupt and could not be preserved".to_owned()
    };
    if let Err(error) = save_settings(path, &defaults) {
        writable = false;
        diagnostic.push_str(&format!("; defaults could not be written: {error}"));
    }
    SettingsLoad {
        settings: defaults,
        diagnostic: Some(diagnostic),
        writable,
    }
}

fn corrupt_path(path: &Path, fallback: &str) -> PathBuf {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| fallback.to_owned());
    path.with_file_name(format!("{file_name}.corrupt"))
}

/// Loads the session from `path`, recovering non-fatally from corruption.
#[must_use]
pub fn load_session(path: &Path) -> SessionLoad {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return SessionLoad {
                session: Session::default(),
                diagnostic: None,
                writable: true,
            };
        }
        Err(error) => {
            return SessionLoad {
                session: Session::default(),
                diagnostic: Some(format!("unable to read session: {error}")),
                writable: false,
            };
        }
    };

    if let Some(version) = probe_newer_schema(&bytes, SESSION_SCHEMA_VERSION) {
        return SessionLoad {
            session: Session::default(),
            diagnostic: Some(format!(
                "session schema version {version} is newer than supported version {SESSION_SCHEMA_VERSION}"
            )),
            writable: false,
        };
    }

    let parsed: Result<Session, _> = serde_json::from_slice(&bytes);
    match parsed {
        Ok(mut session) if session.schema_version == SESSION_SCHEMA_VERSION => {
            session.normalize();
            SessionLoad {
                session,
                diagnostic: None,
                writable: true,
            }
        }
        Ok(_) | Err(_) => recover_corrupt_session(path),
    }
}

fn recover_corrupt_session(path: &Path) -> SessionLoad {
    let corrupt = corrupt_path(path, "session.json");
    let preserved = fs::rename(path, &corrupt).is_ok();
    let defaults = Session::default();
    let mut writable = true;
    let mut diagnostic = if preserved {
        format!("session was corrupt and preserved as {}", corrupt.display())
    } else {
        "session was corrupt and could not be preserved".to_owned()
    };
    if let Err(error) = save_session(path, &defaults) {
        writable = false;
        diagnostic.push_str(&format!("; defaults could not be written: {error}"));
    }
    SessionLoad {
        session: defaults,
        diagnostic: Some(diagnostic),
        writable,
    }
}

/// Writes settings atomically with a synced temporary file and rename.
///
/// # Errors
///
/// Returns an I/O or serialization error when the settings cannot be written.
pub fn save_settings(path: &Path, settings: &Settings) -> Result<(), SettingsWriteError> {
    let contents = serde_json::to_vec_pretty(settings)?;
    write_atomic(path, &contents)
}

/// Writes a session atomically with a synced temporary file and rename.
///
/// # Errors
///
/// Returns an I/O or serialization error when the session cannot be written.
pub fn save_session(path: &Path, session: &Session) -> Result<(), SettingsWriteError> {
    let contents = serde_json::to_vec_pretty(session)?;
    write_atomic(path, &contents)
}

fn write_atomic(path: &Path, contents: &[u8]) -> Result<(), SettingsWriteError> {
    let parent = path
        .parent()
        .ok_or_else(|| SettingsWriteError::new("settings path has no parent directory"))?;
    fs::create_dir_all(parent)?;
    let temp_path = temp_path(path);
    let result = (|| -> std::io::Result<()> {
        let mut file = File::create(&temp_path)?;
        file.write_all(contents)?;
        file.write_all(b"\n")?;
        file.flush()?;
        file.sync_all()?;
        fs::rename(&temp_path, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result.map_err(SettingsWriteError::from)
}

fn temp_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "settings.json".to_owned());
    path.with_file_name(format!("{file_name}.tmp"))
}

/// Error returned when settings cannot be persisted.
#[derive(Debug, thiserror::Error)]
pub enum SettingsWriteError {
    /// Filesystem failure.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    /// JSON serialization failure.
    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),
    /// Invalid destination path.
    #[error("{0}")]
    InvalidPath(String),
}

impl SettingsWriteError {
    fn new(message: impl Into<String>) -> Self {
        Self::InvalidPath(message.into())
    }
}

/// Resolves the settings file path inside the Tauri application config dir.
#[must_use]
pub fn settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

/// Resolves the session file path inside the Tauri application config dir.
#[must_use]
pub fn session_path(config_dir: &Path) -> PathBuf {
    config_dir.join("session.json")
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn missing_file_returns_defaults_without_diagnostic() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let loaded = load_settings(&path);
        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.diagnostic.is_none());
        assert!(loaded.writable);
    }

    #[test]
    fn settings_round_trip_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let mut settings = Settings {
            locale: Some("it".to_owned()),
            theme: Some("dark".to_owned()),
            ..Settings::default()
        };
        settings.record_recent_repository("/tmp/demo".to_owned(), "demo".to_owned(), 1_760_000_000);
        save_settings(&path, &settings).expect("save settings");
        let loaded = load_settings(&path);
        assert_eq!(loaded.settings, settings);
        assert!(loaded.diagnostic.is_none());
        assert!(!temp_path(&path).exists());
    }

    #[test]
    fn corrupt_file_is_preserved_and_defaults_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        fs::write(&path, b"{ not json").unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.settings, Settings::default());
        assert!(loaded.diagnostic.is_some());
        assert!(loaded.writable);
        let corrupt = corrupt_path(&path, "settings.json");
        assert_eq!(fs::read(&corrupt).unwrap(), b"{ not json");
        let rewritten = load_settings(&path);
        assert!(rewritten.diagnostic.is_none());
    }

    #[test]
    fn invalid_schema_is_treated_as_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        fs::write(
            &path,
            br#"{"schemaVersion":0,"recentRepositories":"not-an-array"}"#,
        )
        .unwrap();
        let loaded = load_settings(&path);
        assert!(loaded.diagnostic.is_some());
        assert!(corrupt_path(&path, "settings.json").exists());
    }

    #[test]
    fn newer_schema_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let original = br#"{"schemaVersion":99,"recentRepositories":"future-shape"}"#;
        fs::write(&path, original).unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.settings, Settings::default());
        assert!(!loaded.writable);
        assert!(loaded.diagnostic.is_some());
        assert!(!corrupt_path(&path, "settings.json").exists());
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn load_normalizes_recent_repositories() {
        let dir = tempfile::tempdir().unwrap();
        let path = settings_path(dir.path());
        let entries: Vec<String> = (0..25)
            .map(|index| {
                format!(
                    r#"{{"path":"/repo/{index}","name":"repo-{index}","lastOpenedAt":{index}}}"#
                )
            })
            .collect();
        let body = format!(
            r#"{{"schemaVersion":1,"locale":" ","recentRepositories":[{{"path":"","name":"bad","lastOpenedAt":0}},{{"path":"/repo/0","name":"","lastOpenedAt":0}},{{"path":"/repo/1","name":"first","lastOpenedAt":1}},{{"path":"/repo/1","name":"duplicate","lastOpenedAt":2}},{}]}}"#,
            entries.join(",")
        );
        fs::write(&path, body).unwrap();
        let loaded = load_settings(&path);
        assert_eq!(loaded.settings.recent_repositories.len(), 20);
        assert_eq!(loaded.settings.locale, None);
        assert_eq!(loaded.settings.theme, None);
        assert_eq!(loaded.settings.density, None);
        assert_eq!(loaded.settings.recent_repositories[0].path, "/repo/1");
        assert_eq!(loaded.settings.recent_repositories[0].name, "first");
        let repo_one: Vec<_> = loaded
            .settings
            .recent_repositories
            .iter()
            .filter(|entry| entry.path == "/repo/1")
            .collect();
        assert_eq!(repo_one.len(), 1);
        assert!(
            loaded
                .settings
                .recent_repositories
                .iter()
                .any(|entry| entry.path == "/repo/0")
        );
    }

    #[test]
    fn record_recent_deduplicates_and_caps() {
        let mut settings = Settings::default();
        for index in 0..25 {
            settings.record_recent_repository(
                format!("/repo/{index}"),
                format!("repo-{index}"),
                index,
            );
        }
        assert_eq!(settings.recent_repositories.len(), 20);
        assert_eq!(settings.recent_repositories[0].path, "/repo/24");
        settings.record_recent_repository("/repo/10".to_owned(), "moved".to_owned(), 100);
        assert_eq!(settings.recent_repositories.len(), 20);
        assert_eq!(settings.recent_repositories[0].path, "/repo/10");
        assert_eq!(settings.recent_repositories[0].name, "moved");
        assert_eq!(
            settings
                .recent_repositories
                .iter()
                .filter(|entry| entry.path == "/repo/10")
                .count(),
            1
        );
    }

    #[test]
    fn preferences_are_normalized_to_known_values() {
        let mut settings = Settings::default();
        settings.set_preferences(PreferencesUpdate {
            locale: Some(" it ".to_owned()),
            theme: Some("dark".to_owned()),
            density: Some("compact".to_owned()),
            palette: Some("cobalt".to_owned()),
            check_for_updates: Some(true),
            inspector_layout: Some("right".to_owned()),
            sidebar_width: Some(120),
            graph_split_pct: Some(95),
        });
        assert_eq!(settings.locale.as_deref(), Some("it"));
        assert_eq!(settings.theme.as_deref(), Some("dark"));
        assert_eq!(settings.density.as_deref(), Some("compact"));
        assert_eq!(settings.palette.as_deref(), Some("cobalt"));
        assert_eq!(settings.check_for_updates, Some(true));
        assert_eq!(settings.inspector_layout.as_deref(), Some("right"));
        assert_eq!(settings.sidebar_width, Some(176));
        assert_eq!(settings.graph_split_pct, Some(78));
        settings.set_preferences(PreferencesUpdate {
            locale: Some("fr".to_owned()),
            theme: Some("sepia".to_owned()),
            density: Some("huge".to_owned()),
            palette: Some("rainbow".to_owned()),
            check_for_updates: Some(false),
            inspector_layout: Some("diagonal".to_owned()),
            sidebar_width: Some(999),
            graph_split_pct: Some(5),
        });
        assert_eq!(settings.locale.as_deref(), Some("fr"));
        assert_eq!(settings.theme, None);
        assert_eq!(settings.density, None);
        assert_eq!(settings.palette, None);
        assert_eq!(settings.check_for_updates, Some(false));
        assert_eq!(settings.inspector_layout, None);
        assert_eq!(settings.sidebar_width, Some(380));
        assert_eq!(settings.graph_split_pct, Some(24));
        settings.set_preferences(PreferencesUpdate {
            locale: Some("de".to_owned()),
            ..PreferencesUpdate::default()
        });
        assert_eq!(settings.locale, None);
    }

    #[test]
    fn session_round_trip_normalizes_tabs_and_active_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = session_path(dir.path());
        let mut session = Session {
            tabs: vec![
                SessionTab {
                    path: "  ".to_owned(),
                    name: "bad".to_owned(),
                },
                SessionTab {
                    path: "/repos/a".to_owned(),
                    name: " a ".to_owned(),
                },
                SessionTab {
                    path: "/repos/a".to_owned(),
                    name: "duplicate".to_owned(),
                },
                SessionTab {
                    path: "/repos/b".to_owned(),
                    name: "b".to_owned(),
                },
            ],
            active_path: Some("/repos/missing".to_owned()),
            ..Session::default()
        };
        session.normalize();
        assert_eq!(
            session.tabs,
            vec![
                SessionTab {
                    path: "/repos/a".to_owned(),
                    name: "a".to_owned(),
                },
                SessionTab {
                    path: "/repos/b".to_owned(),
                    name: "b".to_owned(),
                },
            ]
        );
        assert_eq!(session.active_path, None);
        session.active_path = Some(" /repos/b ".to_owned());
        session.normalize();
        assert_eq!(session.active_path.as_deref(), Some("/repos/b"));

        save_session(&path, &session).expect("save session");
        let loaded = load_session(&path);
        assert_eq!(loaded.session, session);
        assert!(loaded.diagnostic.is_none());
        assert!(!temp_path(&path).exists());
    }

    #[test]
    fn session_caps_tabs_corrupt_recovery_and_newer_schema() {
        let dir = tempfile::tempdir().unwrap();
        let path = session_path(dir.path());
        let mut session = Session {
            tabs: (0..40)
                .map(|index| SessionTab {
                    path: format!("/repo/{index}"),
                    name: format!("repo-{index}"),
                })
                .collect(),
            active_path: Some("/repo/10".to_owned()),
            ..Session::default()
        };
        session.normalize();
        assert_eq!(session.tabs.len(), MAX_SESSION_TABS);
        assert_eq!(session.active_path.as_deref(), Some("/repo/10"));

        fs::write(&path, b"not json").unwrap();
        let loaded = load_session(&path);
        assert!(loaded.diagnostic.is_some());
        assert_eq!(loaded.session, Session::default());
        assert!(corrupt_path(&path, "session.json").exists());
        assert!(load_session(&path).diagnostic.is_none());

        let newer = br#"{"schemaVersion":99,"tabs":[]}"#;
        fs::write(&path, newer).unwrap();
        let loaded = load_session(&path);
        assert!(loaded.diagnostic.is_some());
        assert!(!loaded.writable);
        assert_eq!(fs::read(&path).unwrap(), newer);
    }
}
