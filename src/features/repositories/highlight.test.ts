import { describe, expect, it, vi } from 'vitest';

import { canHighlightFile, highlightLines, languageForPath } from './highlight';
import { makeDiffLine, makeFileDiff, makeHunk } from '@/test/fixtures';

const shikiMocks = vi.hoisted(() => ({
  getSingletonHighlighter: vi.fn(),
}));

vi.mock('shiki', () => ({
  getSingletonHighlighter: shikiMocks.getSingletonHighlighter,
}));

describe('diff syntax highlighting thresholds', () => {
  it('maps known file names and extensions to languages', () => {
    expect(languageForPath('src/App.tsx')).toBe('tsx');
    expect(languageForPath('src/main.ts')).toBe('typescript');
    expect(languageForPath('Dockerfile')).toBe('dockerfile');
    expect(languageForPath('Makefile')).toBe('makefile');
    expect(languageForPath('README.unknown')).toBeNull();
    expect(languageForPath('LICENSE')).toBeNull();
  });

  it('disables highlighting for binary, truncated, lossy, oversized and long-line diffs', () => {
    expect(canHighlightFile(makeFileDiff('a.ts'))).toBe(true);
    expect(canHighlightFile(makeFileDiff('a.ts', { isBinary: true }))).toBe(false);
    expect(canHighlightFile(makeFileDiff('a.ts', { truncated: true }))).toBe(false);
    expect(canHighlightFile(makeFileDiff('a.ts', { encodingLossy: true }))).toBe(false);
    expect(
      canHighlightFile(
        makeFileDiff('long.ts', {
          hunks: [makeHunk([makeDiffLine('line-1', 'context', 'x'.repeat(2_001))])],
        }),
      ),
    ).toBe(false);
    const largeLine = 'x'.repeat(2_000);
    expect(
      canHighlightFile(
        makeFileDiff('large.ts', {
          hunks: [
            makeHunk(
              Array.from({ length: 270 }, (_, index) =>
                makeDiffLine(`line-${String(index)}`, 'context', largeLine),
              ),
            ),
          ],
        }),
      ),
    ).toBe(false);
  });

  it('highlights only the requested visible lines and keys tokens by line id', async () => {
    const codeToTokens = vi.fn().mockReturnValue({
      tokens: [[{ content: 'const', color: '#000' }], [{ content: 'x', color: '#111' }]],
    });
    shikiMocks.getSingletonHighlighter.mockResolvedValue({ codeToTokens });

    const lineA = makeDiffLine('line-a', 'context', 'const');
    const lineB = makeDiffLine('line-b', 'addition', 'x');
    const lineC = makeDiffLine('line-c', 'context', 'const offscreen = true;');
    const file = makeFileDiff('src/example.ts', {
      hunks: [makeHunk([lineA, lineB, lineC])],
    });

    const tokens = await highlightLines(file, [lineA, lineB], 'dark');

    expect(shikiMocks.getSingletonHighlighter).toHaveBeenCalledWith({
      themes: ['github-dark'],
      langs: ['typescript'],
    });
    expect(codeToTokens).toHaveBeenCalledWith('const\nx', {
      lang: 'typescript',
      theme: 'github-dark',
    });
    expect(codeToTokens).not.toHaveBeenCalledWith(
      expect.stringContaining('offscreen'),
      expect.anything(),
    );
    expect(tokens.get('line-a')).toEqual([{ content: 'const', color: '#000' }]);
    expect(tokens.get('line-b')).toEqual([{ content: 'x', color: '#111' }]);
    expect(tokens.has('line-c')).toBe(false);
  });

  it('returns no tokens for unknown languages, empty lines or ineligible files', async () => {
    shikiMocks.getSingletonHighlighter.mockClear();
    const line = makeDiffLine('line-a', 'context', 'const');
    expect(await highlightLines(makeFileDiff('notes.txt'), [line], 'light')).toEqual(new Map());
    expect(await highlightLines(makeFileDiff('src/empty.ts'), [], 'light')).toEqual(new Map());
    expect(
      await highlightLines(makeFileDiff('src/big.ts', { truncated: true }), [line], 'light'),
    ).toEqual(new Map());
    expect(shikiMocks.getSingletonHighlighter).not.toHaveBeenCalled();
  });
});
