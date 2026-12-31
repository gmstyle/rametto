import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BackendCommandError } from '@/lib/errors';
import { renderWithQueryClient } from '@/test/utils';
import type { RepositoryStateDto_Serialize } from '@/lib/bindings';

import { SyncToolbar } from './SyncToolbar';
import type { SyncOperationsController } from './use-sync-operations';

vi.mock('./queries', () => ({
  useRepositoryRemotes: () => ({
    data: [{ name: 'origin', fetchUrl: 'https://example.com/repo.git', pushUrl: null }],
    isPending: false,
    isError: false,
    isSuccess: true,
  }),
}));

function makeState(
  tracking: RepositoryStateDto_Serialize['tracking'],
): RepositoryStateDto_Serialize {
  return {
    head: {
      oid: '1234567890abcdef',
      shortOid: '1234567',
      branch: 'main',
      detached: false,
      unborn: false,
    },
    operation: null,
    tracking,
  };
}

function makeController(
  overrides: Partial<SyncOperationsController> = {},
): SyncOperationsController {
  return {
    activeJob: null,
    notice: null,
    error: null,
    pushDialogRequested: false,
    consumePushDialogRequest: vi.fn(),
    runFetch: vi.fn().mockResolvedValue(undefined),
    runPull: vi.fn().mockResolvedValue(undefined),
    runPush: vi.fn().mockResolvedValue(undefined),
    runPushTags: vi.fn().mockResolvedValue(true),
    runDeleteRemoteRef: vi.fn().mockResolvedValue(true),
    cancelActiveJob: vi.fn().mockResolvedValue(undefined),
    clearFeedback: vi.fn(),
    ...overrides,
  };
}

describe('SyncToolbar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('triggers fetch, pull with strategy and quick push when upstream exists', async () => {
    const user = userEvent.setup();
    const sync = makeController();
    renderWithQueryClient(
      <SyncToolbar
        repoId="repo-1"
        state={makeState({ upstream: 'origin/main', remote: 'origin', ahead: 2, behind: 1 })}
        sync={sync}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Fetch' }));
    expect(sync.runFetch).toHaveBeenCalledWith({ remote: null, prune: false, tags: false });

    await user.click(screen.getByRole('button', { name: /^Push\d*$/ }));
    expect(sync.runPush).toHaveBeenCalledWith({
      remote: null,
      branch: null,
      setUpstream: false,
      forceWithLease: false,
      tags: false,
    });

    await user.click(screen.getByRole('button', { name: /^Pull\d*$/ }));
    const dialog = screen.getByRole('dialog', { name: 'Pull changes' });
    await user.selectOptions(within(dialog).getByLabelText('Integration strategy'), 'rebase');
    await user.click(within(dialog).getByRole('button', { name: 'Pull' }));
    expect(sync.runPull).toHaveBeenCalledWith({
      remote: 'origin',
      branch: null,
      strategy: 'rebase',
    });
  });

  it('opens push dialog with setUpstream when no upstream is configured', async () => {
    const user = userEvent.setup();
    const sync = makeController();
    renderWithQueryClient(<SyncToolbar repoId="repo-1" state={makeState(null)} sync={sync} />);

    await user.click(screen.getByRole('button', { name: 'Push' }));
    const dialog = await screen.findByRole('dialog', { name: 'Push branch' });
    const setUpstreamBox = within(dialog).getByLabelText('Set upstream tracking branch');
    expect(setUpstreamBox).toBeChecked();

    await user.click(within(dialog).getByLabelText('Force with lease'));
    expect(
      within(dialog).getByText(
        'Force with lease rewrites the remote branch if it still matches your last fetched ref.',
      ),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Push' }));
    await waitFor(() =>
      expect(sync.runPush).toHaveBeenCalledWith({
        remote: 'origin',
        branch: null,
        setUpstream: true,
        forceWithLease: true,
        tags: false,
      }),
    );
  });

  it('shows live progress and cancels the active job', async () => {
    const user = userEvent.setup();
    const sync = makeController({
      activeJob: {
        kind: 'fetch',
        cancelling: false,
        progress: {
          jobId: 'job-7',
          phase: 'receiving',
          message: 'Receiving objects: 50% (1/2)',
          current: 1,
          total: 2,
          percent: 50,
        },
      },
    });
    renderWithQueryClient(
      <SyncToolbar
        repoId="repo-1"
        state={makeState({ upstream: 'origin/main', remote: 'origin', ahead: 0, behind: 0 })}
        sync={sync}
      />,
    );

    expect(screen.getByText('Receiving objects…')).toBeInTheDocument();
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.getByText('(1/2)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(sync.cancelActiveJob).toHaveBeenCalledTimes(1);
  });

  it('localizes classified sync errors and shows redacted output on demand', async () => {
    const user = userEvent.setup();
    const sync = makeController({
      error: new BackendCommandError({
        code: 'authentication_failed',
        message: 'auth failed',
        details: { output: 'fatal: Authentication failed for https://***@example.com/r.git' },
      }),
    });
    renderWithQueryClient(<SyncToolbar repoId="repo-1" state={makeState(null)} sync={sync} />);

    expect(
      screen.getByText(
        'Authentication with the remote failed. Check your SSH agent or credential helper.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Diagnostic output')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByLabelText('Diagnostic output')).toHaveTextContent(
      'https://***@example.com/r.git',
    );

    await user.click(screen.getByRole('button', { name: 'Hide details' }));
    expect(screen.queryByLabelText('Diagnostic output')).not.toBeInTheDocument();
  });
});
