import {
  commands,
  type CommitDiffDto_Serialize,
  type CommitLogPageDto_Serialize,
  type CommitRequestDto,
  type CommitSummaryDto,
  type CommandError,
  type CreateBranchDto_Deserialize,
  type CreateTagDto_Deserialize,
  type DiffSideDto,
  type FileDiffDto_Serialize,
  type PatchRequestDto_Deserialize,
  type RawPathDto,
  type RecentRepositoryDto,
  type RenameBranchDto,
  type RepositoryDto,
  type RepositoryRefDto_Serialize,
  type RepositoryStateDto_Serialize,
  type RepositoryStatusDto_Serialize,
  type SearchPageDto_Serialize,
  type SessionDto_Deserialize,
  type SessionDto_Serialize,
  type StashEntryDto,
  type StashPushDto_Deserialize,
  type WorktreeDiffDto_Serialize,
} from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

type CommandEnvelope<T> = { status: 'ok'; data: T } | { status: 'error'; error: CommandError };

export async function unwrapCommand<T>(result: Promise<CommandEnvelope<T>>): Promise<T> {
  const envelope = await result;
  if (envelope.status === 'error') {
    throw new BackendCommandError(envelope.error);
  }
  return envelope.data;
}

/** Fetches remembered repositories from settings, newest first. */
export function fetchRecentRepositories(): Promise<RecentRepositoryDto[]> {
  return unwrapCommand(commands.recentRepositories());
}

/** Opens a local repository by raw path and registers it in the shell. */
export function openRepository(path: RawPathDto): Promise<RepositoryDto> {
  return unwrapCommand(commands.openRepository(path));
}

/** Closes an open repository and releases its filesystem watcher. */
export async function closeRepository(repoId: string): Promise<void> {
  await unwrapCommand(commands.closeRepository(repoId));
}

/** Fetches repository HEAD and in-progress operation state. */
export function fetchRepositoryState(repoId: string): Promise<RepositoryStateDto_Serialize> {
  return unwrapCommand(commands.repositoryState(repoId));
}

/** Fetches repository references in stable order. */
export function fetchRepositoryRefs(repoId: string): Promise<RepositoryRefDto_Serialize[]> {
  return unwrapCommand(commands.repositoryRefs(repoId));
}

/** Fetches working-tree and index status. */
export function fetchRepositoryStatus(repoId: string): Promise<RepositoryStatusDto_Serialize> {
  return unwrapCommand(commands.repositoryStatus(repoId));
}

/** Fetches one paginated commit log page. */
export function fetchRepositoryLog(
  repoId: string,
  cursor: string | null,
  limit = 50,
): Promise<CommitLogPageDto_Serialize> {
  return unwrapCommand(commands.repositoryLog(repoId, cursor, limit));
}

/** Fetches commit metadata and per-file diffs against the first parent. */
export function fetchCommitDiff(repoId: string, oid: string): Promise<CommitDiffDto_Serialize> {
  return unwrapCommand(commands.commitDiff(repoId, oid));
}

/** Fetches staged or unstaged working-tree diffs. */
export function fetchWorktreeDiff(
  repoId: string,
  side: Exclude<DiffSideDto, 'commit'>,
): Promise<WorktreeDiffDto_Serialize> {
  return unwrapCommand(commands.worktreeDiff(repoId, side));
}

/** Loads one file's diff with raised limits for explicit expansion. */
export function loadFullFileDiff(
  repoId: string,
  side: DiffSideDto,
  oid: string | null,
  path: RawPathDto,
): Promise<FileDiffDto_Serialize> {
  return unwrapCommand(commands.loadFullFileDiff(repoId, side, oid, path));
}

/** Emits a focus-origin change event covering every repository scope. */
export async function focusRepository(repoId: string): Promise<void> {
  await unwrapCommand(commands.focusRepository(repoId));
}

/** Loads the persisted repository session. */
export function loadSession(): Promise<SessionDto_Serialize> {
  return unwrapCommand(commands.loadSession());
}

/** Persists and normalizes the repository session. */
export function saveSession(session: SessionDto_Deserialize): Promise<SessionDto_Serialize> {
  return unwrapCommand(commands.saveSession(session));
}

/** Stages or unstages a file, hunk or selected lines. */
export async function stagePatch(
  repoId: string,
  request: PatchRequestDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.stagePatch(repoId, request));
}

/** Discards unstaged changes for a path or removes an untracked file. */
export async function discardChanges(repoId: string, path: RawPathDto): Promise<void> {
  await unwrapCommand(commands.discardChanges(repoId, path));
}

/** Creates a commit from the index or amends HEAD. */
export function commitChanges(
  repoId: string,
  request: CommitRequestDto,
): Promise<CommitSummaryDto> {
  return unwrapCommand(commands.commit(repoId, request));
}

/** Creates a local branch. */
export async function createBranch(
  repoId: string,
  request: CreateBranchDto_Deserialize,
): Promise<void> {
  await unwrapCommand(commands.createBranch(repoId, request));
}

/** Renames a local branch. */
export async function renameBranch(repoId: string, request: RenameBranchDto): Promise<void> {
  await unwrapCommand(commands.renameBranch(repoId, request));
}

/** Deletes a local branch. */
export async function deleteBranch(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.deleteBranch(repoId, name));
}

/** Switches to an existing local branch. */
export async function checkoutBranch(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.checkoutBranch(repoId, name));
}

/** Creates a lightweight or annotated tag. */
export async function createTag(repoId: string, request: CreateTagDto_Deserialize): Promise<void> {
  await unwrapCommand(commands.createTag(repoId, request));
}

/** Deletes a tag. */
export async function deleteTag(repoId: string, name: string): Promise<void> {
  await unwrapCommand(commands.deleteTag(repoId, name));
}

/** Fetches the stash stack for a repository. */
export function fetchStashes(repoId: string): Promise<StashEntryDto[]> {
  return unwrapCommand(commands.stashList(repoId));
}

/** Pushes working-tree changes to the stash stack. */
export async function stashPush(repoId: string, request: StashPushDto_Deserialize): Promise<void> {
  await unwrapCommand(commands.stashPush(repoId, request));
}

/** Applies a stash entry without removing it. */
export async function stashApply(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashApply(repoId, index));
}

/** Applies and removes a stash entry. */
export async function stashPop(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashPop(repoId, index));
}

/** Drops a stash entry from the stack. */
export async function stashDrop(repoId: string, index: number): Promise<void> {
  await unwrapCommand(commands.stashDrop(repoId, index));
}

/** Searches references and commit history. */
export function searchRepository(
  repoId: string,
  query: string,
  offset: number,
  limit: number,
): Promise<SearchPageDto_Serialize> {
  return unwrapCommand(commands.searchRepository(repoId, query, offset, limit));
}
