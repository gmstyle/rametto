import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithQueryClient } from '@/test/utils';

import { RepositorySettingsDialog } from './RepositorySettingsDialog';

const apiMocks = vi.hoisted(() => ({
  fetchRepositoryGitConfig: vi.fn(),
  updateRepositoryGitConfig: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock('./api', () => ({
  fetchRepositoryGitConfig: apiMocks.fetchRepositoryGitConfig,
  updateRepositoryGitConfig: apiMocks.updateRepositoryGitConfig,
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

describe('RepositorySettingsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads inherited config, lets user pick a detected SSH key, and saves updates', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    apiMocks.fetchRepositoryGitConfig.mockResolvedValue({
      localUserName: null,
      localUserEmail: null,
      effectiveUserName: 'Alice Global',
      effectiveUserEmail: 'alice@global.example',
      localSigningFormat: null,
      effectiveSigningFormat: 'openPgp',
      localSigningKey: null,
      effectiveSigningKey: null,
      localCommitGpgsign: null,
      effectiveCommitGpgsign: false,
      localTagGpgsign: null,
      effectiveTagGpgsign: false,
      localSshAllowedSigners: null,
      effectiveSshAllowedSigners: null,
      discoveredKeys: [
        {
          format: 'ssh',
          value: '/home/alice/.ssh/id_ed25519.pub',
          label: 'id_ed25519.pub — alice@laptop',
        },
      ],
    });
    apiMocks.updateRepositoryGitConfig.mockResolvedValue({
      localUserName: 'Alice Work',
      localUserEmail: 'alice@work.example',
      effectiveUserName: 'Alice Work',
      effectiveUserEmail: 'alice@work.example',
      localSigningFormat: 'ssh',
      effectiveSigningFormat: 'ssh',
      localSigningKey: '/home/alice/.ssh/id_ed25519.pub',
      effectiveSigningKey: '/home/alice/.ssh/id_ed25519.pub',
      localCommitGpgsign: true,
      effectiveCommitGpgsign: true,
      localTagGpgsign: false,
      effectiveTagGpgsign: false,
      localSshAllowedSigners: null,
      effectiveSshAllowedSigners: null,
      discoveredKeys: [],
    });

    const { queryClient } = renderWithQueryClient(
      <RepositorySettingsDialog
        repoId="repo-1"
        repoName="rametto"
        repoPath="/tmp/rametto"
        open
        onOpenChange={onOpenChange}
      />,
    );
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    const dialog = await screen.findByRole('dialog', { name: 'Repository settings — rametto' });
    const nameInput = await within(dialog).findByRole('textbox', { name: 'Name' });
    expect(nameInput).toHaveAttribute('placeholder', 'Inherited: Alice Global');

    await user.type(nameInput, 'Alice Work');
    await user.type(within(dialog).getByRole('textbox', { name: 'Email' }), 'alice@work.example');
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Signing format' }),
      'ssh',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Detected local keys' }),
      '/home/alice/.ssh/id_ed25519.pub',
    );
    await user.click(within(dialog).getByRole('checkbox', { name: /Sign commits automatically/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Save settings' }));

    expect(apiMocks.updateRepositoryGitConfig).toHaveBeenCalledWith('repo-1', {
      scope: 'local',
      userName: 'Alice Work',
      userEmail: 'alice@work.example',
      signingFormat: 'ssh',
      signingKey: '/home/alice/.ssh/id_ed25519.pub',
      commitGpgsign: true,
      tagGpgsign: false,
      sshAllowedSigners: null,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['repository', 'repo-1', 'signature'] });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('invalidates signature and git-config queries for other repos when saving global config', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const baseConfig = {
      localUserName: null,
      localUserEmail: null,
      effectiveUserName: 'Alice Global',
      effectiveUserEmail: 'alice@global.example',
      localSigningFormat: null,
      effectiveSigningFormat: 'ssh',
      localSigningKey: null,
      effectiveSigningKey: '/home/alice/.ssh/id_ed25519.pub',
      localCommitGpgsign: null,
      effectiveCommitGpgsign: true,
      localTagGpgsign: null,
      effectiveTagGpgsign: false,
      localSshAllowedSigners: null,
      effectiveSshAllowedSigners: '/home/alice/.config/git/allowed_signers',
      discoveredKeys: [],
    };
    apiMocks.fetchRepositoryGitConfig.mockResolvedValue(baseConfig);
    apiMocks.updateRepositoryGitConfig.mockResolvedValue(baseConfig);

    const { queryClient } = renderWithQueryClient(
      <RepositorySettingsDialog
        repoId="repo-1"
        repoName="rametto"
        repoPath="/tmp/rametto"
        open
        onOpenChange={onOpenChange}
      />,
    );

    queryClient.setQueryData(['repository', 'repo-2', 'signature', 'abc'], { status: 'good' });
    queryClient.setQueryData(['repository', 'repo-2', 'git-config'], baseConfig);

    const dialog = await screen.findByRole('dialog', { name: 'Repository settings — rametto' });
    const scopeSelect = await within(dialog).findByRole('combobox', {
      name: 'Configuration scope',
    });
    await user.selectOptions(scopeSelect, 'global');
    await user.click(within(dialog).getByRole('button', { name: 'Save settings' }));

    expect(apiMocks.updateRepositoryGitConfig).toHaveBeenCalledWith(
      'repo-1',
      expect.objectContaining({ scope: 'global' }),
    );
    expect(
      queryClient.getQueryState(['repository', 'repo-2', 'signature', 'abc'])?.isInvalidated,
    ).toBe(true);
    expect(queryClient.getQueryState(['repository', 'repo-2', 'git-config'])?.isInvalidated).toBe(
      true,
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
