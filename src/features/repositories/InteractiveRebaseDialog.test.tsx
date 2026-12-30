import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeCommit } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { InteractiveRebaseDialog } from './InteractiveRebaseDialog';
import type { HistoryOperationsController } from './use-history-operations';

const apiMocks = vi.hoisted(() => ({
  fetchInteractiveRebasePlan: vi.fn(),
}));

vi.mock('./api', () => ({
  fetchInteractiveRebasePlan: apiMocks.fetchInteractiveRebasePlan,
}));

function makeHistoryController(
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
      previousHeadOid: '3333333333333333333333333333333333333333',
      headOid: '4444444444444444444444444444444444444444',
      operation: null,
      conflictedPaths: [],
      message: 'rebase completed',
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

const baseCommit = makeCommit('0000000000000000000000000000000000000000', {
  shortOid: '0000000',
  summary: 'Base commit',
  message: 'Base commit',
});
const c1 = makeCommit('1111111111111111111111111111111111111111', {
  shortOid: '1111111',
  summary: 'First change',
  message: 'First change',
});
const c2 = makeCommit('2222222222222222222222222222222222222222', {
  shortOid: '2222222',
  summary: 'Second change',
  message: 'Second change',
});
const c3 = makeCommit('3333333333333333333333333333333333333333', {
  shortOid: '3333333',
  summary: 'Third change',
  message: 'Third change',
});

describe('InteractiveRebaseDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reorders commits, edits squash/reword/edit/fixup/drop actions, and submits request', async () => {
    const user = userEvent.setup();
    const history = makeHistoryController();
    const onClose = vi.fn();

    apiMocks.fetchInteractiveRebasePlan.mockResolvedValue({
      baseCommit,
      headOid: c3.oid,
      commits: [c1, c2, c3],
      dirtyWorkingTree: false,
      hasMergeCommits: false,
    });

    renderWithQueryClient(
      <InteractiveRebaseDialog
        repoId="repo-1"
        baseOid={baseCommit.oid}
        branchName="dev"
        history={history}
        onClose={onClose}
      />,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Interactive rebase' });
    const startButton = await within(dialog).findByRole('button', { name: 'Start rebase' });

    // Unchanged plan cannot be started.
    expect(startButton).toBeDisabled();

    // First row cannot choose squash/fixup.
    const firstSelect = within(dialog).getByRole('combobox', { name: 'Action for 1111111' });
    expect(within(firstSelect).getByRole('option', { name: 'Squash' })).toBeDisabled();
    expect(within(firstSelect).getByRole('option', { name: 'Fixup' })).toBeDisabled();

    // Reorder: move c2 up above c1.
    await user.click(within(dialog).getByRole('button', { name: 'Move 2222222 up' }));
    expect(startButton).toBeEnabled();

    // Choose squash on c1 (now second row) and edit combined message.
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Action for 1111111' }),
      'squash',
    );
    const msgBox = within(dialog).getByRole('textbox', { name: 'Commit message for 1111111' });
    expect(msgBox).toHaveValue('Second change\n\nFirst change');
    await user.clear(msgBox);
    expect(startButton).toBeDisabled();
    await user.type(msgBox, 'Combined 2 + 1');
    expect(startButton).toBeEnabled();

    // Mark c3 as edit.
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Action for 3333333' }),
      'edit',
    );

    await user.click(startButton);
    expect(history.runInteractiveRebase).toHaveBeenCalledWith({
      baseOid: baseCommit.oid,
      items: [
        { oid: c2.oid, action: 'pick', message: null },
        { oid: c1.oid, action: 'squash', message: 'Combined 2 + 1' },
        { oid: c3.oid, action: 'edit', message: null },
      ],
    });
  });

  it('disables start when working tree is dirty or drop precedes squash', async () => {
    const user = userEvent.setup();
    const history = makeHistoryController();

    apiMocks.fetchInteractiveRebasePlan.mockResolvedValueOnce({
      baseCommit,
      headOid: c2.oid,
      commits: [c1, c2],
      dirtyWorkingTree: true,
      hasMergeCommits: false,
    });

    const { unmount } = renderWithQueryClient(
      <InteractiveRebaseDialog
        repoId="repo-1"
        baseOid={baseCommit.oid}
        history={history}
        onClose={vi.fn()}
      />,
    );

    const dirtyDialog = await screen.findByRole('dialog', { name: 'Interactive rebase' });
    expect(await within(dirtyDialog).findByRole('alert')).toHaveTextContent(/uncommitted changes/i);
    expect(within(dirtyDialog).getByRole('button', { name: 'Start rebase' })).toBeDisabled();
    unmount();

    apiMocks.fetchInteractiveRebasePlan.mockResolvedValueOnce({
      baseCommit,
      headOid: c2.oid,
      commits: [c1, c2],
      dirtyWorkingTree: false,
      hasMergeCommits: false,
    });

    renderWithQueryClient(
      <InteractiveRebaseDialog
        repoId="repo-1"
        baseOid={baseCommit.oid}
        history={history}
        onClose={vi.fn()}
      />,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Interactive rebase' });
    await user.selectOptions(
      await within(dialog).findByRole('combobox', { name: 'Action for 2222222' }),
      'squash',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Action for 1111111' }),
      'drop',
    );

    expect(
      within(dialog).getByText('Squash and fixup require a preceding non-dropped commit.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Start rebase' })).toBeDisabled();
  });
});
