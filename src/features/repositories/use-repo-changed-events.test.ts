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
    expect(queryPartsForScopes(['operations', 'head'])).toEqual([
      'state',
      'conflict',
      'log',
      'refs',
      'reflog',
      'worktrees',
      'submodules',
    ]);
    expect(queryPartsForScopes(['status', 'refs', 'stash', 'config'])).toEqual([
      'status',
      'worktree-diff',
      'conflict',
      'submodules',
      'refs',
      'remotes',
      'worktrees',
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
      queryKey: ['repository', 'repo-1', 'reflog'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'worktrees'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'submodules'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'status'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'worktree-diff'],
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['repository', 'repo-1', 'conflict'],
    });
    expect(invalidate).toHaveBeenCalledTimes(9);
  });
});
