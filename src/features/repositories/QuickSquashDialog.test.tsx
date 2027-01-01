import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { makeCommit } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { QuickSquashDialog } from './QuickSquashDialog';
import type { HistoryOperationsController } from './use-history-operations';

vi.mock('@/lib/bindings', () => ({
  commands: {
    interactiveRebasePlan: vi.fn(),
  },
}));

const interactiveRebasePlan = vi.mocked(commands.interactiveRebasePlan);

const base = makeCommit('0000000000000000000000000000000000000000', {
  shortOid: '0000000',
  summary: 'Base',
});
const c1 = makeCommit('1111111111111111111111111111111111111111', {
  shortOid: '1111111',
  summary: 'First',
  message: 'First',
});
const c2 = makeCommit('2222222222222222222222222222222222222222', {
  shortOid: '2222222',
  summary: 'Second',
  message: 'Second',
});
const c3 = makeCommit('3333333333333333333333333333333333333333', {
  shortOid: '3333333',
  summary: 'Third',
  message: 'Third',
});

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
    runInteractiveRebase: vi.fn().mockResolvedValue({
      outcome: 'completed',
      previousHeadOid: c3.oid,
      headOid: 'newhead',
      operation: null,
      conflictedPaths: [],
      message: 'ok',
    }),
    runCherryPick: vi.fn(),
    runRevert: vi.fn(),
    runReset: vi.fn(),
    runContinue: vi.fn(),
    runAbort: vi.fn(),
    runSkip: vi.fn(),
    runUndo: vi.fn(),
    dismissNotice: vi.fn(),
    dismissUndo: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  };
}

describe('QuickSquashDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    interactiveRebasePlan.mockResolvedValue({
      status: 'ok',
      data: {
        baseCommit: base,
        headOid: c3.oid,
        commits: [c1, c2, c3],
        dirtyWorkingTree: false,
        hasMergeCommits: false,
      },
    });
  });

  it('prefills combined message, validates empty input, and submits squash request', async () => {
    const user = userEvent.setup();
    const history = makeHistory();
    const onClose = vi.fn();
    const onCompleted = vi.fn();

    renderWithQueryClient(
      <QuickSquashDialog
        repoId="repo-1"
        target={{
          mode: 'squashSelected',
          baseOid: base.oid,
          targetOid: c1.oid,
          squashOids: [c3.oid],
        }}
        reordersIntermediate
        history={history}
        onCompleted={onCompleted}
        onClose={onClose}
      />,
    );

    const textarea = await screen.findByRole('textbox');
    expect(textarea).toHaveValue('First\n\nThird');
    expect(screen.getByText(/reordered/i)).toBeInTheDocument();

    await user.clear(textarea);
    const submit = screen.getByRole('button', { name: 'Squash' });
    expect(submit).toBeDisabled();
    expect(screen.getByText('Commit message cannot be empty.')).toBeInTheDocument();

    await user.type(textarea, 'Combined feat');
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() =>
      expect(history.runInteractiveRebase).toHaveBeenCalledWith(
        {
          baseOid: base.oid,
          items: [
            { oid: c1.oid, action: 'pick', message: null },
            { oid: c3.oid, action: 'squash', message: 'Combined feat' },
            { oid: c2.oid, action: 'pick', message: null },
          ],
        },
        expect.any(String),
      ),
    );
    expect(onCompleted).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('disables submit when working tree is dirty', async () => {
    interactiveRebasePlan.mockResolvedValue({
      status: 'ok',
      data: {
        baseCommit: base,
        headOid: c3.oid,
        commits: [c1, c2, c3],
        dirtyWorkingTree: true,
        hasMergeCommits: false,
      },
    });

    renderWithQueryClient(
      <QuickSquashDialog
        repoId="repo-1"
        target={{
          mode: 'squashIntoParent',
          baseOid: base.oid,
          targetOid: c1.oid,
          squashOids: [c2.oid],
        }}
        reordersIntermediate={false}
        history={makeHistory()}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Squash' })).toBeDisabled();
  });
});
