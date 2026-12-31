import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import DiffViewer from './DiffViewer';
import { makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';

describe('DiffViewer', () => {
  it('renders unified lines with numbers, hunk headers, markers and no-newline marker', async () => {
    const user = userEvent.setup();
    const file = makeFileDiff('notes.txt', {
      hunks: [
        makeHunk(
          [
            makeDiffLine('line-1', 'context', 'unchanged', { oldLine: 4, newLine: 4 }),
            makeDiffLine('line-2', 'deletion', 'old value', { oldLine: 5, newLine: null }),
            makeDiffLine('line-3', 'addition', 'new value', { oldLine: null, newLine: 5 }),
            makeDiffLine('line-4', 'addition', 'last line', {
              oldLine: null,
              newLine: 6,
              noNewlineAtEof: true,
            }),
          ],
          { id: 'hunk-1', header: '@@ -4,2 +4,3 @@' },
        ),
      ],
    });

    render(<DiffViewer file={file} />);

    expect(screen.getByText('Modified')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    const unified = screen.getByRole('table', { name: 'Unified diff' });
    expect(within(unified).getByText('@@ -4,2 +4,3 @@')).toBeInTheDocument();
    expect(within(unified).getByText('unchanged')).toBeInTheDocument();
    expect(within(unified).getByText('old value')).toBeInTheDocument();
    expect(within(unified).getByText('new value')).toBeInTheDocument();
    expect(within(unified).getByText('No newline at end of file')).toBeInTheDocument();

    const deletionRow = within(unified).getByText('old value').closest('tr');
    const additionRow = within(unified).getByText('new value').closest('tr');
    expect(deletionRow).toHaveTextContent('5');
    expect(deletionRow).toHaveTextContent('−');
    expect(additionRow).toHaveTextContent('5');
    expect(additionRow).toHaveTextContent('+');
    const contextRow = within(unified).getByText('unchanged').closest('tr');
    expect(contextRow).toHaveTextContent('4');

    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Side by side' }));

    const sideBySide = screen.getByRole('table', { name: 'Side-by-side diff' });
    expect(within(sideBySide).getByText('Old')).toBeInTheDocument();
    expect(within(sideBySide).getByText('New')).toBeInTheDocument();
    expect(within(sideBySide).getByText('old value')).toBeInTheDocument();
    expect(within(sideBySide).getByText('new value')).toBeInTheDocument();
    expect(within(sideBySide).getByText('No newline at end of file')).toBeInTheDocument();
    expect(within(sideBySide).getAllByText('@@ -4,2 +4,3 @@')).toHaveLength(1);
  });

  it('virtualizes long diffs so off-screen rows are not rendered', () => {
    const lines = Array.from({ length: 200 }, (_, index) =>
      makeDiffLine(`line-${String(index)}`, 'context', `line ${String(index).padStart(3, '0')}`, {
        oldLine: index + 1,
        newLine: index + 1,
      }),
    );
    render(<DiffViewer file={makeFileDiff('long.txt', { hunks: [makeHunk(lines)] })} />);

    expect(screen.getByText('line 000')).toBeInTheDocument();
    expect(screen.queryByText('line 150')).not.toBeInTheDocument();
  });

  it('shows binary, truncated, lossy and empty notices', () => {
    const { rerender } = render(
      <DiffViewer
        file={makeFileDiff('image.png', { isBinary: true, hunks: [], encodingLossy: false })}
      />,
    );
    expect(screen.getByText('Binary file: no textual diff is shown.')).toBeInTheDocument();
    expect(screen.queryByText('No textual changes to show.')).not.toBeInTheDocument();

    rerender(
      <DiffViewer
        file={makeFileDiff('large.log', {
          truncated: true,
          totalLines: 4_999,
          encodingLossy: true,
          hunks: [
            makeHunk(
              [makeDiffLine('line-1', 'context', 'first line', { oldLine: 1, newLine: 1 })],
              {
                id: 'hunk-truncated',
              },
            ),
          ],
        })}
      />,
    );
    expect(screen.getByText('Diff truncated: showing 1 of 4999 lines.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Some characters could not be decoded and are shown as replacement characters.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('first line')).toBeInTheDocument();

    rerender(
      <DiffViewer
        file={makeFileDiff('large-unknown.log', {
          truncated: true,
          totalLines: null,
          hunks: [],
        })}
      />,
    );
    expect(
      screen.getByText('Diff truncated because it exceeds the display limits.'),
    ).toBeInTheDocument();

    rerender(<DiffViewer file={makeFileDiff('empty.txt', { hunks: [] })} />);
    expect(screen.getByText('No textual changes to show.')).toBeInTheDocument();

    rerender(
      <DiffViewer
        file={makeFileDiff('renamed.txt', {
          status: 'renamed',
          oldPath: { display: 'original.txt', bytesBase64: 'b64:original.txt' },
          hunks: [],
        })}
      />,
    );
    expect(screen.getByText('Renamed')).toBeInTheDocument();
    expect(screen.getByText('← original.txt')).toBeInTheDocument();
  });

  it('renders multiple change blocks inside one side-by-side hunk without duplicate keys', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const file = makeFileDiff('multi.txt', {
      hunks: [
        makeHunk(
          [
            makeDiffLine('l1', 'deletion', 'old a', { oldLine: 1, newLine: null }),
            makeDiffLine('l2', 'addition', 'new a', { oldLine: null, newLine: 1 }),
            makeDiffLine('l3', 'context', 'middle', { oldLine: 2, newLine: 2 }),
            makeDiffLine('l4', 'deletion', 'old b', { oldLine: 3, newLine: null }),
            makeDiffLine('l5', 'addition', 'new b', { oldLine: null, newLine: 3 }),
          ],
          { id: 'hunk-multi', header: '@@ -1,3 +1,3 @@' },
        ),
      ],
    });

    render(<DiffViewer file={file} />);
    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Side by side' }));

    const table = screen.getByRole('table', { name: 'Side-by-side diff' });
    expect(within(table).getByText('old a')).toBeInTheDocument();
    expect(within(table).getByText('new a')).toBeInTheDocument();
    expect(within(table).getByText('old b')).toBeInTheDocument();
    expect(within(table).getByText('new b')).toBeInTheDocument();
    expect(errorSpy.mock.calls.some((args) => String(args[0]).includes('same key'))).toBe(false);
    errorSpy.mockRestore();
  });

  it('renders a load full diff action for truncated diffs', async () => {
    const user = userEvent.setup();
    const onLoadFullDiff = vi.fn();
    render(
      <DiffViewer
        file={makeFileDiff('big.txt', {
          truncated: true,
          totalLines: 100,
          hunks: [makeHunk([makeDiffLine('l1', 'context', 'first', { oldLine: 1, newLine: 1 })])],
        })}
        onLoadFullDiff={onLoadFullDiff}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Load full diff' }));
    expect(onLoadFullDiff).toHaveBeenCalledTimes(1);
  });

  it('uses explicit colgroup with horizontal scroll by default and toggles Wrap mode', async () => {
    const user = userEvent.setup();
    render(
      <DiffViewer
        file={makeFileDiff('wide.ts', {
          hunks: [
            makeHunk([
              makeDiffLine('l1', 'context', 'const veryLongLine = "abcdef".repeat(20);', {
                oldLine: 1,
                newLine: 1,
              }),
            ]),
          ],
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Side by side' }));
    const table = screen.getByRole('table', { name: 'Side-by-side diff' });
    expect(table.querySelector('colgroup')).not.toBeNull();
    expect(table.className).toContain('w-max');
    expect(table.className).not.toContain('table-fixed');

    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Wrap' }));

    expect(table.className).toContain('table-fixed');
    expect(within(table).getAllByText('const veryLongLine = "abcdef".repeat(20);')[0]).toHaveClass(
      'whitespace-pre-wrap',
    );
  });

  it('exposes file history and blame actions in the diff menu when provided', async () => {
    const user = userEvent.setup();
    const onOpenFileHistory = vi.fn();
    const onOpenFileBlame = vi.fn();
    render(
      <DiffViewer
        file={makeFileDiff('app.ts', {
          hunks: [
            makeHunk([makeDiffLine('l1', 'context', 'const x = 1;', { oldLine: 1, newLine: 1 })]),
          ],
        })}
        onOpenFileHistory={onOpenFileHistory}
        onOpenFileBlame={onOpenFileBlame}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'File history…' }));
    expect(onOpenFileHistory).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Diff layout' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Blame…' }));
    expect(onOpenFileBlame).toHaveBeenCalledTimes(1);
  });
});
