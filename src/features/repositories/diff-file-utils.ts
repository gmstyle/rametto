import type { FileChangeKindDto, FileDiffDto_Serialize } from '@/lib/bindings';

/** Short single-letter status badge label for a changed file. */
export function statusLetter(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'typeChange':
      return 'T';
    case 'modified':
      return 'M';
    default:
      return '?';
  }
}

/** Semantic text color class for a changed-file status letter. */
export function statusLetterClass(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'text-diff-addition-foreground';
    case 'deleted':
      return 'text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'text-warning';
    default:
      return 'text-muted-foreground';
  }
}

/** Counts added and deleted lines across a file diff's retained hunks. */
export function fileStats(file: FileDiffDto_Serialize): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'addition') {
        added += 1;
      } else if (line.kind === 'deletion') {
        deleted += 1;
      }
    }
  }
  return { added, deleted };
}

/** Groups changed files by parent directory preserving insertion order. */
export function groupFilesByDirectory(
  files: readonly FileDiffDto_Serialize[],
): [string, { file: FileDiffDto_Serialize; label: string }[]][] {
  const groups = new Map<string, { file: FileDiffDto_Serialize; label: string }[]>();
  for (const file of files) {
    const slash = file.path.display.lastIndexOf('/');
    const dir = slash > 0 ? file.path.display.slice(0, slash) : '.';
    const label = slash > 0 ? file.path.display.slice(slash + 1) : file.path.display;
    const list = groups.get(dir);
    if (list) {
      list.push({ file, label });
    } else {
      groups.set(dir, [{ file, label }]);
    }
  }
  return [...groups.entries()];
}
