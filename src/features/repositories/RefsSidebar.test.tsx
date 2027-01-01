import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import { makeRef } from '@/test/fixtures';

import { RefsSidebar } from './RefsSidebar';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryRefs: vi.fn(),
    repositoryStatus: vi.fn(),
    repositoryState: vi.fn(),
    stashList: vi.fn(),
    stageAll: vi.fn(),
    unstageAll: vi.fn(),
    createBranch: vi.fn(),
    renameBranch: vi.fn(),
    deleteBranch: vi.fn(),
    checkoutBranch: vi.fn(),
    createTag: vi.fn(),
    deleteTag: vi.fn(),
    pushTags: vi.fn(),
    deleteRemoteRef: vi.fn(),
    stashPush: vi.fn(),
    stashApply: vi.fn(),
    stashPop: vi.fn(),
    stashDrop: vi.fn(),
    repositoryRemotes: vi.fn(),
    addRemote: vi.fn(),
    renameRemote: vi.fn(),
    removeRemote: vi.fn(),
    setRemoteUrl: vi.fn(),
    repositoryWorktrees: vi.fn(),
    addWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    lockWorktree: vi.fn(),
    unlockWorktree: vi.fn(),
    pruneWorktrees: vi.fn(),
    repositorySubmodules: vi.fn(),
    updateSubmodules: vi.fn(),
    openLinkedDirectoryExternal: vi.fn(),
    openExternalUrl: vi.fn(),
  },
}));

const repositoryRefs = vi.mocked(commands.repositoryRefs);
const repositoryStatus = vi.mocked(commands.repositoryStatus);
const repositoryState = vi.mocked(commands.repositoryState);
const stashList = vi.mocked(commands.stashList);
const stageAll = vi.mocked(commands.stageAll);
const unstageAll = vi.mocked(commands.unstageAll);
const repositoryRemotes = vi.mocked(commands.repositoryRemotes);
const repositoryWorktrees = vi.mocked(commands.repositoryWorktrees);
const repositorySubmodules = vi.mocked(commands.repositorySubmodules);
const createBranch = vi.mocked(commands.createBranch);
const renameBranch = vi.mocked(commands.renameBranch);
const deleteBranch = vi.mocked(commands.deleteBranch);
const checkoutBranch = vi.mocked(commands.checkoutBranch);
const createTag = vi.mocked(commands.createTag);
const deleteTag = vi.mocked(commands.deleteTag);
const pushTags = vi.mocked(commands.pushTags);
const deleteRemoteRef = vi.mocked(commands.deleteRemoteRef);
const openExternalUrl = vi.mocked(commands.openExternalUrl);
const stashPush = vi.mocked(commands.stashPush);
const stashApply = vi.mocked(commands.stashApply);
const stashPop = vi.mocked(commands.stashPop);
const stashDrop = vi.mocked(commands.stashDrop);

const refs = [
  makeRef('main', { isHead: true, commitOid: 'oid-main' }),
  makeRef('feature', { commitOid: 'oid-feature' }),
  makeRef('dangling', { commitOid: null, targetOid: null }),
  makeRef('origin/HEAD', { kind: 'remoteBranch', commitOid: 'oid-main' }),
  makeRef('origin/feature', { kind: 'remoteBranch', commitOid: 'oid-feature' }),
  makeRef('v1.0', { kind: 'tag', commitOid: 'oid-tag' }),
  makeRef('refs/stash', {
    kind: 'other',
    fullName: 'refs/stash',
    commitOid: 'oid-stash',
  }),
  makeRef('refs/notes/commits', {
    kind: 'other',
    fullName: 'refs/notes/commits',
    commitOid: 'oid-notes',
  }),
];

describe('RefsSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('rametto:sidebar-collapsed-sections');
    repositoryRefs.mockResolvedValue({ status: 'ok', data: refs });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: { staged: 1, unstaged: 1, untracked: 1, conflicted: 0 },
        entries: [],
      },
    });
    repositoryState.mockResolvedValue({
      status: 'ok',
      data: {
        head: {
          oid: 'oid-main',
          shortOid: 'oid-mai',
          branch: 'main',
          detached: false,
          unborn: false,
        },
        operation: null,
        tracking: null,
      },
    });
    stashList.mockResolvedValue({ status: 'ok', data: [] });
    stageAll.mockResolvedValue({ status: 'ok', data: null });
    unstageAll.mockResolvedValue({ status: 'ok', data: null });
    repositoryRemotes.mockResolvedValue({ status: 'ok', data: [] });
    repositoryWorktrees.mockResolvedValue({ status: 'ok', data: [] });
    repositorySubmodules.mockResolvedValue({ status: 'ok', data: [] });
    createBranch.mockResolvedValue({ status: 'ok', data: null });
    renameBranch.mockResolvedValue({ status: 'ok', data: null });
    deleteBranch.mockResolvedValue({ status: 'ok', data: null });
    checkoutBranch.mockResolvedValue({ status: 'ok', data: null });
    createTag.mockResolvedValue({ status: 'ok', data: null });
    deleteTag.mockResolvedValue({ status: 'ok', data: null });
    pushTags.mockResolvedValue({
      status: 'ok',
      data: { remote: 'origin', updatedRefs: 1, message: 'ok' },
    });
    deleteRemoteRef.mockResolvedValue({
      status: 'ok',
      data: { remote: 'origin', updatedRefs: 1, message: 'ok' },
    });
    openExternalUrl.mockResolvedValue({ status: 'ok', data: null });
    stashPush.mockResolvedValue({ status: 'ok', data: null });
    stashApply.mockResolvedValue({ status: 'ok', data: null });
    stashPop.mockResolvedValue({ status: 'ok', data: null });
    stashDrop.mockResolvedValue({ status: 'ok', data: null });
  });

  it('groups references with counts and marks HEAD and selected target', async () => {
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid="oid-feature" onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select main' });

    expect(within(sidebar).getByText('Local').parentElement).toHaveTextContent('Local3');
    expect(within(sidebar).getByText('Remotes').parentElement).toHaveTextContent('Remotes1');
    expect(within(sidebar).getByText('Tags').parentElement).toHaveTextContent('Tags1');
    expect(within(sidebar).getByText('Other').parentElement).toHaveTextContent('Other1');
    expect(
      within(sidebar).queryByRole('button', { name: 'Select origin/HEAD' }),
    ).not.toBeInTheDocument();
    expect(
      within(sidebar).queryByRole('button', { name: 'Select refs/stash' }),
    ).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: /Other/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(
      within(sidebar).queryByRole('button', { name: 'Select refs/notes/commits' }),
    ).not.toBeInTheDocument();

    const mainButton = within(sidebar).getByRole('button', { name: 'Select main' });
    expect(mainButton).toHaveAttribute('aria-pressed', 'false');
    expect(within(mainButton).getByLabelText('HEAD')).toHaveTextContent('HEAD');

    expect(within(sidebar).getByRole('button', { name: 'Select feature' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const dangling = within(sidebar).getByRole('button', { name: 'Select dangling' });
    expect(dangling).toBeDisabled();
    expect(dangling).toHaveAttribute('title', 'This reference does not point to a commit.');
  });

  it('highlights only one ref when multiple branches point to the same commit', async () => {
    const user = userEvent.setup();
    const sharedOid = '1111111111111111111111111111111111111111';
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [
        makeRef('main', { isHead: true, commitOid: sharedOid }),
        makeRef('test', { isHead: false, commitOid: sharedOid }),
      ],
    });
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={sharedOid} onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    const mainButton = await within(sidebar).findByRole('button', { name: 'Select main' });
    const testButton = within(sidebar).getByRole('button', { name: 'Select test' });

    expect(mainButton).toHaveAttribute('aria-pressed', 'true');
    expect(testButton).toHaveAttribute('aria-pressed', 'false');

    await user.click(testButton);

    expect(mainButton).toHaveAttribute('aria-pressed', 'false');
    expect(testButton).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters references by name or full name and reports empty matches', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select main' });
    const search = within(sidebar).getByRole('searchbox', { name: 'Filter references' });

    await user.type(search, 'FEATURE');

    expect(within(sidebar).getByRole('button', { name: 'Select feature' })).toBeInTheDocument();
    expect(
      within(sidebar).getByRole('button', { name: 'Select origin/feature' }),
    ).toBeInTheDocument();
    expect(within(sidebar).queryByRole('button', { name: 'Select main' })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'refs/notes/commits');
    expect(
      within(sidebar).getByRole('button', { name: 'Select refs/notes/commits' }),
    ).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'does-not-exist');
    expect(within(sidebar).getByText('No references match the filter.')).toBeInTheDocument();

    await user.clear(search);
    expect(within(sidebar).getByRole('button', { name: 'Select main' })).toBeInTheDocument();
  });

  it('toggles sidebar sections and persists collapsed state in localStorage', async () => {
    const user = userEvent.setup();
    const view = renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select main' });

    // Other starts collapsed; clicking expands it.
    const otherToggle = within(sidebar).getByRole('button', { name: /Other/ });
    expect(otherToggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(otherToggle);
    expect(otherToggle).toHaveAttribute('aria-expanded', 'true');
    expect(
      within(sidebar).getByRole('button', { name: 'Select refs/notes/commits' }),
    ).toBeInTheDocument();

    // Collapse Local and Tags.
    const localToggle = within(sidebar).getByRole('button', { name: /Local\s*3/ });
    await user.click(localToggle);
    expect(localToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(sidebar).queryByRole('button', { name: 'Select main' })).not.toBeInTheDocument();

    const tagsToggle = within(sidebar).getByRole('button', { name: /Tags/ });
    await user.click(tagsToggle);
    expect(tagsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(sidebar).queryByRole('button', { name: 'Select v1.0' })).not.toBeInTheDocument();

    // Remount preserves collapsed/expanded state.
    view.unmount();
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );
    const remounted = screen.getByRole('complementary', { name: 'References' });
    await within(remounted).findByRole('button', { name: /Local\s*3/ });
    expect(within(remounted).getByRole('button', { name: /Local\s*3/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(within(remounted).getByRole('button', { name: /Other/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('calls onSelectCommit with the reference target commit', async () => {
    const user = userEvent.setup();
    const onSelectCommit = vi.fn();
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={onSelectCommit} />,
    );

    await user.click(await screen.findByRole('button', { name: 'Select v1.0' }));
    expect(onSelectCommit).toHaveBeenCalledWith('oid-tag');

    await user.click(screen.getByRole('button', { name: 'Select dangling' }));
    expect(onSelectCommit).toHaveBeenCalledTimes(1);
  });

  it('shows empty, loading and localized error states', async () => {
    repositoryRefs.mockResolvedValueOnce({ status: 'ok', data: [] });
    const first = renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );
    expect(screen.getByText('Loading references…')).toBeInTheDocument();
    expect(await screen.findByText('No references yet.')).toBeInTheDocument();
    first.unmount();

    repositoryRefs.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'git_error', message: 'failed', details: null },
    });
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Git could not complete the request.'),
    );
  });
});

describe('RefsSidebar local write flows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositoryRefs.mockResolvedValue({ status: 'ok', data: refs });
    repositoryStatus.mockResolvedValue({
      status: 'ok',
      data: {
        summary: { staged: 1, unstaged: 1, untracked: 1, conflicted: 0 },
        entries: [],
      },
    });
    repositoryState.mockResolvedValue({
      status: 'ok',
      data: {
        head: {
          oid: 'oid-main',
          shortOid: 'oid-mai',
          branch: 'main',
          detached: false,
          unborn: false,
        },
        operation: null,
        tracking: null,
      },
    });
    stashList.mockResolvedValue({ status: 'ok', data: [] });
    stageAll.mockResolvedValue({ status: 'ok', data: null });
    unstageAll.mockResolvedValue({ status: 'ok', data: null });
    repositoryRemotes.mockResolvedValue({ status: 'ok', data: [] });
    repositoryWorktrees.mockResolvedValue({ status: 'ok', data: [] });
    repositorySubmodules.mockResolvedValue({ status: 'ok', data: [] });
    createBranch.mockResolvedValue({ status: 'ok', data: null });
    renameBranch.mockResolvedValue({ status: 'ok', data: null });
    deleteBranch.mockResolvedValue({ status: 'ok', data: null });
    checkoutBranch.mockResolvedValue({ status: 'ok', data: null });
    createTag.mockResolvedValue({ status: 'ok', data: null });
    deleteTag.mockResolvedValue({ status: 'ok', data: null });
    pushTags.mockResolvedValue({
      status: 'ok',
      data: { remote: 'origin', updatedRefs: 1, message: 'ok' },
    });
    deleteRemoteRef.mockResolvedValue({
      status: 'ok',
      data: { remote: 'origin', updatedRefs: 1, message: 'ok' },
    });
    openExternalUrl.mockResolvedValue({ status: 'ok', data: null });
    stashPush.mockResolvedValue({ status: 'ok', data: null });
    stashApply.mockResolvedValue({ status: 'ok', data: null });
    stashPop.mockResolvedValue({ status: 'ok', data: null });
    stashDrop.mockResolvedValue({ status: 'ok', data: null });
  });

  it('creates, renames, checks out and deletes branches and tags', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid="oid-feature" onSelectCommit={vi.fn()} />,
    );
    await screen.findByRole('button', { name: 'Select feature' });

    await user.click(screen.getByRole('button', { name: 'New branch' }));
    let dialog = screen.getByRole('dialog', { name: 'Create branch' });
    await user.type(within(dialog).getByLabelText('Branch name'), 'new-feature');
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }));
    await waitFor(() =>
      expect(createBranch).toHaveBeenCalledWith('repo-1', {
        name: 'new-feature',
        targetOid: 'oid-feature',
        checkout: true,
        trackUpstream: null,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Create branch' })).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename feature' }));
    dialog = screen.getByRole('dialog', { name: 'Rename branch' });
    const nameInput = within(dialog).getByLabelText('Branch name');
    expect(nameInput).toHaveValue('feature');
    await user.clear(nameInput);
    await user.type(nameInput, 'renamed-feature');
    await user.click(within(dialog).getByRole('button', { name: 'Rename branch' }));
    await waitFor(() =>
      expect(renameBranch).toHaveBeenCalledWith('repo-1', {
        oldName: 'feature',
        newName: 'renamed-feature',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Checkout feature' }));
    await waitFor(() => expect(checkoutBranch).toHaveBeenCalledWith('repo-1', 'feature'));

    await user.click(screen.getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete branch feature' }));
    dialog = screen.getByRole('dialog', { name: 'Delete branch?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete branch' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('repo-1', 'feature'));

    await user.click(screen.getByRole('button', { name: 'New tag' }));
    dialog = screen.getByRole('dialog', { name: 'Create tag' });
    await user.type(within(dialog).getByLabelText('Tag name'), 'v2.0');
    await user.type(within(dialog).getByLabelText('Annotation message (optional)'), 'Release 2');
    await user.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    await waitFor(() =>
      expect(createTag).toHaveBeenCalledWith('repo-1', {
        name: 'v2.0',
        targetOid: 'oid-feature',
        message: 'Release 2',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for v1.0' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete tag v1.0' }));
    dialog = screen.getByRole('dialog', { name: 'Delete tag?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(deleteTag).toHaveBeenCalledWith('repo-1', 'v1.0'));
  });

  it('pushes and manages stashes with confirmation for drop', async () => {
    const user = userEvent.setup();
    stashList.mockResolvedValue({
      status: 'ok',
      data: [{ index: 0, oid: 'stash-oid', message: 'WIP on main' }],
    });
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );

    expect(await screen.findByText('WIP on main')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions for WIP on main' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Apply stash 0' }));
    await waitFor(() => expect(stashApply).toHaveBeenCalledWith('repo-1', 0));
    await user.click(screen.getByRole('button', { name: 'Actions for WIP on main' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Pop stash 0' }));
    await waitFor(() => expect(stashPop).toHaveBeenCalledWith('repo-1', 0));

    await user.click(screen.getByRole('button', { name: 'Actions for WIP on main' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Drop stash 0' }));
    let dialog = screen.getByRole('dialog', { name: 'Drop stash?' });
    await user.click(within(dialog).getByRole('button', { name: 'Drop stash' }));
    await waitFor(() => expect(stashDrop).toHaveBeenCalledWith('repo-1', 0));

    await user.click(screen.getByRole('button', { name: 'Stash changes' }));
    dialog = screen.getByRole('dialog', { name: 'Stash changes' });
    await user.type(within(dialog).getByLabelText('Stash message (optional)'), 'WIP');
    await user.click(within(dialog).getByLabelText('Include untracked files'));
    await user.click(within(dialog).getByRole('button', { name: 'Stash changes' }));
    await waitFor(() =>
      expect(stashPush).toHaveBeenCalledWith('repo-1', {
        message: 'WIP',
        includeUntracked: true,
      }),
    );
  });

  it('localizes reference action errors inside the dialog', async () => {
    const user = userEvent.setup();
    deleteBranch.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'reference_exists', message: 'exists', details: null },
    });
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );
    await screen.findByRole('button', { name: 'Actions for feature' });
    await user.click(screen.getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete branch feature' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete branch?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete branch' }));
    expect(
      await within(dialog).findByText('A reference with this name already exists.'),
    ).toBeInTheDocument();
  });

  it('supports merge options dialog and rebase confirmation on non-HEAD branches', async () => {
    const user = userEvent.setup();
    const onMergeRef = vi.fn().mockResolvedValue({});
    const onRebaseOnto = vi.fn().mockResolvedValue({});

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        onSelectCommit={vi.fn()}
        onMergeRef={onMergeRef}
        onRebaseOnto={onRebaseOnto}
      />,
    );

    const actionsButton = await screen.findByRole('button', { name: 'Actions for feature' });
    await user.click(actionsButton);
    await user.click(await screen.findByRole('menuitem', { name: 'Merge feature' }));
    const mergeDialog = screen.getByRole('dialog', { name: 'Merge into current branch' });
    await user.selectOptions(within(mergeDialog).getByRole('combobox'), 'noFastForward');
    await user.click(within(mergeDialog).getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(onMergeRef).toHaveBeenCalledWith('feature', 'noFastForward', null));

    await user.click(screen.getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rebase onto feature' }));
    const rebaseDialog = screen.getByRole('dialog', { name: 'Rebase current branch?' });
    await user.click(within(rebaseDialog).getByRole('button', { name: 'Rebase' }));
    await waitFor(() => expect(onRebaseOnto).toHaveBeenCalledWith('feature'));
  });

  it('shows a pinned conflict alert with View conflicts when stash apply hits conflicts', async () => {
    const user = userEvent.setup();
    const onSelectChanges = vi.fn();
    stashList.mockResolvedValue({
      status: 'ok',
      data: [{ index: 0, oid: 'stash-oid', message: 'WIP cross-branch' }],
    });
    stashApply.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'unresolved_conflicts', message: 'conflict', details: null },
    });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        onSelectChanges={onSelectChanges}
        onSelectCommit={vi.fn()}
      />,
    );

    expect(await screen.findByText('WIP cross-branch')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions for WIP cross-branch' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Apply stash 0' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Resolve all conflicted files before continuing.');
    await user.click(within(alert).getByRole('button', { name: 'View conflicts' }));
    expect(onSelectChanges).toHaveBeenCalledTimes(1);
  });

  it('selects a stash entry on click and exposes batch actions on Local Changes context menu', async () => {
    const user = userEvent.setup();
    const onSelectStash = vi.fn();
    const entry = { index: 0, oid: 'stash-oid', message: 'WIP preview' };
    stashList.mockResolvedValue({ status: 'ok', data: [entry] });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        selectedStashIndex={0}
        onSelectChanges={vi.fn()}
        onSelectCommit={vi.fn()}
        onSelectStash={onSelectStash}
      />,
    );

    const stashButton = await screen.findByRole('button', { name: 'WIP preview' });
    expect(stashButton).toHaveAttribute('aria-pressed', 'true');
    await user.click(stashButton);
    expect(onSelectStash).toHaveBeenCalledWith(entry);

    const localChanges = screen.getByRole('button', { name: /Local Changes/ });
    fireEvent.contextMenu(localChanges);
    await user.click(await screen.findByRole('menuitem', { name: 'Stage all' }));
    await waitFor(() => expect(stageAll).toHaveBeenCalledWith('repo-1'));
  });

  it('creates branches from local/remote refs with tracking and manages tags & remote deletes', async () => {
    const user = userEvent.setup();
    const onPushTags = vi.fn().mockResolvedValue(true);
    const onDeleteRemoteRef = vi.fn().mockResolvedValue(true);
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'origin', fetchUrl: 'https://example.test/repo.git', pushUrl: null, web: null },
      ],
    });
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [
        makeRef('main', { isHead: true, commitOid: 'oid-main' }),
        makeRef('feature', { commitOid: 'oid-feature' }),
        makeRef('origin/feature', { kind: 'remoteBranch', commitOid: 'oid-feature' }),
        makeRef('v0.1.0', { kind: 'tag', commitOid: 'oid-1', taggerDate: 100 }),
        makeRef('v0.2.0', {
          kind: 'tag',
          commitOid: 'oid-2',
          isAnnotated: true,
          tagMessage: 'Release v0.2.0',
          taggerDate: 200,
        }),
      ],
    });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        onSelectCommit={vi.fn()}
        onPushTags={onPushTags}
        onDeleteRemoteRef={onDeleteRemoteRef}
      />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select origin/feature' });

    // Branch from remote ref pre-fills stripped name and tracks upstream.
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for origin/feature' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'New branch from origin/feature…' }),
    );
    let dialog = screen.getByRole('dialog', { name: 'Create branch' });
    expect(within(dialog).getByLabelText('Branch name')).toHaveValue('feature');
    expect(within(dialog).getByText('Will track origin/feature')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }));
    await waitFor(() =>
      expect(createBranch).toHaveBeenCalledWith('repo-1', {
        name: 'feature',
        targetOid: 'oid-feature',
        checkout: true,
        trackUpstream: 'origin/feature',
      }),
    );

    // Delete local branch with "Also delete from remote origin" checked.
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete branch feature' }));
    dialog = screen.getByRole('dialog', { name: 'Delete branch?' });
    await user.click(within(dialog).getByLabelText('Also delete from remote origin'));
    await user.click(within(dialog).getByRole('button', { name: 'Delete branch' }));
    await waitFor(() => expect(deleteBranch).toHaveBeenCalledWith('repo-1', 'feature'));
    await waitFor(() =>
      expect(onDeleteRemoteRef).toHaveBeenCalledWith({
        remote: 'origin',
        kind: 'branch',
        name: 'feature',
      }),
    );

    // Tags section header right-click pushes all tags to origin.
    const tagsHeading = within(sidebar).getByText('Tags');
    fireEvent.contextMenu(tagsHeading);
    await user.click(await screen.findByRole('menuitem', { name: 'Push all tags to origin' }));
    await waitFor(() =>
      expect(onPushTags).toHaveBeenCalledWith({ remote: 'origin', tagName: null }),
    );

    // Annotated tag exposes its annotation in the tooltip title and supports single-tag push.
    const v020 = within(sidebar).getByRole('button', { name: 'Select v0.2.0' });
    expect(v020.getAttribute('title')).toContain('Release v0.2.0');
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for v0.2.0' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Push tag to origin' }));
    await waitFor(() =>
      expect(onPushTags).toHaveBeenCalledWith({ remote: 'origin', tagName: 'v0.2.0' }),
    );

    // Create tag with "Push tag to origin" checked.
    await user.click(within(sidebar).getByRole('button', { name: 'New tag' }));
    dialog = screen.getByRole('dialog', { name: 'Create tag' });
    await user.type(within(dialog).getByLabelText('Tag name'), 'v0.3.0');
    await user.click(within(dialog).getByLabelText('Push tag to origin'));
    await user.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    await waitFor(() =>
      expect(createTag).toHaveBeenCalledWith('repo-1', {
        name: 'v0.3.0',
        targetOid: null,
        message: null,
      }),
    );
    await waitFor(() =>
      expect(onPushTags).toHaveBeenCalledWith({ remote: 'origin', tagName: 'v0.3.0' }),
    );

    // Delete tag with "Also delete from remote origin" checked.
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for v0.1.0' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete tag v0.1.0' }));
    dialog = screen.getByRole('dialog', { name: 'Delete tag?' });
    await user.click(within(dialog).getByLabelText('Also delete from remote origin'));
    await user.click(within(dialog).getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(deleteTag).toHaveBeenCalledWith('repo-1', 'v0.1.0'));
    await waitFor(() =>
      expect(onDeleteRemoteRef).toHaveBeenCalledWith({
        remote: 'origin',
        kind: 'tag',
        name: 'v0.1.0',
      }),
    );
  });

  it('shows current HEAD target when opening New tag on HEAD with another commit selected', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid="oid-feature" onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    const tagsHeading = await within(sidebar).findByText('Tags');
    fireEvent.contextMenu(tagsHeading);
    await user.click(await screen.findByRole('menuitem', { name: 'New tag on HEAD…' }));

    const dialog = screen.getByRole('dialog', { name: 'Create tag' });
    expect(within(dialog).getByText('Target: current HEAD')).toBeInTheDocument();
    expect(within(dialog).queryByText('Target commit oid-fea')).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Tag name'), 'snapshot');
    await user.click(within(dialog).getByRole('button', { name: 'Create tag' }));
    await waitFor(() =>
      expect(createTag).toHaveBeenCalledWith('repo-1', {
        name: 'snapshot',
        targetOid: null,
        message: null,
      }),
    );
  });

  it('does not show pushed notice when pushing a newly created tag fails', async () => {
    const user = userEvent.setup();
    const onPushTags = vi.fn().mockResolvedValue(false);
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'origin', fetchUrl: 'https://example.test/repo.git', pushUrl: null, web: null },
      ],
    });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        onSelectCommit={vi.fn()}
        onPushTags={onPushTags}
      />,
    );

    await screen.findByRole('button', { name: 'New tag' });
    await user.click(screen.getByRole('button', { name: 'New tag' }));
    const dialog = screen.getByRole('dialog', { name: 'Create tag' });
    await user.type(within(dialog).getByLabelText('Tag name'), 'v0.4.0');
    await user.click(within(dialog).getByLabelText('Push tag to origin'));
    await user.click(within(dialog).getByRole('button', { name: 'Create tag' }));

    await waitFor(() =>
      expect(onPushTags).toHaveBeenCalledWith({ remote: 'origin', tagName: 'v0.4.0' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Create tag' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText('Tag v0.4.0 pushed.')).not.toBeInTheDocument();
  });

  it('does not show remote deleted notice when deleting a remote branch fails', async () => {
    const user = userEvent.setup();
    const onDeleteRemoteRef = vi.fn().mockResolvedValue(false);
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'origin', fetchUrl: 'https://example.test/repo.git', pushUrl: null, web: null },
      ],
    });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid={null}
        onSelectCommit={vi.fn()}
        onDeleteRemoteRef={onDeleteRemoteRef}
      />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select origin/feature' });
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for origin/feature' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Delete remote branch origin/feature' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Delete remote branch?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete remote branch' }));

    await waitFor(() =>
      expect(onDeleteRemoteRef).toHaveBeenCalledWith({
        remote: 'origin',
        kind: 'branch',
        name: 'feature',
      }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Delete remote branch?' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByText('Deleted origin/feature from remote.')).not.toBeInTheDocument();
  });

  it('opens web links for local branches, remote branches, and tags', async () => {
    const user = userEvent.setup();
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        {
          name: 'origin',
          fetchUrl: 'git@github.com:gmstyle/rametto.git',
          pushUrl: null,
          web: {
            provider: 'github',
            providerLabel: 'GitHub',
            host: 'github.com',
            repoPath: 'gmstyle/rametto',
            baseUrl: 'https://github.com/gmstyle/rametto',
          },
        },
        {
          name: 'upstream',
          fetchUrl: 'git@gitlab.com:org/team/rametto.git',
          pushUrl: null,
          web: {
            provider: 'gitlab',
            providerLabel: 'GitLab',
            host: 'gitlab.com',
            repoPath: 'org/team/rametto',
            baseUrl: 'https://gitlab.com/org/team/rametto',
          },
        },
      ],
    });
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [
        makeRef('main', { isHead: true, commitOid: 'oid-main' }),
        makeRef('upstream/feat', { kind: 'remoteBranch', commitOid: 'oid-up' }),
        makeRef('v0.2.1', { kind: 'tag', commitOid: 'oid-tag' }),
      ],
    });

    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid={null} onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Actions for main' });

    // Local branch uses origin (GitHub).
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for main' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/gmstyle/rametto/tree/main');

    await user.click(within(sidebar).getByRole('button', { name: 'Actions for main' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Create Pull Request on GitHub…' }),
    );
    expect(openExternalUrl).toHaveBeenCalledWith(
      'https://github.com/gmstyle/rametto/compare/main?expand=1',
    );

    // Remote branch uses its own remote (upstream -> GitLab).
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for upstream/feat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitLab' }));
    expect(openExternalUrl).toHaveBeenCalledWith('https://gitlab.com/org/team/rametto/-/tree/feat');

    await user.click(within(sidebar).getByRole('button', { name: 'Actions for upstream/feat' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Create Merge Request on GitLab…' }),
    );
    expect(openExternalUrl).toHaveBeenCalledWith(
      'https://gitlab.com/org/team/rametto/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat',
    );

    // Tag uses origin (GitHub).
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for v0.2.1' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(
      'https://github.com/gmstyle/rametto/releases/tag/v0.2.1',
    );
  });

  it('offers Compare with HEAD on non-HEAD branches and tags', async () => {
    const user = userEvent.setup();
    const onCompareWithHead = vi.fn();
    repositoryRefs.mockResolvedValue({
      status: 'ok',
      data: [
        makeRef('main', { isHead: true, commitOid: 'oid-main' }),
        makeRef('feature/compare', { commitOid: 'oid-feat' }),
        makeRef('origin/remote-cmp', { kind: 'remoteBranch', commitOid: 'oid-rem' }),
        makeRef('v0.2.0', { kind: 'tag', commitOid: 'oid-tag' }),
      ],
    });

    renderWithQueryClient(
      <RefsSidebar
        repoId="repo-1"
        selectedCommitOid="oid-main"
        onSelectCommit={vi.fn()}
        onCompareWithHead={onCompareWithHead}
      />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Actions for main' });

    // Not shown on HEAD branch.
    await user.click(within(sidebar).getByRole('button', { name: 'Actions for main' }));
    expect(screen.queryByRole('menuitem', { name: 'Compare with HEAD…' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(within(sidebar).getByRole('button', { name: 'Actions for feature/compare' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Compare with HEAD…' }));
    expect(onCompareWithHead).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'feature/compare' }),
    );

    await user.click(
      within(sidebar).getByRole('button', { name: 'Actions for origin/remote-cmp' }),
    );
    await user.click(await screen.findByRole('menuitem', { name: 'Compare with HEAD…' }));
    expect(onCompareWithHead).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'origin/remote-cmp' }),
    );

    await user.click(within(sidebar).getByRole('button', { name: 'Actions for v0.2.0' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Compare with HEAD…' }));
    expect(onCompareWithHead).toHaveBeenCalledWith(expect.objectContaining({ name: 'v0.2.0' }));
  });
});
