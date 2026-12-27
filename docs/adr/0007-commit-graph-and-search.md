# ADR 0007 — Commit graph lanes and global search

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

The commit graph must handle tens of thousands of commits with virtualized
rendering. Computing lanes and sorting in the WebView would transfer large
graphs over IPC and couple graph semantics to React. Global search must cover
the whole history, not only commits currently loaded in the UI.

libgit2's `TOPOLOGICAL` revwalk sort can require walking the complete history
before yielding the first commit, which conflicts with fast first paint and
incremental pagination on huge repositories.

## Decision

- Graph traversal order, pagination and lane assignment live in `rametto-core`.
  IPC returns compact page rows (commit summary + lane assignment + refs).
- v0.1 paginates in commit-time order with deterministic tie-breaking and
  assigns lanes incrementally in Rust. The cursor is serializable and holds the
  walk state and open-lane frontier (expected parent commit ids per lane), so
  the next page continues with the same lane numbering without recomputing from
  the first commit.
- Missing parents (shallow clone/grafts) close lanes cleanly. Topological
  presentation is not the default; it can be evaluated for smaller repositories
  in M2 if needed.
- Global search runs in Rust over a full revwalk, matching refs, commit message,
  author and SHA (prefix or full), case-insensitively. It is a cancellable job
  with debounce, progress via `Channel`, and paginated results. The UI sends a
  query and receives result pages; it never filters only locally loaded rows.
- Search results are requested by id/type (commit/branch/tag) and stay valid
  even if the graph page has moved; selecting a result loads/navigates to the
  commit as a separate operation.

## Consequences

- Graph correctness and performance can be tested in Rust without a WebView.
- The cursor format is internal but must be stable across pages; changes need a
  cursor version.
- Commit-time ordering may show non-monotonic parent edges with clock skew; lane
  assignment handles parents appearing later by keeping lanes open. M2 tests
  cover merge-heavy and out-of-order fixtures.

## Alternatives considered

- **Compute lanes in React**: simpler Rust API, but heavy IPC/graph recompute
  and harder performance guarantees.
- **Use libgit2 `TOPOLOGICAL` sort**: intuitively nicer order, but blocking
  full-history preprocessing on large repositories is a bad fit for pagination.
