import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

import { rawPathFromString } from './paths';
import { RepositoryPicker } from './RepositoryPicker';

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    recentRepositories: vi.fn(),
    openRepository: vi.fn(),
  },
}));

const recentRepositories = vi.mocked(commands.recentRepositories);
const openRepository = vi.mocked(commands.openRepository);

const demoPath = rawPathFromString('/tmp/demo');
const demoRepository = { repoId: 'repo-1', name: 'demo', root: demoPath };

describe('RepositoryPicker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    recentRepositories.mockResolvedValue({ status: 'ok', data: [] });
  });

  it('shows the empty recent state', async () => {
    renderWithQueryClient(<RepositoryPicker onOpened={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'No repository open' })).toBeInTheDocument();
    expect(await screen.findByText('No recent repositories yet.')).toBeInTheDocument();
  });

  it('opens a recent repository with its raw path', async () => {
    const user = userEvent.setup();
    const onOpened = vi.fn();
    recentRepositories.mockResolvedValue({
      status: 'ok',
      data: [{ path: demoPath, name: 'demo', lastOpenedAt: 1_760_000_000 }],
    });
    openRepository.mockResolvedValue({ status: 'ok', data: demoRepository });
    renderWithQueryClient(<RepositoryPicker onOpened={onOpened} />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));

    expect(openRepository).toHaveBeenCalledWith(demoPath);
    await waitFor(() => expect(onOpened).toHaveBeenCalledWith(demoRepository));
  });

  it('opens the folder picker and encodes the selected path', async () => {
    const user = userEvent.setup();
    const onOpened = vi.fn();
    dialogMocks.open.mockResolvedValue('/tmp/picked');
    openRepository.mockResolvedValue({
      status: 'ok',
      data: { repoId: 'repo-2', name: 'picked', root: rawPathFromString('/tmp/picked') },
    });
    renderWithQueryClient(<RepositoryPicker onOpened={onOpened} />);

    await user.click(screen.getByRole('button', { name: 'Open repository' }));

    expect(dialogMocks.open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: 'Choose a Git repository',
    });
    await waitFor(() =>
      expect(openRepository).toHaveBeenCalledWith(rawPathFromString('/tmp/picked')),
    );
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1));
  });

  it('localizes recent and open errors', async () => {
    const user = userEvent.setup();
    recentRepositories.mockResolvedValue({
      status: 'error',
      error: { code: 'io_error', message: 'disk failed', details: null },
    });
    const first = renderWithQueryClient(<RepositoryPicker onOpened={vi.fn()} />);

    expect(await screen.findByText('A file system error occurred.')).toBeInTheDocument();
    first.unmount();

    recentRepositories.mockResolvedValue({
      status: 'ok',
      data: [{ path: demoPath, name: 'demo', lastOpenedAt: 1 }],
    });
    openRepository.mockResolvedValue({
      status: 'error',
      error: { code: 'bare_repository', message: 'bare', details: null },
    });
    renderWithQueryClient(<RepositoryPicker onOpened={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /demo/ }));
    expect(await screen.findByText('Bare repositories are not supported yet.')).toBeInTheDocument();
  });
});
