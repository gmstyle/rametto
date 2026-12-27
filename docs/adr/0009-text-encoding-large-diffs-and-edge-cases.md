# ADR 0009 — Text encoding, large diffs and real-repository edge cases

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

Real repositories contain non-UTF-8 paths on Linux, ISO-8859-1/UTF-16 source
files, binary files, huge/minified files, symlinks, submodules and in-progress
operations started from a terminal. Shiki + WebKitGTK can freeze on very large
diffs or huge single lines. Rust `String` cannot represent arbitrary Unix path
bytes.

## Decision

- **Paths are bytes.** Core models paths as raw bytes (`Vec<u8>`/`OsString`).
  IPC represents a path as `{ display: string, bytesBase64: string }` (or an
  opaque path reference owned by the shell). `display` is UTF-8 lossy for UI
  only; commands take the raw bytes form so round-trips are lossless. Paths are
  never reconstructed from `display`.
- **Content is bytes decoded explicitly.** Diff lines carry bytes/lossy UTF-8
  text plus an `encodingLossy` flag and notice when decoded with replacement.
  Git's text/binary detection (including NUL checks) marks binary files, which
  show metadata/size instead of lines by default.
- **Core-enforced diff limits** (defaults, tunable constants):
  - 5,000 lines and 512 KiB of diff text per file per response;
  - responses set `truncated: true` and known totals; a separate cancellable
    "load full diff" command raises limits for a single file;
  - `noNewlineAtEndOfFile` and CRLF are preserved for patch generation.
- **Frontend highlighting limits:** Shiki is disabled when the file is
  truncated/over 512 KiB or a line exceeds 2,000 characters; highlighting is
  computed lazily for visible virtualized lines, not the whole file.
- **Edge-case contract tests** (both engines where applicable): empty/unborn
  repository, root commit amend, detached HEAD, symlinks, submodule/gitlink
  entries, merge/rebase/cherry-pick/revert/bisect states, shallow clones,
  `.git`-file linked worktree, non-UTF-8 paths/content, CRLF, missing final
  newline, binary, very large and minified files, `.gitattributes` eol/filter
  combinations, LFS pointer vs smudged file.
- **Bare repositories** are rejected in v0.1 with a clear typed error; read-only
  browsing may be added later.

## Consequences

- DTOs and commands must use the raw path representation from the start (M1);
  UI code treats `display` as read-only.
- Large/binary files degrade gracefully with an explicit user action for full
  content; performance tests in M3 cover the thresholds.
- Some config/filter combinations route to the CLI engine (ADR 0001) or return
  typed errors rather than silently producing wrong diffs.

## Alternatives considered

- **UTF-8 strings everywhere**: simple but lossy for real Unix paths and unsafe
  for round-tripping mutations.
- **No limits, rely on UI virtualization**: virtualization fixes DOM size but
  not Shiki tokenization or IPC payload size; core limits are required.
