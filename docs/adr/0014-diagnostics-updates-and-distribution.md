# ADR 0014 — Diagnostics, Opt-in Updates, Hardening, and Distribution

Status: accepted (M6).

## Context

Milestones M0 through M5 established Rametto's hexagonal core, dual-engine
router, Fork-inspired viewport-locked UI, five persisted color palettes, local
writes, remote synchronization, history operations, and conflict resolution.
Milestone M6 prepares Rametto for stable distribution:

1. Users and maintainers need actionable crash and diagnostic information
   without introducing telemetry or leaking credentials.
2. Distribution spans Linux system packages (`.deb`, `.rpm`) and portable
   `AppImage` bundles today, with Windows installers planned later. Update
   checks must respect package-manager ownership and stay strictly opt-in.
3. Large repositories (thousands of commits, merges, and huge diffs) must keep
   memory usage and search latency bounded across both Git engines and the UI.
4. UI localization expands from two (`en`, `it`) to four bundled languages
   (`en`, `it`, `es`, `fr`) with automated key and placeholder parity checks.

## Decision

### 1. Local-first rotating diagnostics and crash capture (zero telemetry)

- `src-tauri/src/diagnostics.rs` provides a thread-safe `DiagnosticLogger`
  backed by a bounded in-memory ring buffer (200 entries) and a rotating log
  file under the OS log directory (`rametto.log`, rotating to `rametto.log.1`
  at 2 MiB).
- A panic hook installed at startup chains to the previous hook and writes a
  sanitized local crash report (`last-crash.log`) containing the app version,
  OS/architecture, Unix timestamp, panic location, and redacted message.
- Every logged message, crash payload, and exported diagnostic report passes
  through `redact_diagnostic_text`, which combines
  `rametto_core::redact_url_credentials` with secret-pattern scrubbing
  (`Bearer`, `ghp_`, `github_pat_`, `glpat-`).
- No telemetry or background network upload exists anywhere in the app. Users
  inspect, clear, or explicitly export diagnostics through a local dialog.

### 2. Channel-aware, opt-in update checks

- `settings.json` gains an optional `checkForUpdates: boolean | null` field
  that defaults to `false` (disabled).
- `src-tauri/src/updates.rs` detects the runtime `DistributionChannel`:
  - `development` (debug builds)
  - `appImage` (Linux release with `APPIMAGE` set)
  - `systemPackage` (Linux `.deb`/`.rpm` release builds)
  - `windowsInstaller` (future Windows builds)
- On `systemPackage`, update checks return `managedByPackageManager` instead of
  prompting for self-updates.
- On `appImage` / `windowsInstaller` / `development`, the checker parses a
  Tauri-compatible `latest.json` manifest (version, notes, `pub_date`, `url`)
  and compares semantic versions (`major.minor.patch` with optional prerelease).
  Until a signed release feed is configured in a release build, the checker
  returns `unconfigured` without making unsolicited network calls. Automated
  tests and offline validation can supply a local manifest path via
  `RAMETTO_UPDATE_MANIFEST_FILE`.

### 3. Performance hardening on large repositories

- `rametto_core::log::assign_lane` trims trailing free (`None`) lanes from the
  cursor frontier _after_ emitting row geometry (`lanes_before`, `lanes_after`,
  `parent_lanes`, `lane_count`). This prevents unbounded cursor growth on
  histories with many merged topic branches while preserving deterministic
  pagination.
- `Git2Engine::status` explicitly sets `.recurse_ignored_dirs(false)` so large
  ignored directory trees are skipped during status scans.
- `Git2Engine::search_commits` performs zero-allocation ASCII case-insensitive
  matching directly on commit message, author name, author email, and (only
  when the query is hexadecimal) commit OID before constructing a full
  `CommitSummary`.
- In the frontend, `Intl.DateTimeFormat` instances are memoized by locale in
  `CommitGraph` and `CommitDetail`, and `graphWidth` calculation avoids
  per-row temporary array allocations.
- A synthetic 2,500-commit integration suite (`m6_hardening.rs`) verifies
  multi-page graph pagination parity, tail commit search parity, cancellation,
  and large-diff truncation across both engines.

### 4. Expanded bundled locales with automated parity

- Rametto bundles four locales: `en`, `it`, `es`, and `fr`.
- `src/lib/i18n.ts` detects `it`, `es`, and `fr` prefixes from
  `navigator.language` and falls back to `en`.
- `src/locales/locales.test.ts` enforces exact key parity, non-empty values,
  and exact `{{placeholder}}` variable parity across all four catalogs.

### 5. Distribution and release automation

- `.github/workflows/release.yml` builds `.deb`, `.rpm`, and `.AppImage`
  artifacts on `v*` tags or manual `workflow_dispatch`, generates SHA-256
  checksums, and executes `./scripts/smoke-linux-bundles.sh` before uploading
  release artifacts.
- `docs/WINDOWS_FEASIBILITY.md` documents the technical checklist required to
  ship Rametto on Windows without modifying the core architecture.

## Consequences

- Zero new external Cargo or npm dependencies are required for M6, keeping
  builds reproducible and fast.
- Diagnostics are immediately useful for bug reports without risking user
  privacy or exposing Git credentials.
- Linux `.deb`/`.rpm` users are never nagged by an incompatible self-updater.
- Future Windows packaging and signed auto-update feeds plug cleanly into the
  existing `updates.rs` channel model and `DiagnosticLogger`.
