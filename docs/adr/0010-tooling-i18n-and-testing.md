# ADR 0010 — Tooling, i18n and testing

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

The plan leaves open the frontend package manager, i18n library, and detailed
lint/format/test tooling. These choices affect CI, contribution workflow and
type safety.

## Decision

- **Package manager**: pnpm 12.31.0 (`packageManager` field pinned) with
  Node.js 22 LTS pinned in `.nvmrc`. Lockfile `pnpm-lock.yaml` is committed.
- **i18n**: `i18next` + `react-i18next` with JSON catalogs in `src/locales`
  (`en.json` source, `it.json` translation). Keys are typed through
  `i18next.d.ts` module augmentation; a unit test checks key parity. Locale
  defaults to the system language, later overridable in settings. Error codes
  map to message keys in the frontend.
- **TypeScript**: version supported by the installed ESLint parser (6.0.x at
  M0), `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, no `any`
  without justification. ESLint 10 flat config with `typescript-eslint`
  type-checked rules, `react-hooks` and `react-refresh`.
- **Formatting**: Prettier with Tailwind class sorting plugin; committed config
  files. `prettier --check` is part of CI.
- **Frontend tests**: Vitest (jsdom) + Testing Library + `@testing-library/jest-dom`.
  Component tests mock Tauri bindings at the boundary; logic tests colocate with
  features.
- **Rust**: stable toolchain pinned in `rust-toolchain.toml` (1.101.0),
  `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace`. `rametto-core` tests use real temporary
  Git repositories.
- **CI** (GitHub Actions): frontend lint/format/typecheck/tests/build, Rust
  fmt/clippy/tests, and a Linux bundle smoke job (ADR 0011).

## Consequences

- pnpm must be available in the developer/CI environment; scripts are written
  without nested package-manager calls so they work with `pnpm run <script>`.
- Catalog keys are typed; adding a string requires both locales (parity test
  enforces it).
- Generated bindings (`src/lib/bindings.ts`) are produced by
  `bindings:generate` and are not committed.

## Alternatives considered

- **npm**: ubiquitous but slower installs and weaker workspace/lockfile
  behavior for this setup.
- **FormatJS/react-intl / Lingui**: strong ICU support, but i18next has a
  lighter setup for two locales and good React 19 support; can be revisited if
  advanced plural/ICU formatting becomes necessary.
