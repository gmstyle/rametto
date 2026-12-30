import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient } from '@/test/utils';

import { OperationBanner } from './OperationBanner';
import type { HistoryOperationsController } from './use-history-operations';

function makeHistory(
  overrides: Partial<HistoryOperationsController> = {},
): HistoryOperationsController {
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
    runReset: vi.fn(),
    runContinue: vi.fn().mockResolvedValue({}),
    runAbort: vi.fn().mockResolvedValue({}),
    runSkip: vi.fn().mockResolvedValue({}),
    runUndo: vi.fn().mockResolvedValue(null),
    dismissNotice: vi.fn(),
    dismissUndo: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('OperationBanner', () => {
  it('shows merge banner, disables Continue with conflicts, and hides Skip', async () => {
    const user = userEvent.setup();
    const onViewConflicts = vi.fn();
    const history = makeHistory();

    renderWithQueryClient(
      <OperationBanner
        operation="merge"
        conflictedCount={2}
        history={history}
        onViewConflicts={onViewConflicts}
      />,
    );

    expect(screen.getByText('Merge in progress')).toBeInTheDocument();
    expect(screen.getByText('1. Resolve conflicts (2)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Skip' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View conflicts' }));
    expect(onViewConflicts).toHaveBeenCalledTimes(1);
  });

  it('supports Skip and Abort confirmation during rebase', async () => {
    const user = userEvent.setup();
    const history = makeHistory();

    renderWithQueryClient(
      <OperationBanner
        operation="rebase"
        conflictedCount={0}
        history={history}
        onViewConflicts={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(history.runContinue).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Skip' }));
    expect(history.runSkip).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Abort' }));
    await user.click(screen.getByRole('button', { name: 'Abort operation' }));
    expect(history.runAbort).toHaveBeenCalledTimes(1);
  });

  it('renders Undo prompt when no operation is active', async () => {
    const user = userEvent.setup();
    const history = makeHistory({
      undoEntry: {
        label: 'merge feature',
        previousHeadOid: 'abc1234',
        afterHeadOid: 'def5678',
        resetMode: 'keep',
      },
    });

    renderWithQueryClient(
      <OperationBanner
        operation={null}
        conflictedCount={0}
        history={history}
        onViewConflicts={vi.fn()}
      />,
    );

    expect(screen.getByText('Completed: merge feature')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(history.runUndo).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(history.dismissUndo).toHaveBeenCalledTimes(1);
  });
});
