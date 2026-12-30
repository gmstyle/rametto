import type { BundledLanguage, BundledTheme, ThemedToken } from 'shiki';

import type { DiffLineDto_Serialize, FileDiffDto_Serialize } from '@/lib/bindings';

/** Maximum diff payload size eligible for syntax highlighting (ADR 0009). */
export const HIGHLIGHT_MAX_BYTES = 512 * 1024;
/** Maximum single-line length eligible for syntax highlighting (ADR 0009). */
export const HIGHLIGHT_MAX_LINE_CHARS = 2_000;

const languageByExtension: Record<string, BundledLanguage> = {
  c: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  css: 'css',
  go: 'go',
  h: 'c',
  hpp: 'cpp',
  html: 'html',
  java: 'java',
  js: 'javascript',
  json: 'json',
  jsonc: 'jsonc',
  jsx: 'jsx',
  md: 'markdown',
  mjs: 'javascript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'bash',
  sql: 'sql',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'tsx',
  vue: 'vue',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
};

/** Maps a file path to a bundled Shiki language when recognized. */
export function languageForPath(path: string): BundledLanguage | null {
  const name = path.toLowerCase();
  const base = name.slice(name.lastIndexOf('/') + 1);
  if (base === 'dockerfile') {
    return 'dockerfile';
  }
  if (base === 'makefile') {
    return 'makefile';
  }
  const dot = base.lastIndexOf('.');
  if (dot < 0) {
    return null;
  }
  return languageByExtension[base.slice(dot + 1)] ?? null;
}

/** Returns whether a file is small and textual enough to highlight. */
export function canHighlightFile(file: FileDiffDto_Serialize): boolean {
  if (file.isBinary || file.truncated || file.encodingLossy) {
    return false;
  }
  const encoder = new TextEncoder();
  let totalBytes = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.content.length > HIGHLIGHT_MAX_LINE_CHARS) {
        return false;
      }
      totalBytes += encoder.encode(line.content).length + 1;
      if (totalBytes > HIGHLIGHT_MAX_BYTES) {
        return false;
      }
    }
  }
  return true;
}

/** Highlights only the provided visible diff lines for one file. */
export async function highlightLines(
  file: FileDiffDto_Serialize,
  lines: readonly DiffLineDto_Serialize[],
  theme: 'light' | 'dark',
): Promise<Map<string, ThemedToken[]>> {
  const language = languageForPath(file.path.display);
  if (!language || !canHighlightFile(file) || lines.length === 0) {
    return new Map();
  }
  const code = lines.map((line) => line.content).join('\n');
  const shikiTheme: BundledTheme = theme === 'dark' ? 'github-dark' : 'github-light';
  const { getSingletonHighlighter } = await import('shiki');
  const highlighter = await getSingletonHighlighter({
    themes: [shikiTheme],
    langs: [language],
  });
  const result = highlighter.codeToTokens(code, { lang: language, theme: shikiTheme });
  const tokensByLine = new Map<string, ThemedToken[]>();
  lines.forEach((line, index) => {
    tokensByLine.set(line.id, result.tokens[index] ?? []);
  });
  return tokensByLine;
}

/** Highlights plain source lines (e.g. git blame) respecting size and line-length bounds. */
export async function highlightPlainLines(
  pathDisplay: string,
  lines: readonly { id: string; content: string }[],
  theme: 'light' | 'dark',
): Promise<Map<string, ThemedToken[]>> {
  const language = languageForPath(pathDisplay);
  if (!language || lines.length === 0) {
    return new Map();
  }
  const encoder = new TextEncoder();
  let totalBytes = 0;
  for (const line of lines) {
    if (line.content.length > HIGHLIGHT_MAX_LINE_CHARS) {
      return new Map();
    }
    totalBytes += encoder.encode(line.content).length + 1;
    if (totalBytes > HIGHLIGHT_MAX_BYTES) {
      return new Map();
    }
  }
  const code = lines.map((line) => line.content).join('\n');
  const shikiTheme: BundledTheme = theme === 'dark' ? 'github-dark' : 'github-light';
  const { getSingletonHighlighter } = await import('shiki');
  const highlighter = await getSingletonHighlighter({
    themes: [shikiTheme],
    langs: [language],
  });
  const result = highlighter.codeToTokens(code, { lang: language, theme: shikiTheme });
  const tokensByLine = new Map<string, ThemedToken[]>();
  lines.forEach((line, index) => {
    tokensByLine.set(line.id, result.tokens[index] ?? []);
  });
  return tokensByLine;
}
