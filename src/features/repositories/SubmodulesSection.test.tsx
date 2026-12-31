import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient } from '@/test/utils';

import { rawPathFromString } from './paths';
import { SubmodulesSection } from './SubmodulesSection';

const apiMocks = vi.hoisted(() => ({
  fetchRepositorySubmodules: vi.fn(),
  updateSubmodules: vi.fn(),
  openLinkedDirectoryExternal: vi.fn(),
}));

vi.mock('./api', () => ({
  fetchRepositorySubmodules: apiMocks.fetchRepositorySubmodules,
  updateSubmodules: apiMocks.updateSubmodules,
  openLinkedDirectoryExternal: apiMocks.openLinkedDirectoryExternal,
}));

function makeSubmodule(
  relPath: string,
  status: 'clean' | 'uninitialized' | 'modified' | 'conflicted',
  isDirty = false,
) {
  return {
    name: relPath,
    path: rawPathFromString(relPath),
    absolutePath: rawPathFromString(`/tmp/parent/${relPath}`),
    oid: '1234567890abcdef1234567890abcdef12345678',
    shortOid: '1234567',
    describe: null,
    status,
    isDirty,
  };
}

describe('SubmodulesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when the repository has no submodules', async () => {
    apiMocks.fetchRepositorySubmodules.mockResolvedValue([]);

    const { container } = renderWithQueryClient(<SubmodulesSection repoId="repo-1" />);

    await waitFor(() => {
      expect(apiMocks.fetchRepositorySubmodules).toHaveBeenCalledWith('repo-1');
    });
    expect(container).toBeEmptyDOMElement();
  });

  it('renders status badges, opens only initialized submodules on double click, and updates', async () => {
    const user = userEvent.setup();
    const onOpenPathInTab = vi.fn();
    const items = [
      makeSubmodule('libs/uninit', 'uninitialized'),
      makeSubmodule('libs/clean', 'clean'),
      makeSubmodule('libs/dirty', 'clean', true),
      makeSubmodule('libs/conflict', 'conflicted'),
    ];
    apiMocks.fetchRepositorySubmodules.mockResolvedValue(items);
    apiMocks.updateSubmodules.mockResolvedValue(items);

    renderWithQueryClient(<SubmodulesSection repoId="repo-1" onOpenPathInTab={onOpenPathInTab} />);

    const section = await screen.findByRole('region', { name: 'Submodules' });
    expect(within(section).getByText('Uninitialized')).toBeInTheDocument();
    expect(within(section).getByText('Clean')).toBeInTheDocument();
    expect(within(section).getByText('Modified')).toBeInTheDocument();
    expect(within(section).getByText('Conflicted')).toBeInTheDocument();

    fireEvent.doubleClick(within(section).getByText('libs/uninit'));
    expect(onOpenPathInTab).not.toHaveBeenCalled();

    fireEvent.doubleClick(within(section).getByText('libs/clean'));
    expect(onOpenPathInTab).toHaveBeenCalledWith(rawPathFromString('/tmp/parent/libs/clean'));

    await user.click(within(section).getByRole('button', { name: 'Update all' }));
    expect(apiMocks.updateSubmodules).toHaveBeenCalledWith('repo-1', {
      paths: [],
      init: true,
      recursive: true,
    });

    await user.click(within(section).getByRole('button', { name: 'Actions for libs/uninit' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Initialize' }));
    expect(apiMocks.updateSubmodules).toHaveBeenCalledWith('repo-1', {
      paths: [rawPathFromString('libs/uninit')],
      init: true,
      recursive: true,
    });
  });
});
