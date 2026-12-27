# ADR 0006 — Repository watching and change events

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

The plan requires external change detection with `notify` and debounce, emitting
`repo://changed`. On Linux, recursive watches over a working tree can exhaust
`fs.inotify.max_user_watches` (e.g. `node_modules/`, `target/`, build output) and
a Git client's own mutations trigger watcher events immediately, causing
duplicate refreshes. A generic repository-changed event also forces broad query
invalidation.

## Decision

- **Split watches per repository**:
  - A small metadata watch on `.git` internals: `HEAD`, `refs/**`,
    `packed-refs`, `index`, `logs/**`, operation markers (`MERGE_HEAD`,
    `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, rebase dirs),
    `config`.
  - A selective working-tree watch using a pruned walker that skips ignored
    paths (Git ignore rules), nested repositories/submodules and `.git`. Watch
    registration failures are non-fatal and degrade to focus/action refresh.
- **Debounce** watcher events per repository (coalesce bursts into one event
  per settle window).
- **Self-trigger suppression**: while a local mutation is in flight, and for a
  short settle window after it, accumulated watcher events are held. If any
  arrived, emit one coalesced event after the window so external changes during
  the window are not lost. Frontend mutations also invalidate scopes from their
  own result.
- **Focus refresh**: window focus emits a `focus`-origin change notification
  for the active repository, covering network filesystems and missed events.
- **Scoped event payload**: `repo://changed` carries
  `{ repoId, scopes, origin }` where scopes are a set of
  `status | head | refs | stash | operations | config`. The watcher maps changed
  paths to scopes. The frontend invalidates only TanStack Query keys associated
  with those scopes.

## Consequences

- Bounded watch count on large repositories and fewer redundant IPC calls.
- Path-to-scope mapping must be covered by unit tests in the watcher module.
- Watcher code is introduced in M2; M0 fixes the event contract and
  suppression design so query keys and listeners can be designed around it.

## Alternatives considered

- **Recursive watch of the whole repository**: simple but unsafe on Linux and
  noisy for generated directories.
- **Polling only**: no watch limits, but higher latency and CPU usage; focus
  refresh is kept only as a fallback.
- **Unscoped event**: simple but causes unnecessary graph/log reloads on file
  saves.
