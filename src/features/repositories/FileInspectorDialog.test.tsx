import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeCommit, makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { FileInspectorDialog } from './FileInspectorDialog';
import { rawPathFromString } from './paths';

const apiMocks = vi.hoisted(() => ({
  fetchFileHistory: vi.fn(),
  fetchFileCommitDiff: vi.fn(),
  fetchFileBlame: vi.fn(),
}));

vi.mock('./api', () => ({
  fetchFileHistory: apiMocks.fetchFileHistory,
  fetchFileCommitDiff: apiMocks.fetchFileCommitDiff,
  fetchFileBlame: apiMocks.fetchFileBlame,
}));

const newPath = rawPathFromString('src/new.ts');
const oldPath = rawPathFromString('src/old.ts');

describe('FileInspectorDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows file history with rename badge, loads commit diff, jumps and switches to blame', async () => {
    const user = userEvent.setup();
    const onJumpToCommit = vi.fn();
    apiMocks.fetchFileHistory.mockResolvedValue({
      entries: [
        {
          commit: makeCommit('2222222222222222222222222222222222222222', {
            shortOid: '2222222',
            summary: 'Rename old to new',
            authorName: 'Alice',
          }),
          path: newPath,
          previousPath: oldPath,
          status: 'renamed',
        },
        {
          commit: makeCommit('1111111111111111111111111111111111111111', {
            shortOid: '1111111',
            summary: 'Create old file',
            authorName: 'Bob',
          }),
          path: oldPath,
          previousPath: null,
          status: 'added',
        },
      ],
      nextOffset: null,
    });
    apiMocks.fetchFileCommitDiff.mockResolvedValue(
      makeFileDiff('src/new.ts', {
        status: 'renamed',
        oldPath,
        hunks: [
          makeHunk([
            makeDiffLine('l1', 'addition', 'export const ok = true;', {
              oldLine: null,
              newLine: 1,
            }),
          ]),
        ],
      }),
    );
    apiMocks.fetchFileBlame.mockResolvedValue({
      path: oldPath,
      revision: '1111111111111111111111111111111111111111',
      isBinary: false,
      truncated: false,
      encodingLossy: false,
      worktreeAvailable: false,
      lines: [],
    });

    renderWithQueryClient(
      <FileInspectorDialog
        repoId="repo-1"
        target={{ path: newPath, revision: null, tab: 'history' }}
        onClose={vi.fn()}
        onJumpToCommit={onJumpToCommit}
      />,
    );

    const dialog = await screen.findByRole('dialog', { name: 'src/new.ts' });
    expect((await within(dialog).findAllByText('Rename old to new')).length).toBeGreaterThan(0);
    expect(within(dialog).getByText('src/old.ts')).toBeInTheDocument();
    expect(await within(dialog).findByText('export const ok = true;')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Jump to commit' }));
    expect(onJumpToCommit).toHaveBeenCalledWith('2222222222222222222222222222222222222222');

    await user.click(within(dialog).getByRole('button', { name: /Create old file/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Blame at this revision' }));

    expect(apiMocks.fetchFileBlame).toHaveBeenCalledWith(
      'repo-1',
      oldPath,
      '1111111111111111111111111111111111111111',
    );
  });

  it('groups blame blocks, disables jump on uncommitted lines, and reports binary files', async () => {
    const user = userEvent.setup();
    const onJumpToCommit = vi.fn();
    apiMocks.fetchFileBlame.mockResolvedValue({
      path: newPath,
      revision: null,
      isBinary: false,
      truncated: false,
      encodingLossy: false,
      worktreeAvailable: true,
      lines: [
        {
          lineNumber: 1,
          commitOid: '1111111111111111111111111111111111111111',
          shortOid: '1111111',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: 1_700_000_001,
          summary: 'Initial',
          isBoundary: true,
          isUncommitted: false,
          content: 'line 1',
        },
        {
          lineNumber: 2,
          commitOid: '1111111111111111111111111111111111111111',
          shortOid: '1111111',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: 1_700_000_001,
          summary: 'Initial',
          isBoundary: true,
          isUncommitted: false,
          content: 'line 2',
        },
        {
          lineNumber: 3,
          commitOid: '0000000000000000000000000000000000000000',
          shortOid: '0000000',
          authorName: 'Not Committed Yet',
          authorEmail: 'not.committed.yet',
          authoredAt: 1_700_000_010,
          summary: 'Working copy',
          isBoundary: false,
          isUncommitted: true,
          content: 'line 3',
        },
      ],
    });

    const { unmount } = renderWithQueryClient(
      <FileInspectorDialog
        repoId="repo-1"
        target={{ path: newPath, revision: null, tab: 'blame' }}
        onClose={vi.fn()}
        onJumpToCommit={onJumpToCommit}
      />,
    );

    const table = await screen.findByRole('table', { name: 'Git blame annotations' });
    expect(within(table).getAllByRole('button', { name: '1111111' })).toHaveLength(1);
    expect(within(table).getByText('Working tree')).toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: '1111111' }));
    expect(onJumpToCommit).toHaveBeenCalledWith('1111111111111111111111111111111111111111');
    unmount();

    apiMocks.fetchFileBlame.mockResolvedValue({
      path: rawPathFromString('img.png'),
      revision: null,
      isBinary: true,
      truncated: false,
      encodingLossy: false,
      worktreeAvailable: true,
      lines: [],
    });
    renderWithQueryClient(
      <FileInspectorDialog
        repoId="repo-1"
        target={{ path: rawPathFromString('img.png'), revision: null, tab: 'blame' }}
        onClose={vi.fn()}
        onJumpToCommit={onJumpToCommit}
      />,
    );
    expect(
      await screen.findByText('Binary file: blame annotations are not available.'),
    ).toBeInTheDocument();
  });

  it('shows Back to working tree only when the blamed path exists in the working tree', async () => {
    const user = userEvent.setup();
    apiMocks.fetchFileBlame.mockResolvedValueOnce({
      path: oldPath,
      revision: '1111111111111111111111111111111111111111',
      isBinary: false,
      truncated: false,
      encodingLossy: false,
      worktreeAvailable: false,
      lines: [
        {
          lineNumber: 1,
          commitOid: '1111111111111111111111111111111111111111',
          shortOid: '1111111',
          authorName: 'Alice',
          authorEmail: 'alice@example.com',
          authoredAt: 1_700_000_001,
          summary: 'Initial',
          isBoundary: true,
          isUncommitted: false,
          content: 'old line',
        },
      ],
    });

    const { unmount } = renderWithQueryClient(
      <FileInspectorDialog
        repoId="repo-1"
        target={{
          path: oldPath,
          revision: '1111111111111111111111111111111111111111',
          tab: 'blame',
        }}
        onClose={vi.fn()}
        onJumpToCommit={vi.fn()}
      />,
    );

    const oldDialog = await screen.findByRole('dialog', { name: 'src/old.ts' });
    await within(oldDialog).findByRole('table', { name: 'Git blame annotations' });
    expect(
      within(oldDialog).queryByRole('button', { name: 'Back to working tree' }),
    ).not.toBeInTheDocument();
    unmount();

    apiMocks.fetchFileBlame
      .mockResolvedValueOnce({
        path: newPath,
        revision: '2222222222222222222222222222222222222222',
        isBinary: false,
        truncated: false,
        encodingLossy: false,
        worktreeAvailable: true,
        lines: [
          {
            lineNumber: 1,
            commitOid: '2222222222222222222222222222222222222222',
            shortOid: '2222222',
            authorName: 'Bob',
            authorEmail: 'bob@example.com',
            authoredAt: 1_700_000_002,
            summary: 'Update',
            isBoundary: false,
            isUncommitted: false,
            content: 'new line',
          },
        ],
      })
      .mockResolvedValueOnce({
        path: newPath,
        revision: null,
        isBinary: false,
        truncated: false,
        encodingLossy: false,
        worktreeAvailable: true,
        lines: [
          {
            lineNumber: 1,
            commitOid: '2222222222222222222222222222222222222222',
            shortOid: '2222222',
            authorName: 'Bob',
            authorEmail: 'bob@example.com',
            authoredAt: 1_700_000_002,
            summary: 'Update',
            isBoundary: false,
            isUncommitted: false,
            content: 'new line',
          },
        ],
      });

    renderWithQueryClient(
      <FileInspectorDialog
        repoId="repo-1"
        target={{
          path: newPath,
          revision: '2222222222222222222222222222222222222222',
          tab: 'blame',
        }}
        onClose={vi.fn()}
        onJumpToCommit={vi.fn()}
      />,
    );

    const newDialog = await screen.findByRole('dialog', { name: 'src/new.ts' });
    const resetButton = await within(newDialog).findByRole('button', {
      name: 'Back to working tree',
    });
    await user.click(resetButton);
    expect(apiMocks.fetchFileBlame).toHaveBeenLastCalledWith('repo-1', newPath, null);
  });
});
