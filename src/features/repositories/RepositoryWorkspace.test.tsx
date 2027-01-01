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

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
  save: dialogMocks.save,
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryState: vi.fn(),
    repositoryRefs: vi.fn(),
    repositoryStatus: vi.fn(),
    repositoryLog: vi.fn(),
    commitDiff: vi.fn(),
    worktreeDiff: vi.fn(),
    stashList: vi.fn(),
    stashDiff: vi.fn(),
    stashApply: vi.fn(),
    stashPop: vi.fn(),
    stashDrop: vi.fn(),
    stageAll: vi.fn(),
    unstageAll: vi.fn(),
    stagePaths: vi.fn(),
    unstagePaths: vi.fn(),
    discardPaths: vi.fn(),
    createBranch: vi.fn(),
    createTag: vi.fn(),
    openInTerminal: vi.fn(),
    openInEditor: vi.fn(),
    revealInFileManager: vi.fn(),
    repositoryRemotes: vi.fn(),
    repositoryWorktrees: vi.fn(),
    addWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    lockWorktree: vi.fn(),
    unlockWorktree: vi.fn(),
    pruneWorktrees: vi.fn(),
    repositorySubmodules: vi.fn(),
    updateSubmodules: vi.fn(),
    openLinkedDirectoryExternal: vi.fn(),
    fetchRemote: vi.fn(),
    pullBranch: vi.fn(),
    pushBranch: vi.fn(),
    cancelJob: vi.fn(),
    mergeRef: vi.fn(),
    rebaseOnto: vi.fn(),
    cherryPickCommit: vi.fn(),
    revertCommit: vi.fn(),
    continueOperation: vi.fn(),
    abortOperation: vi.fn(),
    skipOperation: vi.fn(),
    resetHead: vi.fn(),
    repositoryReflog: vi.fn(),
    conflictFile: vi.fn(),
    resolveConflict: vi.fn(),
    searchRepository: vi.fn(),
    applyPatch: vi.fn(),
    exportPatch: vi.fn(),
  },
}));

const repositoryState = vi.mocked(commands.repositoryState);
const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryStatus = vi.mocked(commands.repositoryStatus);
const repositoryLog = vi.mocked(commands.repositoryLog);
const commitDiff = vi.mocked(commands.commitDiff);
const worktreeDiff = vi.mocked(commands.worktreeDiff);
const stashList = vi.mocked(commands.stashList);
const stashDiff = vi.mocked(commands.stashDiff);
const repositoryRemotes = vi.mocked(commands.repositoryRemotes);
const repositoryWorktrees = vi.mocked(commands.repositoryWorktrees);
const repositorySubmodules = vi.mocked(commands.repositorySubmodules);
const searchRepository = vi.mocked(commands.searchRepository);
const applyPatch = vi.mocked(commands.applyPatch);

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
      tracking: null,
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
    stashList.mockResolvedValue({ status: 'ok', data: [] });
    stashDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit: makeCommit('stash-oid', { shortOid: 'stash-o', summary: 'WIP preview' }),
        baseOid: null,
        files: [],
      },
    });
    repositoryRemotes.mockResolvedValue({ status: 'ok', data: [] });
    repositoryWorktrees.mockResolvedValue({ status: 'ok', data: [] });
    repositorySubmodules.mockResolvedValue({ status: 'ok', data: [] });
    searchRepository.mockResolvedValue({
      status: 'ok',
      data: { results: [], nextOffset: null },
    });
  });

  it('shows repository state, three panes and clean working tree', async () => {
    const user = userEvent.setup();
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
        tracking: null,
      },
    });

    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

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

    const refs = screen.getByRole('complementary', { name: 'References' });
    await user.click(within(refs).getByRole('button', { name: /Local Changes/ }));

    expect(await screen.findByText('Working tree clean')).toBeInTheDocument();
    expect(screen.getAllByText('No changes in the working tree.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Close repository' })).not.toBeInTheDocument();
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

    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

    const graph = await screen.findByRole('region', { name: 'Commits' });
    expect(await within(graph).findByText('Main commit')).toBeInTheDocument();
    expect(commitDiff).toHaveBeenCalledWith('repo-1', mainCommit.oid);

    await user.click(within(graph).getByRole('button', { name: 'Load more commits' }));

    await waitFor(() =>
      expect(repositoryLog).toHaveBeenLastCalledWith('repo-1', 'cursor-1', 50, 'all'),
    );
    expect(await within(graph).findByText('Second commit')).toBeInTheDocument();
    expect(
      within(graph).queryByRole('button', { name: 'Load more commits' }),
    ).not.toBeInTheDocument();

    const refs = screen.getByRole('complementary', { name: 'References' });
    await user.click(within(refs).getByRole('button', { name: /Local Changes/ }));
    expect(await screen.findAllByText('Git could not complete the request.')).not.toHaveLength(0);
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

    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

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

describe('RepositoryWorkspace keyboard flows', () => {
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
      data: { commits: [makeLogRow(mainCommit)], nextCursor: null },
    });
    commitDiff.mockImplementation((_repoId, oid) =>
      Promise.resolve({
        status: 'ok',
        data: {
          commit: makeCommit(oid, {
            summary: oid === 'oid-feature-12345' ? 'Feature commit' : 'Main commit',
          }),
          baseOid: null,
          files: [],
        },
      }),
    );
    worktreeDiff.mockImplementation((_repoId, side) =>
      Promise.resolve({ status: 'ok', data: { side, baseOid: null, files: [] } }),
    );
    stashList.mockResolvedValue({ status: 'ok', data: [] });
    stashDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit: makeCommit('stash-oid', { shortOid: 'stash-o', summary: 'WIP preview' }),
        baseOid: null,
        files: [],
      },
    });
    repositoryRemotes.mockResolvedValue({ status: 'ok', data: [] });
    repositoryWorktrees.mockResolvedValue({ status: 'ok', data: [] });
    repositorySubmodules.mockResolvedValue({ status: 'ok', data: [] });
    searchRepository.mockResolvedValue({
      status: 'ok',
      data: {
        results: [
          {
            kind: 'localBranch',
            oid: 'oid-feature-12345',
            title: 'feature',
            subtitle: 'refs/heads/feature',
          },
        ],
        nextOffset: null,
      },
    });
  });

  it('opens the command palette with Ctrl+K, navigates search results and opens shortcuts', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(
      await within(details).findByRole('heading', { name: 'Main commit' }),
    ).toBeInTheDocument();

    await user.keyboard('{Control>}k{/Control}');
    const palette = screen.getByRole('dialog', { name: 'Command palette' });
    const input = within(palette).getByRole('combobox', {
      name: 'Search commands, references and commits',
    });
    await user.type(input, 'feature');
    const option = await within(palette).findByRole('option', { name: /feature/ });
    await user.click(option);
    expect(
      await within(details).findByRole('heading', { name: 'Feature commit' }),
    ).toBeInTheDocument();

    await user.keyboard('?');
    const shortcuts = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(shortcuts).getByText('Open command palette')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument(),
    );
  });

  it('opens StashDetail preview when selecting a stash entry in the sidebar', async () => {
    const user = userEvent.setup();
    stashList.mockResolvedValue({
      status: 'ok',
      data: [{ index: 0, oid: 'stash-oid-12345', message: 'WIP stash preview' }],
    });
    stashDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit: makeCommit('stash-oid-12345', {
          shortOid: 'stash-o',
          summary: 'WIP stash preview',
        }),
        baseOid: null,
        files: [],
      },
    });
    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

    const refs = screen.getByRole('complementary', { name: 'References' });
    await user.click(await within(refs).findByRole('button', { name: 'WIP stash preview' }));

    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(await within(details).findByText('stash@{0}')).toBeInTheDocument();
    expect(within(details).getByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(within(details).getByRole('button', { name: 'Pop' })).toBeInTheDocument();
    expect(within(details).getByRole('button', { name: 'Drop' })).toBeInTheDocument();
  });

  it('surfaces a dismissible error banner when applying a patch from the command palette fails', async () => {
    const user = userEvent.setup();
    dialogMocks.open.mockResolvedValueOnce('/tmp/bad.patch');
    applyPatch.mockResolvedValueOnce({
      status: 'error',
      error: {
        code: 'invalid_operation',
        message:
          'invalid operation: error: patch failed: alpha.txt:1\nerror: alpha.txt: patch does not apply',
        details: null,
      },
    });
    renderWithQueryClient(<RepositoryWorkspace repository={repository} />);

    await screen.findByRole('complementary', { name: 'Details' });
    await user.keyboard('{Control>}k{/Control}');
    const palette = screen.getByRole('dialog', { name: 'Command palette' });
    const input = within(palette).getByRole('combobox', {
      name: 'Search commands, references and commits',
    });
    await user.type(input, 'Apply .patch');
    await user.click(await within(palette).findByRole('option', { name: /Apply \.patch file/ }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Unable to apply patch.')).toBeInTheDocument();
    expect(within(alert).getByText('error: patch failed: alpha.txt:1')).toBeInTheDocument();
    expect(within(alert).queryByText(/invalid operation:/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
