# Windows Feasibility Assessment

Status: planning reference (M6).
Target platform: Windows 10 (22H2+) and Windows 11 x64.

Rametto's hexagonal architecture (`rametto-core` independent from Tauri) keeps
the desktop shell thin, so porting to Windows is primarily a packaging,
toolchain, and filesystem-semantics effort rather than a rewrite.

## 1. Runtime & UI layer

- **WebView2**: Tauri v2 uses Microsoft Edge WebView2 on Windows instead of
  WebKitGTK. Most CSS/Tailwind v4 tokens, Radix Primitives, and TanStack
  Virtual work identically; verify custom thin scrollbars (`.r-scroll`) and
  font fallbacks (`Segoe UI`, `Cascadia Code`/`Consolas`).
- **Keyboard shortcuts**: Currently shortcuts bind `Ctrl+*` on Linux; Windows
  shares the same modifier semantics. Ensure `AltGr` combinations do not
  collide with workspace shortcuts.
- **Window chrome**: Continue using native window decorations initially for
  predictable snap-layout, DPI scaling, and accessibility behavior.

## 2. Rust toolchain & `libgit2`

- **MSVC target**: Build with `x86_64-pc-windows-msvc` and the Visual Studio
  Build Tools (C++ workload + CMake).
- **Vendored libgit2**: `git2` with `vendored-libgit2` compiles cleanly under
  MSVC; confirm OpenSSL/Schannel TLS selection and ensure no runtime DLL
  dependency leaks outside the installer.
- **`unsafe_code = "forbid"`**: Core and shell code already avoid `unsafe`,
  requiring no platform-specific FFI additions.

## 3. Git CLI fallback on Windows

- **Executable discovery**: Probe `git.exe` via `PATH` and well-known install
  locations (`%ProgramFiles%\Git\cmd\git.exe`) when missing from `PATH`.
- **Console window suppression**: Spawn child processes with
  `CREATE_NO_WINDOW` (`std::os::windows::process::CommandExt::creation_flags`)
  so background Git CLI calls never flash a terminal window.
- **Line endings (CRLF)**: `rametto-core` already preserves raw CRLF bytes and
  tests CRLF partial staging; verify `core.autocrlf=true` repositories match
  expectations across `Git2Engine` and `GitCliEngine`.
- **Credential helpers**: Delegate HTTPS auth to Git Credential Manager
  (`credential.helper=manager`), keeping `GIT_TERMINAL_PROMPT=0` so background
  jobs never hang on hidden stdin prompts.

## 4. Path encoding & filesystem semantics

- **Path representation**: Unix paths are arbitrary byte slices; Windows paths
  are WTF-16 (`OsStr`). `src-tauri/src/commands.rs` currently uses
  `std::os::unix::ffi::OsStrExt` — add a small `#[cfg(windows)]` module using
  UTF-8 with explicit encoding validation / lossy display fallback so raw path
  DTOs remain cross-platform.
- **Path separators**: Normalize `/` when classifying Git metadata paths in
  `watcher.rs` (already done with `.replace('\\', "/")`).
- **File locking**: Windows forbids deleting or renaming open files; ensure
  libgit2 `Repository` handles stay strictly scoped inside blocking tasks and
  are dropped before returning.
- **Filesystem watcher**: `notify` uses `ReadDirectoryChangesW` on Windows.
  It avoids Linux `inotify` watch exhaustion, though debounce and
  self-trigger suppression remain essential.

## 5. Packaging, signing & updates

- **Bundlers**: Configure Tauri v2 `nsis` (recommended per-user installer) and
  optionally `msi` targets in `src-tauri/tauri.conf.json`.
- **Code signing**: Sign installers and executables with an EV/OV Authenticode
  certificate (or Azure Trusted Signing) in CI to avoid SmartScreen warnings.
- **Auto-update**: `src-tauri/src/updates.rs` already models
  `DistributionChannel::WindowsInstaller` and Tauri `latest.json` manifests.
  Wire signed manifest fetching when a public release host is provisioned.

## 6. Recommended CI & rollout sequence

1. Add a `windows-latest` job to `.github/workflows/ci.yml` running `cargo fmt`,
   `cargo clippy`, `cargo test --workspace`, and `pnpm build`.
2. Add the `#[cfg(windows)]` raw-path helper and `CREATE_NO_WINDOW` flag on
   `GitCliEngine` child processes.
3. Run the M1–M6 core contract tests against Git for Windows in CI.
4. Enable `nsis` bundling in `.github/workflows/release.yml` with SHA-256
   checksums and optional code signing.
5. Publish Windows builds alongside Linux artifacts once manual QA confirms
   WebView2 DPI scaling, Credential Manager, and watcher stability.
