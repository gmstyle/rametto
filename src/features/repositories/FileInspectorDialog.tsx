import { ArrowLeft, GitCommitHorizontal, History, RotateCcw, Users } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ThemedToken } from 'shiki';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { BlameLineDto, RawPathDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { highlightPlainLines, languageForPath } from './highlight';
import { useFileBlame, useFileCommitDiff, useFileHistory } from './queries';
import { usePreferencesContext } from '../settings/preferences-context';

const DiffViewer = lazy(() => import('./DiffViewer'));

/** Active target opened inside [`FileInspectorDialog`]. */
export interface FileInspectorTarget {
  /** Path of the file to inspect. */
  path: RawPathDto;
  /** Optional revision (`null` means HEAD / working tree). */
  revision: string | null;
  /** Initial active tab. */
  tab: 'history' | 'blame';
}

interface FileInspectorDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Active inspection target, or `null` when closed. */
  target: FileInspectorTarget | null;
  /** Closes the dialog. */
  onClose: () => void;
  /** Closes the dialog and selects the given commit in the main graph. */
  onJumpToCommit: (oid: string) => void;
}

/** Unified two-tab modal for inspecting a file's history (`--follow`) and blame. */
export function FileInspectorDialog({
  repoId,
  target,
  onClose,
  onJumpToCommit,
}: FileInspectorDialogProps) {
  const { t } = useTranslation();

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={target ? target.path.display : t('fileInspector.title')}
      className="h-[min(46rem,calc(100vh-2rem))] max-h-[calc(100vh-2rem)] w-[min(68rem,calc(100vw-2rem))]"
      bodyClassName="mx-0 flex flex-col overflow-hidden px-0 py-0"
    >
      {target ? (
        <FileInspectorContent
          key={`${target.path.bytesBase64}:${target.revision ?? 'HEAD'}:${target.tab}`}
          repoId={repoId}
          target={target}
          onJumpToCommit={onJumpToCommit}
        />
      ) : null}
    </Dialog>
  );
}

interface FileInspectorContentProps {
  repoId: string;
  target: FileInspectorTarget;
  onJumpToCommit: (oid: string) => void;
}

function FileInspectorContent({ repoId, target, onJumpToCommit }: FileInspectorContentProps) {
  const { t, i18n } = useTranslation();
  const [activeTab, setActiveTab] = useState<'history' | 'blame'>(target.tab);
  const [selectedCommitOid, setSelectedCommitOid] = useState<string | null>(null);
  const [blamePath, setBlamePath] = useState<RawPathDto>(target.path);
  const [blameRevision, setBlameRevision] = useState<string | null>(target.revision);

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  );
  const shortDateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'short',
      }),
    [i18n.language],
  );

  const historyQuery = useFileHistory(
    repoId,
    target.path,
    target.revision,
    activeTab === 'history',
  );
  const historyEntries = useMemo(
    () => historyQuery.data?.pages.flatMap((page) => page.entries) ?? [],
    [historyQuery.data],
  );
  const activeEntry =
    historyEntries.find((entry) => entry.commit.oid === selectedCommitOid) ??
    historyEntries[0] ??
    null;

  const fileDiffQuery = useFileCommitDiff(
    repoId,
    activeEntry?.commit.oid ?? null,
    activeEntry?.path ?? null,
    activeTab === 'history' && activeEntry !== null,
  );

  const blameQuery = useFileBlame(repoId, blamePath, blameRevision, activeTab === 'blame');

  const activeRevisionLabel =
    activeTab === 'blame'
      ? (blameRevision?.slice(0, 7) ?? t('fileInspector.workingTree'))
      : (target.revision?.slice(0, 7) ?? 'HEAD');

  const canResetToWorkingTree =
    blameRevision !== null &&
    (target.revision === null || blameQuery.data?.worktreeAvailable === true);
  const canResetToInitialRevision =
    target.revision !== null &&
    (blameRevision !== target.revision || blamePath.bytesBase64 !== target.path.bytesBase64);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="outline" className="shrink-0 font-mono">
            {activeRevisionLabel}
          </Badge>
          {activeTab === 'blame' && blamePath.bytesBase64 !== target.path.bytesBase64 ? (
            <code className="truncate font-mono text-xs text-muted-foreground">
              {blamePath.display}
            </code>
          ) : null}
          {activeTab === 'blame' && canResetToWorkingTree ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                if (target.revision === null) {
                  setBlamePath(target.path);
                }
                setBlameRevision(null);
              }}
            >
              <RotateCcw aria-hidden className="size-3" />
              {t('fileInspector.resetToHead')}
            </Button>
          ) : activeTab === 'blame' && canResetToInitialRevision && target.revision !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                setBlamePath(target.path);
                setBlameRevision(target.revision);
              }}
            >
              <RotateCcw aria-hidden className="size-3" />
              {t('fileInspector.resetToRevision', { revision: target.revision.slice(0, 7) })}
            </Button>
          ) : null}
        </div>

        <div
          role="tablist"
          aria-label={t('fileInspector.tabsLabel')}
          className="inline-flex h-7 items-center overflow-hidden rounded-md border border-border bg-surface"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            className={cn(
              'inline-flex h-full items-center gap-1.5 border-r border-border px-3 text-xs font-medium transition-colors',
              activeTab === 'history'
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
            )}
          >
            <History aria-hidden className="size-3.5" />
            {t('fileInspector.tabHistory')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'blame'}
            onClick={() => setActiveTab('blame')}
            className={cn(
              'inline-flex h-full items-center gap-1.5 px-3 text-xs font-medium transition-colors',
              activeTab === 'blame'
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
            )}
          >
            <Users aria-hidden className="size-3.5" />
            {t('fileInspector.tabBlame')}
          </button>
        </div>
      </div>

      {activeTab === 'history' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-md border border-border">
          <div className="flex w-80 shrink-0 flex-col overflow-hidden border-r border-border bg-surface">
            <div className="r-scroll min-h-0 flex-1 overflow-auto">
              {historyQuery.isPending ? (
                <p role="status" className="p-3 text-xs text-muted-foreground">
                  {t('fileInspector.loadingHistory')}
                </p>
              ) : historyQuery.isError ? (
                <p role="alert" className="p-3 text-xs text-danger">
                  {t(commandErrorMessageKey(historyQuery.error) ?? 'fileInspector.historyError')}
                </p>
              ) : historyEntries.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">
                  {t('fileInspector.historyEmpty')}
                </p>
              ) : (
                <ul className="divide-y divide-border/60">
                  {historyEntries.map((entry) => {
                    const selected = activeEntry?.commit.oid === entry.commit.oid;
                    return (
                      <li key={entry.commit.oid}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setSelectedCommitOid(entry.commit.oid)}
                          className={cn(
                            'flex w-full flex-col gap-1 px-3 py-2 text-left text-xs transition-colors hover:bg-surface-muted focus-visible:outline-none',
                            selected && 'bg-accent text-accent-foreground',
                          )}
                        >
                          <span className="line-clamp-2 font-medium">{entry.commit.summary}</span>
                          {entry.previousPath ? (
                            <span className="inline-flex items-center gap-1 truncate font-mono text-[11px] text-muted-foreground">
                              <ArrowLeft aria-hidden className="size-3 shrink-0" />
                              {entry.previousPath.display}
                            </span>
                          ) : null}
                          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                            <span className="truncate">{entry.commit.authorName}</span>
                            <span className="shrink-0 font-mono">{entry.commit.shortOid}</span>
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {dateFormatter.format(new Date(entry.commit.authoredAt * 1000))}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            {historyQuery.hasNextPage ? (
              <div className="shrink-0 border-t border-border p-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  disabled={historyQuery.isFetchingNextPage}
                  onClick={() => void historyQuery.fetchNextPage()}
                >
                  {historyQuery.isFetchingNextPage
                    ? t('fileInspector.loadingMore')
                    : t('fileInspector.loadMore')}
                </Button>
              </div>
            ) : null}
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {activeEntry ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-muted/40 px-3 py-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <code className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono">
                      {activeEntry.commit.shortOid}
                    </code>
                    <span className="truncate font-medium">{activeEntry.commit.summary}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => onJumpToCommit(activeEntry.commit.oid)}
                    >
                      <GitCommitHorizontal aria-hidden className="size-3.5" />
                      {t('fileInspector.jumpToCommit')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() => {
                        setBlamePath(activeEntry.path);
                        setBlameRevision(activeEntry.commit.oid);
                        setActiveTab('blame');
                      }}
                    >
                      <Users aria-hidden className="size-3.5" />
                      {t('fileInspector.blameAtRevision')}
                    </Button>
                  </div>
                </div>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-2">
                  {fileDiffQuery.isPending ? (
                    <p role="status" className="p-2 text-xs text-muted-foreground">
                      {t('diff.loading')}
                    </p>
                  ) : fileDiffQuery.isError ? (
                    <p role="alert" className="p-2 text-xs text-danger">
                      {t(commandErrorMessageKey(fileDiffQuery.error) ?? 'diff.loadFullError')}
                    </p>
                  ) : fileDiffQuery.data ? (
                    <Suspense
                      fallback={
                        <p role="status" className="p-2 text-xs text-muted-foreground">
                          {t('diff.loading')}
                        </p>
                      }
                    >
                      <DiffViewer file={fileDiffQuery.data} />
                    </Suspense>
                  ) : null}
                </div>
              </>
            ) : (
              <p className="p-4 text-xs text-muted-foreground">
                {t('fileInspector.selectCommitPrompt')}
              </p>
            )}
          </div>
        </div>
      ) : (
        <BlamePanel
          lines={blameQuery.data?.lines ?? []}
          pathDisplay={blamePath.display}
          isPending={blameQuery.isPending}
          isError={blameQuery.isError}
          errorKey={commandErrorMessageKey(blameQuery.error)}
          isBinary={blameQuery.data?.isBinary ?? false}
          truncated={blameQuery.data?.truncated ?? false}
          encodingLossy={blameQuery.data?.encodingLossy ?? false}
          shortDateFormatter={shortDateFormatter}
          onJumpToCommit={onJumpToCommit}
        />
      )}
    </div>
  );
}

interface BlamePanelProps {
  lines: readonly BlameLineDto[];
  pathDisplay: string;
  isPending: boolean;
  isError: boolean;
  errorKey: ReturnType<typeof commandErrorMessageKey>;
  isBinary: boolean;
  truncated: boolean;
  encodingLossy: boolean;
  shortDateFormatter: Intl.DateTimeFormat;
  onJumpToCommit: (oid: string) => void;
}

function BlamePanel({
  lines,
  pathDisplay,
  isPending,
  isError,
  errorKey,
  isBinary,
  truncated,
  encodingLossy,
  shortDateFormatter,
  onJumpToCommit,
}: BlamePanelProps) {
  const { t } = useTranslation();
  const { resolvedTheme } = usePreferencesContext();
  const [highlight, setHighlight] = useState<{
    key: string;
    tokens: Map<string, ThemedToken[]>;
  } | null>(null);

  const highlightKey = `${resolvedTheme}:${pathDisplay}:${String(lines.length)}:${lines[0]?.commitOid ?? ''}`;
  const tokens = highlight?.key === highlightKey ? highlight.tokens : undefined;

  useEffect(() => {
    if (isBinary || lines.length === 0 || languageForPath(pathDisplay) === null) {
      return;
    }
    let active = true;
    const plain = lines.map((line) => ({ id: String(line.lineNumber), content: line.content }));
    void highlightPlainLines(pathDisplay, plain, resolvedTheme)
      .then((result) => {
        if (active) {
          setHighlight({ key: highlightKey, tokens: result });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [highlightKey, isBinary, lines, pathDisplay, resolvedTheme]);

  const timeRange = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const line of lines) {
      if (!line.isUncommitted && line.authoredAt > 0) {
        if (line.authoredAt < min) {
          min = line.authoredAt;
        }
        if (line.authoredAt > max) {
          max = line.authoredAt;
        }
      }
    }
    return min <= max ? { min, max } : null;
  }, [lines]);

  if (isPending) {
    return (
      <p role="status" className="p-4 text-xs text-muted-foreground">
        {t('fileInspector.loadingBlame')}
      </p>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="p-4 text-xs text-danger">
        {t(errorKey ?? 'fileInspector.blameError')}
      </p>
    );
  }
  if (isBinary) {
    return (
      <p
        role="note"
        className="rounded-md bg-diff-notice-bg px-3 py-2 text-xs text-diff-notice-foreground"
      >
        {t('fileInspector.blameBinary')}
      </p>
    );
  }
  if (lines.length === 0) {
    return <p className="p-4 text-xs text-muted-foreground">{t('fileInspector.blameEmpty')}</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
      {encodingLossy ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('diff.lossy')}
        </p>
      ) : null}
      {truncated ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-2.5 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('fileInspector.blameTruncated')}
        </p>
      ) : null}

      <div className="r-scroll min-h-0 flex-1 overflow-auto rounded-md border border-border bg-surface">
        <table
          aria-label={t('fileInspector.blameTableLabel')}
          className="w-max min-w-full border-collapse font-mono text-xs leading-[var(--diff-line-height)]"
        >
          <tbody>
            {lines.map((line, index) => {
              const previous = lines[index - 1];
              const isBlockStart = !previous || previous.commitOid !== line.commitOid;
              const ageRatio =
                !line.isUncommitted && timeRange && timeRange.max > timeRange.min
                  ? (line.authoredAt - timeRange.min) / (timeRange.max - timeRange.min)
                  : line.isUncommitted
                    ? 1
                    : 0.5;
              const borderOpacity = (0.2 + ageRatio * 0.75).toFixed(2);
              const lineTokens = tokens?.get(String(line.lineNumber));
              const tooltip = line.isUncommitted
                ? t('fileInspector.uncommitted')
                : `${line.shortOid} · ${line.authorName} · ${line.summary}`;

              return (
                <tr
                  key={line.lineNumber}
                  className={cn(isBlockStart && index > 0 && 'border-t border-border/70')}
                >
                  <td
                    title={tooltip}
                    style={{
                      boxShadow: `inset 3px 0 0 color-mix(in srgb, var(--primary) ${Math.round(Number(borderOpacity) * 100)}%, transparent)`,
                    }}
                    className="w-60 max-w-60 min-w-60 border-r border-border bg-surface-muted/35 px-2 py-0.5 align-top font-sans text-[11px] whitespace-nowrap"
                  >
                    {isBlockStart ? (
                      <div className="flex items-center gap-1.5 overflow-hidden">
                        {line.isUncommitted ? (
                          <Badge variant="outline" className="shrink-0 px-1 py-0 text-[10px]">
                            {t('fileInspector.workingTree')}
                          </Badge>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onJumpToCommit(line.commitOid)}
                            className="shrink-0 cursor-pointer rounded bg-surface px-1 font-mono text-[10px] text-primary hover:underline"
                          >
                            {line.shortOid}
                          </button>
                        )}
                        <span className="truncate font-medium text-foreground">
                          {line.isUncommitted ? '' : line.authorName}
                        </span>
                        {!line.isUncommitted && line.authoredAt > 0 ? (
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums">
                            {shortDateFormatter.format(new Date(line.authoredAt * 1000))}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  <td className="w-11 border-r border-border px-2 text-right text-muted-foreground tabular-nums select-none">
                    {line.lineNumber}
                  </td>
                  <td className="px-2 whitespace-pre">
                    {lineTokens && lineTokens.length > 0
                      ? lineTokens.map((token, tokenIndex) => (
                          <span
                            key={`${String(line.lineNumber)}:${String(tokenIndex)}`}
                            style={{ color: token.color }}
                          >
                            {token.content}
                          </span>
                        ))
                      : line.content}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
