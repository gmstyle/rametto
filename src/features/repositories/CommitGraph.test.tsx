import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import { makeCommit, makeLogRow, makeRef, makeStatusSummary } from '@/test/fixtures';

import CommitGraph from './CommitGraph';
import type { Selection } from './selection';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryLog: vi.fn(),
    repositoryRefs: vi.fn(),
    repositoryState: vi.fn(),
    repositoryStatus: vi.fn(),
    openExternalUrl: vi.fn(),
    filterCommits: vi.fn(),
    cancelCommitFilter: vi.fn(),
  },
}));

const repositoryLog = vi.mocked(commands.repositoryLog);
const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryState = vi.mocked(commands.repositoryState);
const repositoryStatus = vi.mocked(commands.repositoryStatus);
const openExternalUrl = vi.mocked(commands.openExternalUrl);
const filterCommits = vi.mocked(commands.filterCommits);
const cancelCommitFilter = vi.mocked(commands.cancelCommitFilter);

const mergeCommit = makeCommit('oid-merge-1234567', {
  shortOid: 'oid-mer',
  summary: 'Merge feature',
  parentOids: ['oid-left-1234567', 'oid-right-123456'],
});

const leftCommit = makeCommit('oid-left-1234567', {
  shortOid: 'oid-lef',
  summary: 'Left parent',
  parentOids: [],
});

const rows = [
  makeLogRow(mergeCommit, 0, {
    lanesBefore: [0],
    lanesAfter: [0, 1],
    parentLanes: [0, 1],
  }),
  makeLogRow(leftCommit, 1, {
    lanesBefore: [0, 1],
    lanesAfter: [0],
    parentLanes: [0],
  }),
];

function GraphHarness() {
  const [selection, setSelection] = useState<Selection>({
    kind: 'commit',
    oid: mergeCommit.oid,
  });
  return (
    <CommitGraph
      repoId="repo-1"
      selection={selection}
      onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
    />
  );
}

describe('CommitGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: rows, nextCursor: null },
    });
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [
        makeRef('main', { isHead: true, commitOid: mergeCommit.oid }),
        makeRef('v1.0', { kind: 'tag', commitOid: leftCommit.oid }),
      ],
    });
    repositoryState.mockResolvedValue({
      status: 'ok',
      data: {
        head: {
          oid: mergeCommit.oid,
          shortOid: mergeCommit.shortOid,
          branch: 'main',
          detached: false,
          unborn: false,
        },
        operation: null,
        tracking: null,
      },
    });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({ staged: 2, unstaged: 1, untracked: 3, conflicted: 1 }),
        entries: [],
      },
    });
  });

  it('renders graph lanes, ref badges joined to commits and HEAD', async () => {
    renderWithQueryClient(<GraphHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    const options = await within(graph).findAllByRole('option');
    expect(options).toHaveLength(2);

    const mergeRow = options[0];
    const leftRow = options[1];
    expect(mergeRow).toBeDefined();
    expect(leftRow).toBeDefined();
    expect(mergeRow).toHaveAttribute('aria-selected', 'true');
    expect(within(mergeRow!).getByText('Merge feature')).toBeInTheDocument();
    expect(within(mergeRow!).getByText('main')).toBeInTheDocument();
    expect(within(mergeRow!).getByLabelText('HEAD')).toBeInTheDocument();
    expect(within(graph).getByRole('img', { name: 'Lane 1' })).toBeInTheDocument();
    expect(within(mergeRow!).queryByRole('img', { name: 'Lane 1' })).not.toBeInTheDocument();
    expect(graph.querySelectorAll('path').length).toBeGreaterThan(0);

    expect(within(leftRow!).getByText('Left parent')).toBeInTheDocument();
    expect(within(leftRow!).getByText('v1.0')).toBeInTheDocument();
    expect(within(leftRow!).queryByLabelText('HEAD')).not.toBeInTheDocument();
    expect(within(graph).getByRole('img', { name: 'Lane 2' })).toBeInTheDocument();
  });

  it('selects commits independently from the graph rail', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<GraphHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    const options = await within(graph).findAllByRole('option');

    await user.click(options[1]!);
    await waitFor(() => expect(options[1]).toHaveAttribute('aria-selected', 'true'));
    expect(options[0]).toHaveAttribute('aria-selected', 'false');
    expect(within(graph).getByRole('img', { name: 'Lane 2' })).toBeInTheDocument();
  });

  it('loads more commit pages with the cursor', async () => {
    const user = userEvent.setup();
    const secondCommit = makeCommit('oid-next-1234567', {
      shortOid: 'oid-nex',
      summary: 'Next page commit',
    });
    repositoryLog
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [rows[0]!], nextCursor: 'cursor-1' },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [makeLogRow(secondCommit)], nextCursor: null },
      });

    renderWithQueryClient(<GraphHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');
    expect(repositoryLog).toHaveBeenCalledWith('repo-1', null, 50, 'all');

    await user.click(within(graph).getByRole('button', { name: 'Load more commits' }));

    await waitFor(() =>
      expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', 'cursor-1', 50, 'all'),
    );
    expect(await within(graph).findByText('Next page commit')).toBeInTheDocument();
    expect(
      within(graph).queryByRole('button', { name: 'Load more commits' }),
    ).not.toBeInTheDocument();
  });

  it('shows loading, empty and localized error states', async () => {
    let resolveLog:
      ((value: Awaited<ReturnType<typeof commands.repositoryLog>>) => void) | undefined;
    repositoryLog.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLog = resolve;
        }),
    );

    const first = renderWithQueryClient(<GraphHarness />);
    expect(screen.getByText('Loading commits…')).toBeInTheDocument();
    resolveLog?.({ status: 'ok', data: { commits: [], nextCursor: null } });
    expect(await screen.findByText('No commits yet.')).toBeInTheDocument();
    first.unmount();

    repositoryLog.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'invalid_cursor', message: 'bad cursor', details: null },
    });
    renderWithQueryClient(<GraphHarness />);
    expect(await screen.findByText('The history cursor is not valid.')).toBeInTheDocument();
  });

  it('toggles commit history scope between all branches and current branch', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<GraphHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');
    expect(repositoryLog).toHaveBeenCalledWith('repo-1', null, 50, 'all');

    await user.click(within(graph).getByRole('button', { name: 'Current' }));
    await waitFor(() => expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', null, 50, 'head'));

    await user.click(within(graph).getByRole('button', { name: 'All branches' }));
    await waitFor(() => expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', null, 50, 'all'));
  });

  it('opens enriched commit context menu with branch, tag, and copy message actions', async () => {
    const user = userEvent.setup();
    const onCreateBranch = vi.fn();
    const onCreateTag = vi.fn();
    renderWithQueryClient(
      <CommitGraph
        repoId="repo-1"
        selection={{ kind: 'commit', oid: mergeCommit.oid }}
        onSelectCommit={vi.fn()}
        onCreateBranch={onCreateBranch}
        onCreateTag={onCreateTag}
      />,
    );

    const graph = await screen.findByRole('region', { name: 'Commits' });
    const options = await within(graph).findAllByRole('option');
    fireEvent.contextMenu(options[0]!);

    await user.click(await screen.findByRole('menuitem', { name: 'Create branch here…' }));
    expect(onCreateBranch).toHaveBeenCalledWith(mergeCommit.oid);

    fireEvent.contextMenu(options[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Create tag here…' }));
    expect(onCreateTag).toHaveBeenCalledWith(mergeCommit.oid);

    fireEvent.contextMenu(options[0]!);
    expect(
      await screen.findByRole('menuitem', { name: 'Copy commit message' }),
    ).toBeInTheDocument();
  });

  it('auto-fetches next page and switches scope/filter on external scrollRequest', async () => {
    const user = userEvent.setup();
    const targetCommit = makeCommit('oid-page-2-target', {
      shortOid: 'oid-pag',
      summary: 'Deep branch tip',
    });
    repositoryLog.mockImplementation((_repoId, cursor) => {
      if (cursor === 'cursor-1') {
        return Promise.resolve({
          status: 'ok',
          data: { commits: [makeLogRow(targetCommit)], nextCursor: null },
        });
      }
      return Promise.resolve({
        status: 'ok',
        data: { commits: [rows[0]!], nextCursor: 'cursor-1' },
      });
    });

    function ScrollHarness() {
      const [scrollRequest, setScrollRequest] = useState<{ oid: string; seq: number } | null>(null);
      return (
        <>
          <button type="button" onClick={() => setScrollRequest({ oid: targetCommit.oid, seq: 1 })}>
            Jump to target
          </button>
          <CommitGraph
            repoId="repo-1"
            selection={
              scrollRequest
                ? { kind: 'commit', oid: targetCommit.oid }
                : { kind: 'commit', oid: mergeCommit.oid }
            }
            scrollRequest={scrollRequest}
            onSelectCommit={vi.fn()}
          />
        </>
      );
    }

    renderWithQueryClient(<ScrollHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');

    await user.click(within(graph).getByRole('button', { name: 'Current' }));
    const filterInput = within(graph).getByRole('searchbox', {
      name: 'Filter commits, author or SHA…',
    });
    await user.type(filterInput, 'no-such-text');

    await user.click(screen.getByRole('button', { name: 'Jump to target' }));

    await waitFor(() =>
      expect(within(graph).getByRole('button', { name: 'All branches' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    );
    expect(filterInput).toHaveValue('');
    await waitFor(() =>
      expect(repositoryLog).toHaveBeenCalledWith('repo-1', 'cursor-1', 50, 'all'),
    );
    expect(await within(graph).findByText('Deep branch tip')).toBeInTheDocument();
  });

  it('opens commit on the detected hosting provider from the graph context menu', async () => {
    const user = userEvent.setup();
    const onExportCommitPatch = vi.fn();
    openExternalUrl.mockResolvedValue({ status: 'ok', data: null });

    renderWithQueryClient(
      <CommitGraph
        repoId="repo-1"
        selection={{ kind: 'commit', oid: mergeCommit.oid }}
        onSelectCommit={vi.fn()}
        onExportCommitPatch={onExportCommitPatch}
        webRemote={{
          provider: 'gitlab',
          providerLabel: 'GitLab',
          host: 'gitlab.com',
          repoPath: 'org/repo',
          baseUrl: 'https://gitlab.com/org/repo',
        }}
      />,
    );

    const row = await screen.findByText('Merge feature');
    fireEvent.contextMenu(row);
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitLab' }));
    expect(openExternalUrl).toHaveBeenCalledWith(
      `https://gitlab.com/org/repo/-/commit/${mergeCommit.oid}`,
    );

    fireEvent.contextMenu(row);
    await user.click(await screen.findByRole('menuitem', { name: 'Export commit as .patch…' }));
    expect(onExportCommitPatch).toHaveBeenCalledWith(mergeCommit);
  });

  it('supports Ctrl/Shift multi-selection, Compare 2 commits, and Quick Squash actions', async () => {
    const user = userEvent.setup();
    const c0 = makeCommit('0000000000000000000000000000000000000000', {
      shortOid: '0000000',
      summary: 'Root',
      parentOids: [],
    });
    const c1 = makeCommit('1111111111111111111111111111111111111111', {
      shortOid: '1111111',
      summary: 'First',
      parentOids: [c0.oid],
    });
    const c2 = makeCommit('2222222222222222222222222222222222222222', {
      shortOid: '2222222',
      summary: 'Second',
      parentOids: [c1.oid],
    });
    const c3 = makeCommit('3333333333333333333333333333333333333333', {
      shortOid: '3333333',
      summary: 'Third',
      parentOids: [c2.oid],
    });
    const linear = [c3, c2, c1, c0].map((commit) => makeLogRow(commit));

    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: linear, nextCursor: null },
    });
    repositoryState.mockResolvedValue({
      status: 'ok',
      data: {
        head: {
          oid: c3.oid,
          shortOid: c3.shortOid,
          branch: 'main',
          detached: false,
          unborn: false,
        },
        operation: null,
        tracking: null,
      },
    });
    repositoryRefs.mockResolvedValue({ status: 'ok', data: [] });

    const onCompareCommits = vi.fn();
    const onQuickSquash = vi.fn();
    const onFixupIntoParent = vi.fn();

    function MultiHarness() {
      const [selection, setSelection] = useState<Selection>({ kind: 'commit', oid: c3.oid });
      return (
        <CommitGraph
          repoId="repo-1"
          selection={selection}
          onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
          onCompareCommits={onCompareCommits}
          onQuickSquash={onQuickSquash}
          onFixupIntoParent={onFixupIntoParent}
        />
      );
    }

    renderWithQueryClient(<MultiHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    const options = await within(graph).findAllByRole('option');
    expect(options).toHaveLength(4);

    // Single-commit Squash/Fixup into parent on c3 (HEAD).
    fireEvent.contextMenu(options[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Fixup into parent' }));
    expect(onFixupIntoParent).toHaveBeenCalledWith({
      mode: 'squashIntoParent',
      baseOid: c1.oid,
      targetOid: c2.oid,
      squashOids: [c3.oid],
    });

    // Ctrl+Click c2 to select 2 commits (c3 + c2).
    fireEvent.click(options[1]!, { ctrlKey: true });
    expect(await within(graph).findByText('2 commits selected')).toBeInTheDocument();

    fireEvent.contextMenu(options[1]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Compare these 2 commits…' }));
    expect(onCompareCommits).toHaveBeenCalledWith(c2, c3);

    fireEvent.contextMenu(options[0]!);
    await user.click(await screen.findByRole('menuitem', { name: 'Squash 2 commits…' }));
    expect(onQuickSquash).toHaveBeenCalledWith(
      {
        mode: 'squashSelected',
        baseOid: c1.oid,
        targetOid: c2.oid,
        squashOids: [c3.oid],
      },
      false,
    );

    // Clear selection restores single selection.
    await user.click(within(graph).getByRole('button', { name: 'Clear' }));
    expect(within(graph).queryByText('2 commits selected')).not.toBeInTheDocument();
  });

  it('applies advanced filters via popover, displays removable chips, paginates, and clears', async () => {
    const user = userEvent.setup();
    const match1 = makeCommit('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
      shortOid: 'aaaaaaa',
      summary: 'Matched pickaxe one',
      authorName: 'Alice',
    });
    const match2 = makeCommit('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', {
      shortOid: 'bbbbbbb',
      summary: 'Matched pickaxe two',
      authorName: 'Alice',
    });
    filterCommits
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [match1], nextOffset: 1 },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [match2], nextOffset: null },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [match1], nextOffset: null },
      });

    renderWithQueryClient(<GraphHarness />);
    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');

    await user.click(within(graph).getByRole('button', { name: 'Filters' }));
    await user.type(screen.getByLabelText('Author'), 'Alice');
    await user.type(screen.getByLabelText('File or folder path'), 'src/app.rs');
    await user.type(screen.getByLabelText('Text in diff (-S)'), 'needle');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    await waitFor(() =>
      expect(filterCommits).toHaveBeenCalledWith('repo-1', {
        text: null,
        author: 'Alice',
        path: 'src/app.rs',
        pickaxe: 'needle',
        scope: 'all',
        offset: 0,
        limit: 50,
      }),
    );

    expect(await within(graph).findByText('Matched pickaxe one')).toBeInTheDocument();
    expect(within(graph).getByText('1+ matches')).toBeInTheDocument();
    expect(within(graph).getByRole('button', { name: 'Remove Author filter' })).toBeInTheDocument();
    expect(within(graph).getByRole('button', { name: 'Remove Path filter' })).toBeInTheDocument();
    expect(
      within(graph).getByRole('button', { name: 'Remove Diff (-S) filter' }),
    ).toBeInTheDocument();

    await user.click(within(graph).getByRole('button', { name: 'Load more commits' }));
    await waitFor(() =>
      expect(filterCommits).toHaveBeenLastCalledWith('repo-1', {
        text: null,
        author: 'Alice',
        path: 'src/app.rs',
        pickaxe: 'needle',
        scope: 'all',
        offset: 1,
        limit: 50,
      }),
    );
    expect(await within(graph).findByText('Matched pickaxe two')).toBeInTheDocument();
    expect(within(graph).getByText('2 matches')).toBeInTheDocument();

    // Remove one chip and verify remaining filters re-query.
    await user.click(within(graph).getByRole('button', { name: 'Remove Path filter' }));
    await waitFor(() =>
      expect(filterCommits).toHaveBeenLastCalledWith('repo-1', {
        text: null,
        author: 'Alice',
        path: null,
        pickaxe: 'needle',
        scope: 'all',
        offset: 0,
        limit: 50,
      }),
    );

    // Clear filters restores the full commit graph.
    await user.click(within(graph).getByRole('button', { name: 'Clear filters' }));
    expect(await within(graph).findByText('Merge feature')).toBeInTheDocument();
    expect(within(graph).queryByText('Clear filters')).not.toBeInTheDocument();
  });

  it('cancels an active filtered commit scan cleanly and supports retry', async () => {
    const user = userEvent.setup();
    let resolvePending:
      ((value: Awaited<ReturnType<typeof commands.filterCommits>>) => void) | undefined;
    const retriedMatch = makeCommit('cccccccccccccccccccccccccccccccccccccccc', {
      shortOid: 'ccccccc',
      summary: 'Retried filter match',
      authorName: 'Alice',
    });
    cancelCommitFilter.mockImplementation(() => {
      resolvePending?.({
        status: 'error',
        error: { code: 'cancelled', message: 'cancelled', details: null },
      });
      return Promise.resolve({ status: 'ok', data: null });
    });
    filterCommits
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      )
      .mockResolvedValueOnce({
        status: 'ok',
        data: { commits: [retriedMatch], nextOffset: null },
      });

    renderWithQueryClient(<GraphHarness />);
    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');

    await user.click(within(graph).getByRole('button', { name: 'Filters' }));
    await user.type(screen.getByLabelText('Text in diff (-S)'), 'slow-needle');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    const cancelButton = await within(graph).findByRole('button', { name: 'Cancel' });
    await user.click(cancelButton);
    expect(cancelCommitFilter).toHaveBeenCalledWith('repo-1');

    expect(await within(graph).findByText('Filter scan cancelled.')).toBeInTheDocument();
    expect(within(graph).queryByText('Filtering…')).not.toBeInTheDocument();

    await user.click(within(graph).getByRole('button', { name: 'Try again' }));
    expect(await within(graph).findByText('Retried filter match')).toBeInTheDocument();
  });

  it('shows a contextual error message for invalid filter paths', async () => {
    const user = userEvent.setup();
    filterCommits.mockResolvedValueOnce({
      status: 'error',
      error: {
        code: 'invalid_path',
        message: 'filter path must stay within the repository worktree',
        details: null,
      },
    });

    renderWithQueryClient(<GraphHarness />);
    const graph = await screen.findByRole('region', { name: 'Commits' });
    await within(graph).findByText('Merge feature');

    await user.click(within(graph).getByRole('button', { name: 'Filters' }));
    await user.type(screen.getByLabelText('File or folder path'), '../escape');
    await user.click(screen.getByRole('button', { name: 'Apply filters' }));

    const alert = await within(graph).findByRole('alert');
    expect(alert).toHaveTextContent('The filter path must be relative to the repository root.');
    expect(alert).not.toHaveTextContent('The repository path is not valid.');
  });
});
