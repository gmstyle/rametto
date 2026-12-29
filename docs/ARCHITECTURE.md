# Rametto — Architecture

Status: accepted baseline (M0).
Scope: v0.1 (MAP) and the foundations that later milestones build on.

This document describes the architecture and the cross-cutting decisions that
affect the core data model, IPC contracts and performance. The detailed
rationale for each decision lives in the ADRs under [`adr/`](./adr).

## 1. System overview

```text
React UI (features + design system)
        │  typed invoke / events / channels (tauri-specta)
Tauri shell (commands, managed state, jobs, watcher, plugins)
        │
rametto-core (domain, services, GitEngine port, diff/patch, search)
        │
Git2Engine (primary) + GitCliEngine (fallback) behind a capability-aware router
```

Rules:

- `rametto-core` has no dependency on Tauri, the WebView or the application
  config store. It is tested against real Git repositories.
- Tauri commands are thin adapters: validate input, call a core service, map
  domain results/errors to DTOs. Business logic never lives in commands or
  React components.
- The frontend never shells out to Git. It calls typed commands only.
- Rust is the source of truth for command, event and error types. TypeScript
  bindings are generated with `tauri-specta`; generated files are not committed.
- A local repository is identified by an opaque `repoId` owned by the Tauri
  shell. Paths sent back from the frontend are validated and canonicalized again
  before use.

## 2. Concurrency and scheduling

`git2::Repository` is `Send` but not `Sync`, so a shared `Mutex<Repository>`
would serialize even reads. Rametto avoids that:

- Each open repository has a `RepositoryCoordinator` in Tauri managed state.
  Mutations acquire an owned async permit from a per-repository FIFO gate. The
  permit is held for the duration of one write operation only.
- Blocking work runs inside `tokio::task::spawn_blocking` through
  `tauri::async_runtime::spawn_blocking`. No synchronous Git or filesystem call
  runs on the async runtime or the WebView thread.
- Reads never take the mutation gate. Each read task opens its own
  `Repository` handle inside its blocking task (or reuses a small
  thread-local/handle pool). libgit2 handles are lightweight relative to the
  operation cost.
- A `Repository` handle is never stored in shared state behind a mutex. It is
  created, used and dropped inside one blocking task.
- No lock guard is held across `.await`; permits are owned values moved into the
  blocking task or released after it completes.
- Mutations to the same repository are serialized in submission order. Different
  repositories proceed in parallel. Long-running operations receive a job id,
  are cancellable where the backend permits, and report progress through a
  Tauri `Channel`.
- Reads may observe a pre-mutation or post-mutation snapshot while a write is in
  progress. Results are short-lived and the frontend invalidates affected queries
  when the mutation completes or `repo://changed` arrives.

The CLI backend spawns processes inside the same blocking pool with fixed
argument arrays and a controlled environment (`LC_ALL=C`, no pager, no colors,
`GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`).

## 3. Git engine port and router

`GitEngine` is the core port. It declares capabilities and operations; the
initial implementation only needs `head_info` for the M0 contract test.

```rust
pub trait GitEngine: Send + Sync {
    fn backend(&self) -> BackendKind;
    fn capabilities(&self) -> EngineCapabilities;
    fn head_info(&self, repository: &Path) -> Result<HeadInfo, EngineError>;
}
```

- `Git2Engine` is the primary backend and is always available.
- `GitCliEngine` is detected at runtime. The application remains usable for
  operations covered by `git2` when Git is missing and reports the limitation.
- The router selects an engine per operation from declared capabilities and
  known repository conditions (hooks, external filters such as Git LFS,
  configuration libgit2 does not support, unsupported results).
- The router never silently retries a mutation with the CLI after a generic
  primary error, to avoid duplicate side effects. A fallback mutation is
  allowed only when the operation is known not to have modified the repository
  or when the primary reports a specific unsupported condition before writing.
- Contract tests run the same scenarios against both engines and assert
  equivalent results and error categories.

See ADR [0001](./adr/0001-git-engine-and-router.md) and
[0003](./adr/0003-libgit2-linking.md).

## 4. Diff model and partial staging

Diff and staging are designed together. The frontend never reconstructs patch
text; it selects stable hunk/line identifiers and asks the core to apply them.

- Two sides are always explicit:
  - `staged`: diff `HEAD` → index; selecting changes applies them in reverse to
    the index (unstage).
  - `unstaged`: diff index → working tree; selecting changes applies them
    forward to the index (stage).
- Every file diff DTO carries the side, the relevant base object id (commit or
  blob/tree state), and a stable `revision`/state token. A staging command
  validates the expected base and returns a typed `stale_diff` error if the
  repository changed; the frontend refreshes instead of applying a stale patch.
- Hunk and line ids are deterministic from the side, hunk header coordinates
  and line position/kind. Lines carry old/new line numbers, kind, raw newline
  flags and `noNewlineAtEndOfFile`. CRLF bytes are preserved.
- Patches are generated in Rust from the selected hunks/lines. They recompute
  hunk headers and preserve `\ No newline at end of file` markers and raw path
  bytes. Empty hunks are omitted.
- Application uses libgit2's in-process patch apply (`git_apply` to the index)
  first. The CLI fallback is `git apply --cached` with controlled arguments
  (`--unidiff-zero`/`--recount` as appropriate) and the same raw paths.
- Staging selected lines of an untracked file creates an intent-to-add index
  entry first so the patch has a valid base. Binary files and files with
  unstaged content that cannot be safely patched are rejected with a typed
  error and a whole-file action remains available.

DTO sketch (names final in the M1 spec):

```ts
type DiffSide = 'staged' | 'unstaged';

interface FileDiff {
  path: RawPath;
  side: DiffSide;
  baseOid: string | null;
  stateToken: string;
  isBinary: boolean;
  truncated: boolean;
  totalLines: number | null;
  hunks: DiffHunk[];
}

interface DiffHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}

interface DiffLine {
  id: string;
  kind: 'context' | 'addition' | 'deletion';
  oldLine: number | null;
  newLine: number | null;
  content: string;
  noNewlineAtEndOfFile: boolean;
}
```

See ADR [0005](./adr/0005-partial-staging-and-diff-dto.md).

## 5. Paths, encodings and large diffs

- Repository paths are bytes on Unix (and arbitrary in Git object names).
  `rametto-core` keeps raw path bytes for all Git operations and serializes a
  path as `{ display: string, bytesBase64: string }` (or an opaque path token
  owned by the shell). Commands accept the byte form; `display` is UTF-8 lossy
  and is only for presentation. The frontend never converts `display` back into
  a path argument.
- File content is read as bytes. Text shown in the diff viewer is decoded
  explicitly; invalid UTF-8 is rendered lossily with an `encodingLossy` flag and
  a visible notice. Binary detection uses libgit2/Git heuristics and NUL byte
  checks.
- Limits are enforced in the core, not only in the UI. Defaults (tunable):
  5,000 diff lines or 512 KiB of diff text per file per response. Responses are
  truncated with `truncated: true` and known totals; a separate explicit
  "load full diff" command raises the limit for one file as a cancellable job.
- The frontend disables Shiki highlighting above 2,000 characters per line,
  above 512 KiB per file, or when the diff is truncated. Highlighting is applied
  lazily to visible lines (virtualized list), never to a whole huge file on the
  main thread.
- Classic huge/binary/minified files must never block the UI: the diff request
  returns metadata/flags first and content subject to the limits above.

See ADR [0009](./adr/0009-text-encoding-large-diffs-and-edge-cases.md).

## 6. Change detection and `repo://changed`

Watch strategy on Linux is split and bounded:

- Metadata watch: `.git` (HEAD, `refs/**`, `packed-refs`, `index`, `logs/**`,
  `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG` and
  similar operation markers). This is small and bounded.
- Working tree watch: selective, pruned walker that does not descend into
  ignored directories (via Git ignore rules), nested repositories/submodules or
  `.git` internals. This avoids exhausting `fs.inotify.max_user_watches` on
  `node_modules/`, `target/`, build output and dist directories.
- `notify` events are debounced per repository; a window-focus refresh is a
  fallback for missed events (network filesystems, editor write patterns,
  platform watcher limits). Watch registration failures degrade to refresh on
  focus/action and report a non-fatal diagnostic; they never crash the app.
- Self-trigger suppression: while a local mutation is in flight, and for a
  short settle window after it, watcher events for that repository are held in
  a pending set instead of emitted immediately. If events arrived during
  suppression, one coalesced event is emitted after the settle window so real
  external changes are not lost. A frontend mutation result already triggers
  invalidation for the scopes it changed.

Event contract:

```ts
type RepoChangeScope =
  | 'status' // working tree / index status
  | 'head' // current HEAD/branch/detached state
  | 'refs' // local/remote branches, tags, packed refs
  | 'stash' // stash list
  | 'operations' // merge/rebase/cherry-pick/bisect progress markers
  | 'config'; // repository-relevant config changes

interface RepoChangedEvent {
  repoId: string;
  scopes: RepoChangeScope[];
  origin: 'watcher' | 'operation' | 'focus';
}
```

The event name is `repo://changed`. The frontend maps scopes to TanStack Query
keys and invalidates only affected queries; it does not reload the commit graph
on every working-tree file save.

See ADR [0006](./adr/0006-repository-watching-and-change-events.md).

## 7. Commit graph and search

- Commit ordering, pagination and lane assignment run in `rametto-core`, not in
  React. Pagination uses a serializable cursor that carries the walk position
  and open lanes; the frontend requests pages and renders rows with TanStack
  Virtual.
- v0.1 walks commits in commit-time order and assigns lanes incrementally.
  libgit2's `TOPOLOGICAL` sort may require walking the whole history before the
  first result, which conflicts with paginated rendering on very large
  repositories. If a repository needs topological presentation, it is an
  explicit option validated in M2 rather than the default.
- The cursor captures the open-lane frontier (expected commit ids per lane) and
  the last emitted commit so the next page continues identically without
  recomputing the graph from the beginning. Shallow/grafted histories are
  handled by treating missing parents as lane ends.
- Global search (refs, commit messages, author, SHA prefix) runs against the
  full history in Rust as a cancellable job with debounce and progress through
  a `Channel`. It is never restricted to commits already loaded in the UI.
  Results are paginated; the search job may build an in-memory index later, but
  correctness must not depend on a stale persistent cache.

See ADR [0007](./adr/0007-commit-graph-and-search.md).

## 8. Local persistence and session

- All persistent non-secret application state is written by Rust in
  `app_config_dir()` resolved through Tauri paths (on Linux typically
  `$XDG_CONFIG_HOME/rametto`). Separate versioned JSON files:
  - `settings.json`: schema version, locale, theme, density, recent
    repositories (capped, with last-opened timestamp).
  - `session.json`: schema version, open repository tabs and active tab.
- Writes are atomic: serialize, write to a temporary file in the same directory,
  flush/sync, then rename over the target. A corrupt or unreadable file is
  reported non-fatally and replaced by defaults (the bad file is preserved with
  a `.corrupt` suffix for diagnosis).
- Files carry a `schemaVersion`; migrations are explicit on load. Unknown newer
  versions are not overwritten silently.
- Session restore validates paths in the background; missing or non-repository
  paths are skipped with a notice and never crash startup. Opened tabs are
  restored without blocking the first window paint.
- Zustand holds only ephemeral UI state loaded from settings/session; it is not
  the source of truth and does not persist critical state in `localStorage`.
  Tokens/credentials are never stored in these files (future auth uses OS
  keyring and Git credential helpers).

See ADR [0008](./adr/0008-local-persistence-and-session.md).

## 9. IPC, errors, events and security

- Commands are grouped by domain and exported with `tauri-specta`
  (`collect_commands!`); DTOs derive `specta::Type`. Generated TypeScript lives
  in ignored build output and is regenerated by the `bindings:generate`
  script.
- The M0 spike uses `ErrorHandlingMode::Result`: commands return
  `Result<T, CommandError>` and the frontend receives a typed
  `{ status: 'ok', data } | { status: 'error', error }` union. `CommandError`
  has `{ code, message, details }`; `code` is the stable identifier and the UI
  localizes from it. `message` is a safe English diagnostic, `details` is
  optional key/value context without secrets.
- Events are typed with `tauri-specta`; long-running or streaming work uses a
  Tauri `Channel` with explicit cancellation and bounded payloads.
- Tauri capabilities are minimal (current window only, `core:default` in M0).
  No shell plugin: Git process execution happens only inside `rametto-core`
  with validated argument arrays.
- A restrictive CSP is configured; no remote content is loaded in v0.1.
- Commands validate and canonicalize repository paths, reject unknown ids, and
  never interpolate user input into shell strings.

## 10. Frontend architecture

- React 19 function components and hooks only; TypeScript strict mode with
  `noUncheckedIndexedAccess` and `verbatimModuleSyntax`.
- Feature folders under `src/features/<feature>/` own their components, hooks,
  query keys and API adapters. Generic primitives live in `src/components/ui/`;
  the app shell and providers live in `src/app/`; cross-cutting utilities and
  generated bindings live in `src/lib/`.
- TanStack Query owns backend state (all Tauri command results), keyed by
  feature/repository. Zustand owns ephemeral UI state only (tabs/layout/theme/
  palette visibility). Derived state is computed during render, not mirrored in
  effects.
- UI primitives: Radix Primitives from the unified `radix-ui` package, wrapped
  by project-owned styled components using CVA + `cn` (clsx +
  tailwind-merge). Lucide icons. Tailwind CSS v4 CSS-first tokens with semantic
  variables for light/dark themes and density.
- i18n: `i18next` + `react-i18next` with English as source catalog and Italian
  translation, typed keys via module augmentation. Locale defaults to the
  system language, with a settings override once persistence lands. All
  user-visible strings, including errors derived from error codes, are
  localized.
- Accessibility: semantic landmarks, visible focus, keyboard-operable controls,
  accessible names for icon-only buttons, status never conveyed by color alone,
  reduced-motion support.
- Heavy panels (graph, diff viewer) are lazy-loaded and virtualized; error
  boundaries isolate major areas.

See ADR [0002](./adr/0002-frontend-stack.md),
[0004](./adr/0004-ui-primitives.md) and
[0010](./adr/0010-tooling-i18n-and-testing.md).

## 11. Linux packaging and smoke tests

- Bundle targets for v0.1: deb, rpm, AppImage with identifier
  `com.gmstyle.rametto` and product name `Rametto`.
- libgit2 is vendored and statically linked so bundles do not depend on a
  distro libgit2 version (see ADR 0003).
- Packaging is smoke-tested from M0/M1 in CI, not deferred to M3: build all
  three Linux bundles and start the built binary under Xvfb/WebKitGTK to catch
  missing shared libraries, icons or WebView startup failures early.
- The local environment may lack bundle tools (for example `dpkg-deb`,
  `patchelf` or Xvfb); this is reported explicitly when local packaging smoke
  tests cannot run. CI is the authoritative packaging check.

See ADR [0011](./adr/0011-linux-packaging-and-smoke-tests.md).

## 12. Edge cases and contract test matrix

The core contract suite runs against both `Git2Engine` and `GitCliEngine` using
real temporary repositories created with the Git CLI. Scenarios:

- empty repository (unborn HEAD), first commit, and amend of the root commit;
- detached HEAD, branch creation/switch, non-default initial branch;
- symlinks in the working tree/index;
- submodule/gitlink entries present in the repository (status/diff must not
  crash even though submodule management is out of scope);
- in-progress operations started outside Rametto: merge, rebase, cherry-pick,
  revert, bisect;
- shallow/grafted clone, linked worktree opened through a `.git` file;
- bare repository: rejected for v0.1 with a typed error (read-only browsing
  may be revisited later);
- non-UTF-8 paths (Unix bytes), CRLF files, missing final newline, binary files,
  very large and minified files, non-UTF-8 content and encoding declarations;
- LFS pointer/smudged file diffs exercised through size/binary limits;
- repository with `.gitattributes` filters/eol settings that libgit2 cannot
  apply fully -> router/CLI fallback path.

See ADR [0009](./adr/0009-text-encoding-large-diffs-and-edge-cases.md).

## 13. Diagnostics, updates, and localization (M6)

- **Zero-telemetry local diagnostics**: `src-tauri/src/diagnostics.rs`
  maintains a bounded in-memory ring buffer (200 entries) and a rotating log
  file (`rametto.log` / `rametto.log.1`, 2 MiB cap) in the OS log directory. A
  panic hook captures sanitized crash reports (`last-crash.log`). All entries
  and exports pass through credential/token redaction.
- **Channel-aware opt-in updates**: `src-tauri/src/updates.rs` detects the
  runtime distribution channel (`development`, `appImage`, `systemPackage`,
  `windowsInstaller`). Update checks default to disabled (`checkForUpdates:
false`). System packages defer to the OS package manager; portable installers
  consume Tauri-compatible `latest.json` manifests without unsolicited network
  requests.
- **Localization**: Bundled catalogs cover `en`, `it`, `es`, and `fr`, with
  automated key, non-empty value, and `{{placeholder}}` parity checks in CI.
- **Windows feasibility**: See [WINDOWS_FEASIBILITY.md](./WINDOWS_FEASIBILITY.md).

See ADR [0014](./adr/0014-diagnostics-updates-and-distribution.md).

## 14. ADR index

| ADR                                                              | Decision                                                         |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| [0001](./adr/0001-git-engine-and-router.md)                      | `git2` primary + Git CLI fallback behind capability-aware router |
| [0002](./adr/0002-frontend-stack.md)                             | React 19, TypeScript, Vite, TanStack Query, Zustand, Tailwind v4 |
| [0003](./adr/0003-libgit2-linking.md)                            | Vendored and statically linked libgit2                           |
| [0004](./adr/0004-ui-primitives.md)                              | Radix Primitives (unified `radix-ui` package)                    |
| [0005](./adr/0005-partial-staging-and-diff-dto.md)               | Diff DTO and partial staging strategy                            |
| [0006](./adr/0006-repository-watching-and-change-events.md)      | Bounded watcher and scoped `repo://changed`                      |
| [0007](./adr/0007-commit-graph-and-search.md)                    | Incremental graph lanes in core and full-history search job      |
| [0008](./adr/0008-local-persistence-and-session.md)              | Versioned atomic JSON settings/session in app config dir         |
| [0009](./adr/0009-text-encoding-large-diffs-and-edge-cases.md)   | Byte paths, encoding handling, large diff limits, edge cases     |
| [0010](./adr/0010-tooling-i18n-and-testing.md)                   | pnpm, Node pin, i18next, lint/test tooling                       |
| [0011](./adr/0011-linux-packaging-and-smoke-tests.md)            | Linux bundles smoke-tested early in CI                           |
| [0012](./adr/0012-network-sync-and-authentication.md)            | Network sync via Git CLI, native auth, Channels and cancellation |
| [0013](./adr/0013-history-operations-and-conflict-resolution.md) | History sequencing via Git CLI, reset/reflog/conflicts parity    |
| [0014](./adr/0014-diagnostics-updates-and-distribution.md)       | Local diagnostics, opt-in updates, hardening, and 4 locales      |
