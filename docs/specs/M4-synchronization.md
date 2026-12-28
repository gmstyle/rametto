# M4 — Synchronization specification

Status: implemented
Scope: remotes management, upstream tracking, ahead/behind counts, `fetch`,
`pull` (fast-forward only / merge / rebase), `push` (including `--set-upstream`,
`--force-with-lease` and tags), progress streaming over Tauri `Channel`,
cooperative job cancellation and classified sync errors.

## User stories

- As a user, I can view, add, rename, edit URLs (fetch/push) and remove Git
  remotes with validation and confirmation on destructive removal.
- As a user, I can see the current branch's upstream tracking ref and
  ahead/behind counts in the repository header and status bar.
- As a user, I can fetch from a specific remote or all remotes (with optional
  prune and tags), pull with fast-forward-only, merge or rebase strategy, and
  push with optional set-upstream, force-with-lease and tags.
- As a user, I see live progress (phase, count, percentage) during sync
  operations and can cancel an in-flight job.
- As a user, sync errors (authentication, network, non-fast-forward, missing
  upstream, conflicts, cancellation) are localized clearly without leaking
  credentials embedded in URLs.

## Commands added in M4

All commands keep the M1 `Result` envelope and typed `CommandError` contract.
Mutating/sync commands acquire the per-repository coordinator permit, suppress
watcher self-trigger events and emit `repo://changed` with origin `operation`.

| Command              | Arguments                                                   | Result           |
| -------------------- | ----------------------------------------------------------- | ---------------- |
| `repository_remotes` | `repoId`                                                    | `RemoteDto[]`    |
| `add_remote`         | `repoId`, `request: AddRemoteDto`                           | `void`           |
| `rename_remote`      | `repoId`, `request: RenameRemoteDto`                        | `void`           |
| `remove_remote`      | `repoId`, `name`                                            | `void`           |
| `set_remote_url`     | `repoId`, `request: SetRemoteUrlDto`                        | `void`           |
| `set_upstream`       | `repoId`, `request: SetUpstreamDto`                         | `void`           |
| `fetch_remote`       | `repoId`, `request: FetchRequestDto`, `onProgress: Channel` | `SyncSummaryDto` |
| `pull_branch`        | `repoId`, `request: PullRequestDto`, `onProgress: Channel`  | `SyncSummaryDto` |
| `push_branch`        | `repoId`, `request: PushRequestDto`, `onProgress: Channel`  | `SyncSummaryDto` |
| `cancel_job`         | `jobId`                                                     | `boolean`        |

## DTOs

```ts
interface BranchTrackingDto {
  upstream: string;
  remote: string;
  ahead: number;
  behind: number;
}

// Added to RepositoryStateDto:
tracking: BranchTrackingDto | null;

interface RemoteDto {
  name: string;
  fetchUrl: string;
  pushUrl: string | null;
}

type PullStrategyDto = 'fastForwardOnly' | 'merge' | 'rebase';
type SyncPhaseDto =
  | 'starting'
  | 'counting'
  | 'compressing'
  | 'receiving'
  | 'resolving'
  | 'writing'
  | 'updatingRefs'
  | 'done';

interface SyncProgressDto {
  jobId: string;
  phase: SyncPhaseDto;
  message: string;
  current: number | null;
  total: number | null;
  percent: number | null;
}

interface SyncSummaryDto {
  remote: string | null;
  updatedRefs: number;
  message: string;
}
```

## Errors added in M4

Stable codes: `authentication_failed`, `network_error`, `non_fast_forward`,
`remote_not_found`, `remote_exists`, `invalid_remote_name`,
`invalid_remote_url`, `no_upstream`, `cancelled`. All are localized in English
and Italian. Diagnostic output attached under `details.output` is always
credential-redacted.

## Acceptance criteria

- Contract tests cover remotes CRUD, `set_upstream` and `tracking`
  (ahead/behind/diverged/untracked) on both `Git2Engine` and `GitCliEngine`.
- Contract tests against local bare repositories cover `fetch` (prune/tags),
  `pull` (ff-only/merge/rebase), `push` (`set_upstream`, `force_with_lease`
  pass/reject, non-fast-forward rejection, `no_upstream`), progress callback and
  cancellation.
- Unit tests cover progress parsing, credential redaction, remote name/URL
  validation and sync error classification.
- Shell tests cover job registration, cancellation, repo-close cleanup, DTO
  shapes and error mapping.
- Frontend tests cover `SyncToolbar`, `RemotesSection`, ahead/behind indicators
  and command palette sync commands.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace`, `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test` and `pnpm build` pass.
