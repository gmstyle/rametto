# M1 — Walking skeleton specification

Status: implemented
Scope: local repository open, repository state, refs, status, paginated log,
commit diff, recent repositories, typed errors and the `repo://changed` event.

## User stories

- As a user, I can open a local repository (from a folder picker or a recent
  entry) and see its name, path, branch/detached/unborn HEAD and in-progress
  operation state.
- As a user, I can see a summary of staged, unstaged, untracked and conflicted
  files.
- As a user, I can browse the commit list of `HEAD` with pagination and load
  more commits.
- As a user, I get localized errors when a path is not a repository, is a bare
  repository, or when Git data cannot be read.
- As a user, recent repositories survive restarts in a versioned atomic JSON
  file; corrupt files are recovered non-fatally.

## Paths and raw bytes

Every path crossing the IPC boundary is:

```ts
interface RawPath {
  display: string; // UTF-8 lossy, presentation only
  bytesBase64: string; // standard padded base64 of the raw path bytes
}
```

Commands that accept file paths accept `RawPath`; `display` is never converted
back into a path by the frontend. Repository root paths use the same shape.

## Commands

All commands return `{ status: 'ok', data } | { status: 'error', error }`
through `tauri-specta` `Result` handling. Unknown repository ids return
`unknown_repository`.

| Command               | Arguments                                     | Result                                          |
| --------------------- | --------------------------------------------- | ----------------------------------------------- |
| `engine_status`       | —                                             | `EngineStatusDto`                               |
| `recent_repositories` | —                                             | `RecentRepositoryDto[]`                         |
| `open_repository`     | `path: RawPath`                               | `RepositoryDto { repoId, name, root: RawPath }` |
| `repository_state`    | `repoId`                                      | `RepositoryStateDto`                            |
| `repository_refs`     | `repoId`                                      | `RepositoryRefDto[]`                            |
| `repository_status`   | `repoId`                                      | `RepositoryStatusDto`                           |
| `repository_log`      | `repoId`, `cursor?: string`, `limit?: number` | `CommitLogPageDto`                              |
| `commit_diff`         | `repoId`, `oid: string`                       | `CommitDiffDto`                                 |

`open_repository` canonicalizes the path, discovers the repository root (a
subdirectory of a working tree is accepted), rejects bare repositories with
`bare_repository`, registers the repository under an opaque `repoId`, updates
recent repositories (cap 20, newest first, deduplicated by canonical path) and
emits `repo://changed` with origin `operation` and scopes
`head`, `refs`, `status`, `operations`.

Blocking Git work runs in `spawn_blocking`; reads open independent repository
handles and never take the per-repository mutation gate. The coordinator gate
exists for future mutations (serialized FIFO per repository).

### Repository state

```ts
interface HeadDto {
  oid: string | null;
  shortOid: string | null;
  branch: string | null; // null when detached
  detached: boolean;
  unborn: boolean;
}

type RepositoryOperationDto = 'merge' | 'rebase' | 'cherryPick' | 'revert' | 'bisect';

interface RepositoryStateDto {
  head: HeadDto;
  operation: RepositoryOperationDto | null;
}
```

### Refs

```ts
type RefKindDto = 'localBranch' | 'remoteBranch' | 'tag' | 'other';

interface RepositoryRefDto {
  name: string; // short name for branches/tags, full name for other
  fullName: string;
  kind: RefKindDto;
  targetOid: string | null;
  commitOid: string | null; // peeled commit when the ref points to one
  isHead: boolean;
}
```

Refs are sorted by kind (local branches, remote branches, tags, other) and then
full name.

### Status

```ts
type ChangeKindDto =
  'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typeChange' | 'other';

interface StatusEntryDto {
  path: RawPath;
  originalPath: RawPath | null;
  staged: ChangeKindDto | null;
  unstaged: ChangeKindDto | null;
  untracked: boolean;
  conflicted: boolean;
}

interface RepositoryStatusDto {
  summary: { staged: number; unstaged: number; untracked: number; conflicted: number };
  entries: StatusEntryDto[];
}
```

Entries are sorted by raw path bytes. Untracked files are counted only as
`untracked`, not as `unstaged`. Ignored files are excluded. Conflict entries set
`conflicted` and leave staged/unstaged empty.

### Commit log

```ts
interface CommitSummaryDto {
  oid: string;
  shortOid: string;
  parentOids: string[];
  summary: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authoredAt: number; // Unix seconds
  committedAt: number; // Unix seconds
}

interface LogRowDto {
  commit: CommitSummaryDto;
  lane: number;
}
interface CommitLogPageDto {
  commits: LogRowDto[];
  nextCursor: string | null;
}
```

- Walk starts at `HEAD`; an unborn repository returns an empty page.
- Order is commit-time descending with the same order in both engines.
- `limit` defaults to 50 and is clamped to 1..=200.
- The cursor is an opaque base64url token (versioned internal JSON) carrying
  the skipped count and open-lane frontier. Pages are stable when the same
  cursor is reused.
- Lanes are assigned incrementally in the core from the parents in the cursor
  frontier (missing/shallow parents close lanes).

### Commit diff

```ts
type DiffSideDto = 'commit' | 'staged' | 'unstaged';
type FileChangeKindDto =
  'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typeChange' | 'other';

interface CommitDiffDto {
  commit: CommitSummaryDto;
  baseOid: string | null; // first parent, null for a root commit
  files: FileDiffDto[];
}

interface FileDiffDto {
  path: RawPath;
  oldPath: RawPath | null; // set for renames/copies
  status: FileChangeKindDto;
  side: DiffSideDto; // M1 returns 'commit'
  baseOid: string | null;
  stateToken: string; // commit oid for commit diffs
  isBinary: boolean;
  encodingLossy: boolean;
  truncated: boolean;
  totalLines: number | null;
  hunks: DiffHunkDto[];
}

interface DiffHunkDto {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLineDto[];
}

type DiffLineKindDto = 'context' | 'addition' | 'deletion';

interface DiffLineDto {
  id: string;
  kind: DiffLineKindDto;
  oldLine: number | null;
  newLine: number | null;
  content: string;
  encodingLossy: boolean;
  noNewlineAtEndOfFile: boolean;
}
```

- Commit diff is the diff from the first parent tree to the commit tree; root
  commits diff against the empty tree.
- Hunk and line ids are deterministic from the side, hunk coordinates, line
  index and kind.
- Core limits per file: 5,000 diff lines and 512 KiB of diff text (UTF-8 byte
  length of retained content). Exceeding a limit sets `truncated: true` and
  keeps `totalLines` as the total known count; binary files return no hunks
  and `totalLines: null`.
- Content is decoded as UTF-8 lossily with `encodingLossy` and preserved CR and
  missing-newline markers. `\ No newline at end of file` sets
  `noNewlineAtEndOfFile` on the preceding line.
- Binary detection uses libgit2/Git blobs and diff heuristics; files with
  `.gitattributes` external filters are read through the same diff pipeline.

## Typed errors

`CommandError { code, message, details }` codes:

- `internal`, `not_a_repository`, `bare_repository`, `invalid_path`,
  `unknown_repository`, `invalid_object_id`, `object_not_found`,
  `invalid_cursor`, `git_cli_unavailable`, `git_command_failed`, `git_error`,
  `io_error`, `unsupported_operation`.

The frontend maps each code to English/Italian text. `details` may include
non-secret context such as the repository path or oid.

## Event contract

```ts
type RepoChangeScope = 'status' | 'head' | 'refs' | 'stash' | 'operations' | 'config';
type RepoChangeOrigin = 'watcher' | 'operation' | 'focus';

interface RepoChangedEvent {
  repoId: string;
  scopes: RepoChangeScope[];
  origin: RepoChangeOrigin;
}
```

Event name: `repo://changed`, typed with `tauri-specta`. The frontend
invalidates only query keys matching the affected scopes. The watcher itself
lands in M2; M1 validates emission on repository open and frontend handling.

## Persistence

`settings.json` in the Tauri app config directory (`$XDG_CONFIG_HOME/rametto`
on Linux by default):

```json
{
  "schemaVersion": 1,
  "locale": null,
  "theme": null,
  "density": null,
  "recentRepositories": [{ "path": "/canonical/path", "name": "repo", "lastOpenedAt": 1760000000 }]
}
```

- Atomic write: temp file in the same directory, flush + `sync_all`, rename.
- Corrupt JSON or invalid schema: the file is preserved as `settings.json.corrupt`
  and defaults are written; a non-fatal diagnostic is returned on load.
- Newer unknown `schemaVersion`: defaults are used in memory and the file is
  not overwritten.
- Recent repositories are capped at 20 and deduplicated by path; invalid/empty
  entries are dropped on load.
- Session tabs are deferred to M2 when multi-tab support lands.

## Acceptance criteria

- Contract tests run state, refs, status, log and commit diff against both
  `Git2Engine` and `GitCliEngine` on real temporary repositories, including
  unborn, detached, renaming, untracked, binary, non-UTF-8 paths, CRLF,
  missing newline, in-progress operation markers, shallow clone, linked
  worktree and bare repository rejection.
- Tauri commands map errors to stable codes and paths to `RawPath`.
- `repo://changed` is generated in bindings and invalidates scoped frontend
  queries.
- Minimal UI shows repository header, status summary and commit list with
  loading/empty/error states and English/Italian strings.
- All checks, tests and builds pass; demo repository script creates a local
  repository for manual verification at `.demo/rametto-demo/` (ignored by Git).
