/** Directory node in a hierarchical working-tree file list. */
export interface WorktreeDirNode<T> {
  kind: 'dir';
  /** Compacted directory display name (e.g. `src/features`). */
  name: string;
  /** Full repository-relative directory path (e.g. `src/features`). */
  path: string;
  /** Direct child directories and files, directories sorted before files. */
  children: WorktreeTreeNode<T>[];
  /** All descendant items inside this directory (for folder-level actions). */
  items: T[];
}

/** Leaf file node in a hierarchical working-tree file list. */
export interface WorktreeFileNode<T> {
  kind: 'file';
  /** File basename shown inside its parent folder. */
  label: string;
  /** Original working-tree item. */
  item: T;
}

/** Node in a hierarchical working-tree file tree. */
export type WorktreeTreeNode<T> = WorktreeDirNode<T> | WorktreeFileNode<T>;

interface MutableDir<T> {
  name: string;
  path: string;
  dirs: Map<string, MutableDir<T>>;
  files: WorktreeFileNode<T>[];
  items: T[];
}

function finalizeDir<T>(dir: MutableDir<T>): WorktreeDirNode<T> {
  let current = dir;
  let name = dir.name;

  // Compact single-child directory chains (`a/b/c` when there are no direct files).
  while (current.files.length === 0 && current.dirs.size === 1) {
    const [onlyChild] = current.dirs.values();
    if (!onlyChild) {
      break;
    }
    name = `${name}/${onlyChild.name}`;
    current = onlyChild;
  }

  const childDirs = [...current.dirs.values()]
    .map(finalizeDir)
    .sort((a, b) => a.name.localeCompare(b.name));
  const childFiles = [...current.files].sort((a, b) => a.label.localeCompare(b.label));

  return {
    kind: 'dir',
    name,
    path: current.path,
    children: [...childDirs, ...childFiles],
    items: current.items,
  };
}

/** Builds a compacted hierarchical directory tree for working-tree items. */
export function buildWorktreeTree<T extends { pathDisplay: string }>(
  items: readonly T[],
): WorktreeTreeNode<T>[] {
  const root: MutableDir<T> = {
    name: '',
    path: '',
    dirs: new Map(),
    files: [],
    items: [],
  };

  for (const item of items) {
    const segments = item.pathDisplay.split('/').filter(Boolean);
    if (segments.length <= 1) {
      root.files.push({
        kind: 'file',
        label: segments[0] ?? item.pathDisplay,
        item,
      });
      continue;
    }

    let current = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      const nextPath = current.path ? `${current.path}/${seg}` : seg;
      let child = current.dirs.get(seg);
      if (!child) {
        child = {
          name: seg,
          path: nextPath,
          dirs: new Map(),
          files: [],
          items: [],
        };
        current.dirs.set(seg, child);
      }
      child.items.push(item);
      current = child;
    }
    current.files.push({
      kind: 'file',
      label: segments[segments.length - 1]!,
      item,
    });
  }

  const topDirs = [...root.dirs.values()]
    .map(finalizeDir)
    .sort((a, b) => a.name.localeCompare(b.name));
  const topFiles = [...root.files].sort((a, b) => a.label.localeCompare(b.label));

  return [...topDirs, ...topFiles];
}

/** Flattens visible tree items in display order, skipping children of collapsed folders. */
export function flattenVisibleTreeItems<T>(
  nodes: readonly WorktreeTreeNode<T>[],
  isCollapsed: (dirPath: string) => boolean,
): T[] {
  const out: T[] = [];
  for (const node of nodes) {
    if (node.kind === 'file') {
      out.push(node.item);
    } else if (!isCollapsed(node.path)) {
      out.push(...flattenVisibleTreeItems(node.children, isCollapsed));
    }
  }
  return out;
}
