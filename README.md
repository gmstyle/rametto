<p align="center">
  <img src="public/favicon.svg" alt="Rametto logo" width="64" height="64" />
</p>

<h1 align="center">Rametto</h1>

<p align="center">
  Fast, local-first, open-source Git desktop client for Linux.<br />
  Built with Tauri v2, Rust, React, TypeScript, and Tailwind CSS.
</p>

<p align="center">
  <a href="https://github.com/gmstyle/rametto/releases/latest">
    <img src="https://img.shields.io/github/v/release/gmstyle/rametto?label=release" alt="Latest release" />
  </a>
  <a href="https://github.com/gmstyle/rametto/actions/workflows/ci.yml">
    <img src="https://github.com/gmstyle/rametto/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg" alt="License: GPL-3.0-or-later" />
  </a>
  <img src="https://img.shields.io/badge/platform-Linux%20x86__64-informational.svg" alt="Platform: Linux x86_64" />
</p>

---

Rametto combines the density and speed of native Git clients with a calm,
keyboard-friendly interface. Everything runs locally on your machine using
vendored `libgit2` with a controlled Git CLI fallback — no account required and
zero telemetry.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/rametto-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/rametto-light.png" />
    <img src="docs/screenshots/rametto-dark.png" alt="Rametto main workspace with commit graph, refs sidebar, and commit inspector" width="900" />
  </picture>
</p>

<details>
<summary>View both dark and light themes</summary>

| Dark                                                     | Light                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------- |
| ![Rametto dark theme](docs/screenshots/rametto-dark.png) | ![Rametto light theme](docs/screenshots/rametto-light.png) |

</details>

## Features

- **Workspace & navigation**: Single window with multi-repository tabs, session
  restore, drag-and-drop opening, persisted resizable split panes, and bottom or
  right inspector layouts.
- **Commit graph & inspection**: Virtualized commit graph with an **All
  branches** / **Current branch** scope toggle, seamless SVG lane curves,
  auto-scroll to selected branches/tags/remotes/search results, editorial commit
  details, Flat/Tree file lists, unified and side-by-side diffs with lazy Shiki
  syntax highlighting, and **Diff Peek** (`Space`).
- **Working tree & local writes**: Whole-file, hunk, and line staging/unstaging
  with stale-diff protection, `Ctrl/Shift+Click` multi-selection for batch
  operations, `Stage all` / `Unstage all`, discard confirmation, commit and
  amend with hook and external-filter CLI fallback, and rich right-click context
  menus.
- **Branches, tags & stash**: Create, rename, delete, and checkout local
  branches; lightweight and annotated tags; stash push (including path-scoped
  stashing and untracked files), clickable stash diff preview, apply, pop, and
  drop with conflict recovery.
- **Remotes & synchronization**: Add, edit URL, rename, and remove remotes;
  fetch, pull (`fast-forward only`, `merge`, `rebase`), push with upstream
  tracking and `--force-with-lease`, live progress reporting, job cancellation,
  ahead/behind indicators, and credential redaction.
- **History & conflict resolution**: Merge, rebase, cherry-pick, revert, reset
  (`soft`, `mixed`, `hard`, and safe `keep`), HEAD reflog drawer with undo
  prompts, and a three-way conflict resolver with stage inspection.
- **Keyboard & desktop polish**: Command palette (`Ctrl+K`) with multi-branch
  search, shortcut reference (`?`), shell-free launchers to open repositories or
  files in your terminal/editor/file manager, five light/dark color palettes
  (`cobalt` default, `teal`, `ink`, `copper`, `forest`), comfortable/compact
  density, and four bundled languages (English, Italian, Spanish, French).
- **Local-only diagnostics**: Bounded rotating log (`rametto.log`, 2 MiB cap),
  local panic crash capture (`last-crash.log`), redacted report export, and
  channel-aware opt-in update checks (disabled by default).

## Installation (Linux)

Download the latest Linux `x86_64` packages from the
[Releases page](https://github.com/gmstyle/rametto/releases/latest):

- `Rametto_<version>_amd64.deb` (Debian / Ubuntu / derivatives)
- `Rametto-<version>-1.x86_64.rpm` (Fedora / RHEL / openSUSE)
- `Rametto_<version>_amd64.AppImage` (portable, no install required)
- `SHA256SUMS.txt` (checksums for verifying downloads)

### Verify checksums

```bash
sha256sum --ignore-missing -c SHA256SUMS.txt
```

### Debian / Ubuntu (`.deb`)

```bash
sudo apt install ./Rametto_*_amd64.deb
```

### Fedora / RHEL (`.rpm`)

```bash
sudo dnf install ./Rametto-*.x86_64.rpm
```

### Portable AppImage (`.AppImage`)

```bash
chmod +x ./Rametto_*_amd64.AppImage
./Rametto_*_amd64.AppImage
```

> On some Ubuntu/Debian releases, AppImage requires `libfuse2` to run.

## Building from source

### Prerequisites

- Node.js 22 LTS (pinned in `.nvmrc`)
- pnpm 12.31.0 (`packageManager` in `package.json`)
- Rust 1.101.0 with `rustfmt` and `clippy` (pinned in `rust-toolchain.toml`)
- A C toolchain and CMake to build vendored `libgit2`
- Linux desktop build dependencies for Tauri v2 (WebKitGTK 4.1, GTK 3, librsvg,
  OpenSSL, xdo, appindicator)
- `git` on `PATH` (used by the CLI fallback engine and core contract tests)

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

### Run locally

```bash
pnpm install
pnpm tauri dev
```

A deterministic demo repository for manual testing can be generated at
`.demo/rametto-demo/` (ignored by Git) with:

```bash
./scripts/create-demo-repo.sh          # pass --force to recreate it
```

TypeScript IPC bindings are generated from Rust into `src/lib/bindings.ts`
(gitignored) automatically by `dev`, `build`, `typecheck`, `lint`, and `test`.
To regenerate them manually:

```bash
pnpm bindings:generate
```

### Verification checks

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

### Linux packaging smoke test

```bash
pnpm tauri build --bundles deb,rpm,appimage
./scripts/smoke-linux-bundles.sh
```

This verifies that `.deb`, `.rpm`, and `.AppImage` bundles exist under
`target/release/bundle/` and launches the built binary headlessly under Xvfb
and D-Bus to catch early exits or missing shared libraries.

## Project layout

```text
crates/rametto-core/   Core Git engines, domain models, and contract tests (no Tauri dependency)
src-tauri/             Tauri v2 shell, IPC commands, DTOs, watcher, diagnostics, and binding exporter
src/app/               Application shell, tabs, and providers
src/features/          Feature modules (repositories, diagnostics, settings, theme, engine-status)
src/components/ui/     Project-owned Radix-based UI primitives
src/lib/               Shared utilities, i18n setup, error helpers, generated IPC bindings
src/locales/           Bundled translation catalogs (en, it, es, fr)
src/styles/            Tailwind v4 entry point and semantic color/density tokens
docs/                  Architecture, ADRs, milestone specs, and Windows feasibility plan
```

## Documentation & contributing

- [CHANGELOG.md](./CHANGELOG.md) — Release history
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Development workflow and PR checklist
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System architecture overview
- [docs/DEVELOPMENT_PLAN.md](./docs/DEVELOPMENT_PLAN.md) — Roadmap and milestones
- [docs/WINDOWS_FEASIBILITY.md](./docs/WINDOWS_FEASIBILITY.md) — Planned Windows port assessment
- [docs/adr/](./docs/adr) — Architecture Decision Records

Bug reports and feature requests are welcome via
[GitHub Issues](https://github.com/gmstyle/rametto/issues).

## License

Rametto is open-source software licensed under the
**GNU General Public License v3.0 or later**. See [LICENSE](./LICENSE) for
details.
