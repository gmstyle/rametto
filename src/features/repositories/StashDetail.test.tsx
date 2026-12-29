import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { makeCommit, makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { StashDetail } from './StashDetail';

vi.mock('@/lib/bindings', () => ({
  commands: {
    stashDiff: vi.fn(),
    stashApply: vi.fn(),
    stashPop: vi.fn(),
    stashDrop: vi.fn(),
    loadFullFileDiff: vi.fn(),
    openInEditor: vi.fn(),
    revealInFileManager: vi.fn(),
  },
}));

const stashDiff = vi.mocked(commands.stashDiff);
const stashApply = vi.mocked(commands.stashApply);
const stashPop = vi.mocked(commands.stashPop);
const stashDrop = vi.mocked(commands.stashDrop);

const stash = { index: 0, oid: '1234567890abcdef', message: 'WIP: navbar fix' };

describe('StashDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stashDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit: makeCommit(stash.oid, { shortOid: '1234567', summary: stash.message }),
        baseOid: 'base-oid',
        files: [
          makeFileDiff('src/app.ts', {
            side: 'commit',
            hunks: [
              makeHunk([
                makeDiffLine('l1', 'addition', 'const ok = true;', {
                  oldLine: null,
                  newLine: 1,
                }),
              ]),
            ],
          }),
        ],
      },
    });
    stashApply.mockResolvedValue({ status: 'ok', data: null });
    stashPop.mockResolvedValue({ status: 'ok', data: null });
    stashDrop.mockResolvedValue({ status: 'ok', data: null });
  });

  it('renders stash diff preview and executes apply, pop and drop actions', async () => {
    const user = userEvent.setup();
    const onStashMutated = vi.fn();

    renderWithQueryClient(
      <StashDetail repoId="repo-1" stash={stash} onStashMutated={onStashMutated} />,
    );

    expect(await screen.findByText('stash@{0}')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'WIP: navbar fix' })).toBeInTheDocument();
    expect(await screen.findByText('const ok = true;')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(stashApply).toHaveBeenCalledWith('repo-1', 0));
    expect(await screen.findByText('Stash applied.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pop' }));
    await waitFor(() => expect(stashPop).toHaveBeenCalledWith('repo-1', 0));
    expect(onStashMutated).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Drop' }));
    const dialog = screen.getByRole('dialog', { name: 'Drop stash?' });
    await user.click(within(dialog).getByRole('button', { name: 'Drop stash' }));
    await waitFor(() => expect(stashDrop).toHaveBeenCalledWith('repo-1', 0));
    expect(onStashMutated).toHaveBeenCalledTimes(2);
  });

  it('shows View conflicts action when stash apply returns unresolved_conflicts', async () => {
    const user = userEvent.setup();
    const onSelectChanges = vi.fn();
    stashApply.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'unresolved_conflicts', message: 'conflict', details: null },
    });

    renderWithQueryClient(
      <StashDetail repoId="repo-1" stash={stash} onSelectChanges={onSelectChanges} />,
    );

    await screen.findByText('stash@{0}');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Resolve all conflicted files before continuing.');
    await user.click(within(alert).getByRole('button', { name: 'View conflicts' }));
    expect(onSelectChanges).toHaveBeenCalledTimes(1);
  });
});
