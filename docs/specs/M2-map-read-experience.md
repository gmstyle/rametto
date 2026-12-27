# M2 — MAP read experience specification

Status: implemented
Scope: full read-only Git browser — layout with refs sidebar, virtualized
commit graph, commit detail and diff viewer, working-tree row and changes view,
repository tabs for multiple open repositories, file watcher with scoped
`repo://changed` invalidation, settings/session persistence, design system,
themes, density and complete English/Italian UI.

## User stories

- As a user, I see a three-pane browser: references on the left, the commit
  graph in the center (with a pinned working-tree **Changes** row) and commit
  or working-tree details and diffs on the right.
- As a user, I can filter references by name and select a branch, remote branch
  or tag to inspect its target commit.
- As a user, I can scroll a long history smoothly; commits are loaded in pages
  and rendered in a virtualized list with lanes, graph edges, ref badges and
  the `HEAD` indicator.
- As a user, I can select a commit and read its message, author, dates, parents
  and per-file unified/side-by-side diffs, with explicit binary, truncated,
  encoding-lossy and empty states.
- As a user, I can select the pinned working-tree row and inspect staged,
  unstaged, untracked and conflicted changes and their diffs.
- As a user, I can open several repositories in tabs, switch between them,
  close tabs, reopen recent repositories and restore the session on restart.
- As a user, external changes (terminal commits, checkouts, file edits) refresh
  only the affected views via scoped `repo://changed` events without reloading
  the graph on every file save.
- As a user, I can choose English or Italian, light/dark/system theme and
  comfortable/compact density; preferences persist across restarts.

## Layout

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Rametto | repository tabs … | open repository | theme/settings          │
├───────────────┬──────────────────────────────────┬──────────────────────┤
│ References    │ HEAD / operation toolbar         │ Commit detail /      │
│  search       │ ┌──────────────────────────────┐ │ Working tree detail  │
│  Local (n)    │ │ Changes (pinned)             │ │  metadata            │
│  Remote (n)   │ │ graph | commit | refs | date │ │  changed files       │
│  Tags (n)     │ │ … virtualized rows …         │ │  diff viewer         │
│  Other (n)    │ │ Load more                    │ │                      │
│               │ └──────────────────────────────┘ │                      │
├───────────────┴──────────────────────────────────┴──────────────────────┤
│ active repository path · branch / operation      Git engine status      │
└─────────────────────────────────────────────────────────────────────────┘
```

Narrow windows reduce the sidebar/detail widths proportionally; all three
panes remain usable. Panels are isolated by error boundaries and use
loading/empty/error/success states. The graph and diff viewer are lazy-loaded.

## Commit graph contract

`LogRow` gains graph geometry that is computed in `rametto-core` and returned
with every page so the frontend never recomputes lanes:

```ts
interface GraphGeometryDto {
  lane: number; // lane of the commit itself
  laneCount: number; // number of lanes needed to draw this row
  lanesBefore: number[]; // active lanes entering the row from above
  lanesAfter: number[]; // active lanes leaving the row below
  parentLanes: number[]; // lane each parent continues in, in parent order
}

interface LogRowDto {
  commit: CommitSummaryDto;
  lane: number;
  graph: GraphGeometryDto;
}
```

- Geometry is derived from the same incremental frontier stored in the log
  cursor, so consecutive pages render identical lanes.
- Missing/shallow parents close their lane cleanly (no edge below the commit).
- Merge commits have one `parentLanes` entry per parent; lanes not belonging to
  the commit pass through when present in both `lanesBefore` and `lanesAfter`.
- Ref badges are joined in the UI from the refs query by `commitOid`; refs are
  not embedded in log pages. `HEAD` is derived from repository state.

## Working-tree diff contract

New engine and service operation:

```rust
fn worktree_diff(
    &self,
    repository: &Path,
    side: DiffSide, // Staged or Unstaged only
    limits: &DiffLimits,
) -> Result<WorktreeDiff, EngineError>;
```

```ts
interface WorktreeDiffDto {
  side: DiffSideDto; // 'staged' | 'unstaged'
  baseOid: string | null;
  files: FileDiffDto[];
}
```

- `staged`: `HEAD → index` (unborn HEAD compares the empty tree to the index).
- `unstaged`: `index → working tree`, including untracked files as added
  entries and renames when detected. Conflicted entries are shown in the
  working-tree list with an explicit notice instead of a patch.
- File-level limits, binary detection, encoding flags, rename metadata and hunk
  ids follow the M1 diff contract (ADR 0005, ADR 0009).
- Passing `commit` as the side returns `unsupported_operation`.
- Both engines (`Git2Engine` and `GitCliEngine`) implement the operation with
  equivalent output, verified by contract tests.

## Commands added in M2

All commands keep the M1 envelope and typed error contract.

| Command             | Arguments                     | Result                         |
| ------------------- | ----------------------------- | ------------------------------ |
| `close_repository`  | `repoId`                      | `void`                         |
| `worktree_diff`     | `repoId`, `side: DiffSideDto` | `WorktreeDiffDto`              |
| `focus_repository`  | `repoId`                      | `void` (emits focus `changed`) |
| `load_session`      | —                             | `SessionDto`                   |
| `save_session`      | `session: SessionDto`         | `SessionDto` (normalized)      |
| `load_app_settings` | —                             | `AppSettingsDto`               |
| `save_app_settings` | `settings: AppSettingsDto`    | `AppSettingsDto` (normalized)  |

### Settings DTO

```ts
type UiLocaleDto = 'en' | 'it';
type ThemePreferenceDto = 'light' | 'dark';
type DensityDto = 'comfortable' | 'compact';

interface AppSettingsDto {
  locale: UiLocaleDto | null; // null = system language
  theme: ThemePreferenceDto | null; // null = system theme
  density: DensityDto | null; // null = comfortable
}
```

Persisted in `settings.json` (schema version 1) as optional strings; unknown
values are normalized to `null`. Saving updates memory even when the file is
not writable (newer schema) without overwriting the newer file.

### Session DTO

```ts
interface SessionTabDto {
  path: string; // canonical repository root path
  name: string;
}

interface SessionDto {
  tabs: SessionTabDto[];
  activePath: string | null;
}
```

- Stored atomically in `session.json` (schema version 1) next to
  `settings.json` in the app config dir.
- Invalid/empty entries are dropped, paths deduplicated (first wins) and tabs
  capped at 32; `activePath` is kept only when it refers to a stored tab.
- Corrupt files are preserved as `session.json.corrupt` and replaced with an
  empty session; newer schema versions are not overwritten.
- On startup the UI restores tabs best-effort without blocking first paint:
  missing or invalid repositories are skipped with a non-fatal notice; the
  saved active tab is selected when available.

## File watcher and change events

- `notify` watches each open repository:
  - `.git` metadata: non-recursive on the git directory plus recursive watches
    on `refs/` and `logs/` and existing `rebase-merge`/`rebase-apply` dirs.
  - working tree: a pruned walker (via Git ignore rules) registers
    non-recursive watches on non-ignored directories, skipping `.git`,
    nested repositories/submodules and ignored paths.
- Watch registration failures are non-fatal and reported as diagnostics; the
  UI still refreshes on window focus.
- Events are debounced per repository (coalesced into one event per settle
  window). Access/open events are ignored.
- Path-to-scope mapping:
  - `HEAD` → `head`; `index` → `status`;
  - `refs/**`, `packed-refs` → `refs`, `head` (and `stash` for `refs/stash`);
  - operation markers/rebase dirs → `operations`;
  - `config` → `config`;
  - working-tree paths (including `.gitignore`/`.gitattributes`) → `status`;
  - unrelated metadata (objects, hooks, etc.) → no event.
- Self-trigger suppression is implemented with the per-repository coordinator:
  while a mutation permit is held and during a short settle window after it,
  watcher events are withheld; after settlement the accumulated scopes are
  emitted once so external changes are not lost.
- `focus_repository` emits `repo://changed` with origin `focus` for all scopes
  when the window regains focus (throttled in the UI).
- Frontend invalidation map:
  - `status` → `status`, `worktree-diff`
  - `head` → `state`, `log`, `refs`
  - `refs` → `refs`
  - `stash` → `stash`
  - `operations` → `state`
  - `config` → `config`

## Diff viewer and detail panels

- Commit detail shows full message, author name/email, author and commit
  dates, full/short oid, parent links, changed file list with status labels and
  the selected file diff.
- Working-tree detail groups entries into staged, unstaged/untracked and
  conflicted, lets the user pick an entry and view its diff from the matching
  side (`staged` or `unstaged`).
- Diff viewer supports unified and side-by-side layouts, line numbers, hunk
  headers, `+`/`−`/space markers (never color alone), no-newline markers,
  binary notice, truncated notice with known total line count, lossy encoding
  notice and an empty-diff state.
- The viewer highlights syntax only below ADR 0009 thresholds; when
  highlighting is unavailable or over the threshold, plain text is shown.
- The graph/diff panels are lazy-loaded behind Suspense with localized
  fallbacks.

## Design system, themes, density and i18n

- Semantic CSS tokens for surfaces, borders, text, diff additions/deletions,
  graph lane palette, focus ring and status colors in light and dark themes.
- Theme preference supports system, light and dark; density supports
  comfortable and compact row heights and spacing via CSS variables on the
  document root.
- Additional project-owned primitives under `src/components/ui/` (badge,
  input, select/dropdown menu, separator) wrap `radix-ui` where behavior is
  needed.
- All new UI strings and states exist in both `en.json` and `it.json`; the
  catalog parity test enforces it. Errors keep mapping from stable error codes.

## Acceptance criteria

- Rust contract tests cover graph geometry (merge-heavy history, pagination
  stability, shallow/missing parent), both worktree diff sides on both engines
  (staged/unstaged/untracked/rename/binary/limits/unborn), and reject the
  commit side.
- Shell unit tests cover watcher path-to-scope mapping, scope coalescing,
  suppression gate behavior, settings/session normalization and atomic
  persistence, repository close cleanup and focus event scopes.
- Frontend tests cover tabs (open/switch/close/multiple repositories), session
  restore/save, settings application/persistence, refs sidebar search and
  selection, commit graph row selection/ref badges/changes row/load more, commit
  detail and diff viewer states, working-tree changes view, scoped invalidation
  including `worktree-diff`, and error localization.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace`, `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test` and `pnpm build` pass.
