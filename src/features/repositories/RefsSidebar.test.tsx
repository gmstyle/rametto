import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import { makeRef } from '@/test/fixtures';

import { RefsSidebar } from './RefsSidebar';

vi.mock('@/lib/bindings', () => ({
  commands: {
    repositoryRefs: vi.fn(),
  },
}));

const repositoryRefs = vi.mocked(commands.repositoryRefs);

const refs = [
  makeRef('main', { isHead: true, commitOid: 'oid-main' }),
  makeRef('feature', { commitOid: 'oid-feature' }),
  makeRef('dangling', { commitOid: null, targetOid: null }),
  makeRef('origin/feature', { kind: 'remoteBranch', commitOid: 'oid-feature' }),
  makeRef('v1.0', { kind: 'tag', commitOid: 'oid-tag' }),
  makeRef('refs/stash', {
    kind: 'other',
    fullName: 'refs/stash',
    commitOid: 'oid-stash',
  }),
];

describe('RefsSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repositoryRefs.mockResolvedValue({ status: 'ok', data: refs });
  });

  it('groups references with counts and marks HEAD and selected target', async () => {
    renderWithQueryClient(
      <RefsSidebar repoId="repo-1" selectedCommitOid="oid-feature" onSelectCommit={vi.fn()} />,
    );

    const sidebar = screen.getByRole('complementary', { name: 'References' });
    await within(sidebar).findByRole('button', { name: 'Select main' });

    expect(within(sidebar).getByText('Local').parentElement).toHaveTextContent('Local3');
    expect(within(sidebar).getByText('Remote').parentElement).toHaveTextContent('Remote1');
    expect(within(sidebar).getByText('Tags').parentElement).toHaveTextContent('Tags1');
    expect(within(sidebar).getByText('Other').parentElement).toHaveTextContent('Other1');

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
    await user.type(search, 'refs/stash');
    expect(within(sidebar).getByRole('button', { name: 'Select refs/stash' })).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'does-not-exist');
    expect(within(sidebar).getByText('No references match the filter.')).toBeInTheDocument();

    await user.clear(search);
    expect(within(sidebar).getByRole('button', { name: 'Select main' })).toBeInTheDocument();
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
    expect(screen.getByRole('status')).toHaveTextContent('Loading references…');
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
