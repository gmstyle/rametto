import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/bindings', () => ({
  events: {
    repoChanged: {
      listen: vi.fn(),
    },
  },
}));

import { invalidateRepositoryScopes, queryPartsForScopes } from './use-repo-changed-events';

describe('repository change event invalidation', () => {
  it('maps scopes to query parts and deduplicates overlaps', () => {
    expect(queryPartsForScopes(['operations', 'head'])).toEqual(['state', 'log', 'refs']);
    expect(queryPartsForScopes(['status', 'refs', 'stash', 'config'])).toEqual([
      'status',
      'worktree-diff',
      'refs',
      'remotes',
      'stash',
      'config',
    ]);
  });

  it('invalidates only the repository keys for the affected scopes', () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue();
    invalidateRepositoryScopes(queryClient, {
      repoId: 'repo-1',
      scopes: ['head', 'status'],
      origin: 'watcher',
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'state'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'log'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'refs'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'status'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'worktree-diff'],
    });
    expect(invalidate).toHaveBeenCalledTimes(5);
  });
});
