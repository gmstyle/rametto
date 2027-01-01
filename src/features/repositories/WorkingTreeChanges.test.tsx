import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import {
  makeCommit,
  makeDiffLine,
  makeFileDiff,
  makeHunk,
  makeLogRow,
  makeStatusEntry,
  makeStatusSummary,
  rawPath,
} from '@/test/fixtures';

import { rawPathFromString } from './paths';
import { WorkingTreeChanges } from './WorkingTreeChanges';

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
    repositoryStatus: vi.fn(),
    worktreeDiff: vi.fn(),
    repositoryLog: vi.fn(),
    stagePatch: vi.fn(),
    stageAll: vi.fn(),
    unstageAll: vi.fn(),
    stagePaths: vi.fn(),
    unstagePaths: vi.fn(),
    discardPaths: vi.fn(),
    stashPush: vi.fn(),
    discardChanges: vi.fn(),
    commit: vi.fn(),
    commitTemplate: vi.fn(),
    appendGitignoreRule: vi.fn(),
    exportPatch: vi.fn(),
    applyPatch: vi.fn(),
    loadFullFileDiff: vi.fn(),
    conflictFile: vi.fn(),
    resolveConflict: vi.fn(),
    openInEditor: vi.fn(),
    revealInFileManager: vi.fn(),
  },
}));

const repositoryStatus = vi.mocked(commands.repositoryStatus);
const worktreeDiff = vi.mocked(commands.worktreeDiff);
const repositoryLog = vi.mocked(commands.repositoryLog);
const stagePatch = vi.mocked(commands.stagePatch);
const stageAll = vi.mocked(commands.stageAll);
const unstageAll = vi.mocked(commands.unstageAll);
const stagePaths = vi.mocked(commands.stagePaths);
const unstagePaths = vi.mocked(commands.unstagePaths);
const discardPaths = vi.mocked(commands.discardPaths);
const stashPush = vi.mocked(commands.stashPush);
const discardChanges = vi.mocked(commands.discardChanges);
const commit = vi.mocked(commands.commit);
const commitTemplate = vi.mocked(commands.commitTemplate);
const appendGitignoreRule = vi.mocked(commands.appendGitignoreRule);
const exportPatch = vi.mocked(commands.exportPatch);
const applyPatch = vi.mocked(commands.applyPatch);
const conflictFile = vi.mocked(commands.conflictFile);
const resolveConflict = vi.mocked(commands.resolveConflict);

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
    window.localStorage.removeItem('rametto:changes-column-width');
    window.localStorage.removeItem('rametto:changes-files-mode');
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: [], nextCursor: null },
    });
    commitTemplate.mockResolvedValue({ status: 'ok', data: null });
    appendGitignoreRule.mockResolvedValue({ status: 'ok', data: true });
    exportPatch.mockResolvedValue({ status: 'ok', data: null });
    applyPatch.mockResolvedValue({ status: 'ok', data: null });
    dialogMocks.open.mockResolvedValue(null);
    dialogMocks.save.mockResolvedValue(null);
    stagePatch.mockResolvedValue({ status: 'ok', data: null });
    stageAll.mockResolvedValue({ status: 'ok', data: null });
    unstageAll.mockResolvedValue({ status: 'ok', data: null });
    stagePaths.mockResolvedValue({ status: 'ok', data: null });
    unstagePaths.mockResolvedValue({ status: 'ok', data: null });
    discardPaths.mockResolvedValue({ status: 'ok', data: null });
    stashPush.mockResolvedValue({ status: 'ok', data: null });
    discardChanges.mockResolvedValue({ status: 'ok', data: null });
    resolveConflict.mockResolvedValue({ status: 'ok', data: null });
    conflictFile.mockResolvedValue({
      status: 'ok',
      data: {
        path: rawPath('conflict.txt'),
        kind: 'bothModified',
        base: {
          oid: '111',
          mode: 0o100644,
          content: 'base\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 5,
        },
        ours: {
          oid: '222',
          mode: 0o100644,
          content: 'ours\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 5,
        },
        theirs: {
          oid: '333',
          mode: 0o100644,
          content: 'theirs\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 7,
        },
        workingTree: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\n',
        workingTreeExists: true,
        workingTreeIsBinary: false,
        workingTreeEncodingLossy: false,
        workingTreeTruncated: false,
        workingTreeByteLen: 50,
        hasConflictMarkers: true,
        hunks: [
          {
            id: 'conflict-0',
            startLine: 1,
            endLine: 5,
            oursLabel: 'HEAD',
            theirsLabel: 'feature',
            oursLines: ['ours'],
            baseLines: null,
            theirsLines: ['theirs'],
          },
        ],
      },
    });
    commit.mockResolvedValue({
      status: 'ok',
      data: {
        oid: 'new-commit',
        shortOid: 'new-com',
        parentOids: [],
        summary: 'Test commit',
        message: 'Test commit',
        authorName: 'Ada',
        authorEmail: 'ada@example.test',
        authoredAt: 1,
        committedAt: 1,
      },
    });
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

    expect(within(staged).getAllByRole('button')).toHaveLength(4);
    expect(
      within(staged).queryByRole('button', { name: 'Unstage staged.txt' }),
    ).not.toBeInTheDocument();
    expect(
      within(staged)
        .getAllByRole('button')
        .find(
          (button) =>
            button.hasAttribute('aria-pressed') && button.textContent?.includes('renamed.txt'),
        ),
    ).toHaveTextContent('← old.txt');
    expect(within(unstaged).getAllByRole('button')).toHaveLength(3);
    expect(
      within(unstaged).queryByRole('button', { name: 'Stage new.txt' }),
    ).not.toBeInTheDocument();
    expect(
      within(unstaged).queryByRole('button', { name: 'Discard changes to new.txt' }),
    ).not.toBeInTheDocument();
    expect(
      within(unstaged)
        .getAllByRole('button')
        .find(
          (button) =>
            button.hasAttribute('aria-pressed') && button.textContent?.includes('new.txt'),
        ),
    ).toHaveTextContent('Untracked');
    expect(within(conflicted).getByRole('button', { name: /conflict\.txt/ })).toBeInTheDocument();
    expect(within(conflicted).getAllByText('Conflicted').length).toBeGreaterThan(0);
  });

  it('loads the diff from the side of the selected entry and notices conflicts', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    const unstaged = screen.getByRole('region', { name: /Unstaged and untracked/ });
    const conflicted = screen.getByRole('region', { name: /Conflicted/ });

    const selectButton = (region: HTMLElement, path: string) =>
      within(region)
        .getAllByRole('button')
        .find(
          (button) => button.hasAttribute('aria-pressed') && button.textContent?.includes(path),
        )!;
    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged'));
    expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'unstaged');
    expect(await screen.findByText('staged change')).toBeInTheDocument();

    await user.click(selectButton(unstaged, 'both.txt'));
    expect(await screen.findByText('unstaged change')).toBeInTheDocument();
    expect(selectButton(unstaged, 'both.txt')).toHaveAttribute('aria-pressed', 'true');

    await user.click(selectButton(unstaged, 'new.txt'));
    expect(await screen.findByText('untracked content')).toBeInTheDocument();

    const callCount = worktreeDiff.mock.calls.length;
    await user.click(selectButton(conflicted, 'conflict.txt'));
    expect(await screen.findByText('Conflict resolution')).toBeInTheDocument();
    expect(await screen.findByText('Both modified')).toBeInTheDocument();
    expect(worktreeDiff.mock.calls.length).toBe(callCount);

    await user.click(selectButton(staged, 'renamed.txt'));
    expect(await screen.findByText('renamed change')).toBeInTheDocument();
  });

  it('shows a clean working tree', async () => {
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: { summary: makeStatusSummary(), entries: [] },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    expect(await screen.findByText('Working tree clean')).toBeInTheDocument();
    expect(screen.getAllByText('No changes in the working tree.').length).toBeGreaterThan(0);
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
    expect(
      screen
        .getAllByRole('button', { name: /staged\.txt/ })
        .some((button) => button.hasAttribute('aria-pressed')),
    ).toBe(true);
  });
});

describe('WorkingTreeChanges local write flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('rametto:changes-column-width');
    window.localStorage.removeItem('rametto:changes-files-mode');
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: { commits: [], nextCursor: null },
    });
    commitTemplate.mockResolvedValue({ status: 'ok', data: null });
    appendGitignoreRule.mockResolvedValue({ status: 'ok', data: true });
    exportPatch.mockResolvedValue({ status: 'ok', data: null });
    applyPatch.mockResolvedValue({ status: 'ok', data: null });
    dialogMocks.open.mockResolvedValue(null);
    dialogMocks.save.mockResolvedValue(null);
    stagePatch.mockResolvedValue({ status: 'ok', data: null });
    stageAll.mockResolvedValue({ status: 'ok', data: null });
    unstageAll.mockResolvedValue({ status: 'ok', data: null });
    stagePaths.mockResolvedValue({ status: 'ok', data: null });
    unstagePaths.mockResolvedValue({ status: 'ok', data: null });
    discardPaths.mockResolvedValue({ status: 'ok', data: null });
    stashPush.mockResolvedValue({ status: 'ok', data: null });
    discardChanges.mockResolvedValue({ status: 'ok', data: null });
    resolveConflict.mockResolvedValue({ status: 'ok', data: null });
    conflictFile.mockResolvedValue({
      status: 'ok',
      data: {
        path: rawPath('conflict.txt'),
        kind: 'bothModified',
        base: {
          oid: '111',
          mode: 0o100644,
          content: 'base\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 5,
        },
        ours: {
          oid: '222',
          mode: 0o100644,
          content: 'ours\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 5,
        },
        theirs: {
          oid: '333',
          mode: 0o100644,
          content: 'theirs\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 7,
        },
        workingTree: '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\n',
        workingTreeExists: true,
        workingTreeIsBinary: false,
        workingTreeEncodingLossy: false,
        workingTreeTruncated: false,
        workingTreeByteLen: 50,
        hasConflictMarkers: true,
        hunks: [
          {
            id: 'conflict-0',
            startLine: 1,
            endLine: 5,
            oursLabel: 'HEAD',
            theirsLabel: 'feature',
            oursLines: ['ours'],
            baseLines: null,
            theirsLines: ['theirs'],
          },
        ],
      },
    });
    commit.mockResolvedValue({
      status: 'ok',
      data: {
        oid: 'new-commit',
        shortOid: 'new-com',
        parentOids: [],
        summary: 'Test commit',
        message: 'Test commit',
        authorName: 'Ada',
        authorEmail: 'ada@example.test',
        authoredAt: 1,
        committedAt: 1,
      },
    });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({ staged: 3, unstaged: 1, untracked: 1, conflicted: 1 }),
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
                oldPath: rawPath('old.txt'),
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

  it('stages and unstages whole files, hunks and lines', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    const unstaged = screen.getByRole('region', { name: /Unstaged and untracked/ });
    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged'));
    expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'unstaged');

    const stagedButton = within(staged)
      .getAllByRole('button')
      .find(
        (button) =>
          button.hasAttribute('aria-pressed') && button.textContent?.includes('staged.txt'),
      )!;
    const newButton = within(unstaged)
      .getAllByRole('button')
      .find(
        (button) => button.hasAttribute('aria-pressed') && button.textContent?.includes('new.txt'),
      )!;

    // Ctrl+double-click must not trigger staging.
    fireEvent.doubleClick(newButton, { ctrlKey: true });
    expect(stagePatch).not.toHaveBeenCalled();

    // Double-click unstages and stages whole files.
    await user.dblClick(stagedButton);
    await waitFor(() =>
      expect(stagePatch).toHaveBeenCalledWith('repo-1', {
        side: 'staged',
        path: rawPath('staged.txt'),
        stateToken: 'staged:head',
        hunkId: null,
        lineIds: [],
      }),
    );

    await user.dblClick(newButton);
    await waitFor(() =>
      expect(stagePatch).toHaveBeenCalledWith('repo-1', {
        side: 'unstaged',
        path: rawPath('new.txt'),
        stateToken: 'unstaged:worktree',
        hunkId: null,
        lineIds: [],
      }),
    );

    const bothSelect = within(unstaged)
      .getAllByRole('button')
      .find(
        (button) => button.hasAttribute('aria-pressed') && button.textContent?.includes('both.txt'),
      )!;
    await user.click(bothSelect);
    expect(await screen.findByText('unstaged change')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stage hunk' }));
    await waitFor(() =>
      expect(stagePatch).toHaveBeenCalledWith('repo-1', {
        side: 'unstaged',
        path: rawPath('both.txt'),
        stateToken: 'unstaged:worktree',
        hunkId: 'both.txt-hunk',
        lineIds: [],
      }),
    );

    await user.click(screen.getByRole('button', { name: /Stage line 1/ }));
    await waitFor(() =>
      expect(stagePatch).toHaveBeenCalledWith('repo-1', {
        side: 'unstaged',
        path: rawPath('both.txt'),
        stateToken: 'unstaged:worktree',
        hunkId: 'both.txt-hunk',
        lineIds: ['both.txt-line-1'],
      }),
    );
  });

  it('requires confirmation before discarding changes', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const unstaged = await screen.findByRole('region', { name: /Unstaged and untracked/ });
    const newButton = within(unstaged)
      .getAllByRole('button')
      .find(
        (button) => button.hasAttribute('aria-pressed') && button.textContent?.includes('new.txt'),
      )!;

    fireEvent.contextMenu(newButton);
    await user.click(await screen.findByRole('menuitem', { name: 'Discard' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard changes?' });
    expect(dialog).toHaveTextContent('new.txt');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Discard changes?' })).not.toBeInTheDocument();
    expect(discardChanges).not.toHaveBeenCalled();

    fireEvent.contextMenu(newButton);
    await user.click(await screen.findByRole('menuitem', { name: 'Discard' }));
    const confirmDialog = screen.getByRole('dialog', { name: 'Discard changes?' });
    await user.click(within(confirmDialog).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(discardChanges).toHaveBeenCalledWith('repo-1', rawPath('new.txt')));
  });

  it('validates and submits commits and amend requests', async () => {
    const user = userEvent.setup();
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: {
        commits: [
          makeLogRow(
            makeCommit('oid-head', {
              summary: 'Initial commit',
              message: 'Initial commit message',
            }),
          ),
        ],
        nextCursor: null,
      },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const message = await screen.findByLabelText('Commit message');
    const commitButton = screen.getByRole('button', { name: 'Commit staged changes' });
    expect(commitButton).toBeDisabled();

    await user.type(message, 'Fix tests');
    expect(commitButton).toBeEnabled();
    await user.click(commitButton);
    await waitFor(() =>
      expect(commit).toHaveBeenCalledWith('repo-1', {
        message: 'Fix tests',
        amend: false,
        sign: null,
      }),
    );
    await waitFor(() => expect(message).toHaveValue(''));

    await user.click(screen.getByLabelText('Amend current commit'));
    await waitFor(() => expect(message).toHaveValue('Initial commit message'));
    await user.click(screen.getByRole('button', { name: 'Amend commit' }));
    await waitFor(() =>
      expect(commit).toHaveBeenCalledWith('repo-1', {
        message: 'Initial commit message',
        amend: true,
        sign: null,
      }),
    );
  });

  it('localizes commit and staging errors', async () => {
    const user = userEvent.setup();
    commit.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'identity_missing', message: 'no identity', details: null },
    });
    stagePatch.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'stale_diff', message: 'old diff', details: null },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    await waitFor(() => expect(worktreeDiff).toHaveBeenCalledWith('repo-1', 'staged'));
    const stagedButton = within(staged)
      .getAllByRole('button')
      .find(
        (button) =>
          button.hasAttribute('aria-pressed') && button.textContent?.includes('staged.txt'),
      )!;
    await user.dblClick(stagedButton);
    expect(
      await screen.findByText('The diff changed on disk. Refresh and try again.'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Commit message'), 'Commit');
    await user.click(screen.getByRole('button', { name: 'Commit staged changes' }));
    expect(
      await screen.findByText('Configure Git user.name and user.email before continuing.'),
    ).toBeInTheDocument();
  });

  it('displays hook output details when a commit hook fails', async () => {
    const user = userEvent.setup();
    commit.mockResolvedValueOnce({
      status: 'error',
      error: {
        code: 'hook_failed',
        message: 'hook failed: lint check failed',
        details: { output: 'lint check failed on line 4' },
      },
    });
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    await user.type(await screen.findByLabelText('Commit message'), 'Commit with hook');
    await user.click(screen.getByRole('button', { name: 'Commit staged changes' }));
    expect(await screen.findByText('A Git hook rejected the operation.')).toBeInTheDocument();
    expect(screen.getByLabelText('Hook output')).toHaveTextContent('lint check failed on line 4');
  });

  it('hides partial hunk/line actions for renamed files', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    const staged = await screen.findByRole('region', { name: /Staged/ });
    const renamedSelect = within(staged)
      .getAllByRole('button')
      .find(
        (button) =>
          button.hasAttribute('aria-pressed') && button.textContent?.includes('renamed.txt'),
      )!;
    await user.click(renamedSelect);
    expect(await screen.findByText('renamed change')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unstage hunk' })).not.toBeInTheDocument();
  });

  it('supports stage all, unstage all, and right-click quick stash', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" repoRootDisplay="/tmp/demo" />);

    const unstaged = await screen.findByRole('region', { name: /Unstaged and untracked/ });
    await user.click(within(unstaged).getByRole('button', { name: 'Stage all' }));
    await waitFor(() => expect(stageAll).toHaveBeenCalledWith('repo-1'));

    const staged = screen.getByRole('region', { name: /Staged/ });
    await user.click(within(staged).getByRole('button', { name: 'Unstage all' }));
    await waitFor(() => expect(unstageAll).toHaveBeenCalledWith('repo-1'));

    const untrackedButton = within(unstaged)
      .getAllByRole('button')
      .find(
        (button) => button.hasAttribute('aria-pressed') && button.textContent?.includes('new.txt'),
      )!;
    fireEvent.contextMenu(untrackedButton);
    await user.click(await screen.findByRole('menuitem', { name: 'Quick stash file' }));
    await waitFor(() =>
      expect(stashPush).toHaveBeenCalledWith('repo-1', {
        message: null,
        includeUntracked: true,
        paths: [rawPath('new.txt')],
      }),
    );
  });

  it('supports Ctrl+Click and Shift+Click multi-selection with batch stage, unstage, stash, and discard', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" repoRootDisplay="/tmp/demo" />);

    const unstaged = await screen.findByRole('region', { name: /Unstaged and untracked/ });
    const staged = screen.getByRole('region', { name: /Staged/ });
    const unstagedButtons = within(unstaged)
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-pressed'));
    const bothUnstaged = unstagedButtons.find((button) =>
      button.textContent?.includes('both.txt'),
    )!;
    const newUnstaged = unstagedButtons.find((button) => button.textContent?.includes('new.txt'))!;

    // Plain click selects first file, Ctrl+Click adds the second file.
    await user.click(bothUnstaged);
    fireEvent.click(newUnstaged, { ctrlKey: true });

    let toolbar = screen.getByRole('toolbar', { name: '2 selected' });
    expect(toolbar).toBeInTheDocument();

    // Right-click on a selected file keeps multi-selection and offers batch quick stash.
    fireEvent.contextMenu(newUnstaged);
    await user.click(await screen.findByRole('menuitem', { name: 'Quick stash 2 files' }));
    await waitFor(() =>
      expect(stashPush).toHaveBeenCalledWith('repo-1', {
        message: null,
        includeUntracked: true,
        paths: [rawPath('both.txt'), rawPath('new.txt')],
      }),
    );

    // Re-select via Shift+Click and run batch Stage.
    await user.click(bothUnstaged);
    fireEvent.click(newUnstaged, { shiftKey: true });
    toolbar = screen.getByRole('toolbar', { name: '2 selected' });
    await user.click(within(toolbar).getByRole('button', { name: 'Stage (2)' }));
    await waitFor(() =>
      expect(stagePaths).toHaveBeenCalledWith('repo-1', [rawPath('both.txt'), rawPath('new.txt')]),
    );

    // Re-select via Ctrl+Click and run batch Discard with confirmation.
    await user.click(bothUnstaged);
    fireEvent.click(newUnstaged, { ctrlKey: true });
    toolbar = screen.getByRole('toolbar', { name: '2 selected' });
    await user.click(within(toolbar).getByRole('button', { name: 'Discard (2)' }));
    const dialog = screen.getByRole('dialog', { name: 'Discard changes to 2 files?' });
    await user.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() =>
      expect(discardPaths).toHaveBeenCalledWith('repo-1', [
        rawPath('both.txt'),
        rawPath('new.txt'),
      ]),
    );

    // Multi-select staged files and run batch Unstage.
    const stagedButtons = within(staged)
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('aria-pressed'));
    const stagedOne = stagedButtons.find((button) => button.textContent?.includes('staged.txt'))!;
    const stagedTwo = stagedButtons.find((button) => button.textContent?.includes('both.txt'))!;
    await user.click(stagedOne);
    fireEvent.click(stagedTwo, { ctrlKey: true });
    toolbar = screen.getByRole('toolbar', { name: '2 selected' });
    await user.click(within(toolbar).getByRole('button', { name: 'Unstage (2)' }));
    await waitFor(() =>
      expect(unstagePaths).toHaveBeenCalledWith('repo-1', [
        rawPath('both.txt'),
        rawPath('staged.txt'),
      ]),
    );

    // Clear selection hides the contextual toolbar.
    await user.click(stagedOne);
    fireEvent.click(stagedTwo, { ctrlKey: true });
    toolbar = screen.getByRole('toolbar', { name: '2 selected' });
    await user.click(within(toolbar).getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
  });

  it('renders a resizable separator, toggles Tree/Flat view, and supports folder-level staging actions', async () => {
    const user = userEvent.setup();
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({ staged: 1, unstaged: 2 }),
        entries: [
          makeStatusEntry('src/features/a.ts', { unstaged: 'modified' }),
          makeStatusEntry('src/features/b.ts', { unstaged: 'modified' }),
          makeStatusEntry('docs/guide.md', { staged: 'modified' }),
        ],
      },
    });
    worktreeDiff.mockImplementation((_repoId, side) =>
      Promise.resolve({
        status: 'ok',
        data: {
          side,
          baseOid: 'head-oid',
          files:
            side === 'staged'
              ? [diffFile('docs/guide.md', 'staged', 'doc update')]
              : [
                  diffFile('src/features/a.ts', 'unstaged', 'a update'),
                  diffFile('src/features/b.ts', 'unstaged', 'b update'),
                ],
        },
      }),
    );

    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);

    expect(
      screen.getByRole('separator', { name: 'Resize working tree changes pane' }),
    ).toBeInTheDocument();

    // Default Tree mode compacts `src/features` and shows short basenames.
    const unstaged = await screen.findByRole('region', { name: /Unstaged and untracked/ });
    const folderToggle = within(unstaged).getByRole('button', { name: /^src\/features/ });
    expect(folderToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(unstaged).getByText('a.ts')).toBeInTheDocument();
    expect(within(unstaged).getByText('b.ts')).toBeInTheDocument();

    // Folder-level Stage via context menu stages both files in `src/features`.
    fireEvent.contextMenu(folderToggle);
    await user.click(await screen.findByRole('menuitem', { name: 'Stage folder src/features' }));
    await waitFor(() =>
      expect(stagePaths).toHaveBeenCalledWith('repo-1', [
        rawPath('src/features/a.ts'),
        rawPath('src/features/b.ts'),
      ]),
    );

    // Folder-level Unstage via context menu on staged `docs`.
    const staged = screen.getByRole('region', { name: /Staged/ });
    const docsFolderToggle = within(staged).getByRole('button', { name: /^docs/ });
    fireEvent.contextMenu(docsFolderToggle);
    await user.click(await screen.findByRole('menuitem', { name: 'Unstage folder docs' }));
    await waitFor(() =>
      expect(unstagePaths).toHaveBeenCalledWith('repo-1', [rawPath('docs/guide.md')]),
    );

    // Collapsing folder hides its files.
    await user.click(folderToggle);
    expect(folderToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(unstaged).queryByText('a.ts')).not.toBeInTheDocument();

    // Switching to Flat renders full paths.
    await user.click(screen.getByRole('button', { name: 'Flat' }));
    expect(within(unstaged).getByText('src/features/a.ts')).toBeInTheDocument();
    expect(within(unstaged).getByText('src/features/b.ts')).toBeInTheDocument();
  });

  it('adds quick-ignore rules for untracked files and handles patch export/apply', async () => {
    const user = userEvent.setup();
    const untracked = makeStatusEntry('logs/debug.log', { untracked: true });
    const modified = makeStatusEntry('app.ts', { unstaged: 'modified' });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: makeStatusSummary({ unstaged: 1, untracked: 1 }),
        entries: [untracked, modified],
      },
    });
    worktreeDiff.mockImplementation((_repoId, side) =>
      Promise.resolve({
        status: 'ok',
        data: {
          side,
          baseOid: 'head-oid',
          files:
            side === 'unstaged'
              ? [
                  diffFile('logs/debug.log', 'unstaged', 'debug'),
                  diffFile('app.ts', 'unstaged', 'edit'),
                ]
              : [],
        },
      }),
    );

    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);
    const unstaged = await screen.findByRole('region', { name: /Unstaged and untracked/ });
    const logRow = within(unstaged).getByText('debug.log');
    fireEvent.contextMenu(logRow);

    await user.hover(await screen.findByRole('menuitem', { name: 'Ignore (.gitignore)' }));
    const ignoreExtItem = await screen.findByRole('menuitem', { name: 'Ignore extension *.log' });
    fireEvent.click(ignoreExtItem);
    await waitFor(() =>
      expect(appendGitignoreRule).toHaveBeenCalledWith('repo-1', {
        pattern: '*.log',
        target: 'gitignore',
      }),
    );
    expect(await screen.findByText('Added *.log to .gitignore.')).toBeInTheDocument();

    dialogMocks.save.mockResolvedValueOnce('/tmp/unstaged.patch');
    await user.click(screen.getByRole('button', { name: 'Patch actions' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Export unstaged changes as .patch…' }),
    );
    await waitFor(() =>
      expect(exportPatch).toHaveBeenCalledWith('repo-1', {
        source: { kind: 'unstaged' },
        destination: rawPathFromString('/tmp/unstaged.patch'),
      }),
    );
    expect(await screen.findByText('Patch exported.')).toBeInTheDocument();

    dialogMocks.open.mockResolvedValueOnce('/tmp/fix.patch');
    await user.click(screen.getByRole('button', { name: 'Patch actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Apply .patch file…' }));
    await waitFor(() =>
      expect(applyPatch).toHaveBeenCalledWith('repo-1', {
        patchPath: rawPathFromString('/tmp/fix.patch'),
        checkOnly: false,
      }),
    );
    expect(await screen.findByText('Patch applied to working tree.')).toBeInTheDocument();
  });

  it('prefills commit.template and lets users pick recent commit messages', async () => {
    const user = userEvent.setup();
    commitTemplate.mockResolvedValue({ status: 'ok', data: 'feat: template body' });
    repositoryLog.mockResolvedValue({
      status: 'ok',
      data: {
        commits: [
          makeLogRow(
            makeCommit('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
              shortOid: 'aaaaaaa',
              summary: 'feat: recent one',
              message: 'feat: recent one\n\nFull details',
            }),
          ),
        ],
        nextCursor: null,
      },
    });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: { summary: makeStatusSummary(), entries: [] },
    });
    worktreeDiff.mockResolvedValue({
      status: 'ok',
      data: { side: 'unstaged', baseOid: 'head-oid', files: [] },
    });

    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);
    const textarea = await screen.findByRole('textbox', { name: 'Commit message' });
    await waitFor(() => expect(textarea).toHaveValue('feat: template body'));

    await user.click(await screen.findByRole('button', { name: 'Recent commit messages' }));
    await waitFor(() => expect(repositoryLog).toHaveBeenCalledWith('repo-1', null, 50, 'head'));
    await user.click(await screen.findByRole('menuitem', { name: 'feat: recent one' }));
    expect(textarea).toHaveValue('feat: recent one\n\nFull details');
  });

  it('shows contextual patch error headline with stripped invalid operation detail', async () => {
    const user = userEvent.setup();
    applyPatch.mockResolvedValueOnce({
      status: 'error',
      error: {
        code: 'invalid_operation',
        message: 'invalid operation: patch file exceeds maximum supported size (20 MiB)',
        details: null,
      },
    });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: { summary: makeStatusSummary(), entries: [] },
    });
    worktreeDiff.mockResolvedValue({
      status: 'ok',
      data: { side: 'unstaged', baseOid: 'head-oid', files: [] },
    });

    renderWithQueryClient(<WorkingTreeChanges repoId="repo-1" />);
    dialogMocks.open.mockResolvedValueOnce('/tmp/oversize.patch');
    await user.click(await screen.findByRole('button', { name: 'Patch actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Apply .patch file…' }));

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Unable to apply patch.')).toBeInTheDocument();
    expect(
      within(alert).getByText('patch file exceeds maximum supported size (20 MiB)'),
    ).toBeInTheDocument();
    expect(
      within(alert).queryByText('This operation is not valid in the current state.'),
    ).not.toBeInTheDocument();
    expect(within(alert).queryByText(/invalid operation:/i)).not.toBeInTheDocument();
  });
});
