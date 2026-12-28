import { screen, waitFor, within } from '@testing-library/react';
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
  },
}));

const repositoryLog = vi.mocked(commands.repositoryLog);
const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryState = vi.mocked(commands.repositoryState);
const repositoryStatus = vi.mocked(commands.repositoryStatus);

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
      onSelectChanges={() => setSelection({ kind: 'changes' })}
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

  it('renders graph lanes, ref badges joined to commits, HEAD and changes summary', async () => {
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
    expect(within(mergeRow!).getByRole('img', { name: 'Lane 1' })).toBeInTheDocument();
    expect(mergeRow!.querySelectorAll('path').length).toBeGreaterThan(0);

    expect(within(leftRow!).getByText('Left parent')).toBeInTheDocument();
    expect(within(leftRow!).getByText('v1.0')).toBeInTheDocument();
    expect(within(leftRow!).queryByLabelText('HEAD')).not.toBeInTheDocument();
    expect(within(leftRow!).getByRole('img', { name: 'Lane 2' })).toBeInTheDocument();

    const changesButton = within(graph).getByRole('button', { name: /Working tree changes/ });
    expect(changesButton).toHaveTextContent('2 staged · 1 unstaged · 3 untracked · 1 conflicted');
    expect(changesButton).not.toHaveAttribute('aria-current');
  });

  it('selects commits and the pinned changes row', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<GraphHarness />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    const options = await within(graph).findAllByRole('option');

    await user.click(options[1]!);
    await waitFor(() => expect(options[1]).toHaveAttribute('aria-selected', 'true'));
    expect(options[0]).toHaveAttribute('aria-selected', 'false');

    const changesButton = within(graph).getByRole('button', { name: /Working tree changes/ });
    await user.click(changesButton);
    expect(changesButton).toHaveAttribute('aria-current', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'false');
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
    expect(repositoryLog).toHaveBeenCalledWith('repo-1', null, 50);

    await user.click(within(graph).getByRole('button', { name: 'Load more commits' }));

    await waitFor(() => expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', 'cursor-1', 50));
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
});
