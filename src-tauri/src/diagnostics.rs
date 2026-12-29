//! Local-first bounded rotating diagnostics and panic crash capture.
//!
//! No telemetry is collected or transmitted. All logged messages, crash
//! payloads and exported reports scrub URL credentials and common secret token
//! patterns before persistence or display.

use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rametto_core::redact_url_credentials;
use serde::{Deserialize, Serialize};

/// Primary rotating log file name inside the OS log directory.
pub const LOG_FILE_NAME: &str = "rametto.log";
/// Rotated backup log file name.
pub const ROTATED_LOG_FILE_NAME: &str = "rametto.log.1";
/// Local crash report file written by the panic hook.
pub const CRASH_FILE_NAME: &str = "last-crash.log";
/// Maximum size in bytes of `rametto.log` before rotating to `rametto.log.1`.
pub const MAX_LOG_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Maximum number of entries retained in the in-memory ring buffer.
pub const MAX_RING_ENTRIES: usize = 200;

/// Severity level for a local diagnostic log entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticLevel {
    /// Informational lifecycle event.
    Info,
    /// Non-fatal degradation or recoverable issue.
    Warn,
    /// Error condition requiring attention.
    Error,
}

impl DiagnosticLevel {
    /// Short uppercase label used in log files and exported reports.
    #[must_use]
    pub const fn as_label(self) -> &'static str {
        match self {
            Self::Info => "INFO",
            Self::Warn => "WARN",
            Self::Error => "ERROR",
        }
    }
}

/// One sanitized diagnostic entry retained in memory and written to disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticEntry {
    /// Unix timestamp in seconds when the event was recorded.
    pub timestamp_unix: i64,
    /// Severity level.
    pub level: DiagnosticLevel,
    /// Subsystem or module name.
    pub target: String,
    /// Sanitized message text.
    pub message: String,
}

/// Summary of the most recent captured panic report, if present.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    /// Unix timestamp in seconds when the crash file was written.
    pub timestamp_unix: i64,
    /// First non-empty summary line from the crash report.
    pub summary: String,
    /// Local path to the crash report file.
    pub path: String,
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs().min(i64::MAX as u64) as i64)
}

/// Formats a Unix timestamp in seconds as an ISO-8601 UTC string
/// (`YYYY-MM-DDTHH:MM:SSZ`).
#[must_use]
pub fn format_utc_timestamp(unix_secs: i64) -> String {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil-from-days algorithm.
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Picks the first existing directory from `candidates` and appends
/// `rametto-diagnostics.txt`. Falls back to the first candidate or a bare file
/// name when none exist on disk.
#[must_use]
pub fn default_export_path(candidates: &[Option<PathBuf>]) -> PathBuf {
    let file_name = "rametto-diagnostics.txt";
    for candidate in candidates.iter().flatten() {
        if candidate.is_dir() {
            return candidate.join(file_name);
        }
    }
    if let Some(first) = candidates.iter().flatten().next() {
        return first.join(file_name);
    }
    PathBuf::from(file_name)
}

/// Scrubs URL credentials and common bearer/PAT tokens from diagnostic text.
#[must_use]
pub fn redact_diagnostic_text(text: &str) -> String {
    let mut scrubbed = redact_url_credentials(text);
    scrubbed = redact_prefixed_secret(&scrubbed, "Bearer ", "[REDACTED]");
    scrubbed = redact_prefixed_secret(&scrubbed, "ghp_", "[REDACTED]");
    scrubbed = redact_prefixed_secret(&scrubbed, "github_pat_", "[REDACTED]");
    scrubbed = redact_prefixed_secret(&scrubbed, "glpat-", "[REDACTED]");
    scrubbed
}

fn redact_prefixed_secret(input: &str, prefix: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(prefix) {
        out.push_str(&rest[..pos]);
        out.push_str(prefix);
        out.push_str(replacement);
        let after_prefix = &rest[pos + prefix.len()..];
        let token_len = after_prefix
            .find(|ch: char| ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | ')' | ']'))
            .unwrap_or(after_prefix.len());
        rest = &after_prefix[token_len..];
    }
    out.push_str(rest);
    out
}

#[derive(Debug)]
struct LoggerInner {
    log_dir: Option<PathBuf>,
    entries: VecDeque<DiagnosticEntry>,
}

/// Thread-safe bounded diagnostic logger backed by an optional rotating file.
#[derive(Debug, Clone)]
pub struct DiagnosticLogger {
    inner: Arc<Mutex<LoggerInner>>,
}

impl Default for DiagnosticLogger {
    fn default() -> Self {
        Self::in_memory()
    }
}

impl DiagnosticLogger {
    /// Creates a logger writing bounded rotating logs into `log_dir`.
    #[must_use]
    pub fn new(log_dir: PathBuf) -> Self {
        Self {
            inner: Arc::new(Mutex::new(LoggerInner {
                log_dir: Some(log_dir),
                entries: VecDeque::new(),
            })),
        }
    }

    /// Creates an in-memory logger for unit tests and isolated contexts.
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            inner: Arc::new(Mutex::new(LoggerInner {
                log_dir: None,
                entries: VecDeque::new(),
            })),
        }
    }

    /// Records an informational diagnostic entry.
    pub fn info(&self, target: &str, message: impl AsRef<str>) {
        self.record(DiagnosticLevel::Info, target, message.as_ref());
    }

    /// Records a warning diagnostic entry.
    pub fn warn(&self, target: &str, message: impl AsRef<str>) {
        self.record(DiagnosticLevel::Warn, target, message.as_ref());
    }

    /// Records an error diagnostic entry.
    #[cfg(test)]
    pub fn error(&self, target: &str, message: impl AsRef<str>) {
        self.record(DiagnosticLevel::Error, target, message.as_ref());
    }

    /// Appends a sanitized entry to the ring buffer and rotating log file.
    pub fn record(&self, level: DiagnosticLevel, target: &str, message: &str) {
        let entry = DiagnosticEntry {
            timestamp_unix: unix_now(),
            level,
            target: target.to_owned(),
            message: redact_diagnostic_text(message),
        };
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.entries.len() >= MAX_RING_ENTRIES {
            guard.entries.pop_front();
        }
        if let Some(dir) = &guard.log_dir {
            append_rotating_line(dir, &entry);
        }
        guard.entries.push_back(entry);
    }

    /// Returns a snapshot of recent entries, oldest first.
    #[must_use]
    pub fn entries(&self) -> Vec<DiagnosticEntry> {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.entries.iter().cloned().collect()
    }

    /// Returns the configured log directory path, if any.
    #[must_use]
    pub fn log_dir(&self) -> Option<PathBuf> {
        let guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.log_dir.clone()
    }

    /// Reads the latest captured crash report from `log_dir/last-crash.log`.
    #[must_use]
    pub fn read_last_crash(&self) -> Option<CrashReport> {
        let dir = self.log_dir()?;
        let path = dir.join(CRASH_FILE_NAME);
        let content = fs::read_to_string(&path).ok()?;
        let summary = content
            .lines()
            .find_map(|line| line.strip_prefix("Summary: "))
            .or_else(|| content.lines().find(|line| !line.trim().is_empty()))
            .unwrap_or("Unexpected panic")
            .to_owned();
        let timestamp_unix = content
            .lines()
            .find_map(|line| line.strip_prefix("Timestamp: "))
            .and_then(|value| value.trim().parse::<i64>().ok())
            .unwrap_or(0);
        Some(CrashReport {
            timestamp_unix,
            summary: redact_diagnostic_text(&summary),
            path: path.to_string_lossy().into_owned(),
        })
    }

    /// Clears in-memory entries and removes local log and crash files.
    ///
    /// # Errors
    ///
    /// Returns an I/O error if an existing log file cannot be removed.
    pub fn clear(&self) -> Result<(), std::io::Error> {
        let dir = {
            let mut guard = self
                .inner
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.entries.clear();
            guard.log_dir.clone()
        };
        if let Some(dir) = dir {
            for name in [LOG_FILE_NAME, ROTATED_LOG_FILE_NAME, CRASH_FILE_NAME] {
                let path = dir.join(name);
                match fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
        }
        Ok(())
    }

    /// Writes a sanitized diagnostic report to `destination`.
    ///
    /// # Errors
    ///
    /// Returns an I/O error if the destination cannot be written.
    pub fn export_report(
        &self,
        destination: &Path,
        app_version: &str,
        channel: &str,
    ) -> Result<(), std::io::Error> {
        let entries = self.entries();
        let last_crash = self.read_last_crash();
        let mut out = String::new();
        out.push_str("Rametto Diagnostic Report\n");
        out.push_str("=========================\n");
        out.push_str(&format!("App version: {app_version}\n"));
        out.push_str(&format!("OS: {}\n", std::env::consts::OS));
        out.push_str(&format!("Arch: {}\n", std::env::consts::ARCH));
        out.push_str(&format!("Channel: {channel}\n"));
        out.push_str("Telemetry: disabled (local only)\n");
        out.push_str(&format!(
            "Generated at: {}\n\n",
            format_utc_timestamp(unix_now())
        ));

        if let Some(crash) = last_crash {
            out.push_str("Last crash report\n-----------------\n");
            let crash_ts = if crash.timestamp_unix > 0 {
                format_utc_timestamp(crash.timestamp_unix)
            } else {
                "unknown".to_owned()
            };
            out.push_str(&format!("Timestamp: {crash_ts}\n"));
            out.push_str(&format!("Summary: {}\n\n", crash.summary));
        }

        out.push_str(&format!("Recent log entries ({})\n", entries.len()));
        out.push_str("-----------------------\n");
        for entry in entries {
            out.push_str(&format!(
                "[{}] {} {}: {}\n",
                format_utc_timestamp(entry.timestamp_unix),
                entry.level.as_label(),
                entry.target,
                entry.message
            ));
        }

        if let Some(parent) = destination.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)?;
        }
        fs::write(destination, redact_diagnostic_text(&out))
    }
}

fn append_rotating_line(log_dir: &Path, entry: &DiagnosticEntry) {
    if fs::create_dir_all(log_dir).is_err() {
        return;
    }
    let log_path = log_dir.join(LOG_FILE_NAME);
    if let Ok(metadata) = fs::metadata(&log_path)
        && metadata.len() >= MAX_LOG_FILE_BYTES
    {
        let rotated = log_dir.join(ROTATED_LOG_FILE_NAME);
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(&log_path, &rotated);
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let _ = writeln!(
            file,
            "[{}] {} {}: {}",
            entry.timestamp_unix,
            entry.level.as_label(),
            entry.target,
            entry.message
        );
    }
}

/// Installs a panic hook that writes a sanitized local crash file before
/// delegating to the previously installed panic hook.
pub fn install_panic_hook(log_dir: PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = write_crash_file(&log_dir, info);
        previous(info);
    }));
}

fn write_crash_file(log_dir: &Path, info: &std::panic::PanicHookInfo<'_>) -> std::io::Result<()> {
    fs::create_dir_all(log_dir)?;
    let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = info.payload().downcast_ref::<String>() {
        s.clone()
    } else {
        "non-string panic payload".to_owned()
    };
    let location = info
        .location()
        .map_or_else(|| "unknown".to_owned(), |loc| format!("{loc}"));
    let body = format!(
        "Rametto Crash Report\nVersion: {}\nOS: {} ({})\nTimestamp: {}\nLocation: {}\nSummary: {}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        unix_now(),
        location,
        redact_diagnostic_text(&payload),
    );
    fs::write(log_dir.join(CRASH_FILE_NAME), body)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn redacts_url_credentials_and_common_tokens() {
        let input = "auth failed for https://user:secret@example.com/repo.git with Bearer tok_123 and ghp_abc123456";
        let scrubbed = redact_diagnostic_text(input);
        assert!(!scrubbed.contains("secret"));
        assert!(!scrubbed.contains("tok_123"));
        assert!(!scrubbed.contains("ghp_abc123456"));
        assert!(scrubbed.contains("Bearer [REDACTED]"));
        assert!(scrubbed.contains("ghp_[REDACTED]"));
    }

    #[test]
    fn caps_ring_buffer_and_rotates_log_file() {
        let dir = TempDir::new().expect("tempdir");
        let logger = DiagnosticLogger::new(dir.path().to_path_buf());
        for i in 0..(MAX_RING_ENTRIES + 25) {
            logger.info("test", format!("entry-{i}"));
        }
        let entries = logger.entries();
        assert_eq!(entries.len(), MAX_RING_ENTRIES);
        assert_eq!(entries[0].message, "entry-25");
        assert_eq!(entries[MAX_RING_ENTRIES - 1].message, "entry-224");

        // Force rotation by writing an oversized primary log file.
        let log_path = dir.path().join(LOG_FILE_NAME);
        fs::write(&log_path, vec![b'x'; MAX_LOG_FILE_BYTES as usize]).expect("seed log");
        logger.warn("test", "after rotation");
        assert!(dir.path().join(ROTATED_LOG_FILE_NAME).exists());
        let latest = fs::read_to_string(&log_path).expect("read new log");
        assert!(latest.contains("after rotation"));
    }

    #[test]
    fn reads_crash_exports_sanitized_report_and_clears() {
        let dir = TempDir::new().expect("tempdir");
        let log_dir = dir.path().join("logs");
        fs::create_dir_all(&log_dir).expect("mkdir");
        fs::write(
            log_dir.join(CRASH_FILE_NAME),
            "Timestamp: 1700000000\nSummary: boom with ghp_secret999\n",
        )
        .expect("write crash");

        let logger = DiagnosticLogger::new(log_dir.clone());
        logger.error("sync", "failed https://alice:pw@git.test/repo.git");

        let crash = logger.read_last_crash().expect("crash report");
        assert_eq!(crash.timestamp_unix, 1_700_000_000);
        assert!(!crash.summary.contains("ghp_secret999"));

        let export_path = dir.path().join("report.txt");
        logger
            .export_report(&export_path, "0.1.0", "Development")
            .expect("export");
        let report = fs::read_to_string(&export_path).expect("read report");
        assert!(report.contains("Rametto Diagnostic Report"));
        assert!(report.contains("Channel: Development"));
        assert!(report.contains("Telemetry: disabled"));
        assert!(report.contains("Timestamp: 2023-11-14T22:13:20Z"));
        assert!(report.contains("Generated at: 20"));
        assert!(!report.contains("alice:pw"));
        assert!(!report.contains("ghp_secret999"));

        logger.clear().expect("clear");
        assert!(logger.entries().is_empty());
        assert!(logger.read_last_crash().is_none());
        assert!(!log_dir.join(LOG_FILE_NAME).exists());
    }

    #[test]
    fn formats_utc_timestamps_and_picks_existing_export_dir() {
        assert_eq!(format_utc_timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc_timestamp(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(format_utc_timestamp(1_709_164_800), "2024-02-29T00:00:00Z");

        let dir = TempDir::new().expect("tempdir");
        let missing = dir.path().join("does-not-exist");
        let existing = dir.path().join("docs");
        fs::create_dir_all(&existing).expect("mkdir");
        assert_eq!(
            default_export_path(&[Some(missing), Some(existing.clone())]),
            existing.join("rametto-diagnostics.txt")
        );
        assert_eq!(
            default_export_path(&[None]),
            PathBuf::from("rametto-diagnostics.txt")
        );
    }
}
