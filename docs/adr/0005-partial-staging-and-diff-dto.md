# ADR 0005 — Diff DTO and partial staging strategy

- Status: Accepted (M0)
- Date: 2026-12-26

## Context

v0.1 includes staging/unstaging files, hunks and lines. libgit2 has no
high-level "stage these lines" API; either the index blob is rebuilt in memory
and written back, or a unified patch is built and applied. The diff DTO must be
designed in M1/M2 so hunk/line identifiers remain stable and the frontend never
reconstructs patch text.

Edge cases that affect the model: CRLF vs LF, missing trailing newline
(`\ No newline at end of file`), binary files, intent-to-add/untracked files,
renames, raw (possibly non-UTF-8) paths, and stale diffs when the repository
changes between fetch and selection.

## Decision

1. **Explicit diff side and base state.** Staged diffs are `HEAD -> index`;
   unstaged diffs are `index -> working tree`. Each `FileDiff` carries the side,
   the base object id (or comparable state token), and a revision/token.
   Staging commands validate the expected base and fail with a typed
   `stale_diff` error if the index/repository changed; the UI refreshes.
2. **Stable identifiers.** Hunk and line ids are deterministic from
   side + hunk coordinates + line index/kind, not random. Lines carry old/new
   line numbers, kind (`context`/`addition`/`deletion`) and
   `noNewlineAtEndOfFile`. CRLF is preserved in the raw content used for patch
   generation.
3. **Patch generation in Rust.** The core builds a unified patch from the
   selected hunks/lines (recomputing hunk line counts, dropping empty hunks,
   preserving no-newline markers and raw path bytes). The frontend sends only
   ids/selections and side/base metadata.
4. **Application path.** Prefer libgit2's in-process patch application
   (`git_apply` to the index). Use the Git CLI fallback
   (`git apply --cached --unidiff-zero` with controlled environment and raw
   paths) when libgit2 reports an unsupported condition that is safe to retry
   (per ADR 0001, never after an ambiguous mutation).
5. **Unstage** applies the reverse of the selected staged lines to the index.
   **Stage** applies selected unstaged lines forward to the index.
6. **Untracked files**: staging selected lines first creates an intent-to-add
   index entry (empty base), then applies the generated patch. Whole-file stage
   remains available.
7. **Unsupported cases**: binary files or content that cannot be represented
   safely by a text patch return a typed error; the UI offers whole-file
   stage/unstage only. New/old file mode changes are whole-file operations.

## Consequences

- DTO changes are harder to make later; the M1 spec must lock field names before
  UI work.
- Contract tests cover CRLF, no-newline, multiple hunks, adjacent changes,
  untracked files, stale base rejection and binary fallback. The M0 foundation
  does not implement staging yet; this ADR fixes the design constraints.

## Alternatives considered

- **Rebuild the blob in memory**: workable for simple files but needs careful
  handling of filters/eol/modes and duplicates diff parsing logic; kept as a
  possible internal optimization, not the contract.
- **Frontend sends patch text**: rejected; it duplicates Git logic in the
  presentation layer and is fragile for encodings and paths.
