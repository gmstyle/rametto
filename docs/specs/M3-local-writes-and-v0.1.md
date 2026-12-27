# M3 — MAP local writes and v0.1 release specification

Status: implemented
Scope: local write operations, global search, command palette and keyboard
flows, accessibility/performance polish and v0.1 packaging for the read-write
Rametto desktop client.

## User stories

- As a user, I can stage or unstage a whole file, a hunk or individual changed
  lines, and discard unstaged or untracked changes after confirmation.
- As a user, I can write a commit message, commit the staged changes or amend
  the current commit; hooks and external filters are honoured.
- As a user, I can create, rename, delete and check out local branches, and
  create or delete lightweight and annotated tags.
- As a user, I can stash changes (optionally including untracked files), list
  stashes and apply, pop or drop them.
- As a user, I can search references and the full commit history from a command
  palette and navigate to a matching commit.
- As a user, I can use keyboard shortcuts for common flows, and dialogs and
  panels remain accessible with keyboard and screen readers.
- As a user, I can install Linux packages (deb, rpm, AppImage) for v0.1.0.

## Commands added in M3

All commands keep the M1 envelope and typed error contract. Mutations acquire
the per-repository coordinator permit, suppress watcher self-trigger events and
emit `repo://changed` with origin `operation` and the affected scopes.

| Command               | Arguments                                       | Result             |
| --------------------- | ----------------------------------------------- | ------------------ |
| `stage_patch`         | `repoId`, `request: PatchRequestDto`            | `void`             |
| `discard_changes`     | `repoId`, `path: RawPathDto`                    | `void`             |
| `commit`              | `repoId`, `request: CommitRequestDto`           | `CommitSummaryDto` |
| `create_branch`       | `repoId`, `request: CreateBranchDto`            | `void`             |
| `rename_branch`       | `repoId`, `request: RenameBranchDto`            | `void`             |
| `delete_branch`       | `repoId`, `name`                                | `void`             |
| `checkout_branch`     | `repoId`, `name`                                | `void`             |
| `create_tag`          | `repoId`, `request: CreateTagDto`               | `void`             |
| `delete_tag`          | `repoId`, `name`                                | `void`             |
| `stash_list`          | `repoId`                                        | `StashEntryDto[]`  |
| `stash_push`          | `repoId`, `request: StashPushDto`               | `void`             |
| `stash_apply`         | `repoId`, `index`                               | `void`             |
| `stash_pop`           | `repoId`, `index`                               | `void`             |
| `stash_drop`          | `repoId`, `index`                               | `void`             |
| `search_repository`   | `repoId`, `query`, `offset`, `limit`            | `SearchPageDto`    |
| `load_full_file_diff` | `repoId`, `side`, `oid: string \| null`, `path` | `FileDiffDto`      |

### DTOs

```ts
type PatchSideDto = 'staged' | 'unstaged';

interface PatchRequestDto {
  side: PatchSideDto;
  path: RawPathDto;
  stateToken: string;
  hunkId: string | null;
  lineIds: string[];
}

interface CommitRequestDto {
  message: string;
  amend: boolean;
}

interface CreateBranchDto {
  name: string;
  targetOid: string | null; // null = HEAD
}

interface RenameBranchDto {
  oldName: string;
  newName: string;
}

interface CreateTagDto {
  name: string;
  targetOid: string | null; // null = HEAD
  message: string | null; // non-empty message creates an annotated tag
}

interface StashPushDto {
  message: string | null;
  includeUntracked: boolean;
}

interface StashEntryDto {
  index: number;
  oid: string;
  message: string;
}

type SearchResultKindDto = 'commit' | 'localBranch' | 'remoteBranch' | 'tag';

interface SearchResultDto {
  kind: SearchResultKindDto;
  oid: string;
  title: string;
  subtitle: string;
}

interface SearchPageDto {
  results: SearchResultDto[];
  nextOffset: number | null;
}
```

### Staging and discard semantics

- `stage_patch` with `hunkId == null` and empty `lineIds` performs a whole-file
  stage (side `unstaged`) or unstage (side `staged`) using raw path bytes. It
  also works for binary, truncated or lossy files.
- `stage_patch` with a non-null `hunkId` and empty `lineIds` applies the full
  hunk. With `lineIds` non-empty, only those lines in that hunk are applied.
- Partial patches are generated in Rust from stable hunk/line ids and the
  current `worktree_diff`, and are applied to the index. Staged changes are
  applied in reverse. Unselected changes are preserved: unselected additions
  are omitted, unselected deletions remain context (or are omitted when
  unstaging).
- The request must carry the current file `stateToken`; a mismatch returns
  `stale_diff`. Binary, truncated or encoding-lossy partial patches return
  `patch_not_supported` and leave whole-file actions available.
- Deleting an untracked file for partial staging creates an intent-to-add index
  entry before applying the patch.
- `discard_changes` discards unstaged changes for a tracked path by restoring
  it from the index; for an untracked path it removes the file from disk.
  Paths without unstaged/untracked changes return `invalid_operation`. The UI
  always asks for confirmation before discarding.

### Commit semantics

- Empty or whitespace-only messages are rejected with `invalid_operation`.
- Commits use the repository configured identity (`user.name`/`user.email`);
  missing identity returns `identity_missing`.
- `amend` replaces `HEAD` and preserves its parents; the tree comes from the
  current index.
- The Git CLI backend is used through the router when commit hooks exist, or
  when libgit2 reports an unsupported condition before modifying the
  repository. Hook failures return `hook_failed`.
- Committing with no staged changes and no amend changes returns
  `nothing_to_commit`.

### Branch, tag, stash and search semantics

- Branch names and tag names are validated; invalid names return
  `invalid_reference_name`, duplicates return `reference_exists`, missing refs
  return `reference_not_found`.
- Checkout only switches to existing local branches and refuses to overwrite
  local changes with `checkout_conflict`. Branch deletion refuses to delete the
  currently checked-out branch (`invalid_operation`).
- Tags target `targetOid` or `HEAD`; message `Some(non-empty)` creates an
  annotated tag, otherwise a lightweight tag.
- Stash push with a clean working tree returns `stash_empty`. `stash_apply`,
  `stash_pop` and `stash_drop` validate the index and report
  `reference_not_found` when it is out of range.
- `search_repository` matches references by short/full name and commits by SHA
  prefix, summary, message, author name or email, case-insensitively. Results
  are refs first in stable ref order, then commits in log order, paginated via
  `offset`/`nextOffset`; an empty query returns an empty page.

## UI flows

- Working-tree changes panel:
  - commit form with message textarea, amend checkbox and validation/error
    states; amend prefills the current HEAD message;
  - per-entry actions: stage/unstage file, discard with confirmation;
  - selected diff exposes stage/unstage hunk and line actions in both unified
    and side-by-side layouts, disabled while a mutation is pending.
- References sidebar:
  - create branch/tag at the selected commit (or HEAD), rename/delete local
    branches, checkout local branch, delete tags;
  - stash section listing stashes with push/apply/pop/drop and confirmation for
    drop.
- Command palette (`Ctrl/Cmd+K`) with keyboard navigation:
  - local commands (focus changes, open repository, toggle theme/density,
    shortcuts help) filtered by label;
  - debounced global search across refs and commits; selecting a result
    selects the commit in the workspace.
- Global keyboard shortcuts: `Ctrl/Cmd+K` command palette, `Ctrl/Cmd+O` open
  repository, `Ctrl/Cmd+W` close active tab, `Escape` closes dialogs.
- All dialogs use Radix behavior with labelled titles, focus trapping and
  keyboard dismissal.

## Errors added in M3

Stable codes: `stale_diff`, `patch_not_supported`, `invalid_operation`,
`nothing_to_commit`, `identity_missing`, `hook_failed`, `invalid_reference_name`,
`reference_not_found`, `reference_exists`, `checkout_conflict`, `stash_empty`.
All are localized in both English and Italian.

## Acceptance criteria

- Rust contract tests cover staging/unstaging files, hunks and lines (including
  CRLF, no-newline, untracked intent-to-add, stale state token and rejection of
  binary/truncated partial patches), discard, commits and amend, hooks fallback,
  branches, tags, stashes and search on real repositories.
- Shell unit tests cover mutation coordinator suppression/focus and error code
  mapping.
- Frontend tests cover staging actions and discard confirmation, commit form
  validation/submission, branch/tag/stash actions, command palette search and
  keyboard navigation, shortcuts, accessible dialogs and localized errors.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D
warnings`, `cargo test --workspace`, `pnpm typecheck`, `pnpm lint`,
  `pnpm format:check`, `pnpm test` and `pnpm build` pass.
- Linux packaging targets remain `deb`, `rpm` and AppImage; smoke test remains
  authoritative in CI when local Xvfb/patchelf are unavailable.

## Additional v0.1 scope notes

- Drag-and-drop onto the application window opens a local repository folder.
- Commit hook failures attach bounded output under `CommandError.details.output`
  and render it in the commit panel.
- Repositories with configured `.gitattributes` external filters (`clean` /
  `smudge`) fall back to the Git CLI backend before side effects occur.
- `GitCliEngine` requires Git 2.23.0 or newer (`git switch --no-guess`).
- `load_full_file_diff` raises per-file limits for explicit expansion of
  truncated diffs.
- Deferred post-v0.1 UX enhancements: diff peek (`Space`/hover), undo toasts
  and open-in-external-editor integration.
