import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeRef } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { rawPathFromString } from './paths';
import { WorktreesSection } from './WorktreesSection';

const apiMocks = vi.hoisted(() => ({
  fetchRepositoryWorktrees: vi.fn(),
  fetchRepositoryRefs: vi.fn(),
  addWorktree: vi.fn(),
  removeWorktree: vi.fn(),
  lockWorktree: vi.fn(),
  unlockWorktree: vi.fn(),
  pruneWorktrees: vi.fn(),
  openLinkedDirectoryExternal: vi.fn(),
}));

vi.mock('./api', () => ({
  fetchRepositoryWorktrees: apiMocks.fetchRepositoryWorktrees,
  fetchRepositoryRefs: apiMocks.fetchRepositoryRefs,
  addWorktree: apiMocks.addWorktree,
  removeWorktree: apiMocks.removeWorktree,
  lockWorktree: apiMocks.lockWorktree,
  unlockWorktree: apiMocks.unlockWorktree,
  pruneWorktrees: apiMocks.pruneWorktrees,
  openLinkedDirectoryExternal: apiMocks.openLinkedDirectoryExternal,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

function makeWorktree(
  path: string,
  overrides: Partial<{
    name: string;
    branch: string | null;
    isMain: boolean;
    isCurrent: boolean;
    isLocked: boolean;
    lockReason: string | null;
    isPrunable: boolean;
    isDetached: boolean;
  }> = {},
) {
  const parts = path.split('/');
  return {
    path: rawPathFromString(path),
    name: overrides.name ?? parts[parts.length - 1] ?? path,
    headOid: '1234567890abcdef1234567890abcdef12345678',
    shortOid: '1234567',
    branch: overrides.branch === undefined ? 'main' : overrides.branch,
    isMain: overrides.isMain ?? false,
    isCurrent: overrides.isCurrent ?? false,
    isBare: false,
    isDetached: overrides.isDetached ?? false,
    isLocked: overrides.isLocked ?? false,
    lockReason: overrides.lockReason ?? null,
    isPrunable: overrides.isPrunable ?? false,
    pruneReason: null,
  };
}

describe('WorktreesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.fetchRepositoryRefs.mockResolvedValue([
      makeRef('main', { isHead: true }),
      makeRef('hotfix'),
    ]);
  });

  it('keeps the section compact when only the main worktree exists', () => {
    apiMocks.fetchRepositoryWorktrees.mockResolvedValue([
      makeWorktree('/tmp/demo', { isMain: true, isCurrent: true, branch: 'main' }),
    ]);

    renderWithQueryClient(<WorktreesSection repoId="repo-1" repoRootPath="/tmp/demo" />);

    const section = screen.getByRole('region', { name: 'Worktrees' });
    expect(within(section).getByRole('button', { name: 'Add worktree' })).toBeInTheDocument();
    expect(within(section).queryByRole('list')).not.toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Prune' })).not.toBeInTheDocument();
  });

  it('lists linked worktrees with badges, shows prune button, and opens on double click', async () => {
    const user = userEvent.setup();
    const onOpenPathInTab = vi.fn();
    apiMocks.fetchRepositoryWorktrees.mockResolvedValue([
      makeWorktree('/tmp/demo', { isMain: true, isCurrent: true, branch: 'main' }),
      makeWorktree('/tmp/demo-feat', {
        branch: 'feat',
        isLocked: true,
        lockReason: 'offline',
      }),
      makeWorktree('/tmp/demo-stale', {
        branch: null,
        isDetached: true,
        isPrunable: true,
      }),
    ]);
    apiMocks.pruneWorktrees.mockResolvedValue(undefined);

    renderWithQueryClient(
      <WorktreesSection
        repoId="repo-1"
        repoRootPath="/tmp/demo"
        onOpenPathInTab={onOpenPathInTab}
      />,
    );

    const section = screen.getByRole('region', { name: 'Worktrees' });
    expect(await within(section).findByText('demo-feat')).toBeInTheDocument();
    expect(within(section).getByText('Current')).toBeInTheDocument();
    expect(within(section).getByText('Missing')).toBeInTheDocument();
    expect(within(section).getByLabelText('Locked')).toBeInTheDocument();

    fireEvent.doubleClick(within(section).getByText('demo-feat'));
    expect(onOpenPathInTab).toHaveBeenCalledWith(rawPathFromString('/tmp/demo-feat'));

    await user.click(within(section).getByRole('button', { name: 'Prune' }));
    expect(apiMocks.pruneWorktrees).toHaveBeenCalledWith('repo-1');
  });

  it('creates a new worktree with suggested destination and opens it in a tab', async () => {
    const user = userEvent.setup();
    const onOpenPathInTab = vi.fn();
    const created = makeWorktree('/tmp/demo-feat-ui', { branch: 'feat/ui' });
    apiMocks.fetchRepositoryWorktrees.mockResolvedValue([
      makeWorktree('/tmp/demo', { isMain: true, isCurrent: true, branch: 'main' }),
    ]);
    apiMocks.addWorktree.mockResolvedValue(created);

    renderWithQueryClient(
      <WorktreesSection
        repoId="repo-1"
        repoRootPath="/tmp/demo"
        onOpenPathInTab={onOpenPathInTab}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add worktree' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add worktree' });

    const branchInput = within(dialog).getByRole('textbox', { name: 'New branch name' });
    await user.type(branchInput, 'feat/ui');

    const destInput = within(dialog).getByRole('textbox', { name: 'Destination folder' });
    expect(destInput).toHaveValue('/tmp/demo-feat-ui');

    await user.click(within(dialog).getByRole('button', { name: 'Create worktree' }));

    expect(apiMocks.addWorktree).toHaveBeenCalledWith('repo-1', {
      path: rawPathFromString('/tmp/demo-feat-ui'),
      mode: { kind: 'newBranch', branch: 'feat/ui', startPoint: null },
    });
    expect(onOpenPathInTab).toHaveBeenCalledWith(created.path);
  });

  it('locks and removes a linked worktree with force option', async () => {
    const user = userEvent.setup();
    const linked = makeWorktree('/tmp/demo-feat', { branch: 'feat' });
    apiMocks.fetchRepositoryWorktrees.mockResolvedValue([
      makeWorktree('/tmp/demo', { isMain: true, isCurrent: true, branch: 'main' }),
      linked,
    ]);
    apiMocks.lockWorktree.mockResolvedValue(undefined);
    apiMocks.removeWorktree.mockResolvedValue(undefined);

    renderWithQueryClient(<WorktreesSection repoId="repo-1" repoRootPath="/tmp/demo" />);

    const section = screen.getByRole('region', { name: 'Worktrees' });
    await within(section).findByText('demo-feat');

    await user.click(within(section).getByRole('button', { name: 'Actions for demo-feat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Lock…' }));
    const lockDialog = await screen.findByRole('dialog', { name: 'Lock worktree' });
    await user.type(within(lockDialog).getByRole('textbox'), 'external drive');
    await user.click(within(lockDialog).getByRole('button', { name: 'Lock' }));

    expect(apiMocks.lockWorktree).toHaveBeenCalledWith('repo-1', {
      path: linked.path,
      reason: 'external drive',
    });

    await user.click(within(section).getByRole('button', { name: 'Actions for demo-feat' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
    const removeDialog = await screen.findByRole('dialog', { name: 'Remove worktree' });
    await user.click(within(removeDialog).getByRole('checkbox', { name: /Force remove/i }));
    await user.click(within(removeDialog).getByRole('button', { name: 'Remove' }));

    expect(apiMocks.removeWorktree).toHaveBeenCalledWith('repo-1', {
      path: linked.path,
      force: true,
    });
  });
});
