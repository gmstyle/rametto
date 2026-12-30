/** Derives a safe default repository folder name from a Git remote URL or path. */
export function deriveRepoNameFromUrl(url: string): string {
  const trimmed = url.trim().replace(/[\\/]+$/, '');
  if (trimmed.length === 0) {
    return '';
  }
  const withoutGit = trimmed.endsWith('.git') ? trimmed.slice(0, -4) : trimmed;
  const lastSlash = Math.max(withoutGit.lastIndexOf('/'), withoutGit.lastIndexOf('\\'));
  const afterSlash = lastSlash >= 0 ? withoutGit.slice(lastSlash + 1) : withoutGit;
  const afterColon = afterSlash.includes(':')
    ? (afterSlash.slice(afterSlash.lastIndexOf(':') + 1) ?? '')
    : afterSlash;
  return afterColon.trim();
}

/** Joins a parent directory path and a folder name using a clean separator. */
export function joinRepositoryPath(parentDir: string, folderName: string): string {
  const cleanParent = parentDir.trim().replace(/[\\/]+$/, '');
  const cleanFolder = folderName.trim().replace(/^[\\/]+/, '');
  if (cleanParent.length === 0) {
    return cleanFolder;
  }
  if (cleanFolder.length === 0) {
    return cleanParent;
  }
  return `${cleanParent}/${cleanFolder}`;
}
