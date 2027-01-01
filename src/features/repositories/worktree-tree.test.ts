import { describe, expect, it } from 'vitest';

import { buildWorktreeTree, flattenVisibleTreeItems } from './worktree-tree';

describe('buildWorktreeTree', () => {
  it('keeps root files flat without wrapping them in a directory node', () => {
    const items = [{ pathDisplay: 'b.txt' }, { pathDisplay: 'a.txt' }];
    const tree = buildWorktreeTree(items);
    expect(tree).toEqual([
      { kind: 'file', label: 'a.txt', item: items[1] },
      { kind: 'file', label: 'b.txt', item: items[0] },
    ]);
  });

  it('compacts single-child directory chains and aggregates descendant items', () => {
    const items = [
      { pathDisplay: 'src/features/repo/a.ts' },
      { pathDisplay: 'src/features/repo/b.ts' },
      { pathDisplay: 'README.md' },
    ];
    const tree = buildWorktreeTree(items);
    expect(tree).toHaveLength(2);
    expect(tree[0]).toMatchObject({
      kind: 'dir',
      name: 'src/features/repo',
      path: 'src/features/repo',
      items: [items[0], items[1]],
    });
    if (tree[0]?.kind === 'dir') {
      expect(
        tree[0].children.map((child) => (child.kind === 'file' ? child.label : child.name)),
      ).toEqual(['a.ts', 'b.ts']);
    }
    expect(tree[1]).toEqual({ kind: 'file', label: 'README.md', item: items[2] });
  });

  it('flattens only visible items when a directory is collapsed', () => {
    const items = [
      { pathDisplay: 'src/a.ts' },
      { pathDisplay: 'src/sub/b.ts' },
      { pathDisplay: 'README.md' },
    ];
    const tree = buildWorktreeTree(items);
    expect(flattenVisibleTreeItems(tree, () => false).map((item) => item.pathDisplay)).toEqual([
      'src/sub/b.ts',
      'src/a.ts',
      'README.md',
    ]);
    expect(
      flattenVisibleTreeItems(tree, (dirPath) => dirPath === 'src/sub').map(
        (item) => item.pathDisplay,
      ),
    ).toEqual(['src/a.ts', 'README.md']);
    expect(
      flattenVisibleTreeItems(tree, (dirPath) => dirPath === 'src').map((item) => item.pathDisplay),
    ).toEqual(['README.md']);
  });
});
