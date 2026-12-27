# ADR 0001 — Git engine: `git2` primary with Git CLI fallback

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

Rametto needs broad Git compatibility (refs, status, log, diff, staging, hooks,
filters, configuration) without coupling the UI to a subprocess or to a single
library's gaps. libgit2 is fast and embeddable but does not implement every Git
behavior (for example some hooks, external filters, and configuration). The Git
CLI is the reference implementation but spawning it has overhead and requires a
consistent, safe invocation contract.

## Decision

- The core exposes a `GitEngine` port with declared capabilities; services and
  the Tauri shell depend on the port, not on a backend.
- `Git2Engine` (crate `git2`, libgit2 bindings) is the primary backend.
- `GitCliEngine` is the fallback. It is detected at runtime; when Git is missing
  the app stays usable for operations covered by `git2` and communicates the
  limitation.
- A router picks the backend per operation using capabilities and known
  repository conditions (hooks, external filters such as Git LFS, unsupported
  libgit2 configuration or explicit unsupported errors).
- The router never silently retries a mutation with the CLI after a generic
  primary error. Fallback mutations require a specific known-safe condition so
  side effects cannot be duplicated.
- CLI execution uses fixed argument arrays, no shell interpolation, and a
  controlled environment: `LC_ALL=C`, no pager, no colors,
  `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`. Repository paths are passed as
  `OsStr`/raw bytes, never through a shell string.
- Contract tests run identical scenarios against both engines using temporary
  repositories created with real Git, checking equivalent results and error
  categories. The M0 suite covers `head_info` (unborn, branch, detached,
  non-repository) and CLI unavailability.

## Consequences

- More code than a single backend, but Git compatibility gaps are explicit and
  testable.
- `gix` can be evaluated later behind the same port without changing services.
- Minimum supported Git CLI version must be defined and checked at startup
  before the CLI path is offered; the M0 implementation only requires a working
  `git` binary and reports its version.

## Alternatives considered

- **Only libgit2**: faster integration but misses hooks/filters/edge cases and
  risks silent incompatibility.
- **Only Git CLI**: simplest compatibility but slower read paths, process
  overhead, and a hard runtime dependency even for basic browsing.
- **Retry every failed mutation with CLI**: rejected because it can duplicate
  partial side effects.
