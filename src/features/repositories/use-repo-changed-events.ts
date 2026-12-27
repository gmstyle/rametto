import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { events, type RepoChangeScope, type RepoChangedEvent } from '@/lib/bindings';

const scopeQueryParts: Record<RepoChangeScope, readonly string[]> = {
  status: ['status', 'worktree-diff'],
  head: ['state', 'log', 'refs'],
  refs: ['refs'],
  stash: ['stash'],
  operations: ['state'],
  config: ['config'],
};

/** Lists the repository query parts invalidated by a set of change scopes. */
export function queryPartsForScopes(scopes: readonly RepoChangeScope[]): string[] {
  return [...new Set(scopes.flatMap((scope) => scopeQueryParts[scope]))];
}

/** Invalidates only the query keys affected by a repository change event. */
export function invalidateRepositoryScopes(queryClient: QueryClient, event: RepoChangedEvent) {
  for (const part of queryPartsForScopes(event.scopes)) {
    void queryClient.invalidateQueries({ queryKey: ['repository', event.repoId, part] });
  }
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
