import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { renderWithQueryClient } from '@/test/utils';
import { makeCommit, makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';

import { CommitDetail } from './CommitDetail';
import { rawPathFromString } from './paths';

const dialogMocks = vi.hoisted(() => ({
  save: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: dialogMocks.save,
}));

vi.mock('@/lib/bindings', () => ({
  commands: {
    commitDiff: vi.fn(),
    commitSignature: vi.fn(),
    openExternalUrl: vi.fn(),
    restoreFileFromRevision: vi.fn(),
    exportPatch: vi.fn(),
  },
}));

const commitDiff = vi.mocked(commands.commitDiff);
const commitSignature = vi.mocked(commands.commitSignature);
const openExternalUrl = vi.mocked(commands.openExternalUrl);
const restoreFileFromRevision = vi.mocked(commands.restoreFileFromRevision);
const exportPatch = vi.mocked(commands.exportPatch);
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
    expect(detail.textContent).not.toContain('Detailed body line');
    await user.click(within(detail).getByRole('button', { name: 'Details' }));
    expect(detail.textContent).toContain('Detailed body line');
    expect(within(detail).getByText('Grace Hopper')).toBeInTheDocument();
    expect(within(detail).getByText('<grace@example.test>')).toBeInTheDocument();
    const copyShaButton = within(detail).getByRole('button', { name: 'Copy full SHA' });
    expect(copyShaButton).toHaveAttribute('title', commit.oid);
    expect(copyShaButton).toHaveTextContent(commit.shortOid);
    expect(within(detail).getAllByLabelText('Modified').length).toBeGreaterThan(0);
    expect(within(detail).getByLabelText('Added')).toBeInTheDocument();
    expect(within(detail).getByText('2 files')).toBeInTheDocument();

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

  it('uses singular file label when a commit changes one file', async () => {
    commitDiff.mockResolvedValueOnce({
      status: 'ok',
      data: { commit, baseOid: parentOid, files: [notesDiff] },
    });
    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    expect(await screen.findByText('1 file')).toBeInTheDocument();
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

  it('exposes cherry-pick, revert (with mainline selector), and reset dialogs', async () => {
    const user = userEvent.setup();
    const history = {
      busy: false,
      errorKey: null,
      notice: null,
      undoEntry: null,
      runMerge: vi.fn(),
      runRebase: vi.fn(),
      runInteractiveRebase: vi.fn(),
      runCherryPick: vi.fn().mockResolvedValue({}),
      runRevert: vi.fn().mockResolvedValue({}),
      runReset: vi.fn().mockResolvedValue({}),
      runContinue: vi.fn(),
      runAbort: vi.fn(),
      runSkip: vi.fn(),
      runUndo: vi.fn(),
      dismissNotice: vi.fn(),
      dismissUndo: vi.fn(),
      clearError: vi.fn(),
    };
    const mergeOid = '9999999999999999999999999999999999999999';
    commitDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit: makeCommit(mergeOid, {
          shortOid: '9999999',
          summary: 'Merge branch',
          parentOids: [
            '1111111111111111111111111111111111111111',
            '2222222222222222222222222222222222222222',
          ],
        }),
        baseOid: '1111111111111111111111111111111111111111',
        files: [],
      },
    });

    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={mergeOid} onSelectCommit={vi.fn()} history={history} />
      </aside>,
    );

    await screen.findByRole('heading', { name: 'Merge branch' });

    await user.click(screen.getByRole('button', { name: 'Cherry-pick' }));
    const cpDialog = screen.getByRole('dialog', { name: 'Cherry-pick commit' });
    await user.click(within(cpDialog).getByRole('checkbox', { name: /without committing/i }));
    await user.click(within(cpDialog).getByRole('button', { name: 'Cherry-pick' }));
    await waitFor(() =>
      expect(history.runCherryPick).toHaveBeenCalledWith({
        commitOid: mergeOid,
        noCommit: true,
        mainline: 1,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Revert' }));
    const revDialog = screen.getByRole('dialog', { name: 'Revert commit' });
    await user.selectOptions(within(revDialog).getByRole('combobox'), '2');
    await user.click(within(revDialog).getByRole('button', { name: 'Revert' }));
    await waitFor(() =>
      expect(history.runRevert).toHaveBeenCalledWith({
        commitOid: mergeOid,
        noCommit: false,
        mainline: 2,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Reset here…' }));
    const resetDialog = screen.getByRole('dialog', { name: 'Reset current branch' });
    await user.selectOptions(within(resetDialog).getByRole('combobox'), 'hard');
    expect(within(resetDialog).getByRole('alert')).toHaveTextContent(/permanently discards/i);
    await user.click(within(resetDialog).getByRole('button', { name: 'Reset' }));
    await waitFor(() =>
      expect(history.runReset).toHaveBeenCalledWith({
        target: mergeOid,
        mode: 'hard',
      }),
    );
  });

  it('shows a verified signature badge and popover details only when signed', async () => {
    const user = userEvent.setup();
    commitDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit,
        baseOid: parentOid,
        files: [],
      },
    });
    commitSignature.mockResolvedValueOnce({
      status: 'ok',
      data: {
        status: 'good',
        format: 'ssh',
        signer: 'alice@example.com',
        key: 'SHA256:abc',
        fingerprint: null,
        trustLevel: null,
        rawOutput: null,
      },
    });

    const { unmount } = renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    const badge = await screen.findByRole('button', { name: 'Verified' });
    await user.click(badge);
    expect(await screen.findByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByText('SSH')).toBeInTheDocument();
    expect(screen.getByText('SHA256:abc')).toBeInTheDocument();
    unmount();

    commitSignature.mockResolvedValueOnce({
      status: 'ok',
      data: {
        status: 'unsigned',
        format: null,
        signer: null,
        key: null,
        fingerprint: null,
        trustLevel: null,
        rawOutput: null,
      },
    });

    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    await screen.findByRole('heading', { name: 'Add feature' });
    expect(screen.queryByRole('button', { name: 'Verified' })).not.toBeInTheDocument();
  });

  it('exposes web links on the commit menu and non-deleted files', async () => {
    const user = userEvent.setup();
    const deletedDiff = makeFileDiff('old.txt', {
      status: 'deleted',
      side: 'commit',
      baseOid: parentOid,
      stateToken: `commit:${parentOid}`,
    });
    commitDiff.mockResolvedValue({
      status: 'ok',
      data: {
        commit,
        baseOid: parentOid,
        files: [notesDiff, deletedDiff],
      },
    });
    commitSignature.mockResolvedValue({
      status: 'ok',
      data: {
        status: 'unsigned',
        format: null,
        signer: null,
        key: null,
        fingerprint: null,
        trustLevel: null,
        rawOutput: null,
      },
    });
    openExternalUrl.mockResolvedValue({ status: 'ok', data: null });

    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail
          repoId="repo-1"
          oid={commit.oid}
          onSelectCommit={vi.fn()}
          webRemote={{
            provider: 'github',
            providerLabel: 'GitHub',
            host: 'github.com',
            repoPath: 'gmstyle/rametto',
            baseUrl: 'https://github.com/gmstyle/rametto',
          }}
        />
      </aside>,
    );

    await screen.findByRole('heading', { name: 'Add feature' });

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(
      `https://github.com/gmstyle/rametto/commit/${commit.oid}`,
    );

    fireEvent.contextMenu(screen.getByRole('button', { name: /notes\.txt/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open on GitHub' }));
    expect(openExternalUrl).toHaveBeenCalledWith(
      `https://github.com/gmstyle/rametto/blob/${commit.oid}/notes.txt`,
    );

    fireEvent.contextMenu(screen.getByRole('button', { name: /old\.txt/ }));
    expect(await screen.findByRole('menuitem', { name: 'Copy relative path' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Open on GitHub' })).not.toBeInTheDocument();
  });

  it('restores a file from the inspected commit and exports the commit patch', async () => {
    const user = userEvent.setup();
    commitDiff.mockResolvedValue({
      status: 'ok',
      data: { commit, baseOid: parentOid, files: [notesDiff] },
    });
    commitSignature.mockResolvedValue({
      status: 'ok',
      data: {
        status: 'unsigned',
        format: null,
        signer: null,
        key: null,
        fingerprint: null,
        trustLevel: null,
        rawOutput: null,
      },
    });
    restoreFileFromRevision.mockResolvedValue({ status: 'ok', data: null });
    exportPatch.mockResolvedValue({ status: 'ok', data: null });
    dialogMocks.save.mockResolvedValue('/tmp/1234567.patch');

    renderWithQueryClient(
      <aside aria-label="Details">
        <CommitDetail repoId="repo-1" oid={commit.oid} onSelectCommit={vi.fn()} />
      </aside>,
    );

    await screen.findByRole('heading', { name: 'Add feature' });

    fireEvent.contextMenu(screen.getByRole('button', { name: /notes\.txt/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Restore file to 1234567…' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore file from commit?' });
    await user.click(within(dialog).getByRole('button', { name: 'Restore file' }));
    await waitFor(() =>
      expect(restoreFileFromRevision).toHaveBeenCalledWith('repo-1', commit.oid, notesDiff.path),
    );
    expect(await screen.findByText('Restored notes.txt from 1234567.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export commit as .patch…' }));
    await waitFor(() =>
      expect(exportPatch).toHaveBeenCalledWith('repo-1', {
        source: { kind: 'commit', oid: commit.oid },
        destination: rawPathFromString('/tmp/1234567.patch'),
      }),
    );
    expect(await screen.findByText('Patch exported.')).toBeInTheDocument();
  });
});
