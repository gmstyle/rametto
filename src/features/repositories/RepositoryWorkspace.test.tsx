import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import {
  makeCommit,
  makeLogRow,
  makeRef,
  makeRepository,
  makeStatusSummary,
} from '@/test/fixtures';

import { RepositoryWorkspace } from './RepositoryWorkspace';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryState: vi.fn(),
    repositoryRefs: vi.fn(),
    repositoryStatus: vi.fn(),
    repositoryLog: vi.fn(),
    commitDiff: vi.fn(),
    worktreeDiff: vi.fn(),
  },
}));

const repositoryState = vi.mocked(commands.repositoryState);
const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryStatus = vi.mocked(commands.repositoryStatus);
const repositoryLog = vi.mocked(commands.repositoryLog);
const commitDiff = vi.mocked(commands.commitDiff);
const worktreeDiff = vi.mocked(commands.worktreeDiff);

const repository = makeRepository('repo-1', 'demo');

const mainCommit = makeCommit('oid-main-1234567', {
  shortOid: 'oid-mai',
  summary: 'Main commit',
});

function mockMainState() {
  repositoryState.mockResolvedValue({
    status: 'ok',
    data: {
      head: {
        oid: mainCommit.oid,
        shortOid: mainCommit.shortOid,
        branch: 'main',
        detached: false,
        unborn: false,
      },
      operation: null,
    },
  });
}

describe('RepositoryWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMainState();
    repositoryRefs.mockResolvedValue({ status: 'ok', data: [] });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: { summary: makeStatusSummary(), entries: [] },
    });
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: [], nextCursor: null },
    });
    commitDiff.mockImplementation((_repoId, oid) =>
      Promise.resolve({
        status: 'ok',
        data: { commit: makeCommit(oid), baseOid: null, files: [] },
      }),
    );
    worktreeDiff.mockImplementation((_repoId, side) =>
      Promise.resolve({
        status: 'ok',
        data: { side, baseOid: null, files: [] },
      }),
    );
  });

  it('shows repository state, three panes, clean working tree and close action', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    repositoryState.mockResolvedValue({
      status: 'ok',
      data: {
        head: {
          oid: 'abcdef0123456789abcdef0123456789abcdef01',
          shortOid: 'abcdef0',
          branch: null,
          detached: true,
          unborn: false,
        },
        operation: 'cherryPick',
      },
    });

    renderWithQueryClient(<RepositoryWorkspace repository={repository} onClose={onClose} />);

    const head = screen.getByLabelText('Repository HEAD');
    expect(await within(head).findByText('Detached HEAD')).toBeInTheDocument();
    expect(within(head).getByText('abcdef0')).toBeInTheDocument();
    expect(within(head).getByText('Cherry-pick in progress')).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'demo' })).toBeInTheDocument();
    expect(screen.getByLabelText('Repository path')).toHaveTextContent('/tmp/demo');
    expect(screen.getByRole('complementary', { name: 'References' })).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Commits' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Details' })).toHaveTextContent(
      'Select a commit or the working tree changes to inspect them.',
    );

    await user.click(screen.getByRole('button', { name: /Working tree changes/ }));

    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(await within(details).findByText('Working tree clean')).toBeInTheDocument();
    expect(within(details).getByText('No changes in the working tree.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close repository' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('loads more commit pages and localizes status errors', async () => {
    const user = userEvent.setup();
    const secondCommit = makeCommit('oid-second-123456', {
      shortOid: 'oid-sec',
      summary: 'Second commit',
    });
    repositoryStatus.mockResolvedValue({
      status: 'error',
      error: { code: 'git_error', message: 'libgit2 failed', details: null },
    });
    repositoryLog
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          commits: [makeLogRow(mainCommit)],
          nextCursor: 'cursor-1',
        },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          commits: [makeLogRow(secondCommit)],
          nextCursor: null,
        },
      });

    renderWithQueryClient(<RepositoryWorkspace repository={repository} onClose={vi.fn()} />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    expect(await within(graph).findByText('Main commit')).toBeInTheDocument();
    expect(commitDiff).toHaveBeenCalledWith('repo-1', mainCommit.oid);

    await user.click(within(graph).getByRole('button', { name: /Working tree changes/ }));
    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(
      await within(details).findAllByText('Git could not complete the request.'),
    ).not.toHaveLength(0);

    await user.click(within(graph).getByRole('button', { name: 'Load more commits' }));

    await waitFor(() => expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', 'cursor-1', 50));
    expect(await within(graph).findByText('Second commit')).toBeInTheDocument();
    expect(
      within(graph).queryByRole('button', { name: 'Load more commits' }),
    ).not.toBeInTheDocument();
  });

  it('selects a commit from the refs sidebar and shows its detail', async () => {
    const user = userEvent.setup();
    const featureOid = 'oid-feature-12345';
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: [makeLogRow(mainCommit)], nextCursor: null },
    });
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [makeRef('feature', { commitOid: featureOid })],
    });
    commitDiff.mockImplementation((_repoId, oid) =>
      Promise.resolve({
        status: 'ok',
        data: {
          commit: makeCommit(oid, {
            summary: oid === featureOid ? 'Feature commit' : 'Main commit',
          }),
          baseOid: null,
          files: [],
        },
      }),
    );

    renderWithQueryClient(<RepositoryWorkspace repository={repository} onClose={vi.fn()} />);

    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(
      await within(details).findByRole('heading', { name: 'Main commit' }),
    ).toBeInTheDocument();

    const refs = screen.getByRole('complementary', { name: 'References' });
    await user.click(await within(refs).findByRole('button', { name: 'Select feature' }));

    expect(
      await within(details).findByRole('heading', { name: 'Feature commit' }),
    ).toBeInTheDocument();
    expect(commitDiff).toHaveBeenCalledWith('repo-1', featureOid);
  });
});
