import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import type { DiffSideDto } from '@/lib/bindings';

import {
  fetchCommitDiff,
  fetchRecentRepositories,
  fetchRepositoryLog,
  fetchRepositoryRefs,
  fetchRepositoryRemotes,
  fetchRepositoryState,
  fetchRepositoryStatus,
  fetchStashes,
  fetchWorktreeDiff,
  searchRepository,
} from './api';

/** Query keys for repository lists and per-repository data. */
export const repositoryKeys = {
  recent: ['recent-repositories'] as const,
  state: (repoId: string) => ['repository', repoId, 'state'] as const,
  refs: (repoId: string) => ['repository', repoId, 'refs'] as const,
  remotes: (repoId: string) => ['repository', repoId, 'remotes'] as const,
  status: (repoId: string) => ['repository', repoId, 'status'] as const,
  log: (repoId: string) => ['repository', repoId, 'log'] as const,
  diff: (repoId: string, oid: string) => ['repository', repoId, 'diff', oid] as const,
  worktreeDiff: (repoId: string, side: Exclude<DiffSideDto, 'commit'>) =>
    ['repository', repoId, 'worktree-diff', side] as const,
  stashes: (repoId: string) => ['repository', repoId, 'stash'] as const,
  search: (repoId: string, query: string) => ['repository', repoId, 'search', query] as const,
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
export function useRepositoryLog(repoId: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: repositoryKeys.log(repoId),
    queryFn: ({ pageParam }) => fetchRepositoryLog(repoId, pageParam),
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

/** Reads configured remotes for an open repository. */
export function useRepositoryRemotes(repoId: string | null) {
  return useQuery({
    queryKey: repositoryKeys.remotes(repoId ?? ''),
    queryFn: () => fetchRepositoryRemotes(repoId ?? ''),
    enabled: repoId !== null,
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
