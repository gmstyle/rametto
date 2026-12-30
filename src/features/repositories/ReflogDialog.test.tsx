import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

import { ReflogDialog } from './ReflogDialog';
import type { HistoryOperationsController } from './use-history-operations';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryReflog: vi.fn(),
  },
}));

const repositoryReflog = vi.mocked(commands.repositoryReflog);

function makeHistory(): HistoryOperationsController {
  return {
    busy: false,
    errorKey: null,
    notice: null,
    undoEntry: null,
    runMerge: vi.fn(),
    runRebase: vi.fn(),
    runInteractiveRebase: vi.fn(),
    runCherryPick: vi.fn(),
    runRevert: vi.fn(),
    runReset: vi.fn().mockResolvedValue({}),
    runContinue: vi.fn(),
    runAbort: vi.fn(),
    runSkip: vi.fn(),
    runUndo: vi.fn(),
    dismissNotice: vi.fn(),
    dismissUndo: vi.fn(),
    clearError: vi.fn(),
  };
}

describe('ReflogDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositoryReflog.mockResolvedValue({
      status: 'ok',
      data: [
        {
          index: 0,
          selector: 'HEAD@{0}',
          oldOid: '1111111111111111111111111111111111111111',
          newOid: '2222222222222222222222222222222222222222',
          shortOid: '2222222',
          committerName: 'Ada',
          committerEmail: 'ada@example.test',
          timestamp: 1_700_000_000,
          message: 'commit: add feature',
        },
      ],
    });
  });

  it('lists entries and supports inspect, mixed restore, and confirmed hard restore', async () => {
    const user = userEvent.setup();
    const onSelectCommit = vi.fn();
    const onOpenChange = vi.fn();
    const history = makeHistory();

    renderWithQueryClient(
      <ReflogDialog
        repoId="repo-1"
        open
        onOpenChange={onOpenChange}
        onSelectCommit={onSelectCommit}
        history={history}
      />,
    );

    expect(await screen.findByText('HEAD@{0}')).toBeInTheDocument();
    expect(screen.getByText('commit: add feature')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Inspect' }));
    expect(onSelectCommit).toHaveBeenCalledWith('2222222222222222222222222222222222222222');

    await user.click(screen.getByRole('button', { name: 'Restore (Mixed)' }));
    await waitFor(() => {
      expect(history.runReset).toHaveBeenCalledWith({
        target: '2222222222222222222222222222222222222222',
        mode: 'mixed',
      });
    });

    await user.click(screen.getByRole('button', { name: 'Restore (Hard)' }));
    await user.click(screen.getByRole('button', { name: 'Reset hard' }));
    await waitFor(() => {
      expect(history.runReset).toHaveBeenCalledWith({
        target: '2222222222222222222222222222222222222222',
        mode: 'hard',
      });
    });
  });
});
