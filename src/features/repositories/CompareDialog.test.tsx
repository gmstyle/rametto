import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { makeCommit, makeFileDiff } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { CompareDialog } from './CompareDialog';

vi.mock('@/lib/bindings', () => ({
  commands: {
    compareRevisions: vi.fn(),
    loadFullCompareFileDiff: vi.fn(),
  },
}));

const compareRevisions = vi.mocked(commands.compareRevisions);

const baseCommit = makeCommit('1111111111111111111111111111111111111111', {
  shortOid: '1111111',
  summary: 'Base commit',
});
const headCommit = makeCommit('2222222222222222222222222222222222222222', {
  shortOid: '2222222',
  summary: 'Head commit',
});

describe('CompareDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders compared files, toggles Flat/Tree, and swaps revision direction', async () => {
    const user = userEvent.setup();
    compareRevisions.mockResolvedValue({
      status: 'ok',
      data: {
        base: baseCommit,
        head: headCommit,
        files: [makeFileDiff('src/alpha.ts'), makeFileDiff('README.md')],
      },
    });

    renderWithQueryClient(
      <CompareDialog
        repoId="repo-1"
        target={{
          baseRef: baseCommit.oid,
          baseLabel: '1111111',
          headRef: headCommit.oid,
          headLabel: '2222222',
        }}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('src/')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /alpha\.ts/ })).toBeInTheDocument();
    expect(compareRevisions).toHaveBeenCalledWith('repo-1', baseCommit.oid, headCommit.oid);

    await user.click(screen.getByRole('button', { name: 'Flat' }));
    expect(screen.getByRole('button', { name: /src\/alpha\.ts/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Swap' }));
    await waitFor(() =>
      expect(compareRevisions).toHaveBeenLastCalledWith('repo-1', headCommit.oid, baseCommit.oid),
    );
  });

  it('shows empty state when revisions have identical trees', async () => {
    compareRevisions.mockResolvedValue({
      status: 'ok',
      data: { base: baseCommit, head: headCommit, files: [] },
    });

    renderWithQueryClient(
      <CompareDialog
        repoId="repo-1"
        target={{
          baseRef: 'HEAD',
          baseLabel: 'main',
          headRef: 'refs/tags/v1.0',
          headLabel: 'v1.0',
        }}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByText('No differences between these revisions.')).toBeInTheDocument();
  });

  it('shows error alert when comparison fails', async () => {
    compareRevisions.mockResolvedValue({
      status: 'error',
      error: {
        code: 'reference_not_found',
        message: 'missing ref',
        details: { ref: 'refs/heads/ghost' },
      },
    });

    renderWithQueryClient(
      <CompareDialog
        repoId="repo-1"
        target={{
          baseRef: 'HEAD',
          baseLabel: 'main',
          headRef: 'refs/heads/ghost',
          headLabel: 'ghost',
        }}
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
