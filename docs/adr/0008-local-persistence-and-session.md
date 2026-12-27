# ADR 0008 — Local persistence and session

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

Rametto stores non-secret settings, recent repositories and optionally the open
tab session. The plan mentions settings and recent repositories but not where
or how they are persisted. Scattering state between WebView `localStorage`,
plugins and Rust files would make migrations and corruption handling unclear.

## Decision

- All persistent non-secret application state is managed in Rust in the Tauri
  shell (or a pure-Rust persistence module testable without Tauri).
- Files live under `app_config_dir()` resolved by Tauri (Linux:
  `$XDG_CONFIG_HOME/rametto`, default `~/.config/rametto`; Windows later uses
  the platform equivalent):
  - `settings.json`: `schemaVersion`, `locale`, `theme`, `density`,
    `recentRepositories` (cap 20, validated on load).
  - `session.json`: `schemaVersion`, open repository tabs (canonical path +
    display name), active tab. Session restore is best-effort and non-blocking;
    missing/renamed repositories are skipped with a notice.
- Writes are **atomic**: write to a temporary file in the same directory, flush
  and sync, then rename over the destination. No partial file is ever observed.
- Both files carry `schemaVersion`; load runs explicit migrations. A corrupt
  file is preserved as `<name>.corrupt` and defaults are used with a non-fatal
  diagnostic. A newer unknown schema version is not silently overwritten.
- The frontend hydrates settings/session through commands at startup. Zustand
  receives the values at runtime only; `localStorage` is not used for settings,
  session, repository data or credentials.
- No secrets are stored: future remote auth uses Git credential helpers/SSH
  agent; forge tokens will use the OS keyring.

## Consequences

- Deterministic, testable persistence; future settings additions require a
  schema migration.
- Writes happen on user changes with debounce, never per render.
- M0 fixes the design and module boundary; the persistence implementation lands
  with the first settings/session feature (M1/M2).

## Alternatives considered

- **`tauri-plugin-store`**: convenient JSON store, but less control over schema
  migrations, atomic rename and corruption recovery; still possible internally,
  but not required.
- **WebView `localStorage`**: easy but WebView data can be cleared/migrated
  independently, is not accessible to Rust services, and encourages secret
  leaks.
