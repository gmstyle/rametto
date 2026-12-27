import {
  commands,
  type CommitDiffDto_Serialize,
  type CommitLogPageDto_Serialize,
  type CommandError,
  type DiffSideDto,
  type RawPathDto,
  type RecentRepositoryDto,
  type RepositoryDto,
  type RepositoryRefDto_Serialize,
  type RepositoryStateDto_Serialize,
  type RepositoryStatusDto_Serialize,
  type SessionDto_Deserialize,
  type SessionDto_Serialize,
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
