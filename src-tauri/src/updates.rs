//! Channel-aware, opt-in update check and progress model.
//!
//! Rametto never performs unsolicited background update checks. Linux system
//! packages (`.deb`/`.rpm`) defer updates to the OS package manager; portable
//! builds (`AppImage`, future Windows installers) consume a signed
//! Tauri-compatible `latest.json` manifest when configured.

use std::cmp::Ordering;
use std::ffi::OsStr;
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Optional environment variable pointing to a local JSON manifest file for
/// deterministic offline testing.
pub const UPDATE_MANIFEST_FILE_ENV: &str = "RAMETTO_UPDATE_MANIFEST_FILE";

/// Base URL for Rametto GitHub Releases.
pub const GITHUB_RELEASES_BASE_URL: &str = "https://github.com/gmstyle/rametto/releases";

/// Distribution channel detected for the running binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DistributionChannel {
    /// Linux portable AppImage bundle.
    AppImage,
    /// Linux system package (`.deb` or `.rpm`).
    SystemPackage,
    /// Local debug/development build.
    Development,
    /// Future Windows installer (NSIS / MSI).
    WindowsInstaller,
}

impl DistributionChannel {
    /// Short stable label for logs and diagnostic exports.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AppImage => "appImage",
            Self::SystemPackage => "systemPackage",
            Self::Development => "development",
            Self::WindowsInstaller => "windowsInstaller",
        }
    }

    /// Whether this channel supports in-app self-updates.
    #[must_use]
    pub const fn can_auto_update(self) -> bool {
        matches!(self, Self::AppImage | Self::WindowsInstaller)
    }

    /// Human-readable channel name for diagnostic reports and summaries.
    #[must_use]
    pub const fn display_label(self) -> &'static str {
        match self {
            Self::AppImage => "AppImage",
            Self::SystemPackage => "System package",
            Self::Development => "Development",
            Self::WindowsInstaller => "Windows installer",
        }
    }
}

/// Detects the current runtime distribution channel.
#[must_use]
pub fn detect_channel() -> DistributionChannel {
    if cfg!(debug_assertions) {
        return DistributionChannel::Development;
    }
    if cfg!(target_os = "windows") {
        return DistributionChannel::WindowsInstaller;
    }
    if std::env::var_os("APPIMAGE").is_some() {
        return DistributionChannel::AppImage;
    }
    DistributionChannel::SystemPackage
}

/// Builds the GitHub Release page URL for `version` (with or without leading `v`).
#[must_use]
pub fn github_release_url(version: &str) -> Option<String> {
    if version.chars().any(char::is_control) {
        return None;
    }
    let trimmed = version.trim();
    let clean = trimmed.strip_prefix('v').unwrap_or(trimmed);
    if clean.is_empty() || clean.chars().any(char::is_whitespace) {
        return None;
    }
    Some(format!("{GITHUB_RELEASES_BASE_URL}/tag/v{clean}"))
}

/// Outcome of a manual or opt-in update check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStatusKind {
    /// Installed version matches or exceeds the latest published release.
    UpToDate,
    /// A newer version is available.
    Available,
    /// Updates are managed by the operating system package manager.
    ManagedByPackageManager,
    /// No release feed URL is configured in this build.
    Unconfigured,
    /// The manifest could not be read or parsed.
    Error,
}

/// Progress phase emitted while downloading and installing an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateProgressStage {
    /// Downloading the signed update artifact.
    Downloading,
    /// Verifying and installing the downloaded artifact.
    Installing,
    /// Installation finished; the app is ready to restart.
    Installed,
}

/// Progress snapshot emitted while downloading and installing an update.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    /// Current install phase.
    pub stage: UpdateProgressStage,
    /// Total bytes downloaded so far.
    pub downloaded_bytes: u64,
    /// Expected artifact size in bytes when provided by the server.
    pub total_bytes: Option<u64>,
}

/// Minimal Tauri-compatible `latest.json` release manifest.
///
/// Extra Tauri v2 fields such as `pub_date` and `platforms` are accepted and
/// ignored so the same parser handles both minimal offline test fixtures and
/// production `latest.json` manifests.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct UpdateManifest {
    /// Latest semantic version string (with optional leading `v`).
    pub version: String,
    /// Optional release notes excerpt.
    #[serde(default)]
    pub notes: Option<String>,
    /// Optional release URL or download URL.
    #[serde(default)]
    pub url: Option<String>,
}

/// Structured update check result returned to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// Outcome classification.
    pub status: UpdateStatusKind,
    /// Currently running application version.
    pub current_version: String,
    /// Latest version advertised by the manifest, when known.
    pub latest_version: Option<String>,
    /// Release or download URL, when available.
    pub release_url: Option<String>,
    /// Release notes or diagnostic error detail, when available.
    pub notes: Option<String>,
    /// Unix timestamp in seconds when the check ran.
    pub checked_at: i64,
    /// Detected distribution channel.
    pub channel: DistributionChannel,
    /// Whether this channel supports self-updates.
    pub can_auto_update: bool,
}

/// Minimal semantic version (`major.minor.patch[-prerelease]`) for comparisons.
#[derive(Debug, Clone, PartialEq, Eq)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Option<String>,
}

impl SemVer {
    fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().trim_start_matches('v');
        let without_build = trimmed.split('+').next().unwrap_or(trimmed);
        let (core, prerelease) = match without_build.split_once('-') {
            Some((core, pre)) if !pre.is_empty() => (core, Some(pre.to_owned())),
            _ => (without_build, None),
        };
        let mut parts = core.split('.');
        let major = parts.next()?.parse::<u64>().ok()?;
        let minor = parts.next()?.parse::<u64>().ok()?;
        let patch = parts.next()?.parse::<u64>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            patch,
            prerelease,
        })
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs().min(i64::MAX as u64) as i64)
}

/// Evaluates a parsed release manifest against `current_version`.
#[must_use]
pub fn evaluate_manifest(
    current_version: &str,
    channel: DistributionChannel,
    manifest: &UpdateManifest,
) -> UpdateCheckResult {
    let checked_at = unix_now();
    let release_url = manifest
        .url
        .clone()
        .or_else(|| github_release_url(&manifest.version));
    let Some(current) = SemVer::parse(current_version) else {
        return UpdateCheckResult {
            status: UpdateStatusKind::Error,
            current_version: current_version.to_owned(),
            latest_version: Some(manifest.version.clone()),
            release_url,
            notes: Some("Invalid current version".to_owned()),
            checked_at,
            channel,
            can_auto_update: channel.can_auto_update(),
        };
    };
    let Some(latest) = SemVer::parse(&manifest.version) else {
        return UpdateCheckResult {
            status: UpdateStatusKind::Error,
            current_version: current_version.to_owned(),
            latest_version: Some(manifest.version.clone()),
            release_url,
            notes: Some("Invalid manifest version".to_owned()),
            checked_at,
            channel,
            can_auto_update: channel.can_auto_update(),
        };
    };

    let status = if latest > current {
        UpdateStatusKind::Available
    } else {
        UpdateStatusKind::UpToDate
    };
    UpdateCheckResult {
        status,
        current_version: current_version.to_owned(),
        latest_version: Some(manifest.version.trim_start_matches('v').to_owned()),
        release_url,
        notes: manifest.notes.clone(),
        checked_at,
        channel,
        can_auto_update: channel.can_auto_update(),
    }
}

/// Evaluates a local JSON manifest file referenced by `RAMETTO_UPDATE_MANIFEST_FILE`.
#[must_use]
pub fn check_manifest_file(
    current_version: &str,
    channel: DistributionChannel,
    path: &OsStr,
) -> UpdateCheckResult {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<UpdateManifest>(&raw) {
            Ok(manifest) => evaluate_manifest(current_version, channel, &manifest),
            Err(error) => error_result(current_version, channel, error.to_string()),
        },
        Err(error) => error_result(current_version, channel, error.to_string()),
    }
}

/// Converts a live `tauri-plugin-updater` check outcome into [`UpdateCheckResult`].
#[must_use]
pub fn from_tauri_update(
    current_version: &str,
    channel: DistributionChannel,
    update: Option<&tauri_plugin_updater::Update>,
) -> UpdateCheckResult {
    let checked_at = unix_now();
    match update {
        Some(update) => {
            let latest = update.version.trim().trim_start_matches('v').to_owned();
            UpdateCheckResult {
                status: UpdateStatusKind::Available,
                current_version: current_version.to_owned(),
                latest_version: Some(latest.clone()),
                release_url: github_release_url(&latest),
                notes: update.body.clone(),
                checked_at,
                channel,
                can_auto_update: channel.can_auto_update(),
            }
        }
        None => UpdateCheckResult {
            status: UpdateStatusKind::UpToDate,
            current_version: current_version.to_owned(),
            latest_version: Some(current_version.trim_start_matches('v').to_owned()),
            release_url: None,
            notes: None,
            checked_at,
            channel,
            can_auto_update: channel.can_auto_update(),
        },
    }
}

/// Builds an error outcome for a failed update check.
#[must_use]
pub fn error_result(
    current_version: &str,
    channel: DistributionChannel,
    detail: impl Into<String>,
) -> UpdateCheckResult {
    UpdateCheckResult {
        status: UpdateStatusKind::Error,
        current_version: current_version.to_owned(),
        latest_version: None,
        release_url: None,
        notes: Some(detail.into()),
        checked_at: unix_now(),
        channel,
        can_auto_update: channel.can_auto_update(),
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_including_prereleases() {
        let manifest = UpdateManifest {
            version: "v0.2.0".to_owned(),
            notes: Some("Release highlights".to_owned()),
            url: Some("https://example.test/rametto/0.2.0".to_owned()),
        };
        let available = evaluate_manifest("0.1.0", DistributionChannel::AppImage, &manifest);
        assert_eq!(available.status, UpdateStatusKind::Available);
        assert_eq!(available.latest_version.as_deref(), Some("0.2.0"));
        assert!(available.can_auto_update);

        let up_to_date = evaluate_manifest("0.2.0", DistributionChannel::AppImage, &manifest);
        assert_eq!(up_to_date.status, UpdateStatusKind::UpToDate);

        let pre_to_stable =
            evaluate_manifest("0.2.0-rc.1", DistributionChannel::AppImage, &manifest);
        assert_eq!(pre_to_stable.status, UpdateStatusKind::Available);

        let invalid = UpdateManifest {
            version: "not-a-version".to_owned(),
            notes: None,
            url: None,
        };
        let err = evaluate_manifest("0.1.0", DistributionChannel::AppImage, &invalid);
        assert_eq!(err.status, UpdateStatusKind::Error);
    }

    #[test]
    fn github_release_url_normalizes_and_validates_versions() {
        assert_eq!(
            github_release_url("0.2.1").as_deref(),
            Some("https://github.com/gmstyle/rametto/releases/tag/v0.2.1")
        );
        assert_eq!(
            github_release_url(" v0.2.1 ").as_deref(),
            Some("https://github.com/gmstyle/rametto/releases/tag/v0.2.1")
        );
        assert_eq!(github_release_url(""), None);
        assert_eq!(github_release_url("v"), None);
        assert_eq!(github_release_url("0.2.1 bad"), None);
        assert_eq!(github_release_url("0.2.1\n"), None);
    }

    #[test]
    fn parses_full_tauri_v2_manifest_and_falls_back_to_github_release_url() {
        let raw = r#"{
            "version": "0.2.1",
            "notes": "Signed updater support",
            "pub_date": "2027-01-01T19:00:00Z",
            "platforms": {
                "linux-x86_64": {
                    "signature": "sig-placeholder",
                    "url": "https://github.com/gmstyle/rametto/releases/download/v0.2.1/Rametto_0.2.1_amd64.AppImage"
                }
            }
        }"#;
        let manifest: UpdateManifest = serde_json::from_str(raw).expect("valid Tauri manifest");
        let result = evaluate_manifest("0.2.0", DistributionChannel::SystemPackage, &manifest);
        assert_eq!(result.status, UpdateStatusKind::Available);
        assert_eq!(result.latest_version.as_deref(), Some("0.2.1"));
        assert_eq!(result.notes.as_deref(), Some("Signed updater support"));
        assert_eq!(
            result.release_url.as_deref(),
            Some("https://github.com/gmstyle/rametto/releases/tag/v0.2.1")
        );
        assert!(!result.can_auto_update);
    }

    #[test]
    fn check_manifest_file_handles_valid_malformed_and_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let valid_path = dir.path().join("latest.json");
        fs::write(
            &valid_path,
            r#"{"version":"v0.3.0","notes":"Next release"}"#,
        )
        .unwrap();
        let available = check_manifest_file(
            "0.2.0",
            DistributionChannel::AppImage,
            valid_path.as_os_str(),
        );
        assert_eq!(available.status, UpdateStatusKind::Available);
        assert_eq!(available.latest_version.as_deref(), Some("0.3.0"));
        assert_eq!(
            available.release_url.as_deref(),
            Some("https://github.com/gmstyle/rametto/releases/tag/v0.3.0")
        );

        let up_to_date = check_manifest_file(
            "0.3.0",
            DistributionChannel::AppImage,
            valid_path.as_os_str(),
        );
        assert_eq!(up_to_date.status, UpdateStatusKind::UpToDate);

        let bad_path = dir.path().join("bad.json");
        fs::write(&bad_path, "{not json").unwrap();
        let bad = check_manifest_file("0.2.0", DistributionChannel::AppImage, bad_path.as_os_str());
        assert_eq!(bad.status, UpdateStatusKind::Error);
        assert!(bad.notes.is_some());

        let missing_path = dir.path().join("missing.json");
        let missing = check_manifest_file(
            "0.2.0",
            DistributionChannel::AppImage,
            missing_path.as_os_str(),
        );
        assert_eq!(missing.status, UpdateStatusKind::Error);
        assert!(missing.notes.is_some());
    }

    #[test]
    fn channel_auto_update_flag_respects_package_managers() {
        assert!(!DistributionChannel::SystemPackage.can_auto_update());
        assert!(!DistributionChannel::Development.can_auto_update());
        assert!(DistributionChannel::AppImage.can_auto_update());
        assert!(DistributionChannel::WindowsInstaller.can_auto_update());
        assert_eq!(DistributionChannel::AppImage.display_label(), "AppImage");
        assert_eq!(
            DistributionChannel::SystemPackage.display_label(),
            "System package"
        );
        assert_eq!(
            DistributionChannel::Development.display_label(),
            "Development"
        );
        assert_eq!(
            DistributionChannel::WindowsInstaller.display_label(),
            "Windows installer"
        );
    }
}
