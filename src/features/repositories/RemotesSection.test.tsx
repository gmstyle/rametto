import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { makeRef } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { RemotesSection } from './RemotesSection';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryRemotes: vi.fn(),
    addRemote: vi.fn(),
    renameRemote: vi.fn(),
    removeRemote: vi.fn(),
    setRemoteUrl: vi.fn(),
  },
}));

const repositoryRemotes = vi.mocked(commands.repositoryRemotes);
const addRemote = vi.mocked(commands.addRemote);
const renameRemote = vi.mocked(commands.renameRemote);
const removeRemote = vi.mocked(commands.removeRemote);
const setRemoteUrl = vi.mocked(commands.setRemoteUrl);

describe('RemotesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.removeItem('rametto:sidebar-collapsed-sections');
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'origin', fetchUrl: 'https://example.com/repo.git', pushUrl: null, web: null },
      ],
    });
    addRemote.mockResolvedValue({ status: 'ok', data: null });
    renameRemote.mockResolvedValue({ status: 'ok', data: null });
    removeRemote.mockResolvedValue({ status: 'ok', data: null });
    setRemoteUrl.mockResolvedValue({ status: 'ok', data: null });
  });

  it('lists remotes and supports add, edit url, rename, fetch and remove', async () => {
    const user = userEvent.setup();
    const onFetchRemote = vi.fn();
    const onRemotesChanged = vi.fn();
    renderWithQueryClient(
      <RemotesSection
        repoId="repo-1"
        onFetchRemote={onFetchRemote}
        onRemotesChanged={onRemotesChanged}
      />,
    );

    expect(await screen.findByText('origin')).toBeInTheDocument();
    expect(screen.getByText('https://example.com/repo.git')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Actions for origin' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Fetch origin' }));
    expect(onFetchRemote).toHaveBeenCalledWith('origin');

    await user.click(screen.getByRole('button', { name: 'Add remote' }));
    const addDialog = screen.getByRole('dialog', { name: 'Add remote' });
    await user.type(within(addDialog).getByLabelText('Remote name'), 'upstream');
    await user.type(within(addDialog).getByLabelText('URL or path'), 'https://example.com/up.git');
    await user.click(within(addDialog).getByRole('button', { name: 'Add remote' }));
    await waitFor(() =>
      expect(addRemote).toHaveBeenCalledWith('repo-1', {
        name: 'upstream',
        url: 'https://example.com/up.git',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for origin' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit URL for origin' }));
    const urlDialog = screen.getByRole('dialog', { name: 'Edit remote URL' });
    const urlInput = within(urlDialog).getByLabelText('URL or path');
    await user.clear(urlInput);
    await user.type(urlInput, 'https://example.com/push.git');
    await user.click(within(urlDialog).getByLabelText('Update push URL only'));
    await user.click(within(urlDialog).getByRole('button', { name: 'Save URL' }));
    await waitFor(() =>
      expect(setRemoteUrl).toHaveBeenCalledWith('repo-1', {
        name: 'origin',
        url: 'https://example.com/push.git',
        push: true,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for origin' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename origin' }));
    const renameDialog = screen.getByRole('dialog', { name: 'Rename remote' });
    const nameInput = within(renameDialog).getByLabelText('Remote name');
    await user.clear(nameInput);
    await user.type(nameInput, 'main-remote');
    await user.click(within(renameDialog).getByRole('button', { name: 'Rename remote' }));
    await waitFor(() =>
      expect(renameRemote).toHaveBeenCalledWith('repo-1', {
        oldName: 'origin',
        newName: 'main-remote',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for origin' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove origin' }));
    const confirmDialog = screen.getByRole('dialog', { name: 'Remove remote?' });
    await user.click(within(confirmDialog).getByRole('button', { name: 'Remove remote' }));
    await waitFor(() => expect(removeRemote).toHaveBeenCalledWith('repo-1', 'origin'));
    expect(onRemotesChanged).toHaveBeenCalledTimes(4);
  });

  it('masks embedded credentials in displayed remote URLs', async () => {
    repositoryRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        {
          name: 'bitbucket',
          fetchUrl: 'https://alice:secret_token@bitbucket.org/ws/repo.git',
          pushUrl: 'https://bob:push_secret@bitbucket.org/ws/repo.git',
          web: null,
        },
      ],
    });

    renderWithQueryClient(<RemotesSection repoId="repo-1" />);

    const fetchEl = await screen.findByText('https://***@bitbucket.org/ws/repo.git');
    expect(fetchEl).toHaveAttribute('title', 'https://***@bitbucket.org/ws/repo.git');
    expect(screen.queryByText(/secret_token/)).not.toBeInTheDocument();
    expect(screen.queryByText(/push_secret/)).not.toBeInTheDocument();
  });

  it('renders nested remote branches under each remote and toggles per-remote collapse', async () => {
    const user = userEvent.setup();
    renderWithQueryClient(
      <RemotesSection
        repoId="repo-1"
        remoteBranches={[
          makeRef('origin/dev', { kind: 'remoteBranch', commitOid: 'oid-dev' }),
          makeRef('origin/main', { kind: 'remoteBranch', commitOid: 'oid-main' }),
        ]}
        renderRemoteBranch={(ref, label) => (
          <li key={ref.fullName}>
            <span>{label}</span>
          </li>
        )}
      />,
    );

    expect(await screen.findByText('https://example.com/repo.git')).toBeInTheDocument();
    expect(screen.getByText('dev')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();

    const originToggle = screen.getByRole('button', { name: 'origin' });
    expect(originToggle).toHaveAttribute('aria-expanded', 'true');

    await user.click(originToggle);
    expect(originToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('dev')).not.toBeInTheDocument();

    await user.click(originToggle);
    expect(screen.getByText('dev')).toBeInTheDocument();
  });
});
