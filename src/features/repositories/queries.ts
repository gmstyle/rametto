import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import type { DiffSideDto, LogScopeDto, RawPathDto } from '@/lib/bindings';

import {
  cancelCommitFilter,
  fetchCommitDiff,
  fetchCommitSignature,
  fetchCommitTemplate,
  fetchCompareRevisions,
  fetchConflictFile,
  fetchFileBlame,
  fetchFileCommitDiff,
  fetchFileHistory,
  fetchInteractiveRebasePlan,
  fetchRecentRepositories,
  fetchRepositoryGitConfig,
  fetchRepositoryLog,
  fetchRepositoryReflog,
  fetchRepositoryRefs,
  fetchRepositoryRemotes,
  fetchRepositoryState,
  fetchRepositoryStatus,
  fetchRepositorySubmodules,
  fetchRepositoryWorktrees,
  fetchStashDiff,
  fetchStashes,
  fetchWorktreeDiff,
  filterCommits,
  searchRepository,
} from './api';

/** Query keys for repository lists and per-repository data. */
export const repositoryKeys = {
  recent: ['recent-repositories'] as const,
  state: (repoId: string) => ['repository', repoId, 'state'] as const,
  refs: (repoId: string) => ['repository', repoId, 'refs'] as const,
  remotes: (repoId: string) => ['repository', repoId, 'remotes'] as const,
  status: (repoId: string) => ['repository', repoId, 'status'] as const,
  log: (repoId: string, scope?: LogScopeDto) =>
    scope
      ? (['repository', repoId, 'log', scope] as const)
      : (['repository', repoId, 'log'] as const),
  diff: (repoId: string, oid: string) => ['repository', repoId, 'diff', oid] as const,
  compare: (repoId: string, baseRef: string, headRef: string) =>
    ['repository', repoId, 'compare', baseRef, headRef] as const,
  signature: (repoId: string, oid?: string) =>
    oid
      ? (['repository', repoId, 'signature', oid] as const)
      : (['repository', repoId, 'signature'] as const),
  gitConfig: (repoId: string) => ['repository', repoId, 'git-config'] as const,
  commitTemplate: (repoId: string) => ['repository', repoId, 'config', 'commit-template'] as const,
  worktrees: (repoId: string) => ['repository', repoId, 'worktrees'] as const,
  submodules: (repoId: string) => ['repository', repoId, 'submodules'] as const,
  worktreeDiff: (repoId: string, side: Exclude<DiffSideDto, 'commit'>) =>
    ['repository', repoId, 'worktree-diff', side] as const,
  stashes: (repoId: string) => ['repository', repoId, 'stash'] as const,
  stashDiff: (repoId: string, index: number) =>
    ['repository', repoId, 'stash', 'diff', index] as const,
  reflog: (repoId: string, limit: number) => ['repository', repoId, 'reflog', limit] as const,
  conflict: (repoId: string, pathBase64: string) =>
    ['repository', repoId, 'conflict', pathBase64] as const,
  fileHistory: (repoId: string, pathBase64: string, revision: string | null) =>
    ['repository', repoId, 'file-history', pathBase64, revision ?? 'HEAD'] as const,
  fileCommitDiff: (repoId: string, oid: string, pathBase64: string) =>
    ['repository', repoId, 'file-commit-diff', oid, pathBase64] as const,
  fileBlame: (repoId: string, pathBase64: string, revision: string | null) =>
    ['repository', repoId, 'file-blame', pathBase64, revision ?? 'WORKTREE'] as const,
  interactiveRebasePlan: (repoId: string, baseOid: string) =>
    ['repository', repoId, 'interactive-rebase-plan', baseOid] as const,
  search: (repoId: string, query: string) => ['repository', repoId, 'search', query] as const,
  filteredLog: (
    repoId: string,
    scope: LogScopeDto,
    text: string,
    author: string,
    path: string,
    pickaxe: string,
  ) => ['repository', repoId, 'log', 'filtered', scope, text, author, path, pickaxe] as const,
};

/** Reads recent repositories for the picker. */
export function useRecentRepositories() {
  return useQuery({
    queryKey: repositoryKeys.recent,
    queryFn: fetchRecentRepositories,
  });
}

/** Reads HEAD and operation state for an open repository. */
export function useRepositoryState(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.state(repoId ?? ''),
    queryFn: () => fetchRepositoryState(repoId ?? ''),
    enabled: repoId !== null,
  });
}

/** Reads references for the refs sidebar. */
export function useRepositoryRefs(repoId: string) {
  return useQuery({
    queryKey: repositoryKeys.refs(repoId),
    queryFn: () => fetchRepositoryRefs(repoId),
  });
}

/** Reads working-tree summary and entries for an open repository. */
export function useRepositoryStatus(repoId: string) {
  return useQuery({
    queryKey: repositoryKeys.status(repoId),
    queryFn: () => fetchRepositoryStatus(repoId),
  });
}

/** Reads paginated commit history for an open repository. */
export function useRepositoryLog(repoId: string, enabled = true, scope: LogScopeDto = 'all') {
  return useInfiniteQuery({
    queryKey: repositoryKeys.log(repoId, scope),
    queryFn: ({ pageParam }) => fetchRepositoryLog(repoId, pageParam, 50, scope),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled,
  });
}

/** Reads commit metadata and diffs for one commit. */
export function useCommitDiff(repoId: string, oid: string | null) {
  return useQuery({
    queryKey: repositoryKeys.diff(repoId, oid ?? ''),
    queryFn: () => fetchCommitDiff(repoId, oid ?? ''),
    enabled: oid !== null,
  });
}

/** Reads the aggregated diff between two resolved revisions. */
export function useCompareRevisions(
  repoId: string,
  baseRef: string | null,
  headRef: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: repositoryKeys.compare(repoId, baseRef ?? '', headRef ?? ''),
    queryFn: () => fetchCompareRevisions(repoId, baseRef ?? '', headRef ?? ''),
    enabled: enabled && baseRef !== null && headRef !== null,
  });
}

/** Reads staged or unstaged working-tree diffs for one side. */
export function useWorktreeDiff(repoId: string, side: Exclude<DiffSideDto, 'commit'> | null) {
  return useQuery({
    queryKey: repositoryKeys.worktreeDiff(repoId, side ?? 'staged'),
    queryFn: () => fetchWorktreeDiff(repoId, side ?? 'staged'),
    enabled: side !== null,
  });
}

/** Reads the stash stack for an open repository. */
export function useRepositoryStashes(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.stashes(repoId ?? ''),
    queryFn: () => fetchStashes(repoId ?? ''),
    enabled: repoId !== null,
  });
}

/** Reads commit metadata and per-file diff for one stash entry. */
export function useStashDiff(repoId: string, index: number | null) {
  return useQuery({
    queryKey: repositoryKeys.stashDiff(repoId, index ?? -1),
    queryFn: () => fetchStashDiff(repoId, index ?? 0),
    enabled: index !== null,
  });
}

/** Reads configured remotes for an open repository. */
export function useRepositoryRemotes(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.remotes(repoId ?? ''),
    queryFn: () => fetchRepositoryRemotes(repoId ?? ''),
    enabled: repoId !== null,
  });
}

/** Reads the HEAD reflog for an open repository. */
export function useRepositoryReflog(repoId: string | null, enabled = true, limit = 100) {
  return useQuery({
    queryKey: repositoryKeys.reflog(repoId ?? '', limit),
    queryFn: () => fetchRepositoryReflog(repoId ?? '', limit),
    enabled: repoId !== null && enabled,
  });
}

/** Reads three-way conflict information for a conflicted path. */
export function useConflictFile(repoId: string, path: RawPathDto | null, enabled = true) {
  return useQuery({
    queryKey: repositoryKeys.conflict(repoId, path?.bytesBase64 ?? ''),
    queryFn: () => fetchConflictFile(repoId, path ?? { display: '', bytesBase64: '' }),
    enabled: enabled && path !== null,
  });
}

/** Searches references and commit history in pages. */
export function useRepositorySearch(repoId: string, query: string) {
  return useInfiniteQuery({
    queryKey: repositoryKeys.search(repoId, query),
    queryFn: ({ pageParam }) => searchRepository(repoId, query, pageParam, 20),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: query.trim().length > 0,
  });
}

/** Parameters passed to [`useFilteredCommits`]. */
export interface CommitFilterParams {
  scope: LogScopeDto;
  text: string;
  author: string;
  path: string;
  pickaxe: string;
}

/** Reads paginated filtered commits with cooperative cancellation on abort. */
export function useFilteredCommits(repoId: string, params: CommitFilterParams, enabled: boolean) {
  return useInfiniteQuery({
    queryKey: repositoryKeys.filteredLog(
      repoId,
      params.scope,
      params.text,
      params.author,
      params.path,
      params.pickaxe,
    ),
    queryFn: async ({ pageParam, signal }) => {
      const onAbort = () => {
        void cancelCommitFilter(repoId).catch(() => undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        return await filterCommits(repoId, {
          text: params.text || null,
          author: params.author || null,
          path: params.path || null,
          pickaxe: params.pickaxe || null,
          scope: params.scope,
          offset: pageParam,
          limit: 50,
        });
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled,
    retry: false,
  });
}

/** Reads paginated file history (following renames) for a repository path. */
export function useFileHistory(
  repoId: string,
  path: RawPathDto | null,
  revision: string | null,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: repositoryKeys.fileHistory(repoId, path?.bytesBase64 ?? '', revision),
    queryFn: ({ pageParam }) =>
      fetchFileHistory(repoId, path ?? { display: '', bytesBase64: '' }, revision, 50, pageParam),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.nextOffset ?? undefined,
    enabled: enabled && path !== null,
  });
}

/** Reads the diff of a single file within a specific commit. */
export function useFileCommitDiff(
  repoId: string,
  oid: string | null,
  path: RawPathDto | null,
  enabled = true,
) {
  return useQuery({
    queryKey: repositoryKeys.fileCommitDiff(repoId, oid ?? '', path?.bytesBase64 ?? ''),
    queryFn: () => fetchFileCommitDiff(repoId, oid ?? '', path ?? { display: '', bytesBase64: '' }),
    enabled: enabled && oid !== null && path !== null,
  });
}

/** Computes line-level blame annotations for a tracked file. */
export function useFileBlame(
  repoId: string,
  path: RawPathDto | null,
  revision: string | null,
  enabled = true,
) {
  return useQuery({
    queryKey: repositoryKeys.fileBlame(repoId, path?.bytesBase64 ?? '', revision),
    queryFn: () => fetchFileBlame(repoId, path ?? { display: '', bytesBase64: '' }, revision),
    enabled: enabled && path !== null,
  });
}

/** Loads the read-only snapshot used to populate the visual interactive rebase dialog. */
export function useInteractiveRebasePlan(repoId: string, baseOid: string | null, enabled = true) {
  return useQuery({
    queryKey: repositoryKeys.interactiveRebasePlan(repoId, baseOid ?? ''),
    queryFn: () => fetchInteractiveRebasePlan(repoId, baseOid ?? ''),
    enabled: enabled && baseOid !== null,
    staleTime: 0,
  });
}

/** Reads and verifies the cryptographic signature (if any) of a single commit. */
export function useCommitSignature(repoId: string, oid: string | null, enabled = true) {
  return useQuery({
    queryKey: repositoryKeys.signature(repoId, oid ?? ''),
    queryFn: () => fetchCommitSignature(repoId, oid ?? ''),
    enabled: enabled && oid !== null,
  });
}

/** Reads local and effective Git identity and signing configuration for a repository. */
export function useRepositoryGitConfig(repoId: string, enabled = true) {
  return useQuery({
    queryKey: repositoryKeys.gitConfig(repoId),
    queryFn: () => fetchRepositoryGitConfig(repoId),
    enabled,
  });
}

/** Reads main and linked worktrees for a repository. */
export function useRepositoryWorktrees(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.worktrees(repoId ?? ''),
    queryFn: () => fetchRepositoryWorktrees(repoId ?? ''),
    enabled: repoId !== null,
  });
}

/** Reads submodules declared in `.gitmodules` for a repository. */
export function useRepositorySubmodules(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.submodules(repoId ?? ''),
    queryFn: () => fetchRepositorySubmodules(repoId ?? ''),
    enabled: repoId !== null,
  });
}

/** Reads the configured `commit.template` file for a repository. */
export function useCommitTemplate(repoId: string, enabled = true) {
  return useQuery({
    queryKey: repositoryKeys.commitTemplate(repoId),
    queryFn: () => fetchCommitTemplate(repoId),
    enabled,
  });
}
