import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import { makeCommit, makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';

import { CommitDetail } from './CommitDetail';

vi.mock('@/lib/bindings', () => ({
  commands: {
    commitDiff: vi.fn(),
  },
}));

const commitDiff = vi.mocked(commands.commitDiff);
const parentOid = 'abcdef0123456789abcdef0123456789abcdef01';
const commit = makeCommit('1234567890abcdef1234567890abcdef12345678', {
  shortOid: '1234567',
  summary: 'Add feature',
  message: 'Add feature\n\nDetailed body line',
  authorName: 'Grace Hopper',
  authorEmail: 'grace@example.test',
  parentOids: [parentOid],
});

const notesDiff = makeFileDiff('notes.txt', {
  status: 'modified',
  side: 'commit',
  baseOid: parentOid,
  stateToken: `commit:${parentOid}`,
  hunks: [
    makeHunk(
      [
        makeDiffLine('notes-line-1', 'context', 'keep this line', { oldLine: 1, newLine: 1 }),
        makeDiffLine('notes-line-2', 'addition', 'brand new line', {
          oldLine: null,
          newLine: 2,
        }),
      ],
      { id: 'notes-hunk', header: '@@ -1,1 +1,2 @@' },
    ),
  ],
});

const readmeDiff = makeFileDiff('README.notes', {
  status: 'added',
  side: 'commit',
  baseOid: parentOid,
  stateToken: `commit:${parentOid}`,
  hunks: [
    makeHunk(
      [makeDiffLine('readme-line-1', 'addition', 'hello world', { oldLine: null, newLine: 1 })],
      {
        id: 'readme-hunk',
        header: '@@ -0,0 +1,1 @@',
      },
    ),
  ],
});

describe('CommitDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commitDiff.mockImplementation((_repoId, oid) => {
      if (oid === commit.oid) {
        return Promise.resolve({
          status: 'ok',
          data: { commit, baseOid: parentOid, files: [notesDiff, readmeDiff] },
        });
      }
      return Promise.resolve({
        status: 'ok',
        data: {
          commit: makeCommit(oid, { summary: 'Parent commit', parentOids: [] }),
          baseOid: null,
          files: [],
        },
      });
    });
  });

  it('shows metadata, changed files, selected diff and follows parent links', async () => {
    const user = userEvent.setup();
    const onSelectCommit = vi.fn();
    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={onSelectCommit} />
      </aside>,
    );

    expect(await screen.findByRole('heading', { name: 'Add feature' })).toBeInTheDocument();
    const detail = screen.getByRole('complementary');
    expect(detail.textContent).toContain('Detailed body line');
    expect(within(detail).getByText('Grace Hopper')).toBeInTheDocument();
    expect(within(detail).getByText('<grace@example.test>')).toBeInTheDocument();
    expect(within(detail).getByText(commit.oid)).toBeInTheDocument();
    expect(within(detail).getAllByText('Modified').length).toBeGreaterThan(0);
    expect(within(detail).getByText('Added')).toBeInTheDocument();

    const notesButton = within(detail).getByRole('button', { name: /notes\.txt/ });
    const readmeButton = within(detail).getByRole('button', { name: /README\.notes/ });
    expect(notesButton).toHaveAttribute('aria-pressed', 'true');
    expect(readmeButton).toHaveAttribute('aria-pressed', 'false');

    expect(await within(detail).findByText('brand new line')).toBeInTheDocument();

    await user.click(readmeButton);
    expect(readmeButton).toHaveAttribute('aria-pressed', 'true');
    expect(await within(detail).findByText('hello world')).toBeInTheDocument();
    expect(within(detail).queryByText('brand new line')).not.toBeInTheDocument();

    const parentButton = within(detail).getByRole('button', { name: 'Select parent abcdef0' });
    await user.click(parentButton);
    expect(onSelectCommit).toHaveBeenCalledWith(parentOid);
  });

  it('shows an empty changes message and loading state', async () => {
    let resolveDiff: ((value: Awaited<ReturnType<typeof commands.commitDiff>>) => void) | undefined;
    commitDiff.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDiff = resolve;
        }),
    );
    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    expect(screen.getByText('Loading commit details…')).toBeInTheDocument();
    resolveDiff?.({
      status: 'ok',
      data: {
        commit: makeCommit('root-oid', { parentOids: [] }),
        baseOid: null,
        files: [],
      },
    });
    expect(await screen.findByText('This commit has no file changes.')).toBeInTheDocument();
    expect(screen.getByText('Root commit')).toBeInTheDocument();
  });

  it('localizes commit diff errors', async () => {
    commitDiff.mockResolvedValueOnce({
      status: 'error',
      error: { code: 'object_not_found', message: 'missing object', details: null },
    });
    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'The requested Git object could not be found.',
      ),
    );
  });
});
