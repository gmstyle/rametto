/** Suggested ignore patterns derived from a repository-relative untracked file path. */
export interface IgnoreSuggestions {
  /** Root-anchored pattern matching the exact file (e.g. `/src/app.log`). */
  filePattern: string;
  /** Basename label shown in menus (e.g. `app.log`). */
  fileName: string;
  /** File extension without leading dot, or `null` for dotfiles/extensionless files. */
  extension: string | null;
  /** Wildcard extension pattern (e.g. `*.log`), or `null` when unavailable. */
  extensionPattern: string | null;
  /** Parent directory display path (e.g. `src/logs`), or `null` for root files. */
  folderDisplay: string | null;
  /** Root-anchored folder pattern (e.g. `/src/logs/`), or `null` for root files. */
  folderPattern: string | null;
}

/** Builds root-anchored `.gitignore` / `.git/info/exclude` suggestions for a file path. */
export function buildIgnoreSuggestions(pathDisplay: string): IgnoreSuggestions {
  const clean = pathDisplay.replace(/^\/+|\/+$/g, '');
  const lastSlash = clean.lastIndexOf('/');
  const fileName = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const folderDisplay = lastSlash > 0 ? clean.slice(0, lastSlash) : null;
  const lastDot = fileName.lastIndexOf('.');
  const extension =
    lastDot > 0 && lastDot < fileName.length - 1 ? fileName.slice(lastDot + 1) : null;

  return {
    filePattern: `/${clean}`,
    fileName,
    extension,
    extensionPattern: extension ? `*.${extension}` : null,
    folderDisplay,
    folderPattern: folderDisplay ? `/${folderDisplay}/` : null,
  };
}

/** Builds a root-anchored ignore pattern for a directory path. */
export function buildFolderIgnorePattern(folderPath: string): string {
  const clean = folderPath.replace(/^\/+|\/+$/g, '');
  return `/${clean}/`;
}
