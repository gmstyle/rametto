# M6 Specification — Hardening and Distribution

Status: implemented on `dev`.
Related ADR: [0014 — Diagnostics, Opt-in Updates, Hardening, and Distribution](../adr/0014-diagnostics-updates-and-distribution.md).

## 1. User stories

- As a user reporting a bug, I can view local diagnostic logs, see if Rametto
  recorded a recent crash, clear old logs, and export a sanitized report file —
  knowing no telemetry is collected or sent automatically.
- As a Linux user, I can opt in to update checks in Settings. When installed via
  `.deb` or `.rpm`, Rametto tells me updates are managed by my system package
  manager; when running as an `AppImage`, Rametto evaluates signed release
  manifests cleanly without unsolicited network traffic.
- As a user opening a large repository (thousands of commits and branches),
  graph pagination, search, status, and scrolling stay responsive with bounded
  memory usage and low allocation overhead.
- As a Spanish- or French-speaking user, I can use Rametto in my language with
  complete parity alongside English and Italian.
- As a maintainer, I have a release workflow generating Linux bundles with
  SHA-256 checksums, a changelog, and a concrete Windows feasibility guide.

## 2. IPC contracts (`src-tauri`)

All commands are exposed via `tauri-specta` and exported to
`src/lib/bindings.ts`.

### Settings additions

- `UiLocaleDto`: `'en' | 'it' | 'es' | 'fr'`
- `AppSettingsDto.checkForUpdates`: `boolean | null` (defaults to `false` when
  unset; never enables background network calls by default).

### Diagnostics & update commands

| Command                     | Input          | Output                  | Notes                                                                    |
| --------------------------- | -------------- | ----------------------- | ------------------------------------------------------------------------ |
| `diagnostics_summary`       | none           | `DiagnosticsSummaryDto` | Returns version, OS, arch, channel, log dir, entries, and `lastCrash`.   |
| `export_diagnostics_report` | `path: string` | `null`                  | Writes a sanitized text report with system metadata, crash, and entries. |
| `clear_diagnostics_log`     | none           | `null`                  | Clears ring buffer, rotates/removes log files, and removes last crash.   |
| `check_for_updates`         | none           | `UpdateStatusDto`       | Channel-aware check; never makes unsolicited network calls.              |

### DTO shapes

- `DiagnosticLevelDto`: `'info' | 'warn' | 'error'`
- `DiagnosticEntryDto`: `{ timestampUnix, level, target, message }`
- `CrashReportDto`: `{ timestampUnix, summary, path }`
- `DistributionChannelDto`: `'appImage' | 'systemPackage' | 'development' | 'windowsInstaller'`
- `DiagnosticsSummaryDto`: `{ appVersion, os, arch, channel, logDir, telemetryEnabled, entries, lastCrash }`
- `UpdateStatusKindDto`: `'upToDate' | 'available' | 'managedByPackageManager' | 'unconfigured' | 'error'`
- `UpdateStatusDto`: `{ status, currentVersion, latestVersion, releaseUrl, notes, checkedAt, channel, canAutoUpdate }`

## 3. Core performance hardening contracts

1. `assign_lane` trims trailing `None` entries from the open-lane frontier
   after calculating row geometry so cursors stay compact on long histories.
2. `Git2Engine::status` disables recursion into ignored directories
   (`.recurse_ignored_dirs(false)`).
3. `Git2Engine::search_commits` checks message, author name/email, and (only
   for hex queries) OID prefix with zero-allocation ASCII case-insensitive
   matching before allocating `CommitSummary`.
4. `crates/rametto-core/tests/m6_hardening.rs` covers a synthetic 2,500-commit
   repository with merges, verifying pagination parity, search parity,
   cancellation, and large-diff truncation.

## 4. Acceptance criteria

- Zero telemetry by default; every diagnostic entry, crash file, and exported
  report scrubs URL credentials and common token patterns.
- `rametto.log` rotates at 2 MiB; in-memory ring buffer caps at 200 entries.
- Update check returns `managedByPackageManager` for system packages,
  `available`/`upToDate`/`error` for local test manifests, and `unconfigured`
  when no feed is configured.
- All four locales (`en`, `it`, `es`, `fr`) have identical keys, non-empty
  strings, and identical `{{placeholder}}` sets enforced by Vitest.
- Diagnostics dialog is accessible from the Settings popover and covers loading,
  empty, crash alert, update status, opt-in toggle, export, and clear actions.
- All Rust (`fmt`, `clippy`, `test`) and frontend (`format:check`, `lint`,
  `typecheck`, `test`, `build`) checks pass cleanly.
