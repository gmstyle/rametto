//! Channel-aware, opt-in update check model.
//!
//! Rametto never performs unsolicited background update checks. Linux system
//! packages (`.deb`/`.rpm`) defer updates to the OS package manager; portable
//! builds (`AppImage`, future Windows installers) consume a signed
//! Tauri-compatible `latest.json` manifest when configured.

use std::cmp::Ordering;
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Optional environment variable pointing to a local JSON manifest file for
/// deterministic offline testing.
pub const UPDATE_MANIFEST_FILE_ENV: &str = "RAMETTO_UPDATE_MANIFEST_FILE";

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

/// Minimal Tauri-compatible `latest.json` release manifest.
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
    let Some(current) = SemVer::parse(current_version) else {
        return UpdateCheckResult {
            status: UpdateStatusKind::Error,
            current_version: current_version.to_owned(),
            latest_version: Some(manifest.version.clone()),
            release_url: manifest.url.clone(),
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
            release_url: manifest.url.clone(),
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
        release_url: manifest.url.clone(),
        notes: manifest.notes.clone(),
        checked_at,
        channel,
        can_auto_update: channel.can_auto_update(),
    }
}

/// Performs a channel-aware update check without making unsolicited network
/// requests.
#[must_use]
pub fn check_for_updates(current_version: &str) -> UpdateCheckResult {
    let channel = detect_channel();
    if let Some(path) = std::env::var_os(UPDATE_MANIFEST_FILE_ENV) {
        return match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<UpdateManifest>(&raw) {
                Ok(manifest) => evaluate_manifest(current_version, channel, &manifest),
                Err(error) => UpdateCheckResult {
                    status: UpdateStatusKind::Error,
                    current_version: current_version.to_owned(),
                    latest_version: None,
                    release_url: None,
                    notes: Some(error.to_string()),
                    checked_at: unix_now(),
                    channel,
                    can_auto_update: channel.can_auto_update(),
                },
            },
            Err(error) => UpdateCheckResult {
                status: UpdateStatusKind::Error,
                current_version: current_version.to_owned(),
                latest_version: None,
                release_url: None,
                notes: Some(error.to_string()),
                checked_at: unix_now(),
                channel,
                can_auto_update: channel.can_auto_update(),
            },
        };
    }

    if channel == DistributionChannel::SystemPackage {
        return UpdateCheckResult {
            status: UpdateStatusKind::ManagedByPackageManager,
            current_version: current_version.to_owned(),
            latest_version: None,
            release_url: None,
            notes: None,
            checked_at: unix_now(),
            channel,
            can_auto_update: false,
        };
    }

    UpdateCheckResult {
        status: UpdateStatusKind::Unconfigured,
        current_version: current_version.to_owned(),
        latest_version: None,
        release_url: None,
        notes: None,
        checked_at: unix_now(),
        channel,
        can_auto_update: channel.can_auto_update(),
    }
}

#[cfg(test)]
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
