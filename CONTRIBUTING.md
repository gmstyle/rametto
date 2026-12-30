# Contributing to Rametto

Thank you for your interest in contributing to Rametto! This guide covers how
to set up the project, our architecture boundaries, and the checks expected
before opening a pull request.

## Principles

- **Local-first & zero telemetry**: Rametto works offline against local Git
  repositories and does not collect or send usage data.
- **Safety by default**: Never interpolate user input into shell strings, avoid
  destructive silent fallbacks, and redact credentials/tokens in logs and errors.
- **English-only project artifacts**: Keep source code, identifiers, comments,
  docs, ADRs, specs, changelog entries, and commit messages in English.
- **Open source**: All contributions are licensed under GPL-3.0-or-later (see
  [LICENSE](./LICENSE)).

## Development setup

### Prerequisites

- **Node.js 22 LTS** (see `.nvmrc`)
- **pnpm 12.31.0** (`packageManager` in `package.json`)
- **Rust 1.101.0** with `rustfmt` and `clippy` (see `rust-toolchain.toml`)
- **C toolchain + CMake** for vendored `libgit2`
- **Linux desktop dependencies** for Tauri v2 (WebKitGTK 4.1, GTK 3, librsvg,
  OpenSSL, xdo, appindicator) — see [README.md](./README.md#prerequisites) for
  Debian/Ubuntu and Fedora install commands
- **`git` on `PATH`** for the CLI fallback engine and contract tests

### Getting started

```bash
pnpm install
pnpm tauri dev
```

You can generate a deterministic demo repository (ignored by Git) for manual
testing:

```bash
./scripts/create-demo-repo.sh          # use --force to recreate it
```

## Architecture boundaries

```text
React UI (src/)
   │  typed invoke / events (tauri-specta)
Tauri shell (src-tauri/)
   │
rametto-core (crates/rametto-core/)
   │
Git2Engine (primary) + GitCliEngine (fallback)
```

- **`crates/rametto-core`**: Must stay independent of Tauri. Put Git domain
  logic, validation, parsers, and backend implementations here. Add contract
  tests against temporary real Git repositories covering both `Git2Engine` and
  `GitCliEngine` whenever behavior changes.
- **`src-tauri`**: Thin desktop adapter that validates inputs, runs blocking
  work off the async executor, emits scoped `repo://changed` events, and maps
  errors to structured codes.
- **`src/lib/bindings.ts`**: Generated automatically by `tauri-specta` via
  `pnpm bindings:generate`. **Never edit or commit this file.**
- **`src/`**: React 19 + TypeScript strict mode, organized by feature under
  `src/features/`. Server state lives in TanStack Query; ephemeral UI state
  lives in Zustand. Reusable accessible controls belong in `src/components/ui/`
  (built on Radix Primitives).

## Code & localization standards

### Rust

- Workspace lints enforce `unsafe_code = "forbid"`, `clippy::unwrap_used = "deny"`,
  `clippy::expect_used = "deny"`, and `missing_docs = "warn"`.
- Avoid `unwrap`/`expect` outside tests.
- Use structured error types (`thiserror` in `rametto-core`, stable error codes
  crossing the IPC boundary).

### Frontend & i18n

- TypeScript strict mode with zero unjustified `any`.
- Never hardcode user-facing text in components.
- Update all four bundled locale catalogs together:
  `src/locales/en.json`, `src/locales/it.json`, `src/locales/es.json`, and
  `src/locales/fr.json`.
- Keep 100% key and `{{placeholder}}` parity (enforced by
  `src/locales/locales.test.ts`).

## Submitting a pull request

1. Create a branch off `dev` (e.g. `fix/palette-reset` or `feat/file-blame`).
2. Keep changes focused and add unit, contract, or component tests for your fix
   or feature.
3. Use [Conventional Commits](https://www.conventionalcommits.org/) in English
   (for example: `fix(ui): ...`, `feat(changes): ...`, `docs: ...`).
4. Run all checks locally before opening your PR:

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

pnpm format:check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

If you change packaging or native dependencies, also run the Linux bundle smoke
test:

```bash
pnpm tauri build --bundles deb,rpm,appimage
./scripts/smoke-linux-bundles.sh
```

5. Open a pull request targeting `dev` with a concise summary and verification
   notes. Include screenshots or recordings for visual changes.
