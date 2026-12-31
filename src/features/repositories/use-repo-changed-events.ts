import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { events, type RepoChangeScope, type RepoChangedEvent } from '@/lib/bindings';

const scopeQueryParts: Record<RepoChangeScope, readonly string[]> = {
  status: ['status', 'worktree-diff', 'conflict', 'submodules'],
  head: ['state', 'log', 'refs', 'reflog', 'worktrees', 'submodules'],
  refs: ['refs', 'remotes', 'worktrees'],
  stash: ['stash'],
  operations: ['state', 'conflict'],
  config: ['config', 'remotes', 'worktrees', 'submodules'],
};

/** Lists the repository query parts invalidated by a set of change scopes. */
export function queryPartsForScopes(scopes: readonly RepoChangeScope[]): string[] {
  return [...new Set(scopes.flatMap((scope) => scopeQueryParts[scope]))];
}

/** Invalidates repository query parts for a set of change scopes. */
export function invalidateRepositoryScopesFor(
  queryClient: QueryClient,
  repoId: string,
  scopes: readonly RepoChangeScope[],
) {
  for (const part of queryPartsForScopes(scopes)) {
    void queryClient.invalidateQueries({ queryKey: ['repository', repoId, part] });
  }
}

/** Invalidates only the query keys affected by a repository change event. */
export function invalidateRepositoryScopes(queryClient: QueryClient, event: RepoChangedEvent) {
  invalidateRepositoryScopesFor(queryClient, event.repoId, event.scopes);
}

/** Subscribes to typed `repo://changed` events and invalidates scoped queries. */
export function useRepoChangedEvents() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void events.repoChanged
      .listen((event) => {
        invalidateRepositoryScopes(queryClient, event.payload);
      })
      .then((dispose) => {
        if (active) {
          unlisten = dispose;
        } else {
          dispose();
        }
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [queryClient]);
}
