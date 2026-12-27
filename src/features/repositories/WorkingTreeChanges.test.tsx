import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import {
  makeDiffLine,
  makeFileDiff,
  makeHunk,
  makeStatusEntry,
  makeStatusSummary,
} from '@/test/fixtures';

import { WorkingTreeChanges } from './WorkingTreeChanges';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryStatus: vi.fn(),
    worktreeDiff: vi.fn(),
  },
}));

const repositoryStatus = vi.mocked(commands.repositoryStatus);
const worktreeDiff = vi.mocked(commands.worktreeDiff);

function diffFile(
  display: string,
  side: 'staged' | 'unstaged',
  content: string,
  overrides: Parameters<typeof makeFileDiff>[1] = {},
) {
  return makeFileDiff(display, {
    side,
    stateToken: side === 'staged' ? 'staged:head' : 'unstaged:worktree',
    hunks: [
      makeHunk(
        [makeDiffLine(`${display}-line-1`, 'addition', content, { oldLine: null, newLine: 1 })],
        { id: `${display}-hunk`, header: '@@ -0,0 +1,1 @@' },
      ),
    ],
    ...overrides,
  });
}

const entries = [
  makeStatusEntry('staged.txt', { staged: 'modified' }),
  makeStatusEntry('both.txt', { staged: 'modified', unstaged: 'modified' }),
  makeStatusEntry('new.txt', { untracked: true }),
  makeStatusEntry('conflict.txt', { conflicted: true }),
  makeStatusEntry('renamed.txt', {
    staged: 'renamed',
    originalPath: { display: 'old.txt', bytesBase64: 'b64:old.txt' },
  }),
];

describe('WorkingTreeChanges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({
          staged: 3,
          unstaged: 1,
          untracked: 1,
          conflicted: 1,
        }),
        entries,
      },
    });
    worktreeDiff.mockImplementation((_repoId, side) => {
      if (side === 'staged') {
        return Promise.resolve({
          status: 'ok',
          data: {
            side,
            baseOid: 'head-oid',
            files: [
              diffFile('staged.txt', 'staged', 'staged change'),
              diffFile('both.txt', 'staged', 'staged both change'),
              diffFile('renamed.txt', 'staged', 'renamed change', {
                status: 'renamed',
                oldPath: { display: 'old.txt', bytesBase64: 'b64:old.txt' },
              }),
            ],
          },
        });
      }
      return Promise.resolve({
        status: 'ok',
        data: {
          side,
          baseOid: 'head-oid',
          files: [
            diffFile('both.txt', 'unstaged', 'unstaged change'),
            diffFile('new.txt', 'unstaged', 'untracked content', { status: 'added' }),
          ],
        },
      });
    });
  });

  it('groups staged, unstaged/untracked and conflicted entries', async () => {
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    const unstaged = screen.getByRole('region', { name: /Unstaged and untracked/ });
    const conflicted = screen.getByRole('region', { name: /Conflicted/ });

    expect(within(staged).getAllByRole('button')).toHaveLength(3);
    expect(within(staged).getByRole('button', { name: /renamed\.txt/ })).toHaveTextContent(
      '← old.txt',
    );
    expect(within(unstaged).getAllByRole('button')).toHaveLength(2);
    expect(within(unstaged).getByRole('button', { name: /new\.txt/ })).toHaveTextContent(
      'Untracked',
    );
    expect(within(conflicted).getByRole('button', { name: /conflict\.txt/ })).toBeInTheDocument();
    expect(within(conflicted).getAllByText('Conflicted').length).toBeGreaterThan(0);
  });

  it('loads the diff from the side of the selected entry and notices conflicts', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    const unstaged = screen.getByRole('region', { name: /Unstaged and untracked/ });
    const conflicted = screen.getByRole('region', { name: /Conflicted/ });

    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged'));
    expect(await screen.findByText('staged change')).toBeInTheDocument();

    await user.click(within(unstaged).getByRole('button', { name: /both\.txt/ }));
    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'unstaged'));
    expect(await screen.findByText('unstaged change')).toBeInTheDocument();
    expect(within(unstaged).getByRole('button', { name: /both\.txt/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(unstaged).getByRole('button', { name: /new\.txt/ }));
    expect(await screen.findByText('untracked content')).toBeInTheDocument();

    const callCount = worktreeDiff.mock.calls.length;
    await user.click(within(conflicted).getByRole('button', { name: /conflict\.txt/ }));
    expect(
      await screen.findByText(
        'This file has unresolved conflicts. Resolve them before viewing a diff.',
      ),
    ).toBeInTheDocument();
    expect(worktreeDiff.mock.calls.length).toBe(callCount);

    await user.click(within(staged).getByRole('button', { name: /renamed\.txt/ }));
    expect(await screen.findByText('renamed change')).toBeInTheDocument();
  });

  it('shows a clean working tree', async () => {
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: { summary: makeStatusSummary(), entries: [] },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    expect(await screen.findByText('No changes in the working tree.')).toBeInTheDocument();
    expect(screen.getByText('Working tree clean')).toBeInTheDocument();
  });

  it('localizes status and diff errors', async () => {
    repositoryStatus.mockResolvedValue({
      status: 'error',
      error: { code: 'git_error', message: 'status failed', details: null },
    });
    const first = renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    await waitFor(() =>
      expect(screen.getAllByRole('alert')[0]).toHaveTextContent(
        'Git could not complete the request.',
      ),
    );
    first.unmount();

    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({ staged: 1 }),
        entries: [makeStatusEntry('staged.txt', { staged: 'modified' })],
      },
    });
    worktreeDiff.mockResolvedValue({
      status: 'error',
      error: { code: 'unsupported_operation', message: 'no diff', details: null },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    expect(await screen.findByText('This operation is not supported.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /staged\.txt/ })).toBeInTheDocument();
  });
});
