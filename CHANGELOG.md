# Changelog

All notable changes to Rametto are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-30

### Added

- **Startup splash screen**: Added a startup splash screen and eliminated the
  initial light/dark theme and window flash on launch.

### Fixed

- **History Undo completeness**: Switched Undo after revert, cherry-pick, merge,
  rebase, continue, and skip to `git reset --keep` so working-tree changes
  introduced by the undone operation are cleanly reversed while unrelated local
  edits are preserved; soft/mixed resets keep their corresponding undo modes,
  and stale Undo prompts clear automatically when `HEAD` moves.
- **Command Palette reset**: Cleared the search query and active selection when
  confirming an item with Enter or click, as well as when closing the palette.
- **Multi-branch global search**: Extended commit search on both `git2` and Git
  CLI engines to walk `HEAD`, local branches, remote branches, and tags.
- **Diagnostics report export**: Defaulted the save dialog to an existing user
  directory (instead of an ephemeral AppImage mount path), formatted report
  timestamps as ISO-8601 UTC, and exported human-readable channel labels
  (`AppImage`, `System package`, `Development`, `Windows installer`).
- **Pluralization**: Fixed singular/plural changed-file counts (`1 file` /
  `2 files`) across all bundled locales (`en`, `it`, `es`, `fr`).
- **Transient banners & sync errors**: Auto-dismissed sidebar and sync success
  notices after a short delay, cleared stale sync errors when remotes change,
  and collapsed raw diagnostic output in sync error banners behind a
  **Details / Hide details** toggle.
- **AppImage child-process environment**: Sanitized AppImage `LD_LIBRARY_PATH`
  and GTK/loader variables before spawning `git` and external desktop launchers
  to eliminate `libpcre2-8.so.0` warnings.

### Documentation

- Refreshed `README.md` into a product showcase with Linux installation
  instructions, SHA-256 verification, and theme-adaptive English dark/light
  screenshots.
- Added `CONTRIBUTING.md` and GitHub Issue Templates (`bug_report.yml`,
  `feature_request.yml`, `config.yml`).

## [0.1.0] - 2026-12-29

### Added

- **Foundations & architecture (M0)**: Tauri v2 + Rust workspace
  (`rametto-core`, `src-tauri`), React 19 + TypeScript + Vite + Tailwind CSS v4
  frontend, `tauri-specta` typed IPC bindings, vendored `libgit2` via `git2`,
  Git CLI fallback engine behind a capability-aware router, Radix Primitives,
  CI workflow, and Linux bundle smoke test.
- **Read-only Git browser (M1–M2)**: Open local repositories via dialog, recent
  list, or drag and drop; multi-repository tabs with session persistence;
  searchable refs sidebar; virtualized commit graph with incremental lane
  geometry; commit detail inspector; unified and side-by-side diff viewer with
  lazy Shiki highlighting; bounded `.git` + pruned working-tree watcher emitting
  scoped `repo://changed` events.
- **Local writes (M3)**: Whole-file, hunk, and line staging/unstaging with
  stale-diff protection; discard confirmation; commit and amend with hook and
  external-filter CLI fallback; branch create/rename/delete/checkout; lightweight
  and annotated tags; stash push/apply/pop/drop; global history search command
  palette (`Ctrl+K`) and keyboard shortcuts.
- **Synchronization (M4)**: Remotes management (add, edit URL, rename, remove),
  fetch, pull (merge/rebase/ff-only), push with upstream tracking and
  `--force-with-lease`, progress reporting, job cancellation, ahead/behind
  indicators, and credential redaction.
- **History operations & conflict resolution (M5)**: Merge, rebase,
  cherry-pick, revert, reset (`soft`/`mixed`/`hard`), HEAD reflog drawer with
  safe undo prompts, and three-way conflict resolver with stage inspection.
- **Fork-inspired UI/UX redesign**: Viewport-locked single-window shell, slim
  header/footer/repository toolbars, zero-clutter `ActionMenu` and
  `RowContextMenu` interactions, resizable split panes, strict separation
  between the SVG commit graph rail and commit selection cards, Diff Peek
  (`Space`), and five persisted light/dark color palettes (`cobalt` default,
  `teal`, `ink`, `copper`, `forest`).
- **UX polish & desktop workflows**:
  - All-branches vs current-branch commit log scope toggle, seamless SVG
    graph curves, and automatic scroll-to-commit when selecting branches,
    tags, remotes, reflog entries, or search results (with automatic scope
    switching, filter clearing, and pagination).
  - Cross-branch stash apply/pop with conflict recovery and clickable stash
    diff inspection (including untracked files) with direct Apply/Pop/Drop
    actions.
  - Rich right-click context menus across working-tree files, Local Changes,
    commit graph rows, and changed-file lists, native WebKitGTK context-menu
    suppression on non-editable shell areas, compact working-tree header
    with `Stage all`/`Unstage all`, and `Ctrl/Shift+Click` multi-selection
    for batch stage, unstage, discard, and path-scoped stash push.
  - Persisted workspace split sizes and inspector layout (`bottom`/`right`),
    shell-free desktop launchers to open repositories or files in the
    terminal, editor, or file manager, and refined WebKitGTK focus rings and
    dark-mode contrast.
- **Hardening & distribution (M6)**:
  - Local-first rotating diagnostics logger (`rametto.log`, 2 MiB cap,
    200-entry ring buffer) and panic crash hook (`last-crash.log`) with zero
    telemetry and credential/token redaction.
  - Diagnostics & updates dialog accessible from Settings with report export,
    log clearing, and channel-aware opt-in update checks (`checkForUpdates`
    defaults to `false`).
  - Expanded bundled locales: English (`en`), Italian (`it`), Spanish (`es`),
    and French (`fr`) with automated key and placeholder parity tests.
  - Performance hardening: trimmed graph cursor frontiers, `.recurse_ignored_dirs(false)`
    status scans, low-allocation ASCII commit search, memoized date formatters,
    and a synthetic 2,500-commit integration test suite.
  - Release workflow (`.github/workflows/release.yml`) for Linux `.deb`, `.rpm`,
    and `.AppImage` bundles with SHA-256 checksums, plus
    `docs/WINDOWS_FEASIBILITY.md`.
