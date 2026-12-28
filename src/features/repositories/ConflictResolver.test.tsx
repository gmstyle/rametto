import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commands } from '@/lib/bindings';
import { rawPath } from '@/test/fixtures';
import { renderWithQueryClient } from '@/test/utils';

import { ConflictResolver } from './ConflictResolver';

vi.mock('@/lib/bindings', () => ({
  commands: {
    conflictFile: vi.fn(),
    resolveConflict: vi.fn(),
  },
}));

const conflictFile = vi.mocked(commands.conflictFile);
const resolveConflict = vi.mocked(commands.resolveConflict);

const targetPath = rawPath('shared.txt');

describe('ConflictResolver', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveConflict.mockResolvedValue({ status: 'ok', data: null });
  });

  it('renders three-way stages, hunk controls, and saves custom merged text', async () => {
    const user = userEvent.setup();
    conflictFile.mockResolvedValue({
      status: 'ok',
      data: {
        path: targetPath,
        kind: 'bothModified',
        base: {
          oid: '111',
          mode: 0o100644,
          content: 'base line\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 10,
        },
        ours: {
          oid: '222',
          mode: 0o100644,
          content: 'ours line\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 10,
        },
        theirs: {
          oid: '333',
          mode: 0o100644,
          content: 'theirs line\n',
          isBinary: false,
          encodingLossy: false,
          truncated: false,
          byteLen: 12,
        },
        workingTree: '<<<<<<< HEAD\nours line\n=======\ntheirs line\n>>>>>>> feature\n',
        workingTreeExists: true,
        workingTreeIsBinary: false,
        workingTreeEncodingLossy: false,
        workingTreeTruncated: false,
        workingTreeByteLen: 60,
        hasConflictMarkers: true,
        hunks: [
          {
            id: 'conflict-0',
            startLine: 1,
            endLine: 5,
            oursLabel: 'HEAD',
            theirsLabel: 'feature',
            oursLines: ['ours line'],
            baseLines: null,
            theirsLines: ['theirs line'],
          },
        ],
      },
    });

    renderWithQueryClient(<ConflictResolver repoId="repo-1" path={targetPath} />);

    expect(await screen.findByText('Both modified')).toBeInTheDocument();
    expect(screen.getByText('base line')).toBeInTheDocument();
    expect(screen.getByText('ours line')).toBeInTheDocument();
    expect(screen.getByText('theirs line')).toBeInTheDocument();
    expect(screen.getByText('1 conflict marker remaining')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Accept Both' }));
    expect(screen.getByText('No conflict markers detected.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save & Mark Resolved' }));
    await waitFor(() => {
      expect(resolveConflict).toHaveBeenCalledWith('repo-1', {
        path: targetPath,
        resolution: 'customContent',
        content: 'ours line\ntheirs line\n',
      });
    });
  });

  it('supports binary conflict notice and Use Ours / Use Theirs actions', async () => {
    const user = userEvent.setup();
    conflictFile.mockResolvedValue({
      status: 'ok',
      data: {
        path: targetPath,
        kind: 'bothModified',
        base: null,
        ours: {
          oid: '222',
          mode: 0o100644,
          content: null,
          isBinary: true,
          encodingLossy: false,
          truncated: false,
          byteLen: 100,
        },
        theirs: {
          oid: '333',
          mode: 0o100644,
          content: null,
          isBinary: true,
          encodingLossy: false,
          truncated: false,
          byteLen: 100,
        },
        workingTree: null,
        workingTreeExists: true,
        workingTreeIsBinary: true,
        workingTreeEncodingLossy: false,
        workingTreeTruncated: false,
        workingTreeByteLen: 100,
        hasConflictMarkers: false,
        hunks: [],
      },
    });

    renderWithQueryClient(<ConflictResolver repoId="repo-1" path={targetPath} />);

    expect(await screen.findAllByText(/This file is binary or non-text/)).not.toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Use Theirs' }));
    await waitFor(() => {
      expect(resolveConflict).toHaveBeenCalledWith('repo-1', {
        path: targetPath,
        resolution: 'theirs',
        content: null,
      });
    });
  });

  it('keeps hunk cards in sync when resolving a multi-hunk conflict sequentially', async () => {
    const user = userEvent.setup();
    conflictFile.mockResolvedValue({
      status: 'ok',
      data: {
        path: targetPath,
        kind: 'bothModified',
        base: null,
        ours: null,
        theirs: null,
        workingTree:
          '<<<<<<< HEAD\na1\n=======\nb1\n>>>>>>> feature\nmid\n<<<<<<< HEAD\na2\n=======\nb2\n>>>>>>> feature\n',
        workingTreeExists: true,
        workingTreeIsBinary: false,
        workingTreeEncodingLossy: false,
        workingTreeTruncated: false,
        workingTreeByteLen: 90,
        hasConflictMarkers: true,
        hunks: [
          {
            id: 'conflict-0',
            startLine: 1,
            endLine: 5,
            oursLabel: 'HEAD',
            theirsLabel: 'feature',
            oursLines: ['a1'],
            baseLines: null,
            theirsLines: ['b1'],
          },
          {
            id: 'conflict-1',
            startLine: 7,
            endLine: 11,
            oursLabel: 'HEAD',
            theirsLabel: 'feature',
            oursLines: ['a2'],
            baseLines: null,
            theirsLines: ['b2'],
          },
        ],
      },
    });

    renderWithQueryClient(<ConflictResolver repoId="repo-1" path={targetPath} />);

    expect(await screen.findByText('2 conflict markers remaining')).toBeInTheDocument();
    const acceptOursButtons = screen.getAllByRole('button', { name: 'Accept Ours' });
    await user.click(acceptOursButtons[0]!);

    expect(screen.getByText('1 conflict marker remaining')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Accept Theirs' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Accept Theirs' }));

    expect(screen.getByText('No conflict markers detected.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save & Mark Resolved' }));
    await waitFor(() => {
      expect(resolveConflict).toHaveBeenCalledWith('repo-1', {
        path: targetPath,
        resolution: 'customContent',
        content: 'a1\nmid\nb2\n',
      });
    });
  });
});
