# ADR 0013: History Operations and Conflict Resolution

Status: accepted (M5).

## Context

Milestone M5 introduces history-rewriting operations (`merge`, `rebase`,
`cherry-pick`, `revert`, `reset`), `HEAD` reflog inspection with undo support,
and visual conflict inspection and resolution (including three-way stage views
and an inline merged-result editor).

These operations interact deeply with Git's sequencer state (`.git/MERGE_HEAD`,
`.git/rebase-merge`, `.git/CHERRY_PICK_HEAD`, `.git/REVERT_HEAD`), hooks,
custom merge drivers, and non-interactive CLI behavior.

## Decision

1. **Engine split behind `GitEngine` and `GitRouter`**:
   - `reset` (soft/mixed/hard), `reflog`, `conflict_file`, and
     `resolve_conflict` are implemented with behavioral parity in both
     `Git2Engine` and `GitCliEngine`.
   - Sequencing operations (`merge`, `rebase`, `cherry_pick`, `revert`,
     `continue_operation`, `abort_operation`, `skip_operation`) are implemented
     in `GitCliEngine` (`Git2Engine` reports `EngineError::Unsupported`, routed
     via `GitRouter`). Running these through Git CLI ensures exact hook
     fidelity, merge driver support, and compatible `.git/` sequencer state
     with external Git tooling.
   - All sequencing CLI invocations run strictly non-interactively with
     `GIT_EDITOR=true`, `GIT_SEQUENCE_EDITOR=true`, `EDITOR=true`, and null
     standard input so Git never blocks waiting for a terminal editor.

2. **Conflicts as structured outcomes**:
   - When `merge`, `rebase`, `cherry_pick`, `revert`, `continue_operation`, or
     `skip_operation` stops because of merge conflicts, the backend returns
     `Ok(HistoryOperationResult)` with `outcome: HistoryOutcome::Conflicted`
     and the conflicted paths instead of a command error.
   - Because the command succeeds at the IPC boundary, `run_mutation` always
     emits `repo://changed` and the frontend transitions directly into the
     conflict resolution view without special-casing error paths.

3. **Three-way conflict inspection and safe resolution**:
   - `conflict_file` loads index stages 1 (`base`), 2 (`ours`), and 3
     (`theirs`) alongside the working tree file, enforcing a 512 KiB
     per-stage limit, binary detection, lossy UTF-8 flags, and standard/diff3
     conflict-marker hunk parsing.
   - `resolve_conflict` validates every raw path against the repository working
     tree root (rejecting absolute paths, `..`, `.git` components, and escaping
     parent symlinks) before writing resolved bytes or removing deleted sides.

4. **Undo and reflog safety**:
   - History operations record `previous_head_oid` so the UI can offer a safe
     one-click Undo (`reset --mixed`) when `HEAD` moved and no operation is in
     progress.
   - The `HEAD` reflog browser exposes both non-destructive mixed restore and
     hard restore; `--hard` reset always requires explicit confirmation.

## Consequences

- `GitEngine` adds `supports_history_writes` (`false` for `Git2Engine`, `true`
  for `GitCliEngine`).
- If Git CLI is unavailable, users can still inspect the reflog, reset, and
  inspect/resolve existing conflicts via `Git2Engine`, while sequencing
  operations report `unsupported_operation`.
- Contract tests cover parity across both engines for `reset`, `reflog`,
  `conflict_file`, and `resolve_conflict`, and cover full sequencing and guard
  behavior through `GitCliEngine` and `GitRouter`.
