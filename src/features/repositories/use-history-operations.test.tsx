import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';

import { useHistoryOperations } from './use-history-operations';

vi.mock('@/lib/bindings', () => ({
  commands: {
    revertCommit: vi.fn(),
    cherryPickCommit: vi.fn(),
    resetHead: vi.fn(),
  },
}));

const revertCommit = vi.mocked(commands.revertCommit);
const cherryPickCommit = vi.mocked(commands.cherryPickCommit);
const resetHead = vi.mocked(commands.resetHead);

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useHistoryOperations undo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses reset keep for revert and cherry-pick undo without re-queuing undo', async () => {
    revertCommit.mockResolvedValueOnce({
      status: 'ok',
      data: {
        outcome: 'completed',
        previousHeadOid: 'aaaaaaa',
        headOid: 'bbbbbbb',
        operation: null,
        conflictedPaths: [],
        message: 'reverted',
      },
    });
    resetHead.mockResolvedValueOnce({
      status: 'ok',
      data: {
        outcome: 'completed',
        previousHeadOid: 'bbbbbbb',
        headOid: 'aaaaaaa',
        operation: null,
        conflictedPaths: [],
        message: 'reset --keep',
      },
    });

    const { result, rerender } = renderHook(
      ({ headOid }: { headOid: string }) => useHistoryOperations('repo-1', undefined, headOid),
      { wrapper, initialProps: { headOid: 'bbbbbbb' } },
    );

    await act(async () => {
      await result.current.runRevert({ commitOid: '1111111', noCommit: false, mainline: null });
    });
    await waitFor(() => expect(result.current.undoEntry?.resetMode).toBe('keep'));

    await act(async () => {
      await result.current.runUndo();
    });
    expect(resetHead).toHaveBeenCalledWith('repo-1', { target: 'aaaaaaa', mode: 'keep' });
    await waitFor(() => expect(result.current.undoEntry).toBeNull());

    cherryPickCommit.mockResolvedValueOnce({
      status: 'ok',
      data: {
        outcome: 'completed',
        previousHeadOid: 'aaaaaaa',
        headOid: 'ccccccc',
        operation: null,
        conflictedPaths: [],
        message: 'cherry-picked',
      },
    });
    rerender({ headOid: 'ccccccc' });
    await act(async () => {
      await result.current.runCherryPick({ commitOid: '2222222', noCommit: false, mainline: null });
    });
    await waitFor(() => expect(result.current.undoEntry?.resetMode).toBe('keep'));
  });

  it('uses reset soft to undo a soft reset and hides stale undo when HEAD changes', async () => {
    resetHead.mockResolvedValueOnce({
      status: 'ok',
      data: {
        outcome: 'completed',
        previousHeadOid: 'aaaaaaa',
        headOid: 'bbbbbbb',
        operation: null,
        conflictedPaths: [],
        message: 'reset --soft',
      },
    });

    const { result, rerender } = renderHook(
      ({ headOid }: { headOid: string }) => useHistoryOperations('repo-1', undefined, headOid),
      { wrapper, initialProps: { headOid: 'bbbbbbb' } },
    );

    await act(async () => {
      await result.current.runReset({ target: 'bbbbbbb', mode: 'soft' });
    });
    await waitFor(() => expect(result.current.undoEntry?.resetMode).toBe('soft'));

    rerender({ headOid: 'ddddddd' });
    expect(result.current.undoEntry).toBeNull();
  });
});
