import { useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';

import { CommandPalette } from './CommandPalette';

vi.mock('@/lib/bindings', () => ({
  commands: {
    searchRepository: vi.fn(),
  },
}));

const searchRepository = vi.mocked(commands.searchRepository);

function renderPalette(overrides: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
  const props = {
    repoId: 'repo-1',
    open: true,
    onOpenChange: vi.fn(),
    onSelectChanges: vi.fn(),
    onSelectCommit: vi.fn(),
    onOpenRepository: vi.fn(),
    onShowShortcuts: vi.fn(),
    ...overrides,
  };
  const result = renderWithQueryClient(<CommandPalette {...props} />);
  return { ...result, props };
}

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchRepository.mockResolvedValue({
      status: 'ok',
      data: { results: [], nextOffset: null },
    });
  });

  it('filters and runs local commands with mouse and keyboard', async () => {
    const user = userEvent.setup();
    const { props } = renderPalette();

    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(
      within(dialog).getByRole('option', { name: 'Show working tree changes' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('option', { name: /Open repository/ })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('option', { name: 'Show working tree changes' }));
    expect(props.onSelectChanges).toHaveBeenCalledTimes(1);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);

    const input = within(dialog).getByRole('combobox', {
      name: 'Search commands, references and commits',
    });
    await user.type(input, '{arrowdown}{enter}');
    expect(props.onOpenRepository).toHaveBeenCalledTimes(1);
  });

  it('debounces search, navigates results and loads more pages', async () => {
    const user = userEvent.setup();
    searchRepository.mockImplementation((_repoId, _query, offset) => {
      if (offset === 0) {
        return Promise.resolve({
          status: 'ok',
          data: {
            results: [
              {
                kind: 'commit',
                oid: 'oid-fix',
                title: 'Fix bug',
                subtitle: 'oid-fix · Ada',
              },
            ],
            nextOffset: 1,
          },
        });
      }
      return Promise.resolve({
        status: 'ok',
        data: {
          results: [
            {
              kind: 'localBranch',
              oid: 'oid-feature',
              title: 'fix/feature',
              subtitle: 'refs/heads/fix/feature',
            },
          ],
          nextOffset: null,
        },
      });
    });
    const { props } = renderPalette();
    const input = screen.getByRole('combobox', {
      name: 'Search commands, references and commits',
    });

    await user.type(input, 'fix');

    const result = await screen.findByRole('option', { name: /Fix bug/ });
    expect(searchRepository).toHaveBeenCalledWith('repo-1', 'fix', 0, 20);
    expect(within(result).getByText('Commit')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Load more results' }));
    expect(await screen.findByRole('option', { name: /fix\/feature/ })).toBeInTheDocument();
    await waitFor(() => expect(searchRepository).toHaveBeenCalledWith('repo-1', 'fix', 1, 20));

    await user.click(input);
    await user.keyboard('{enter}');
    expect(props.onSelectCommit).toHaveBeenCalledWith('oid-fix');
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('clears query after selecting a result with Enter and reopening', async () => {
    const user = userEvent.setup();
    searchRepository.mockResolvedValue({
      status: 'ok',
      data: {
        results: [
          {
            kind: 'commit',
            oid: 'oid-graph',
            title: 'Add graph module',
            subtitle: 'oid-gra · Ada',
          },
        ],
        nextOffset: null,
      },
    });

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Reopen
          </button>
          <CommandPalette
            repoId="repo-1"
            open={open}
            onOpenChange={setOpen}
            onSelectChanges={vi.fn()}
            onSelectCommit={vi.fn()}
            onOpenRepository={vi.fn()}
            onShowShortcuts={vi.fn()}
          />
        </>
      );
    }

    renderWithQueryClient(<Harness />);
    const input = screen.getByRole('combobox', {
      name: 'Search commands, references and commits',
    });
    await user.type(input, 'graph');
    await screen.findByRole('option', { name: /Add graph module/ });
    await user.keyboard('{arrowdown}{enter}');

    await user.click(screen.getByRole('button', { name: 'Reopen' }));
    expect(
      screen.getByRole('combobox', { name: 'Search commands, references and commits' }),
    ).toHaveValue('');
  });

  it('shows empty and localized search errors', async () => {
    const user = userEvent.setup();
    searchRepository.mockResolvedValueOnce({
      status: 'ok',
      data: { results: [], nextOffset: null },
    });
    renderPalette();
    const input = screen.getByRole('combobox', {
      name: 'Search commands, references and commits',
    });
    await user.type(input, 'nothing');
    expect(await screen.findByText('No results.')).toBeInTheDocument();

    searchRepository.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'git_error', message: 'failed', details: null },
    });
    await user.clear(input);
    await user.type(input, 'broken');
    expect(await screen.findByText('Git could not complete the request.')).toBeInTheDocument();
  });

  it('exposes sync, reflog, and in-progress operation commands when handlers are passed', async () => {
    const user = userEvent.setup();
    const onFetch = vi.fn();
    const onOpenReflog = vi.fn();
    const onContinueOperation = vi.fn();
    const onAbortOperation = vi.fn();

    renderPalette({ onFetch, onOpenReflog, onContinueOperation, onAbortOperation });
    await user.click(screen.getByRole('option', { name: 'Fetch from remotes' }));
    expect(onFetch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Show reflog / undo history' }));
    expect(onOpenReflog).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Continue in-progress operation' }));
    expect(onContinueOperation).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Abort in-progress operation' }));
    expect(onAbortOperation).toHaveBeenCalledTimes(1);
  });

  it('exposes zero-auth web link commands when a web remote is detected', async () => {
    const user = userEvent.setup();
    const onOpenRepoOnWeb = vi.fn();
    const onCopyRepoWebLink = vi.fn();
    const onOpenCommitOnWeb = vi.fn();
    const onCreatePrOnWeb = vi.fn();

    renderPalette({
      webRemote: {
        provider: 'github',
        providerLabel: 'GitHub',
        host: 'github.com',
        repoPath: 'gmstyle/rametto',
        baseUrl: 'https://github.com/gmstyle/rametto',
      },
      onOpenRepoOnWeb,
      onCopyRepoWebLink,
      onOpenCommitOnWeb,
      onCreatePrOnWeb,
    });

    await user.click(screen.getByRole('option', { name: 'Open repository on GitHub' }));
    expect(onOpenRepoOnWeb).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Copy repository link (GitHub)' }));
    expect(onCopyRepoWebLink).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Open commit on GitHub' }));
    expect(onOpenCommitOnWeb).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Create Pull Request on GitHub…' }));
    expect(onCreatePrOnWeb).toHaveBeenCalledTimes(1);
  });

  it('exposes patch apply and commit export commands when wired', async () => {
    const user = userEvent.setup();
    const onApplyPatch = vi.fn();
    const onExportCommitPatch = vi.fn();

    renderPalette({ onApplyPatch, onExportCommitPatch });

    await user.click(screen.getByRole('option', { name: 'Apply .patch file…' }));
    expect(onApplyPatch).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('option', { name: 'Export commit as .patch…' }));
    expect(onExportCommitPatch).toHaveBeenCalledTimes(1);
  });

  it('exposes check for updates command when wired', async () => {
    const user = userEvent.setup();
    const onCheckForUpdates = vi.fn();

    renderPalette({ onCheckForUpdates });

    await user.click(screen.getByRole('option', { name: 'Check for updates…' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
  });
});
