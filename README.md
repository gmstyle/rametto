# Rametto

Rametto is a fast, local-first, open-source Git desktop client for Linux, built
with Tauri v2, Rust, React, TypeScript and Tailwind CSS. It combines the power of
dense desktop Git tools with a calm, keyboard-friendly interface. The first
release targets local repositories up to committing changes; remotes and history
rewriting operations arrive in later milestones.

Rametto is licensed under the GNU General Public License v3.0 or later. See
[LICENSE](./LICENSE).

## Status

Milestones **M0 — Foundations** through **M6 — Hardening and distribution**
are implemented: the Tauri shell opens multiple local repositories in tabs,
restores the session, and presents a viewport-locked Fork-inspired workspace
with searchable references, a virtualized commit graph (with strict separation
between the SVG graph rail and commit selection cards), editorial commit
details, lazy unified/side-by-side diff viewer, Diff Peek (`Space`), and
two-column working-tree changes with an anchored commit composer. Local writes
cover whole-file, hunk and line staging and unstaging, discard with
confirmation, commit and amend with hook/CLI fallback, local branches, tags,
stash and checkout. Synchronization adds remotes management, fetch, pull, push
with upstream tracking and `--force-with-lease`, progress reporting and job
cancellation. History operations cover merge, rebase, cherry-pick, revert,
reset (`soft`/`mixed`/`hard`), HEAD reflog undo and three-way conflict
resolution. M6 adds local-first rotating diagnostics and crash capture (zero
telemetry by default), channel-aware opt-in update checks, expanded
translations (English, Italian, Spanish and French), large-repository
performance hardening, a Linux release workflow with SHA-256 checksums, and a
Windows feasibility guide. The interface supports light/dark themes, five
persisted color palettes (`cobalt` default, `teal`, `ink`, `copper`, `forest`)
and comfortable/compact density. The full roadmap is in
[docs/DEVELOPMENT_PLAN.md](./docs/DEVELOPMENT_PLAN.md); the latest milestone
contract is in
[docs/specs/M6-hardening-and-distribution.md](./docs/specs/M6-hardening-and-distribution.md).

Architecture and decisions:

- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)
- [docs/WINDOWS_FEASIBILITY.md](./docs/WINDOWS_FEASIBILITY.md)
- [docs/adr/](./docs/adr)
- [CHANGELOG.md](./CHANGELOG.md)

## Prerequisites

- Node.js 22 LTS (pinned in `.nvmrc`)
- pnpm 12.31.0 (`packageManager` in `package.json`)
- Rust 1.101.0 with `rustfmt` and `clippy` (pinned in `rust-toolchain.toml`)
- A C toolchain and CMake to build vendored libgit2
- Linux desktop build dependencies for Tauri v2 (WebKitGTK 4.1, GTK 3, librsvg,
  OpenSSL, xdo, appindicator)

On Debian/Ubuntu:

```bash
sudo apt install build-essential cmake curl wget file pkg-config \
  libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libxdo-dev \
  libayatana-appindicator3-dev patchelf rpm xvfb dbus-x11
```

On Fedora:

```bash
sudo dnf install gcc gcc-c++ cmake make pkgconf-pkg-config \
  webkit2gtk4.1-devel gtk3-devel librsvg2-devel openssl-devel libxdo-devel \
  libappindicator-gtk3-devel patchelf rpm xorg-x11-server-Xvfb dbus-x11
```

Additionally, `git` must be on `PATH` for the Git CLI fallback engine and for
the core contract tests.

## Getting started

```bash
pnpm install
pnpm tauri dev
```

A deterministic demo repository for manual verification can be generated at
`.demo/rametto-demo/` (ignored by Git) with:

```bash
./scripts/create-demo-repo.sh          # use --force to recreate it
```

The TypeScript IPC bindings are generated from the Rust command registry into
`src/lib/bindings.ts` (ignored by Git):

```bash
pnpm bindings:generate
```

The `dev`, `build`, `typecheck` and `test` scripts regenerate bindings first so
the frontend always compiles against the current command and DTO definitions.
Do not edit `src/lib/bindings.ts` manually.

## Checks

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm build
```

## Linux packaging smoke test

`pnpm tauri build` produces `.deb`, `.rpm` and AppImage bundles in
`target/release/bundle/` (workspace target directory). The script below verifies all three
artifacts exist and launches the built binary headlessly under Xvfb and a D-Bus
session for a short window, failing if it exits early or cannot load shared
libraries:

```bash
pnpm tauri build --bundles deb,rpm,appimage
./scripts/smoke-linux-bundles.sh
```

The same steps run in CI. It requires `xvfb-run` (from `xvfb`) and
`dbus-run-session` (from `dbus`); if those tools are unavailable in a local
environment, the smoke test is reported as not run and CI remains the
authoritative packaging check.

## Project layout

```text
crates/rametto-core/   Core Git engines, domain models and contract tests (no Tauri dependency)
src-tauri/             Tauri v2 shell, commands, DTOs and binding exporter
src/app/               Application shell and providers
src/features/          Feature modules (engine status, repositories, theme)
src/components/ui/     Project-owned Radix-based UI primitives
src/lib/               Shared utilities, i18n setup, generated IPC bindings
src/locales/           English and Italian JSON catalogs
src/styles/            Tailwind v4 entry point and semantic design tokens
docs/                  Architecture, ADRs and development plan
```
