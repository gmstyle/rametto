import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, History, MoreHorizontal, Users, WrapText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ActionMenu, type MenuEntry } from '@/components/ui/menu';
import type {
  DiffHunkDto_Serialize,
  DiffLineDto_Serialize,
  FileChangeKindDto,
  FileDiffDto_Serialize,
} from '@/lib/bindings';
import { cn } from '@/lib/utils';

import { canHighlightFile, highlightLines, languageForPath } from './highlight';
import { usePreferencesContext } from '../settings/preferences-context';
import type { ThemedToken } from 'shiki';

/** Staging actions rendered inline on hunks and changed lines. */
export interface DiffStagingActions {
  /** Whether the buttons stage or unstage changes. */
  mode: 'stage' | 'unstage';
  /** Disables actions while a mutation is pending. */
  disabled?: boolean;
  /** Applies a whole hunk. */
  onHunk: (hunkId: string) => void;
  /** Applies one changed line inside a hunk. */
  onLine: (hunkId: string, line: DiffLineDto_Serialize) => void;
}

interface DiffViewerProps {
  /** File diff to render. */
  file: FileDiffDto_Serialize;
  /** Optional staging controls rendered in the diff table. */
  actions?: DiffStagingActions;
  /** Optional handler to load the full diff when the preview is truncated. */
  onLoadFullDiff?: () => void;
  /** Whether a full-diff load is currently in flight. */
  loadingFullDiff?: boolean;
  /** Localized error text shown if loading the full diff failed. */
  fullDiffError?: string | null;
  /** Optional handler to open file history for this diff's file. */
  onOpenFileHistory?: () => void;
  /** Optional handler to open git blame for this diff's file. */
  onOpenFileBlame?: () => void;
}

type DiffLayout = 'unified' | 'sideBySide';

const statusLabelKeys = {
  added: 'fileStatus.added',
  modified: 'fileStatus.modified',
  deleted: 'fileStatus.deleted',
  renamed: 'fileStatus.renamed',
  copied: 'fileStatus.copied',
  typeChange: 'fileStatus.typeChange',
  other: 'fileStatus.other',
} as const satisfies Record<FileChangeKindDto, string>;

function markerFor(kind: DiffLineDto_Serialize['kind']): string {
  switch (kind) {
    case 'addition':
      return '+';
    case 'deletion':
      return '−';
    case 'context':
      return ' ';
  }
}

function lineRowClass(kind: DiffLineDto_Serialize['kind']): string {
  switch (kind) {
    case 'addition':
      return 'bg-diff-addition-bg text-diff-addition-foreground';
    case 'deletion':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'context':
      return '';
  }
}

function statusBadgeClass(status: FileChangeKindDto): string {
  switch (status) {
    case 'added':
      return 'bg-diff-addition-bg text-diff-addition-foreground';
    case 'deleted':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'bg-diff-notice-bg text-diff-notice-foreground';
    default:
      return 'bg-surface-muted text-muted-foreground';
  }
}

interface HunkRow {
  kind: 'hunk';
  key: string;
  hunkId: string;
  header: string;
}

interface UnifiedLineRow {
  kind: 'unifiedLine';
  key: string;
  hunkId: string;
  line: DiffLineDto_Serialize;
}

interface NoNewlineRow {
  kind: 'noNewline';
  key: string;
  hunkId: string;
  line: DiffLineDto_Serialize;
}

interface SideBySideRow {
  kind: 'sideBySideLine';
  key: string;
  hunkId: string;
  left?: DiffLineDto_Serialize;
  right?: DiffLineDto_Serialize;
}

type DiffRow = HunkRow | UnifiedLineRow | NoNewlineRow | SideBySideRow;

function buildUnifiedRows(hunks: DiffHunkDto_Serialize[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const hunk of hunks) {
    rows.push({ kind: 'hunk', key: `hunk:${hunk.id}`, hunkId: hunk.id, header: hunk.header });
    for (const line of hunk.lines) {
      rows.push({
        kind: 'unifiedLine',
        key: `line:${line.id}`,
        hunkId: hunk.id,
        line,
      });
      if (line.noNewlineAtEof) {
        rows.push({
          kind: 'noNewline',
          key: `no-newline:${line.id}`,
          hunkId: hunk.id,
          line,
        });
      }
    }
  }
  return rows;
}

function buildSideBySideRows(hunks: DiffHunkDto_Serialize[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const hunk of hunks) {
    rows.push({ kind: 'hunk', key: `hunk:${hunk.id}`, hunkId: hunk.id, header: hunk.header });
    let index = 0;
    while (index < hunk.lines.length) {
      const line = hunk.lines[index];
      if (!line) {
        break;
      }
      if (line.kind === 'context') {
        rows.push({
          kind: 'sideBySideLine',
          key: `ctx:${line.id}`,
          hunkId: hunk.id,
          left: line,
          right: line,
        });
        index += 1;
        continue;
      }
      const blockStart = index;
      const deletions: DiffLineDto_Serialize[] = [];
      const additions: DiffLineDto_Serialize[] = [];
      while (hunk.lines[index]?.kind === 'deletion') {
        const deleted = hunk.lines[index];
        if (deleted) {
          deletions.push(deleted);
        }
        index += 1;
      }
      while (hunk.lines[index]?.kind === 'addition') {
        const added = hunk.lines[index];
        if (added) {
          additions.push(added);
        }
        index += 1;
      }
      if (deletions.length === 0 && additions.length === 0) {
        index += 1;
        continue;
      }
      const count = Math.max(deletions.length, additions.length);
      for (let offset = 0; offset < count; offset += 1) {
        rows.push({
          kind: 'sideBySideLine',
          key: `pair:${hunk.id}:${String(blockStart)}:${String(offset)}`,
          hunkId: hunk.id,
          left: deletions[offset],
          right: additions[offset],
        });
      }
    }
  }
  return rows;
}

function HighlightedContent({
  line,
  tokens,
  wrapLines,
}: {
  line: DiffLineDto_Serialize;
  tokens: ThemedToken[] | undefined;
  wrapLines: boolean;
}) {
  const wrapClass = wrapLines ? 'whitespace-pre-wrap break-words' : 'whitespace-pre';
  if (!tokens || tokens.length === 0) {
    return <span className={wrapClass}>{line.content}</span>;
  }
  return (
    <span className={wrapClass}>
      {tokens.map((token, index) => (
        <span key={`${line.id}:${String(index)}`} style={{ color: token.color }}>
          {token.content}
        </span>
      ))}
    </span>
  );
}

/** Unified and side-by-side diff renderer with explicit edge-case notices. */
export default function DiffViewer({
  file,
  actions,
  onLoadFullDiff,
  loadingFullDiff = false,
  fullDiffError = null,
  onOpenFileHistory,
  onOpenFileBlame,
}: DiffViewerProps) {
  const { t } = useTranslation();
  const { resolvedTheme, preferences } = usePreferencesContext();
  const [layout, setLayout] = useState<DiffLayout>('unified');
  const [wrapLines, setWrapLines] = useState(false);
  const [highlight, setHighlight] = useState<{
    key: string;
    tokens: Map<string, ThemedToken[]>;
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowHeight = preferences.density === 'compact' ? 20 : 24;

  const highlightKey = `${resolvedTheme}:${file.stateToken}:${file.path.bytesBase64}`;
  const tokens = highlight?.key === highlightKey ? highlight.tokens : undefined;
  const highlightEligible =
    !file.isBinary && languageForPath(file.path.display) !== null && canHighlightFile(file);

  const unifiedRows = useMemo(() => buildUnifiedRows(file.hunks), [file.hunks]);
  const sideRows = useMemo(() => buildSideBySideRows(file.hunks), [file.hunks]);
  const rows = layout === 'unified' ? unifiedRows : sideRows;
  const hunkLines = useMemo(() => file.hunks.flatMap((hunk) => hunk.lines), [file.hunks]);
  const linesById = useMemo(() => {
    const map = new Map<string, DiffLineDto_Serialize>();
    for (const line of hunkLines) {
      map.set(line.id, line);
    }
    return map;
  }, [hunkLines]);

  // TanStack Virtual owns its row cache and cannot be memoized by React Compiler.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    initialRect: { width: 640, height: 640 },
    observeElementRect: (instance, callback) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const report = () => {
        const rect = element.getBoundingClientRect();
        callback({
          width: Math.round(rect.width) || 640,
          height: Math.round(rect.height) || 640,
        });
      };
      report();
      if (typeof ResizeObserver === 'undefined') {
        return;
      }
      const observer = new ResizeObserver(report);
      observer.observe(element);
      return () => observer.disconnect();
    },
  });
  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  const visibleLineIds = useMemo(() => {
    const ids = new Set<string>();
    for (const virtualRow of virtualRows) {
      const row = rows[virtualRow.index];
      if (!row) {
        continue;
      }
      if (row.kind === 'unifiedLine' || row.kind === 'noNewline') {
        ids.add(row.line.id);
      } else if (row.kind === 'sideBySideLine') {
        if (row.left) {
          ids.add(row.left.id);
        }
        if (row.right) {
          ids.add(row.right.id);
        }
      }
    }
    return [...ids].join('\u0000');
  }, [rows, virtualRows]);

  useEffect(() => {
    if (!highlightEligible || visibleLineIds === '') {
      return;
    }
    const lines = visibleLineIds
      .split('\u0000')
      .map((id) => linesById.get(id))
      .filter((line): line is DiffLineDto_Serialize => line !== undefined);
    if (lines.length === 0) {
      return;
    }
    let active = true;
    void highlightLines(file, lines, resolvedTheme)
      .then((result) => {
        if (!active) {
          return;
        }
        setHighlight((current) => {
          const merged = new Map(current?.key === highlightKey ? current.tokens : undefined);
          for (const [id, lineTokens] of result) {
            merged.set(id, lineTokens);
          }
          return { key: highlightKey, tokens: merged };
        });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [file, highlightEligible, highlightKey, linesById, resolvedTheme, visibleLineIds]);

  const shownLines = hunkLines.length;
  const hasBody = !file.isBinary && shownLines > 0;
  const hunkActionLabel =
    actions?.mode === 'unstage' ? t('staging.unstageHunk') : t('staging.stageHunk');
  const lineActionLabel =
    actions?.mode === 'unstage' ? t('staging.unstageLine') : t('staging.stageLine');
  const paddingTop = virtualRows.length > 0 ? (virtualRows[0]?.start ?? 0) : 0;
  const paddingBottom =
    virtualRows.length > 0
      ? rowVirtualizer.getTotalSize() - (virtualRows[virtualRows.length - 1]?.end ?? 0)
      : 0;

  const diffMenuItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'unified',
      label: t('diff.unified'),
      icon:
        layout === 'unified' ? (
          <Check aria-hidden className="size-3.5 text-primary" />
        ) : (
          <span aria-hidden className="inline-block size-3.5" />
        ),
      onSelect: () => setLayout('unified'),
    },
    {
      kind: 'item',
      key: 'side-by-side',
      label: t('diff.sideBySide'),
      icon:
        layout === 'sideBySide' ? (
          <Check aria-hidden className="size-3.5 text-primary" />
        ) : (
          <span aria-hidden className="inline-block size-3.5" />
        ),
      onSelect: () => setLayout('sideBySide'),
    },
    { kind: 'separator', key: 'sep-wrap' },
    {
      kind: 'item',
      key: 'wrap',
      label: t('diff.wrap'),
      icon: wrapLines ? (
        <Check aria-hidden className="size-3.5 text-primary" />
      ) : (
        <WrapText aria-hidden className="size-3.5 text-muted-foreground" />
      ),
      onSelect: () => setWrapLines((value) => !value),
    },
    ...(onOpenFileHistory || onOpenFileBlame
      ? [
          { kind: 'separator' as const, key: 'sep-inspect' },
          ...(onOpenFileHistory
            ? [
                {
                  kind: 'item' as const,
                  key: 'file-history',
                  label: t('fileInspector.historyMenu'),
                  icon: <History aria-hidden className="size-3.5" />,
                  onSelect: onOpenFileHistory,
                },
              ]
            : []),
          ...(onOpenFileBlame
            ? [
                {
                  kind: 'item' as const,
                  key: 'file-blame',
                  label: t('fileInspector.blameMenu'),
                  icon: <Users aria-hidden className="size-3.5" />,
                  onSelect: onOpenFileBlame,
                },
              ]
            : []),
        ]
      : []),
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Badge className={statusBadgeClass(file.status)}>{t(statusLabelKeys[file.status])}</Badge>
          <code className="truncate font-mono text-xs text-foreground">{file.path.display}</code>
          {file.oldPath && file.oldPath.display !== file.path.display ? (
            <span className="truncate font-mono text-xs text-muted-foreground">
              ← {file.oldPath.display}
            </span>
          ) : null}
        </div>
        <ActionMenu
          trigger={
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-7 shrink-0"
              aria-label={t('diff.layoutLabel')}
              title={t('diff.layoutLabel')}
            >
              <MoreHorizontal aria-hidden className="size-3.5" />
            </Button>
          }
          items={diffMenuItems}
        />
      </div>

      {file.encodingLossy ? (
        <p
          role="note"
          className="shrink-0 rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('diff.lossy')}
        </p>
      ) : null}

      {file.isBinary ? (
        <p
          role="note"
          className="shrink-0 rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('diff.binary')}
        </p>
      ) : null}

      {!file.isBinary && file.truncated ? (
        <div
          role="note"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          <span>
            {file.totalLines !== null
              ? t('diff.truncated', { shown: shownLines, total: file.totalLines })
              : t('diff.truncatedUnknown')}
          </span>
          {onLoadFullDiff ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[0.6875rem]"
              disabled={loadingFullDiff}
              onClick={onLoadFullDiff}
            >
              {loadingFullDiff ? t('diff.loadingFull') : t('diff.loadFull')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {fullDiffError ? (
        <p role="alert" className="text-xs text-danger">
          {fullDiffError}
        </p>
      ) : null}

      {!file.isBinary && !hasBody ? (
        <p
          role="status"
          className="rounded-md border border-border bg-surface-muted px-3 py-2 text-xs text-muted-foreground"
        >
          {t('diff.empty')}
        </p>
      ) : null}

      {hasBody ? (
        <div
          ref={scrollRef}
          className="r-scroll min-h-0 flex-1 overflow-auto rounded-md border border-border"
        >
          {layout === 'unified' ? (
            <table
              aria-label={t('diff.unifiedLabel')}
              className={cn(
                wrapLines ? 'w-full table-fixed' : 'w-max min-w-full',
                'border-collapse font-mono text-xs leading-[var(--diff-line-height)]',
              )}
            >
              <colgroup>
                <col className="w-11" />
                <col className="w-11" />
                <col className="w-6" />
                <col />
                {actions ? <col className="w-28" /> : null}
              </colgroup>
              <tbody>
                {paddingTop > 0 ? (
                  <tr aria-hidden style={{ height: paddingTop }}>
                    <td colSpan={actions ? 5 : 4} />
                  </tr>
                ) : null}
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) {
                    return null;
                  }
                  return (
                    <UnifiedRow
                      key={row.key}
                      row={row}
                      rowIndex={virtualRow.index}
                      rowHeight={rowHeight}
                      wrapLines={wrapLines}
                      measureRef={wrapLines ? rowVirtualizer.measureElement : undefined}
                      tokens={tokens}
                      noNewlineLabel={t('diff.noNewline')}
                      actions={actions}
                      hunkActionLabel={hunkActionLabel}
                      lineActionLabel={lineActionLabel}
                    />
                  );
                })}
                {paddingBottom > 0 ? (
                  <tr aria-hidden style={{ height: paddingBottom }}>
                    <td colSpan={actions ? 5 : 4} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          ) : (
            <table
              aria-label={t('diff.sideBySideLabel')}
              className={cn(
                wrapLines ? 'w-full table-fixed' : 'w-max min-w-full',
                'border-collapse font-mono text-xs leading-[var(--diff-line-height)]',
              )}
            >
              <colgroup>
                <col className="w-11" />
                <col />
                <col className="w-11" />
                <col />
                {actions ? <col className="w-28" /> : null}
              </colgroup>
              <thead>
                <tr className="bg-surface-muted text-left text-[0.6875rem] text-muted-foreground">
                  <th
                    scope="colgroup"
                    colSpan={2}
                    className="border-r border-border px-2 py-1 font-medium"
                  >
                    {t('diff.oldFile')}
                  </th>
                  <th scope="colgroup" colSpan={2} className="px-2 py-1 font-medium">
                    {t('diff.newFile')}
                  </th>
                  {actions ? (
                    <th scope="col" className="w-28 px-2 py-1 font-medium">
                      <span className="sr-only">{t('staging.actionsColumn')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {paddingTop > 0 ? (
                  <tr aria-hidden style={{ height: paddingTop }}>
                    <td colSpan={actions ? 5 : 4} />
                  </tr>
                ) : null}
                {virtualRows.map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  if (!row) {
                    return null;
                  }
                  if (row.kind === 'hunk') {
                    return (
                      <tr
                        key={row.key}
                        data-index={virtualRow.index}
                        ref={wrapLines ? rowVirtualizer.measureElement : undefined}
                        className="bg-diff-hunk-bg text-muted-foreground"
                        style={wrapLines ? { minHeight: rowHeight } : { height: rowHeight }}
                      >
                        <td colSpan={4} className="px-2 py-0.5 whitespace-nowrap">
                          {row.header}
                        </td>
                        {actions ? (
                          <td className="px-2 py-0.5 text-right">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={actions.disabled}
                              onClick={() => actions.onHunk(row.hunkId)}
                            >
                              {hunkActionLabel}
                            </Button>
                          </td>
                        ) : null}
                      </tr>
                    );
                  }
                  if (row.kind !== 'sideBySideLine') {
                    return null;
                  }
                  const changeLines = [row.left, row.right].filter(
                    (line): line is DiffLineDto_Serialize =>
                      line !== undefined && line.kind !== 'context',
                  );
                  return (
                    <tr
                      key={row.key}
                      data-index={virtualRow.index}
                      ref={wrapLines ? rowVirtualizer.measureElement : undefined}
                      style={wrapLines ? { minHeight: rowHeight } : { height: rowHeight }}
                    >
                      <SideBySideCell
                        line={row.left}
                        side="left"
                        wrapLines={wrapLines}
                        tokens={row.left ? tokens?.get(row.left.id) : undefined}
                        noNewlineLabel={t('diff.noNewline')}
                      />
                      <SideBySideCell
                        line={row.right}
                        side="right"
                        wrapLines={wrapLines}
                        tokens={row.right ? tokens?.get(row.right.id) : undefined}
                        noNewlineLabel={t('diff.noNewline')}
                      />
                      {actions ? (
                        <td className="px-2 py-0.5 align-top">
                          <div className="flex flex-col items-end gap-1">
                            {changeLines.map((line) => (
                              <Button
                                key={line.id}
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={actions.disabled}
                                aria-label={t('staging.lineAria', {
                                  action: lineActionLabel,
                                  line: line.newLine ?? line.oldLine ?? '',
                                })}
                                onClick={() => actions.onLine(row.hunkId, line)}
                              >
                                {lineActionLabel}
                              </Button>
                            ))}
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
                {paddingBottom > 0 ? (
                  <tr aria-hidden style={{ height: paddingBottom }}>
                    <td colSpan={actions ? 5 : 4} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </div>
  );
}

function UnifiedRow({
  row,
  rowIndex,
  rowHeight,
  wrapLines,
  measureRef,
  tokens,
  noNewlineLabel,
  actions,
  hunkActionLabel,
  lineActionLabel,
}: {
  row: DiffRow;
  rowIndex: number;
  rowHeight: number;
  wrapLines: boolean;
  measureRef?: (node: Element | null) => void;
  tokens: Map<string, ThemedToken[]> | undefined;
  noNewlineLabel: string;
  actions: DiffStagingActions | undefined;
  hunkActionLabel: string;
  lineActionLabel: string;
}) {
  const { t } = useTranslation();
  const rowStyle = wrapLines ? { minHeight: rowHeight } : { height: rowHeight };
  if (row.kind === 'hunk') {
    return (
      <tr
        data-index={rowIndex}
        ref={measureRef}
        className="bg-diff-hunk-bg text-muted-foreground"
        style={rowStyle}
      >
        <td colSpan={4} className="px-2 py-0.5 whitespace-nowrap">
          {row.header}
        </td>
        {actions ? (
          <td className="px-2 py-0.5 text-right">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actions.disabled}
              onClick={() => actions.onHunk(row.hunkId)}
            >
              {hunkActionLabel}
            </Button>
          </td>
        ) : null}
      </tr>
    );
  }
  if (row.kind === 'noNewline') {
    return (
      <tr
        data-index={rowIndex}
        ref={measureRef}
        className={lineRowClass(row.line.kind)}
        style={rowStyle}
      >
        <td colSpan={actions ? 4 : 4} className="px-2 text-muted-foreground">
          <span aria-hidden>\</span> {noNewlineLabel}
        </td>
        {actions ? <td /> : null}
      </tr>
    );
  }
  if (row.kind !== 'unifiedLine') {
    return null;
  }
  const { line } = row;
  const marker = markerFor(line.kind);
  const changed = line.kind !== 'context';
  return (
    <tr data-index={rowIndex} ref={measureRef} className={lineRowClass(line.kind)} style={rowStyle}>
      <td className="w-11 border-r border-border px-2 text-right text-muted-foreground tabular-nums select-none">
        {line.oldLine ?? ''}
      </td>
      <td className="w-11 border-r border-border px-2 text-right text-muted-foreground tabular-nums select-none">
        {line.newLine ?? ''}
      </td>
      <td className="w-6 px-1 text-center select-none">{marker}</td>
      <td className={cn('px-2', wrapLines ? 'min-w-0 break-words' : 'whitespace-pre')}>
        <HighlightedContent line={line} tokens={tokens?.get(line.id)} wrapLines={wrapLines} />
      </td>
      {actions ? (
        <td className="px-2 py-0.5 text-right align-top">
          {changed ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={actions.disabled}
              aria-label={t('staging.lineAria', {
                action: lineActionLabel,
                line: line.newLine ?? line.oldLine ?? '',
              })}
              onClick={() => actions.onLine(row.hunkId, line)}
            >
              {lineActionLabel}
            </Button>
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}

function SideBySideCell({
  line,
  side,
  wrapLines,
  tokens,
  noNewlineLabel,
}: {
  line: DiffLineDto_Serialize | undefined;
  side: 'left' | 'right';
  wrapLines: boolean;
  tokens: ThemedToken[] | undefined;
  noNewlineLabel: string;
}) {
  if (!line) {
    return (
      <>
        <td className="w-11 border-r border-border bg-surface-muted" />
        <td className={cn('border-r border-border bg-surface-muted', !wrapLines && 'min-w-72')} />
      </>
    );
  }
  const isBlankSide =
    (side === 'left' && line.kind === 'addition') || (side === 'right' && line.kind === 'deletion');
  if (isBlankSide) {
    return (
      <>
        <td className="w-11 border-r border-border bg-surface-muted" />
        <td className={cn('border-r border-border bg-surface-muted', !wrapLines && 'min-w-72')} />
      </>
    );
  }
  const lineNumber = side === 'left' ? line.oldLine : line.newLine;
  return (
    <>
      <td className="w-11 border-r border-border px-2 text-right text-muted-foreground tabular-nums select-none">
        {lineNumber ?? ''}
      </td>
      <td
        className={cn(
          'border-r border-border px-1 align-top',
          wrapLines ? 'min-w-0 break-words' : 'min-w-72 whitespace-pre',
          lineRowClass(line.kind),
        )}
      >
        <div className="flex gap-1">
          <span className="w-3 shrink-0 text-center select-none">{markerFor(line.kind)}</span>
          <div className={wrapLines ? 'min-w-0 break-words' : 'min-w-0'}>
            <HighlightedContent line={line} tokens={tokens} wrapLines={wrapLines} />
            {line.noNewlineAtEof ? (
              <div className="text-muted-foreground">
                <span aria-hidden>\</span> {noNewlineLabel}
              </div>
            ) : null}
          </div>
        </div>
      </td>
    </>
  );
}
