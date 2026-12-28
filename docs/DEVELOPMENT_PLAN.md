# Rametto — Development Plan

Status: active development plan. M0 (Foundations), M1 (Walking skeleton),
M2 (MAP read experience), M3 (MAP local writes and v0.1 release), M4
(Synchronization) and M5 (History and conflicts) are complete; the next
milestone is M6 (Hardening and distribution). See `ARCHITECTURE.md` and the
ADRs in `docs/adr/` for the detailed decisions referenced throughout this plan.
Project root: `/home/gmstyle/VisualStudioCodeProjects/rametto`

## 1. Vision

Rametto is a fast, local-first, open-source Git desktop client for Linux (with Windows planned later), built with Tauri v2, Rust, React and TypeScript. It aims to combine the power and density of Fork with the clarity of GitKraken and a few modern touches: command palette, keyboard-first flows, contextual actions and a calm, focused interface.

Product principles:

- Local-first and fast; no account required.
- Powerful without clutter.
- Safe by default: destructive actions are explicit, reversible actions offer undo where possible.
- Open source under GPLv3.
- Polished first release: **MAP (Minimum Awesome Product)**, not a bare MVP.

## 2. Confirmed decisions

| Topic                 | Decision                                                                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Name                  | Rametto                                                                                                                                 |
| App identifier        | `com.gmstyle.rametto`                                                                                                                   |
| License               | GPLv3                                                                                                                                   |
| Stack                 | Tauri v2, Rust, React, TypeScript, Vite                                                                                                 |
| Git engine            | `git2` (libgit2) as primary backend, Git CLI as fallback; `gix` may be evaluated later behind the same interface                        |
| Frontend data         | TanStack Query for backend state, Zustand for ephemeral UI state                                                                        |
| Styling / UI          | Tailwind CSS v4 with design tokens, Radix Primitives (`radix-ui` unified package), Lucide icons (ADR 0004)                              |
| Package manager       | pnpm 12.31.0, Node.js 22 LTS pinned (ADR 0010)                                                                                          |
| i18n                  | i18next + react-i18next with typed JSON catalogs in `src/locales` (ADR 0010)                                                            |
| Heavy UI              | TanStack Virtual for graph and diffs, Shiki for syntax highlighting with size/line thresholds                                           |
| Window model          | Single window with tabs for open repositories                                                                                           |
| UI languages          | English and Italian from the start, i18n infrastructure in place                                                                        |
| Project language      | Source code, identifiers, comments, README, specs, ADRs and commit messages in English only                                             |
| Concurrency           | Per-repository coordinator serializes mutations; reads run concurrently on independent libgit2 handles in the blocking pool (ADR 0001)  |
| Partial staging       | Diff DTO with explicit side/base and stable hunk/line ids; patch generated and applied in Rust via libgit2 with CLI fallback (ADR 0005) |
| Change detection      | Bounded `.git` + pruned working-tree watcher; scoped `repo://changed` payload; self-trigger suppression (ADR 0006)                      |
| Graph and search      | Incremental graph lanes in Rust with cursor; full-history search as cancellable Rust job (ADR 0007)                                     |
| Local persistence     | Versioned atomic JSON files (`settings.json`, `session.json`) in app config dir, managed in Rust (ADR 0008)                             |
| Paths and large diffs | Raw byte paths, lossy display only, encoding flags, core-enforced diff limits and highlighting thresholds (ADR 0009)                    |
| Linux packaging       | deb, rpm, AppImage with vendored libgit2; bundle + headless startup smoke test in CI from M0/M1 (ADR 0011)                              |
| First release scope   | Local repositories, up to commit; includes branches, tags, stash and checkout                                                           |
| Release quality bar   | MAP: complete UX states, keyboard support, accessibility, i18n, performance, tests                                                      |

## 3. Scope of the first release (MAP v0.1)

### In scope

- Open a local repository via file dialog, recent repositories, or drag and drop.
- Multiple repository tabs in one window.
- Repository state: current branch, detached HEAD, in-progress operations.
- Working tree status: staged, unstaged, untracked, renamed, conflicted.
- Commit graph with refs decoration (local branches, remote branches, tags, HEAD).
- Commit details and diff viewer (unified and side-by-side).
- Working tree row pinned at the top of the graph.
- Stage and unstage files, hunks and lines; discard changes with confirmation.
- Commit and amend, including commit message validation and hook output.
- Branches: create, rename, delete, checkout.
- Tags: create, delete (lightweight and annotated).
- Stash: push, pop, apply, drop.
- External change detection via filesystem watcher; refresh on `repo://changed`.
- Command palette, keyboard shortcuts, global search across refs and commits.
- Light and dark themes, adjustable density, English and Italian UI.
- Recent repositories and application settings (non-secret).
- Linux packages: deb, rpm, AppImage.

### Out of scope for v0.1

- Fetch, pull, push, remotes management and credentials.
- Merge, rebase, cherry-pick, revert, reset and interactive history editing.
- Visual conflict resolution.
- Forge integrations (GitHub, GitLab, etc.), pull requests, issues.
- Worktrees, submodules, Git LFS management, commit signing UI.
- Windows packaging and auto-update.

## 4. Architecture

### 4.1 Overview

Hexagonal-style architecture with a Rust core independent from Tauri:

```text
React UI (features + design system)
        │  typed invoke / events (tauri-specta)
Tauri shell (commands, app state, jobs, watcher, plugins)
        │
rametto-core (services, domain model, GitEngine port)
        │
Git2Engine (primary) + GitCliEngine (fallback) behind a capability-aware router
```

Rules:

- `rametto-core` has no dependency on Tauri and can be tested against real Git repositories.
- Tauri commands are thin adapters: validate input, call a core service, map errors to DTOs.
- Business logic never lives in React components or Tauri command functions.
- The frontend never shells out to Git directly.
- Rust is the source of truth for command and event types; TypeScript bindings are generated with `tauri-specta`.

### 4.2 Repository layout

```text
rametto/
├── src/                        # React + TypeScript frontend
│   ├── app/                    # shell, repository tabs, providers, command palette
│   ├── features/               # repository, history, changes, branches, tags, stash, settings
│   ├── components/ui/          # design system primitives
│   ├── lib/                    # generated bindings, i18n, utilities
│   ├── locales/                # en, it message catalogs
│   └── styles/                 # tokens, global styles
├── src-tauri/                  # desktop adapter: commands, state, plugins, watcher
├── crates/rametto-core/        # domain, services, Git engine, parsers, tests
├── docs/
│   ├── DEVELOPMENT_PLAN.md     # this document
│   ├── ARCHITECTURE.md
│   ├── adr/
│   └── specs/
├── .github/workflows/          # CI
├── LICENSE                     # GPL-3.0
└── README.md                   # English
```

Frontend code is organized by feature, not by type at the top level. Each feature owns its components, hooks and API usage; only generic primitives live in `components/ui`.

### 4.3 Git engine

- `GitEngine` trait defines operations and declared capabilities.
- `Git2Engine` is the primary backend using the `git2` crate (libgit2).
- `GitCliEngine` is the fallback, using fixed argument arrays, NUL-delimited machine formats where available, and a controlled environment (`LC_ALL=C`, no pager, no colors, `GIT_TERMINAL_PROMPT=0`).
- A router selects the backend per operation from capabilities and known repository conditions.
- CLI fallback is used for hooks, external filters (e.g. Git LFS), configurations libgit2 does not support or operations it reports as unsupported.
- The router does not silently retry mutations with the CLI after a generic primary error, to avoid duplicate side effects.
- Git CLI availability is detected at runtime; the app remains usable for operations covered by `git2` when Git is missing and communicates the limitation.
- Contract tests run the same scenarios against both backends and check equivalent results.
- Long-running or blocking work runs off the UI path in `spawn_blocking`; writes to the same repository are serialized through a per-repository coordinator gate to avoid `index.lock` conflicts. Reads never take that gate: they open independent `Repository` handles per task (never a shared `Mutex<Repository>`, since `git2::Repository` is `!Sync`), so long diffs or logs do not block status or tab switches. No lock guard is held across `.await`.
- `gix` is not part of the initial implementation. It can be added later behind `GitEngine` if a concrete need appears (e.g. avoiding the C dependency or optimizing hot read paths).

### 4.4 Tauri shell

- Manage application state: open repositories, settings, recent repositories, job registry and per-repository coordinators.
- Expose typed commands grouped by domain; emit typed events such as `repo://changed`.
- Use `tauri-specta` to generate TypeScript bindings; no hand-written duplicated DTOs.
- Use `tauri-plugin-dialog` for folder selection and `tauri-plugin-notification` for optional background completion notices.
- Keep capabilities minimal (least privilege). No shell plugin; all Git process execution happens inside the Rust core with validated arguments.
- Structured errors cross the boundary as `{ code, message, details }`; user-facing text is localized in the frontend from error codes.

### 4.5 Frontend

- React 19, TypeScript strict mode, function components and hooks only; follow current React idioms and ESLint `react-hooks` rules.
- TanStack Query treats backend data as server state, keyed by repository and resource, invalidated by `repo://changed` and after mutations.
- Zustand holds only ephemeral UI state: tabs, layout, theme, palette visibility.
- Derived state is computed, not mirrored into effects. Effects are reserved for external synchronization.
- Error boundaries per major area; lazy loading for heavy panels (graph, diff viewer).
- Tailwind CSS v4 with semantic CSS variables for colors, spacing, radii and typography; light and dark themes driven by tokens.
- Accessible primitives: Radix Primitives from the unified `radix-ui` package (chosen in M0), wrapped in project-owned components under `components/ui/`, for menus, dialogs, tooltips and popovers.
- Lucide icons, TanStack Virtual for long commit lists and diffs, Shiki for read-only syntax highlighting (disabled above core/UI line and file thresholds, highlighted lazily for visible lines).
- i18n via `i18next` + `react-i18next` with typed message catalogs (`en` source, `it` translation); locale defaults to the system language with a settings override. Structured command errors are localized in the frontend from stable error codes.
- Paths from the backend are `{ display, bytesBase64 }`: `display` (UTF-8 lossy) is UI-only, commands accept the raw byte form so non-UTF-8 paths round-trip safely. Large/binary diffs are bounded by core-enforced limits with explicit "load full diff" actions.
- Persistent settings/session live in Rust-managed versioned atomic JSON files in the app config dir; Zustand only holds runtime UI state loaded from them (no critical state in `localStorage`).
- No rich text editing or built-in code editor in v0.1; "open in external editor" integration is enough.

### 4.6 Data flow and operations

- Queries: UI → typed command → core service → engine → DTO → TanStack Query cache.
- Mutations: UI → typed command → per-repository queue → engine → result/error → invalidate affected queries.
- Long or cancellable operations receive a job id and report progress through Tauri `Channel`; cancellation is explicit.
- File watcher (`notify`) splits metadata (`.git`) from a pruned working-tree watch, with debounce and self-trigger suppression. It emits `repo://changed` with `{ repoId, scopes, origin }` (`status`, `head`, `refs`, `stash`, `operations`, `config`); the frontend invalidates only TanStack Query keys for the affected scopes. Window focus triggers a fallback refresh.
- Graph pages and global search run in Rust: graph lanes paginate with a serializable cursor; search is a cancellable full-history job with progress over a Tauri `Channel`.
- Persistent settings, recent repositories and session tabs are read/written by Rust through atomic versioned JSON files; the frontend hydrates them at startup.
- Diff and staging DTOs carry explicit side (`staged`/`unstaged`), base object id/state token and stable hunk/line ids; partial stage/unstage builds the patch in Rust (libgit2 apply first, controlled CLI fallback) and rejects stale diffs with a typed error.
- Destructive or history-changing operations return enough information for confirmation and, where feasible, undo hints.

### 4.7 Security and safety

- GPLv3 license; English-only project documentation.
- Never interpolate user data into a shell string; spawn processes with argument arrays.
- Validate repository paths and canonicalize before use.
- No secrets in settings files. Future remote authentication delegates to Git credential helpers and SSH agent; forge tokens, when introduced, go to the OS keyring.
- CSP and Tauri capabilities kept restrictive.
- Confirmations for discard, branch deletion, stash drop and other lossy actions; clear description of what will be lost.

## 5. UI / UX direction

Layout (single window):

- **Top**: repository tabs, primary toolbar with contextual actions, branch indicator.
- **Left sidebar**: repository refs — local branches, remote branches, tags, stashes — with search; recent repositories when no repository is active.
- **Center**: virtualized commit graph; pinned **Changes** row at the top for the working tree; branch/tag labels and HEAD indicator.
- **Right**: commit details with metadata, changed files and diff viewer; shows working tree changes when Changes is selected.
- **Status bar**: current branch, ahead/behind (once sync exists), background jobs and repository path.
- Use native window decorations initially for reliable Linux/Wayland behavior; custom chrome can be evaluated later.

Modern touches over Fork/GitKraken:

- Command palette (`Ctrl+K`) for every action, ref and commit search.
- Contextual action bar: selecting a branch surfaces integration actions; selecting a commit surfaces cherry-pick/revert (when implemented).
- Diff peek with `Space` or hover without changing the active panel.
- Undo toast for reversible operations; confirmations only for destructive ones.
- Adjustable density and comprehensive keyboard shortcuts.
- Calm visual identity: restrained accent color, clear typographic hierarchy, subtle motion, no decorative clutter.

Definition of Done for MAP features:

- Complete states: loading, empty, error, success.
- Keyboard accessible and screen-reader friendly; color is never the only signal.
- All strings localized in English and Italian.
- Unit/component tests where logic exists; Rust integration tests for Git operations.
- No blocking work on the UI thread; large repositories remain responsive.
- Consistent with design tokens and interaction patterns.

## 6. Engineering standards

- All code, identifiers, comments, docs, ADRs, specs and commit messages in English.
- Rust: `rustfmt`, `clippy --all-targets -- -D warnings`; `thiserror` in core, structured boundary errors; avoid `unwrap`/`expect` outside tests and proven invariants.
- TypeScript: strict mode, ESLint, Prettier (or formatter matching project config); no `any` unless justified and isolated.
- Tests:
  - Rust unit tests for domain logic and parsers.
  - Rust integration tests using temporary fixture repositories created with real Git.
  - Engine contract tests across `git2` and CLI backends, including edge cases: empty/unborn repo, root commit amend, detached HEAD, symlinks, submodule/gitlink entries, in-progress operations (merge/rebase/cherry-pick/revert/bisect), shallow clones, `.git`-file linked worktrees, bare repo rejection, non-UTF-8 paths/content, CRLF, missing final newline, binary/large/minified files, `.gitattributes` filters/eol and LFS pointer/smudged files (ADR 0009).
  - Frontend component tests with Vitest and Testing Library; catalog key parity test; binding-boundary mocks for Tauri IPC.
  - Tauri end-to-end tests later, when the UI is stable.
- CI (GitHub Actions): formatting check, clippy, cargo test, typecheck, frontend lint, format check, frontend tests, production build, and a Linux bundle smoke job (deb/rpm/AppImage build + headless startup under Xvfb) from M0/M1.
- ADRs in `docs/adr/` for decisions that affect architecture or packaging.
- Specs in `docs/specs/` per milestone, with user stories, command contracts and acceptance criteria.
- No generated or build artifacts committed.

## 7. Milestones

### M0 — Foundations

- Initialize Git repository and GPLv3 license.
- Move this plan into `docs/DEVELOPMENT_PLAN.md`.
- Write `ARCHITECTURE.md`, ADR for engine choice (`git2` + CLI fallback), ADR for frontend stack, ADR for libgit2 linking strategy.
- Scaffold Tauri v2 + React + TypeScript + Vite with Cargo workspace (`src-tauri` and `crates/rametto-core`).
- Configure Tailwind, design tokens baselines, linting, formatters, CI.
- Spike: UI primitives choice (Radix vs Base UI), `tauri-specta` type generation, minimal `Git2Engine`/`GitCliEngine` contract test.
- Deliverable: compiling app with empty shell and green checks.

### M1 — Walking skeleton

- Open a repository and identify it; recent repositories.
- Core services and typed commands for repository state, refs, status, log and commit diff.
- Minimal UI: repository header, status summary, commit list.
- End-to-end typed errors and events validated.
- Deliverable: real data from a local repository visible in the app.

### M2 — MAP read experience

- Full layout: sidebar refs, virtualized commit graph, commit detail, diff viewer, working tree row.
- Repository tabs and multiple open repositories.
- File watcher and query invalidation for external changes.
- Design system, themes, density, English/Italian UI.
- Deliverable: polished read-only Git browser.

### M3 — MAP local writes and v0.1 release

- Stage/unstage file, hunk and line; discard changes with confirmation.
- Commit and amend, including hooks and external filters via CLI fallback where needed.
- Branches, tags, stash and checkout with full UX states.
- Command palette, keyboard shortcuts, settings, accessibility pass, performance pass on medium/large repositories.
- Packaging: deb, rpm, AppImage.
- Deliverable: Rametto v0.1.0 MAP release.

### M4 — Synchronization

- Remotes management, fetch, pull, push; set upstream and force-with-lease.
- Progress parsing, cancellation, ahead/behind indicators.
- Authentication via Git credential helpers, SSH agent and askpass handling; classified auth/network/non-fast-forward errors.
- Deliverable: daily sync workflow complete.

### M5 — History and conflicts

- Merge, rebase, cherry-pick, revert, reset (soft/mixed/hard), reflog and undo.
- Conflict detection and resolution UI, including a three-way editor when needed.
- Deliverable: advanced history operations.

### M6 — Hardening and distribution

- Auto-update, crash/diagnostic logging without telemetry by default.
- Performance hardening on very large repositories.
- Expanded translations, docs, packaging polish; Windows feasibility.
- Deliverable: stable release.

### Later

- Forge integrations (GitHub and others), pull requests and issues.
- Worktrees, submodules, LFS management, commit signing UI.
- Optional `gix` backend evaluation.

## 8. Risks and points to resolve during M0

- **libgit2 linking**: vendored vs system library; impact on deb/rpm/AppImage reproducibility and size.
- **Behavior parity**: hooks, filters, sparse checkout and edge cases may require CLI fallback more often than expected; measure with contract tests.
- **UI primitives**: Radix vs Base UI based on accessibility, maintenance and styling fit.
- **Generator maturity**: verify `tauri-specta` support for current Tauri v2 APIs, channels and events.
- **Performance**: ensure graph lane calculation and virtualized rendering scale to tens of thousands of commits; design pagination/incremental loading early.
- **Packaging**: confirm Linux bundle names and desktop entry identifiers match `com.gmstyle.rametto`.
- **Git version policy**: define minimum supported Git CLI version and check at startup.

## 9. First implementation actions

1. Create the project documentation skeleton and place this plan at `docs/DEVELOPMENT_PLAN.md`.
2. Initialize the Git repository, add GPLv3 license, README and `.gitignore`.
3. Write the initial ADRs and `ARCHITECTURE.md`.
4. Scaffold the application and core crate, configure CI and verify all checks.
5. Start M1 with the `GitEngine` trait and `git2`/CLI contract tests.
