import { useVirtualizer } from '@tanstack/react-virtual';
import { FileText } from 'lucide-react';
import { useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type {
  GraphGeometryDto,
  LogRowDto,
  RefKindDto,
  RepositoryRefDto_Serialize,
} from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  useRepositoryLog,
  useRepositoryRefs,
  useRepositoryState,
  useRepositoryStatus,
} from './queries';
import type { Selection } from './selection';
import { usePreferencesContext } from '../settings/preferences-context';

interface CommitGraphProps {
  /** Repository identifier. */
  repoId: string;
  /** Active selection in the workspace. */
  selection: Selection;
  /** Selects the pinned working-tree changes row. */
  onSelectChanges: () => void;
  /** Selects a commit row. */
  onSelectCommit: (oid: string) => void;
}

const GRAPH_LANE_WIDTH = 18;
const GRAPH_PADDING = 6;
const GRAPH_LANE_COUNT = 6;

function laneColor(lane: number): string {
  return `var(--graph-lane-${String(lane % GRAPH_LANE_COUNT)})`;
}

function badgeVariant(kind: RefKindDto): 'branch' | 'remote' | 'tag' | 'outline' {
  switch (kind) {
    case 'localBranch':
      return 'branch';
    case 'remoteBranch':
      return 'remote';
    case 'tag':
      return 'tag';
    case 'other':
      return 'outline';
  }
}

function laneX(lane: number): number {
  return GRAPH_PADDING + lane * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2;
}

function GraphLaneSvg({ graph, rowHeight }: { graph: GraphGeometryDto; rowHeight: number }) {
  const { t } = useTranslation();
  const laneCount = Math.max(
    graph.laneCount,
    graph.lane + 1,
    ...graph.lanesBefore.map((lane) => lane + 1),
    1,
  );
  const width = GRAPH_PADDING * 2 + laneCount * GRAPH_LANE_WIDTH;
  const centerY = rowHeight / 2;
  const nodeX = laneX(graph.lane);
  const lines: { key: string; d: string; color: string }[] = [];

  for (const lane of graph.lanesBefore) {
    const x = laneX(lane);
    const passesThrough = lane !== graph.lane && graph.lanesAfter.includes(lane);
    if (passesThrough) {
      lines.push({
        key: `through:${String(lane)}`,
        d: `M ${String(x)} 0 L ${String(x)} ${String(rowHeight)}`,
        color: laneColor(lane),
      });
    } else if (lane === graph.lane) {
      lines.push({
        key: `enter:${String(lane)}`,
        d: `M ${String(x)} 0 L ${String(x)} ${String(centerY)}`,
        color: laneColor(lane),
      });
    } else {
      lines.push({
        key: `close-top:${String(lane)}`,
        d: `M ${String(x)} 0 C ${String(x)} ${String(centerY / 2)}, ${String(nodeX)} ${String(centerY / 2)}, ${String(nodeX)} ${String(centerY)}`,
        color: laneColor(lane),
      });
    }
  }

  graph.parentLanes.forEach((parentLane, index) => {
    const targetX = laneX(parentLane);
    const color = laneColor(parentLane);
    if (parentLane === graph.lane) {
      lines.push({
        key: `parent:${String(index)}`,
        d: `M ${String(nodeX)} ${String(centerY)} L ${String(targetX)} ${String(rowHeight)}`,
        color,
      });
    } else {
      lines.push({
        key: `parent:${String(index)}`,
        d: `M ${String(nodeX)} ${String(centerY)} C ${String(nodeX)} ${String(centerY + rowHeight / 4)}, ${String(targetX)} ${String(rowHeight - rowHeight / 4)}, ${String(targetX)} ${String(rowHeight)}`,
        color,
      });
    }
  });

  for (const lane of graph.lanesAfter) {
    if (graph.lanesBefore.includes(lane) || graph.parentLanes.includes(lane)) {
      continue;
    }
    const x = laneX(lane);
    lines.push({
      key: `open-bottom:${String(lane)}`,
      d: `M ${String(x)} ${String(centerY)} L ${String(x)} ${String(rowHeight)}`,
      color: laneColor(lane),
    });
  }

  return (
    <svg
      role="img"
      aria-label={t('commits.lane', { lane: graph.lane + 1 })}
      width={width}
      height={rowHeight}
      viewBox={`0 0 ${String(width)} ${String(rowHeight)}`}
      className="shrink-0"
    >
      {lines.map((line) => (
        <path
          key={line.key}
          d={line.d}
          fill="none"
          stroke={line.color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      ))}
      <circle
        cx={nodeX}
        cy={centerY}
        r={4.5}
        fill="var(--surface)"
        stroke={laneColor(graph.lane)}
        strokeWidth={2.5}
      />
    </svg>
  );
}

/** Virtualized commit graph with a pinned working-tree changes row. */
export default function CommitGraph({
  repoId,
  selection,
  onSelectChanges,
  onSelectCommit,
}: CommitGraphProps) {
  const { t, i18n } = useTranslation();
  const { preferences } = usePreferencesContext();
  const rowHeight = preferences.density === 'compact' ? 40 : 60;
  const logQuery = useRepositoryLog(repoId);
  const refsQuery = useRepositoryRefs(repoId);
  const stateQuery = useRepositoryState(repoId);
  const statusQuery = useRepositoryStatus(repoId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const logErrorKey = commandErrorMessageKey(logQuery.error);
  const commits = useMemo(
    () => logQuery.data?.pages.flatMap((page) => page.commits) ?? [],
    [logQuery.data],
  );
  const refsByCommit = useMemo(() => {
    const map = new Map<string, RepositoryRefDto_Serialize[]>();
    for (const ref of refsQuery.data ?? []) {
      if (!ref.commitOid) {
        continue;
      }
      const list = map.get(ref.commitOid);
      if (list) {
        list.push(ref);
      } else {
        map.set(ref.commitOid, [ref]);
      }
    }
    return map;
  }, [refsQuery.data]);
  const summary = statusQuery.data?.summary;
  const headOid = stateQuery.data?.head.oid ?? null;
  const dateFormatter = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  // TanStack Virtual owns its row cache and cannot be memoized by React Compiler.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 6,
    initialRect: { width: 600, height: 600 },
    observeElementRect: (instance, callback) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const report = () => {
        const rect = element.getBoundingClientRect();
        callback({
          width: Math.round(rect.width) || 600,
          height: Math.round(rect.height) || 600,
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

  return (
    <section
      aria-labelledby="commit-graph-title"
      className="flex min-h-0 min-w-0 flex-col bg-surface"
    >
      <h2 id="commit-graph-title" className="sr-only">
        {t('commits.title')}
      </h2>

      <button
        type="button"
        aria-current={selection?.kind === 'changes' ? 'true' : undefined}
        onClick={onSelectChanges}
        className={cn(
          'flex shrink-0 items-center gap-3 border-b border-border px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent',
          selection?.kind === 'changes' && 'bg-accent',
        )}
      >
        <span
          aria-hidden
          className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-accent-foreground"
        >
          <FileText className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{t('graph.changes')}</span>
          {summary ? (
            <span className="block truncate text-xs text-muted-foreground">
              {t('graph.changesSummary', {
                staged: summary.staged,
                unstaged: summary.unstaged,
                untracked: summary.untracked,
                conflicted: summary.conflicted,
              })}
            </span>
          ) : null}
        </span>
      </button>

      {logQuery.isPending ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t('commits.loading')}
        </p>
      ) : null}

      {logQuery.isError ? (
        <p role="alert" className="p-4 text-sm text-danger">
          {t(logErrorKey ?? 'commits.error')}
        </p>
      ) : null}

      {logQuery.isSuccess && commits.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('commits.empty')}</p>
      ) : null}

      {commits.length > 0 ? (
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 overflow-auto"
          aria-label={t('graph.listLabel')}
        >
          <div
            role="listbox"
            aria-label={t('commits.title')}
            className="relative w-full"
            style={{ height: rowVirtualizer.getTotalSize() }}
          >
            {virtualRows.map((virtualRow) => {
              const row = commits[virtualRow.index];
              if (!row) {
                return null;
              }
              return (
                <div
                  key={row.commit.oid}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: virtualRow.size,
                    transform: `translateY(${String(virtualRow.start)}px)`,
                  }}
                >
                  <CommitGraphRow
                    row={row}
                    refs={refsByCommit.get(row.commit.oid) ?? []}
                    isHeadCommit={headOid === row.commit.oid}
                    selected={selection?.kind === 'commit' && selection.oid === row.commit.oid}
                    rowHeight={rowHeight}
                    formattedDate={dateFormatter.format(new Date(row.commit.committedAt * 1000))}
                    onSelect={() => onSelectCommit(row.commit.oid)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {logQuery.hasNextPage ? (
        <div className="shrink-0 border-t border-border p-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={logQuery.isFetchingNextPage}
            onClick={() => void logQuery.fetchNextPage()}
          >
            {logQuery.isFetchingNextPage ? t('commits.loadingMore') : t('commits.loadMore')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function CommitGraphRow({
  row,
  refs,
  isHeadCommit,
  selected,
  rowHeight,
  formattedDate,
  onSelect,
}: {
  row: LogRowDto;
  refs: RepositoryRefDto_Serialize[];
  isHeadCommit: boolean;
  selected: boolean;
  rowHeight: number;
  formattedDate: string;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      style={{ height: rowHeight }}
      className={cn(
        'flex w-full items-center gap-2 border-b border-border/70 px-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent',
        selected && 'bg-accent',
      )}
    >
      <GraphLaneSvg graph={row.graph} rowHeight={rowHeight} />
      <code className="w-16 shrink-0 truncate font-mono text-xs text-muted-foreground">
        {row.commit.shortOid}
      </code>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-medium">{row.commit.summary}</span>
          {isHeadCommit ? (
            <Badge variant="outline" aria-label={t('refs.head')}>
              {t('refs.head')}
            </Badge>
          ) : null}
          {refs.map((ref) => (
            <Badge key={`${ref.fullName}:${ref.kind}`} variant={badgeVariant(ref.kind)}>
              {ref.name}
            </Badge>
          ))}
        </span>
        <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span>{t('commits.byAuthor', { author: row.commit.authorName })}</span>
          <time dateTime={new Date(row.commit.committedAt * 1000).toISOString()}>
            {formattedDate}
          </time>
        </span>
      </span>
    </button>
  );
}
