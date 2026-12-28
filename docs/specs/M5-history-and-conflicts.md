# M5 — History and conflicts specification

Status: implemented
Scope: `merge`, `rebase`, `cherry-pick`, `revert`, in-progress operation
control (`continue`, `abort`, `skip`), `reset` (soft/mixed/hard), `HEAD`
reflog and undo, and three-way conflict inspection and resolution UI.

## User stories

- As a user, I can merge a branch or ref into the current branch with a chosen
  strategy (`default`, `noFastForward`, `fastForwardOnly`, `squash`) and
  optional merge message.
- As a user, I can rebase the current branch onto another branch or ref.
- As a user, I can cherry-pick or revert any commit (with optional `noCommit`
  and merge-commit `mainline` parent selection).
- As a user, when an operation pauses on conflicts, I see a clear banner with
  remaining conflicts and actions to inspect conflicts, continue, skip (when
  supported), or abort.
- As a user, I can inspect a conflicted file's `base`, `ours`, `theirs`, and
  working-tree content, accept individual conflict hunks (ours/theirs/both),
  edit the merged result directly, or resolve binary/modify-delete conflicts.
- As a user, I can reset `HEAD` to a commit with `soft`, `mixed`, or `hard`
  mode (with explicit destructive confirmation for `hard`).
- As a user, I can browse the `HEAD` reflog, inspect entries, restore safely
  with mixed reset, or use the one-click Undo banner after a history operation.

## Commands added in M5

All commands keep the M1 `Result` envelope and typed `CommandError` contract.
Mutating commands acquire the per-repository coordinator permit, suppress
watcher self-trigger events, and emit `repo://changed` with origin `operation`.

| Command              | Arguments                                      | Result                      |
| -------------------- | ---------------------------------------------- | --------------------------- |
| `merge_ref`          | `repoId`, `request: MergeRequestDto`           | `HistoryOperationResultDto` |
| `rebase_onto`        | `repoId`, `request: RebaseRequestDto`          | `HistoryOperationResultDto` |
| `cherry_pick_commit` | `repoId`, `request: CherryPickRequestDto`      | `HistoryOperationResultDto` |
| `revert_commit`      | `repoId`, `request: RevertRequestDto`          | `HistoryOperationResultDto` |
| `continue_operation` | `repoId`                                       | `HistoryOperationResultDto` |
| `abort_operation`    | `repoId`                                       | `HistoryOperationResultDto` |
| `skip_operation`     | `repoId`                                       | `HistoryOperationResultDto` |
| `reset_head`         | `repoId`, `request: ResetRequestDto`           | `HistoryOperationResultDto` |
| `repository_reflog`  | `repoId`, `limit?: number`                     | `ReflogEntryDto[]`          |
| `conflict_file`      | `repoId`, `path: RawPathDto`                   | `ConflictFileDto`           |
| `resolve_conflict`   | `repoId`, `request: ResolveConflictRequestDto` | `void`                      |

## DTOs

```ts
type MergeStrategyDto = 'default' | 'noFastForward' | 'fastForwardOnly' | 'squash';
type ResetModeDto = 'soft' | 'mixed' | 'hard';
type HistoryOutcomeDto = 'completed' | 'fastForward' | 'alreadyUpToDate' | 'conflicted';

interface HistoryOperationResultDto {
  outcome: HistoryOutcomeDto;
  previousHeadOid: string | null;
  headOid: string | null;
  operation: RepositoryOperationDto | null;
  conflictedPaths: RawPathDto[];
  message: string;
}

interface ReflogEntryDto {
  index: number;
  selector: string;
  oldOid: string | null;
  newOid: string;
  shortOid: string;
  committerName: string;
  committerEmail: string;
  timestamp: number;
  message: string;
}

type ConflictKindDto =
  | 'bothModified'
  | 'bothAdded'
  | 'deletedByUs'
  | 'deletedByThem'
  | 'bothDeleted'
  | 'addedByUs'
  | 'addedByThem'
  | 'other';

type ConflictResolutionKindDto = 'ours' | 'theirs' | 'customContent' | 'markResolved';
```

## Errors added in M5

Stable codes: `dirty_working_tree`, `operation_in_progress`,
`unresolved_conflicts`, `no_operation_in_progress`, `conflict_not_found`. All
are localized in English and Italian. Diagnostic output attached under
`details.output` is bounded for `dirty_working_tree` and
`unresolved_conflicts`.

## Acceptance criteria

- Contract tests cover `reset`, `reflog`, `conflict_file`, and
  `resolve_conflict` parity on both `Git2Engine` and `GitCliEngine`.
- Contract tests cover `merge`, `rebase`, `cherry_pick`, `revert`, `continue`,
  `abort`, `skip`, and guard errors through `GitCliEngine` and `GitRouter`.
- Unit tests cover revision validation, conflict kind classification,
  standard/diff3 hunk parsing, bounded stage decoding, worktree path safety,
  and reflog parsing.
- Shell tests cover DTO conversions and new error code mappings.
- Frontend tests cover `OperationBanner`, `ConflictResolver`, `ReflogDialog`,
  `CommitDetail` history actions, `RefsSidebar` merge/rebase actions,
  `WorkingTreeChanges` conflict resolution integration, `CommandPalette`
  commands, and `repo://changed` scope invalidation.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace`, `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test`, and `pnpm build` pass.
