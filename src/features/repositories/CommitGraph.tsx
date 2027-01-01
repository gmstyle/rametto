import { useVirtualizer } from '@tanstack/react-virtual';
import { Columns2, Rows2, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { Popover } from '@/components/ui/popover';
import type {
  CommitSummaryDto,
  GraphGeometryDto,
  LogRowDto,
  LogScopeDto,
  RefKindDto,
  RemoteWebInfoDto,
  RepositoryRefDto_Serialize,
} from '@/lib/bindings';
import {
  BackendCommandError,
  commandErrorMessageKey,
  contextualCommandErrorKey,
} from '@/lib/errors';
import { cn } from '@/lib/utils';

import { cancelCommitFilter, openExternalUrl } from './api';
import {
  useFilteredCommits,
  useRepositoryLog,
  useRepositoryRefs,
  useRepositoryState,
} from './queries';
import {
  analyzeQuickSquashWithIndex,
  buildFirstParentIndex,
  type QuickSquashTarget,
} from './quick-squash';
import type { Selection } from './selection';
import { buildWebUrl } from './web-links';
import { usePreferencesContext } from '../settings/preferences-context';

interface CommitGraphProps {
  /** Repository identifier. */
  repoId: string;
  /** Active selection in the workspace. */
  selection: Selection;
  /** Explicit external request to scroll the graph to a specific commit OID. */
  scrollRequest?: { oid: string; seq: number } | null;
  /** Selects a commit row. */
  onSelectCommit: (oid: string) => void;
  /** Current commit inspector layout orientation. */
  layout?: 'bottom' | 'right';
  /** Switches between bottom and right inspector layouts. */
  onLayoutChange?: (layout: 'bottom' | 'right') => void;
  /** Optional quick Diff Peek trigger for a commit. */
  onPeekCommit?: (oid: string) => void;
  /** Optional commit context-menu actions. */
  onCreateBranch?: (oid: string) => void;
  onCreateTag?: (oid: string) => void;
  onCherryPick?: (oid: string) => void;
  onRevert?: (oid: string) => void;
  onResetCommit?: (oid: string) => void;
  onInteractiveRebase?: (oid: string) => void;
  /** Optional callback comparing two selected commits (`base` older -> `head` newer). */
  onCompareCommits?: (base: CommitSummaryDto, head: CommitSummaryDto) => void;
  /** Optional callback opening the Quick Squash dialog for 1 or N commits. */
  onQuickSquash?: (target: QuickSquashTarget, reordersIntermediate: boolean) => void;
  /** Optional callback immediately fixup-ing a single commit into its parent. */
  onFixupIntoParent?: (target: QuickSquashTarget) => void;
  /** Optional callback exporting a commit as a `.patch` file. */
  onExportCommitPatch?: (commit: CommitSummaryDto) => void;
  /** Primary hosted remote web link metadata, when detected. */
  webRemote?: RemoteWebInfoDto | null;
}

const GRAPH_LANE_WIDTH = 16;
const GRAPH_PADDING = 10;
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

function GraphLaneSvg({
  graph,
  rowHeight,
  width,
  selected,
}: {
  graph: GraphGeometryDto;
  rowHeight: number;
  width: number;
  selected: boolean;
}) {
  const { t } = useTranslation();
  const centerY = rowHeight / 2;
  const nodeX = laneX(graph.lane);
  const lines: { key: string; d: string; color: string; emphasis: boolean }[] = [];

  for (const lane of graph.lanesBefore) {
    const x = laneX(lane);
    const passesThrough = lane !== graph.lane && graph.lanesAfter.includes(lane);
    if (passesThrough) {
      lines.push({
        key: `through:${String(lane)}`,
        d: `M ${String(x)} 0 L ${String(x)} ${String(rowHeight)}`,
        color: laneColor(lane),
        emphasis: false,
      });
    } else if (lane === graph.lane) {
      lines.push({
        key: `enter:${String(lane)}`,
        d: `M ${String(x)} 0 L ${String(x)} ${String(centerY)}`,
        color: laneColor(lane),
        emphasis: selected,
      });
    } else {
      lines.push({
        key: `close-top:${String(lane)}`,
        d: `M ${String(x)} 0 C ${String(x)} ${String(centerY / 2)}, ${String(nodeX)} ${String(centerY / 2)}, ${String(nodeX)} ${String(centerY)}`,
        color: laneColor(lane),
        emphasis: false,
      });
    }
  }

  graph.parentLanes.forEach((parentLane, index) => {
    const targetX = laneX(parentLane);
    const color =
      parentLane === graph.lane
        ? laneColor(parentLane)
        : laneColor(Math.max(graph.lane, parentLane));
    if (parentLane === graph.lane) {
      lines.push({
        key: `parent:${String(index)}`,
        d: `M ${String(nodeX)} ${String(centerY)} L ${String(targetX)} ${String(rowHeight)}`,
        color,
        emphasis: selected,
      });
    } else {
      lines.push({
        key: `parent:${String(index)}`,
        d: `M ${String(nodeX)} ${String(centerY)} C ${String(nodeX)} ${String(centerY + rowHeight / 4)}, ${String(targetX)} ${String(rowHeight - rowHeight / 4)}, ${String(targetX)} ${String(rowHeight)}`,
        color,
        emphasis: selected,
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
      emphasis: false,
    });
  }

  const nodeColor = laneColor(graph.lane);

  return (
    <svg
      role="img"
      aria-label={t('commits.lane', { lane: graph.lane + 1 })}
      width={width}
      height={rowHeight}
      viewBox={`0 0 ${String(width)} ${String(rowHeight)}`}
      className="block shrink-0"
    >
      {lines.map((line) => (
        <path
          key={line.key}
          d={line.d}
          fill="none"
          stroke={line.color}
          strokeWidth={line.emphasis ? 2.6 : 1.75}
          strokeOpacity={line.emphasis ? 1 : 0.55}
          strokeLinecap="round"
        />
      ))}
      {selected ? (
        <>
          <circle cx={nodeX} cy={centerY} r={7.5} fill={nodeColor} fillOpacity={0.2} />
          <circle
            cx={nodeX}
            cy={centerY}
            r={4.4}
            fill={nodeColor}
            stroke="var(--surface-gutter)"
            strokeWidth={1.5}
          />
        </>
      ) : (
        <circle
          cx={nodeX}
          cy={centerY}
          r={3.7}
          fill="var(--surface-gutter)"
          stroke={nodeColor}
          strokeWidth={2}
        />
      )}
    </svg>
  );
}

/** Virtualized Fork-style commit graph with strict graph/selection separation. */
export default function CommitGraph({
  repoId,
  selection,
  scrollRequest = null,
  onSelectCommit,
  layout = 'bottom',
  onLayoutChange,
  onPeekCommit,
  onCreateBranch,
  onCreateTag,
  onCherryPick,
  onRevert,
  onResetCommit,
  onInteractiveRebase,
  onCompareCommits,
  onQuickSquash,
  onFixupIntoParent,
  onExportCommitPatch,
  webRemote = null,
}: CommitGraphProps) {
  const { t, i18n } = useTranslation();
  const { preferences } = usePreferencesContext();
  const [filter, setFilter] = useState('');
  const [debouncedText, setDebouncedText] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({ author: '', path: '', pickaxe: '' });
  const [draftAuthor, setDraftAuthor] = useState('');
  const [draftPath, setDraftPath] = useState('');
  const [draftPickaxe, setDraftPickaxe] = useState('');
  const [filtersPopoverOpen, setFiltersPopoverOpen] = useState(false);
  const [logScope, setLogScope] = useState<LogScopeDto>('all');
  const [handledScrollSeq, setHandledScrollSeq] = useState(0);
  const [multiSelection, setMultiSelection] = useState<{
    anchor: string | null;
    oids: string[];
  }>({ anchor: null, oids: [] });
  const lastScrolledSeqRef = useRef(0);
  const autoFetchCountRef = useRef<{ seq: number; pages: number }>({ seq: 0, pages: 0 });
  const rowHeight = preferences.density === 'compact' ? 30 : 36;

  useEffect(() => {
    const trimmed = filter.trim();
    if (!trimmed) {
      setDebouncedText('');
      return;
    }
    const timer = window.setTimeout(() => setDebouncedText(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [filter]);

  const activeAdvancedCount =
    (appliedFilters.author ? 1 : 0) +
    (appliedFilters.path ? 1 : 0) +
    (appliedFilters.pickaxe ? 1 : 0);
  const hasAdvancedFilters = activeAdvancedCount > 0;
  const isFilterActive = Boolean(debouncedText || hasAdvancedFilters);

  const logQuery = useRepositoryLog(repoId, true, logScope);
  const filteredQuery = useFilteredCommits(
    repoId,
    {
      scope: logScope,
      text: debouncedText,
      author: appliedFilters.author,
      path: appliedFilters.path,
      pickaxe: appliedFilters.pickaxe,
    },
    isFilterActive,
  );
  const refsQuery = useRepositoryRefs(repoId);
  const stateQuery = useRepositoryState(repoId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const logErrorKey = commandErrorMessageKey(logQuery.error);
  const filteredCancelled =
    filteredQuery.error instanceof BackendCommandError && filteredQuery.error.code === 'cancelled';
  const filteredErrorKey =
    filteredQuery.error instanceof BackendCommandError &&
    filteredQuery.error.code === 'invalid_path'
      ? 'commits.filterInvalidPath'
      : contextualCommandErrorKey(filteredQuery.error, 'commits.filterError');
  const allCommits = useMemo(
    () => logQuery.data?.pages.flatMap((page) => page.commits) ?? [],
    [logQuery.data],
  );
  const commits: LogRowDto[] = useMemo(() => {
    if (!isFilterActive) {
      return allCommits;
    }
    const raw = filteredQuery.data?.pages.flatMap((page) => page.commits) ?? [];
    return raw.map((commit) => ({
      commit,
      lane: 0,
      graph: {
        lane: 0,
        laneCount: 1,
        lanesBefore: [],
        lanesAfter: [],
        parentLanes: [],
      },
    }));
  }, [allCommits, filteredQuery.data, isFilterActive]);
  const activeQuery = isFilterActive ? filteredQuery : logQuery;
  const clearAllFilters = () => {
    setFilter('');
    setDebouncedText('');
    setAppliedFilters({ author: '', path: '', pickaxe: '' });
    setDraftAuthor('');
    setDraftPath('');
    setDraftPickaxe('');
  };
  const graphWidth = useMemo(() => {
    if (isFilterActive) {
      return GRAPH_PADDING * 2 + GRAPH_LANE_WIDTH;
    }
    let maxLanes = 1;
    for (const row of allCommits) {
      let localMax = Math.max(row.graph.laneCount, row.graph.lane + 1);
      for (const lane of row.graph.lanesBefore) {
        if (lane + 1 > localMax) {
          localMax = lane + 1;
        }
      }
      if (localMax > maxLanes) {
        maxLanes = localMax;
      }
    }
    return GRAPH_PADDING * 2 + maxLanes * GRAPH_LANE_WIDTH;
  }, [allCommits, isFilterActive]);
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
  const headOid = stateQuery.data?.head.oid ?? null;
  const activeCommitOid = selection?.kind === 'commit' ? selection.oid : null;
  const effectiveSelectedOids = useMemo(() => {
    if (!activeCommitOid) {
      return [] as string[];
    }
    const available = new Set(commits.map((row) => row.commit.oid));
    const filtered = multiSelection.oids.filter((oid) => available.has(oid));
    if (filtered.length === 0 || !filtered.includes(activeCommitOid)) {
      return [activeCommitOid];
    }
    return filtered;
  }, [activeCommitOid, commits, multiSelection.oids]);
  const selectedOidSet = useMemo(() => new Set(effectiveSelectedOids), [effectiveSelectedOids]);
  const firstParentIndex = useMemo(
    () =>
      isFilterActive ? buildFirstParentIndex([], null) : buildFirstParentIndex(allCommits, headOid),
    [allCommits, headOid, isFilterActive],
  );
  const quickSquash = useMemo(
    () => analyzeQuickSquashWithIndex(firstParentIndex, effectiveSelectedOids),
    [effectiveSelectedOids, firstParentIndex],
  );
  const orderedSelectedCommits = useMemo(() => {
    if (effectiveSelectedOids.length < 2) {
      return [] as CommitSummaryDto[];
    }
    const indexByOid = new Map(commits.map((row, idx) => [row.commit.oid, idx]));
    const byOid = new Map(commits.map((row) => [row.commit.oid, row.commit]));
    return effectiveSelectedOids
      .map((oid) => ({
        index: indexByOid.get(oid) ?? Number.MAX_SAFE_INTEGER,
        commit: byOid.get(oid),
      }))
      .filter(
        (entry): entry is { index: number; commit: CommitSummaryDto } => entry.commit !== undefined,
      )
      .sort((a, b) => b.index - a.index)
      .map((entry) => entry.commit);
  }, [commits, effectiveSelectedOids]);

  const clearMultiSelection = () => {
    if (activeCommitOid) {
      setMultiSelection({ anchor: activeCommitOid, oids: [activeCommitOid] });
    } else {
      setMultiSelection({ anchor: null, oids: [] });
    }
  };

  const handleRowSelect = (oid: string, event: MouseEvent<HTMLButtonElement>) => {
    if (event.shiftKey) {
      const anchorOid = multiSelection.anchor ?? activeCommitOid ?? oid;
      const anchorIdx = commits.findIndex((row) => row.commit.oid === anchorOid);
      const clickedIdx = commits.findIndex((row) => row.commit.oid === oid);
      if (anchorIdx !== -1 && clickedIdx !== -1) {
        const start = Math.min(anchorIdx, clickedIdx);
        const end = Math.max(anchorIdx, clickedIdx);
        const rangeOids = commits.slice(start, end + 1).map((row) => row.commit.oid);
        setMultiSelection({ anchor: anchorOid, oids: rangeOids });
        onSelectCommit(oid);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const nextSet = new Set(effectiveSelectedOids);
      let nextPrimary = oid;
      if (nextSet.has(oid)) {
        if (nextSet.size > 1) {
          nextSet.delete(oid);
          if (activeCommitOid === oid) {
            const remaining = [...nextSet];
            nextPrimary = remaining[remaining.length - 1] ?? oid;
          } else {
            nextPrimary = activeCommitOid ?? oid;
          }
        }
      } else {
        nextSet.add(oid);
      }
      setMultiSelection({ anchor: oid, oids: [...nextSet] });
      onSelectCommit(nextPrimary);
      return;
    }
    setMultiSelection({ anchor: oid, oids: [oid] });
    onSelectCommit(oid);
  };

  const dateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'short',
        timeStyle: 'short',
      }),
    [i18n.language],
  );

  // TanStack Virtual owns its row cache and cannot be memoized by React Compiler.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    initialRect: { width: 640, height: 480 },
    observeElementRect: (instance, callback) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const report = () => {
        const rect = element.getBoundingClientRect();
        callback({
          width: Math.round(rect.width) || 640,
          height: Math.round(rect.height) || 480,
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

  if (scrollRequest && scrollRequest.seq !== handledScrollSeq) {
    setHandledScrollSeq(scrollRequest.seq);
    const inFiltered = commits.some((row) => row.commit.oid === scrollRequest.oid);
    if ((isFilterActive || filter.trim().length > 0) && !inFiltered) {
      clearAllFilters();
    }
    const inAll = allCommits.some((row) => row.commit.oid === scrollRequest.oid);
    if (logScope !== 'all' && !inAll) {
      setLogScope('all');
    }
  }

  useEffect(() => {
    if (!scrollRequest || scrollRequest.seq === lastScrolledSeqRef.current) {
      return;
    }
    const index = commits.findIndex((row) => row.commit.oid === scrollRequest.oid);
    if (index !== -1) {
      lastScrolledSeqRef.current = scrollRequest.seq;
      if (scrollRef.current) {
        rowVirtualizer.scrollToIndex(index, { align: 'center' });
      }
      return;
    }
    if (logQuery.isSuccess && logQuery.hasNextPage && !logQuery.isFetchingNextPage) {
      if (autoFetchCountRef.current.seq !== scrollRequest.seq) {
        autoFetchCountRef.current = { seq: scrollRequest.seq, pages: 0 };
      }
      if (autoFetchCountRef.current.pages < 10) {
        autoFetchCountRef.current.pages += 1;
        void logQuery.fetchNextPage();
      }
    }
  }, [commits, logQuery, rowVirtualizer, scrollRequest]);

  const virtualRows = rowVirtualizer.getVirtualItems();

  return (
    <section
      aria-labelledby="commit-graph-title"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <h2 id="commit-graph-title" className="font-semibold text-muted-foreground">
            {t('commits.title')}
          </h2>
          <div
            role="group"
            aria-label={t('commits.scopeLabel')}
            className="inline-flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-border bg-surface"
          >
            <button
              type="button"
              aria-pressed={logScope === 'all'}
              onClick={() => setLogScope('all')}
              className={cn(
                'h-full border-r border-border px-2 text-[0.6875rem] font-medium transition-colors',
                logScope === 'all'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
              )}
            >
              {t('commits.scopeAll')}
            </button>
            <button
              type="button"
              aria-pressed={logScope === 'head'}
              onClick={() => setLogScope('head')}
              className={cn(
                'h-full px-2 text-[0.6875rem] font-medium transition-colors',
                logScope === 'head'
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
              )}
            >
              {t('commits.scopeHead')}
            </button>
          </div>
          {layout !== 'right' ? (
            <span className="hidden shrink-0 whitespace-nowrap text-muted-foreground/80 xl:inline">
              · {t('workspace.diffPeekHint')}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              aria-label={t('workspace.filterPlaceholder')}
              placeholder={t('workspace.filterPlaceholder')}
              value={filter}
              onChange={(event) => {
                const next = event.target.value;
                setFilter(next);
                if (!next.trim()) {
                  setDebouncedText('');
                }
              }}
              className={cn('h-6 pl-7 text-xs', layout === 'right' ? 'w-32' : 'w-40')}
            />
          </div>
          <Popover
            open={filtersPopoverOpen}
            onOpenChange={(open) => {
              setFiltersPopoverOpen(open);
              if (open) {
                setDraftAuthor(appliedFilters.author);
                setDraftPath(appliedFilters.path);
                setDraftPickaxe(appliedFilters.pickaxe);
              }
            }}
            align="end"
            className="w-72"
            trigger={
              <Button
                type="button"
                variant={activeAdvancedCount > 0 ? 'outline' : 'ghost'}
                size="sm"
                aria-label={t('commits.filtersButton')}
                title={t('commits.filtersTitle')}
                className={cn(
                  'h-6 gap-1 px-1.5 text-[0.6875rem]',
                  activeAdvancedCount > 0 && 'border-primary/40 text-primary',
                )}
              >
                <SlidersHorizontal aria-hidden className="size-3" />
                <span className="hidden sm:inline">{t('commits.filtersButton')}</span>
                {activeAdvancedCount > 0 ? (
                  <span className="rounded-full bg-primary/15 px-1 font-mono text-[10px] leading-4 text-primary">
                    {activeAdvancedCount}
                  </span>
                ) : null}
              </Button>
            }
          >
            <form
              className="flex flex-col gap-2.5"
              onSubmit={(event) => {
                event.preventDefault();
                setAppliedFilters({
                  author: draftAuthor.trim(),
                  path: draftPath.trim(),
                  pickaxe: draftPickaxe.trim(),
                });
                setFiltersPopoverOpen(false);
              }}
            >
              <p className="text-xs font-semibold text-foreground">{t('commits.filtersTitle')}</p>
              <label className="flex flex-col gap-1 text-[0.6875rem] text-muted-foreground">
                <span>{t('commits.filterAuthorLabel')}</span>
                <Input
                  type="text"
                  value={draftAuthor}
                  onChange={(event) => setDraftAuthor(event.target.value)}
                  placeholder={t('commits.filterAuthorPlaceholder')}
                  className="h-7 text-xs"
                />
              </label>
              <label className="flex flex-col gap-1 text-[0.6875rem] text-muted-foreground">
                <span>{t('commits.filterPathLabel')}</span>
                <Input
                  type="text"
                  value={draftPath}
                  onChange={(event) => setDraftPath(event.target.value)}
                  placeholder={t('commits.filterPathPlaceholder')}
                  className="h-7 font-mono text-xs"
                />
              </label>
              <label className="flex flex-col gap-1 text-[0.6875rem] text-muted-foreground">
                <span>{t('commits.filterPickaxeLabel')}</span>
                <Input
                  type="text"
                  value={draftPickaxe}
                  onChange={(event) => setDraftPickaxe(event.target.value)}
                  placeholder={t('commits.filterPickaxePlaceholder')}
                  className="h-7 font-mono text-xs"
                />
              </label>
              <div className="flex items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setDraftAuthor('');
                    setDraftPath('');
                    setDraftPickaxe('');
                    setAppliedFilters({ author: '', path: '', pickaxe: '' });
                    setFiltersPopoverOpen(false);
                  }}
                >
                  {t('commits.filterReset')}
                </Button>
                <Button type="submit" size="sm" className="h-7 px-2.5 text-xs">
                  {t('commits.filterApply')}
                </Button>
              </div>
            </form>
          </Popover>
          {onLayoutChange ? (
            <div
              className="inline-flex h-6 items-center overflow-hidden rounded-md border border-border bg-surface"
              role="group"
            >
              <button
                type="button"
                aria-label={t('workspace.layoutBottom')}
                aria-pressed={layout === 'bottom'}
                title={t('workspace.layoutBottom')}
                onClick={() => onLayoutChange('bottom')}
                className={cn(
                  'grid h-full w-6 place-items-center border-r border-border transition-colors',
                  layout === 'bottom'
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                )}
              >
                <Rows2 aria-hidden className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label={t('workspace.layoutRight')}
                aria-pressed={layout === 'right'}
                title={t('workspace.layoutRight')}
                onClick={() => onLayoutChange('right')}
                className={cn(
                  'grid h-full w-6 place-items-center transition-colors',
                  layout === 'right'
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                )}
              >
                <Columns2 aria-hidden className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {isFilterActive ? (
        <div
          role="region"
          aria-label={t('commits.filtersTitle')}
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-surface-muted/60 px-3 py-1 text-xs"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {(
              [
                debouncedText
                  ? {
                      key: 'text',
                      label: t('commits.filterChipText'),
                      value: debouncedText,
                      onRemove: () => {
                        setFilter('');
                        setDebouncedText('');
                      },
                    }
                  : null,
                appliedFilters.author
                  ? {
                      key: 'author',
                      label: t('commits.filterChipAuthor'),
                      value: appliedFilters.author,
                      onRemove: () => {
                        setDraftAuthor('');
                        setAppliedFilters((current) => ({ ...current, author: '' }));
                      },
                    }
                  : null,
                appliedFilters.path
                  ? {
                      key: 'path',
                      label: t('commits.filterChipPath'),
                      value: appliedFilters.path,
                      onRemove: () => {
                        setDraftPath('');
                        setAppliedFilters((current) => ({ ...current, path: '' }));
                      },
                    }
                  : null,
                appliedFilters.pickaxe
                  ? {
                      key: 'pickaxe',
                      label: t('commits.filterChipPickaxe'),
                      value: appliedFilters.pickaxe,
                      onRemove: () => {
                        setDraftPickaxe('');
                        setAppliedFilters((current) => ({ ...current, pickaxe: '' }));
                      },
                    }
                  : null,
              ] as const
            )
              .filter((chip) => chip !== null)
              .map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex max-w-52 items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-[11px] text-foreground"
                >
                  <span className="shrink-0 text-muted-foreground">{chip.label}:</span>
                  <span className="truncate font-mono">{chip.value}</span>
                  <button
                    type="button"
                    aria-label={t('commits.removeFilterChip', { label: chip.label })}
                    onClick={chip.onRemove}
                    className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X aria-hidden className="size-2.5" />
                  </button>
                </span>
              ))}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {filteredQuery.isFetching ? (
              <>
                <span role="status" className="text-[11px] text-muted-foreground">
                  {t('commits.filtering')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-5 px-2 text-[11px]"
                  onClick={() => {
                    void cancelCommitFilter(repoId).catch(() => undefined);
                  }}
                >
                  {t('commits.cancelFilter')}
                </Button>
              </>
            ) : filteredQuery.isSuccess ? (
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {filteredQuery.hasNextPage
                  ? t('commits.filterResultCountMore', { count: commits.length })
                  : t('commits.filterResultCount', { count: commits.length })}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-5 px-2 text-[11px]"
              onClick={clearAllFilters}
            >
              {t('commits.clearFilters')}
            </Button>
          </div>
        </div>
      ) : null}

      {effectiveSelectedOids.length >= 2 ? (
        <div
          role="region"
          aria-label={t('commits.selectedCount', { count: effectiveSelectedOids.length })}
          className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border bg-accent/40 px-3 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="font-medium text-foreground">
              {t('commits.selectedCount', { count: effectiveSelectedOids.length })}
            </span>
            {effectiveSelectedOids.length === 2 &&
            orderedSelectedCommits.length === 2 &&
            onCompareCommits ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-5 px-2 text-[11px]"
                onClick={() => {
                  const base = orderedSelectedCommits[0];
                  const head = orderedSelectedCommits[1];
                  if (base && head) {
                    onCompareCommits(base, head);
                  }
                }}
              >
                {t('compare.compareSelected')}
              </Button>
            ) : null}
            {quickSquash?.canSquashSelected && quickSquash.squashSelectedTarget && onQuickSquash ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-5 px-2 text-[11px]"
                onClick={() =>
                  onQuickSquash(quickSquash.squashSelectedTarget!, quickSquash.reordersIntermediate)
                }
              >
                {t('quickSquash.squashSelectedMenu', {
                  count: effectiveSelectedOids.length,
                })}
              </Button>
            ) : null}
            {quickSquash?.canSquashIntoParent &&
            quickSquash.squashIntoParentTarget &&
            onQuickSquash ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-5 px-2 text-[11px]"
                onClick={() =>
                  onQuickSquash(
                    quickSquash.squashIntoParentTarget!,
                    quickSquash.reordersIntermediate,
                  )
                }
              >
                {t('quickSquash.squashSelectedIntoParentMenu', {
                  count: effectiveSelectedOids.length,
                })}
              </Button>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-2 text-[11px]"
            onClick={clearMultiSelection}
          >
            {t('commits.clearSelection')}
          </Button>
        </div>
      ) : null}

      {isFilterActive ? (
        <>
          {filteredQuery.isPending && filteredQuery.isFetching ? (
            <p role="status" className="p-4 text-sm text-muted-foreground">
              {t('commits.filtering')}
            </p>
          ) : null}
          {filteredCancelled ? (
            <div className="flex items-center gap-3 p-4 text-sm text-muted-foreground">
              <p role="status">{t('commits.filterCancelled')}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => void filteredQuery.refetch()}
              >
                {t('errorBoundary.retry')}
              </Button>
            </div>
          ) : filteredQuery.isError ? (
            <p role="alert" className="p-4 text-sm text-danger">
              {t(filteredErrorKey)}
            </p>
          ) : null}
          {filteredQuery.isSuccess && commits.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('commits.filterEmpty')}</p>
          ) : null}
        </>
      ) : (
        <>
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

          {logQuery.isSuccess && allCommits.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('commits.empty')}</p>
          ) : null}
        </>
      )}

      {commits.length > 0 ? (
        <div
          ref={scrollRef}
          className="r-scroll min-h-0 flex-1 overflow-auto"
          aria-label={t('graph.listLabel')}
        >
          <div
            role="listbox"
            aria-multiselectable="true"
            aria-label={t('commits.title')}
            className="relative w-full"
            style={{ height: rowVirtualizer.getTotalSize() }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && effectiveSelectedOids.length > 1) {
                event.stopPropagation();
                clearMultiSelection();
              }
            }}
          >
            {/* Dedicated calm graph gutter background strictly separated from selection cards. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-0 border-r border-border bg-surface-gutter"
              style={{ width: graphWidth }}
            />
            {virtualRows.map((virtualRow) => {
              const row = commits[virtualRow.index];
              if (!row) {
                return null;
              }
              const isPrimary = selection?.kind === 'commit' && selection.oid === row.commit.oid;
              const isSelected = selectedOidSet.has(row.commit.oid);
              const useMultiMenu = effectiveSelectedOids.length >= 2 && isSelected;
              const singleSquash =
                !useMultiMenu && (onQuickSquash || onFixupIntoParent)
                  ? analyzeQuickSquashWithIndex(firstParentIndex, [row.commit.oid])
                  : null;
              const contextItems: MenuEntry[] = useMultiMenu
                ? [
                    ...(effectiveSelectedOids.length === 2 &&
                    orderedSelectedCommits.length === 2 &&
                    onCompareCommits
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'compare-two',
                            label: t('compare.compareSelected'),
                            onSelect: () => {
                              const base = orderedSelectedCommits[0];
                              const head = orderedSelectedCommits[1];
                              if (base && head) {
                                onCompareCommits(base, head);
                              }
                            },
                          },
                        ]
                      : []),
                    ...(quickSquash?.canSquashSelected &&
                    quickSquash.squashSelectedTarget &&
                    onQuickSquash
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'squash-selected',
                            label: t('quickSquash.squashSelectedMenu', {
                              count: effectiveSelectedOids.length,
                            }),
                            onSelect: () =>
                              onQuickSquash(
                                quickSquash.squashSelectedTarget!,
                                quickSquash.reordersIntermediate,
                              ),
                          },
                        ]
                      : []),
                    ...(quickSquash?.canSquashIntoParent &&
                    quickSquash.squashIntoParentTarget &&
                    onQuickSquash
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'squash-selected-parent',
                            label: t('quickSquash.squashSelectedIntoParentMenu', {
                              count: effectiveSelectedOids.length,
                            }),
                            onSelect: () =>
                              onQuickSquash(
                                quickSquash.squashIntoParentTarget!,
                                quickSquash.reordersIntermediate,
                              ),
                          },
                        ]
                      : []),
                    { kind: 'separator', key: 'sep-multi' },
                    {
                      kind: 'item',
                      key: 'copy-multi-sha',
                      label: t('commits.copySelectedShas', {
                        count: effectiveSelectedOids.length,
                      }),
                      onSelect: () => {
                        void navigator.clipboard?.writeText(effectiveSelectedOids.join('\n'));
                      },
                    },
                    {
                      kind: 'item',
                      key: 'clear-multi',
                      label: t('commits.clearSelection'),
                      onSelect: clearMultiSelection,
                    },
                  ]
                : [
                    ...(onCreateBranch
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'branch',
                            label: t('refs.createBranchHere'),
                            onSelect: () => onCreateBranch(row.commit.oid),
                          },
                        ]
                      : []),
                    ...(onCreateTag
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'tag',
                            label: t('refs.createTagHere'),
                            onSelect: () => onCreateTag(row.commit.oid),
                          },
                        ]
                      : []),
                    ...(onCreateBranch || onCreateTag
                      ? [{ kind: 'separator' as const, key: 'sep0' }]
                      : []),
                    ...(onCherryPick
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'cp',
                            label: `${t('history.cherryPick')} ${row.commit.shortOid}`,
                            onSelect: () => onCherryPick(row.commit.oid),
                          },
                        ]
                      : []),
                    ...(onRevert
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'rev',
                            label: `${t('history.revert')} ${row.commit.shortOid}`,
                            onSelect: () => onRevert(row.commit.oid),
                          },
                        ]
                      : []),
                    ...(onPeekCommit
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'peek',
                            label: t('workspace.diffPeek'),
                            onSelect: () => onPeekCommit(row.commit.oid),
                          },
                        ]
                      : []),
                    ...(onResetCommit ||
                    (onInteractiveRebase && row.commit.oid !== headOid) ||
                    (singleSquash?.canSquashIntoParent && onQuickSquash) ||
                    (singleSquash?.canFixupIntoParent && onFixupIntoParent)
                      ? [
                          { kind: 'separator' as const, key: 'sep1' },
                          ...(singleSquash?.canSquashIntoParent &&
                          singleSquash.squashIntoParentTarget &&
                          onQuickSquash
                            ? [
                                {
                                  kind: 'item' as const,
                                  key: 'squash-parent',
                                  label: t('quickSquash.squashIntoParentMenu'),
                                  onSelect: () =>
                                    onQuickSquash(
                                      singleSquash.squashIntoParentTarget!,
                                      singleSquash.reordersIntermediate,
                                    ),
                                },
                              ]
                            : []),
                          ...(singleSquash?.canFixupIntoParent &&
                          singleSquash.squashIntoParentTarget &&
                          onFixupIntoParent
                            ? [
                                {
                                  kind: 'item' as const,
                                  key: 'fixup-parent',
                                  label: t('quickSquash.fixupIntoParentMenu'),
                                  onSelect: () =>
                                    onFixupIntoParent(singleSquash.squashIntoParentTarget!),
                                },
                              ]
                            : []),
                          ...(onInteractiveRebase && row.commit.oid !== headOid
                            ? [
                                {
                                  kind: 'item' as const,
                                  key: 'interactive-rebase',
                                  label: t('history.interactiveRebase'),
                                  onSelect: () => onInteractiveRebase(row.commit.oid),
                                },
                              ]
                            : []),
                          ...(onResetCommit
                            ? [
                                {
                                  kind: 'item' as const,
                                  key: 'reset',
                                  label: t('history.resetHere'),
                                  onSelect: () => onResetCommit(row.commit.oid),
                                },
                              ]
                            : []),
                        ]
                      : []),
                    { kind: 'separator', key: 'sep2' },
                    {
                      kind: 'item',
                      key: 'copy',
                      label: `${t('workspace.copySha')} (${row.commit.shortOid})`,
                      onSelect: () => {
                        void navigator.clipboard?.writeText(row.commit.oid);
                      },
                    },
                    {
                      kind: 'item',
                      key: 'copy-message',
                      label: t('workspace.copyCommitMessage'),
                      onSelect: () => {
                        void navigator.clipboard?.writeText(row.commit.message);
                      },
                    },
                    ...(onExportCommitPatch
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'export-patch',
                            label: t('patch.exportCommit'),
                            onSelect: () => onExportCommitPatch(row.commit),
                          },
                        ]
                      : []),
                    ...(webRemote
                      ? [
                          { kind: 'separator' as const, key: 'sep-web' },
                          {
                            kind: 'item' as const,
                            key: 'open-web',
                            label: t('webLinks.openOnProvider', {
                              provider: webRemote.providerLabel,
                            }),
                            onSelect: () => {
                              void openExternalUrl(
                                buildWebUrl(webRemote, { kind: 'commit', oid: row.commit.oid }),
                              ).catch(() => undefined);
                            },
                          },
                          {
                            kind: 'item' as const,
                            key: 'copy-web',
                            label: t('webLinks.copyLink', { provider: webRemote.providerLabel }),
                            onSelect: () => {
                              void navigator.clipboard?.writeText(
                                buildWebUrl(webRemote, { kind: 'commit', oid: row.commit.oid }),
                              );
                            },
                          },
                        ]
                      : []),
                  ];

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
                  <RowContextMenu items={contextItems}>
                    <div>
                      <CommitGraphRow
                        row={row}
                        refs={refsByCommit.get(row.commit.oid) ?? []}
                        isHeadCommit={headOid === row.commit.oid}
                        selected={isSelected}
                        primary={isPrimary}
                        rowHeight={rowHeight}
                        graphWidth={graphWidth}
                        compactMeta={layout === 'right'}
                        formattedDate={dateFormatter.format(
                          new Date(row.commit.committedAt * 1000),
                        )}
                        onSelect={(event) => handleRowSelect(row.commit.oid, event)}
                      />
                    </div>
                  </RowContextMenu>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {activeQuery.hasNextPage ? (
        <div className="shrink-0 border-t border-border bg-background px-3 py-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-6 px-2 text-xs"
            disabled={activeQuery.isFetchingNextPage}
            onClick={() => void activeQuery.fetchNextPage()}
          >
            {activeQuery.isFetchingNextPage ? t('commits.loadingMore') : t('commits.loadMore')}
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
  primary,
  rowHeight,
  graphWidth,
  compactMeta,
  formattedDate,
  onSelect,
}: {
  row: LogRowDto;
  refs: RepositoryRefDto_Serialize[];
  isHeadCommit: boolean;
  selected: boolean;
  primary: boolean;
  rowHeight: number;
  graphWidth: number;
  compactMeta: boolean;
  formattedDate: string;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div style={{ height: rowHeight }} className="flex w-full items-center">
      {/* Graph rail sits untouched on its calm gutter surface. */}
      <div
        className="relative z-10 flex shrink-0 items-center"
        style={{ width: graphWidth, height: rowHeight }}
      >
        <GraphLaneSvg
          graph={row.graph}
          rowHeight={rowHeight}
          width={graphWidth}
          selected={selected}
        />
      </div>

      {/* Rounded selection card NEVER enters the graph rail. */}
      <button
        type="button"
        role="option"
        aria-selected={selected}
        aria-current={primary ? 'true' : undefined}
        onClick={onSelect}
        style={{ height: Math.max(rowHeight - 4, 24) }}
        className={cn(
          'mx-1.5 flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border-l-2 border-transparent px-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-primary',
          primary
            ? 'border-l-primary bg-accent font-medium text-accent-foreground ring-1 ring-primary/25 ring-inset'
            : selected
              ? 'border-l-primary/50 bg-accent/65 text-accent-foreground ring-1 ring-primary/15 ring-inset'
              : 'hover:bg-surface-muted',
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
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
          <span className="truncate">{row.commit.summary}</span>
        </span>
        <span
          className={cn(
            'flex shrink-0 items-center gap-2 text-xs',
            selected ? 'text-accent-foreground/80' : 'text-muted-foreground',
          )}
        >
          {compactMeta ? null : (
            <>
              <span className="hidden w-24 truncate md:inline">{row.commit.authorName}</span>
              <time
                dateTime={new Date(row.commit.committedAt * 1000).toISOString()}
                className="hidden w-28 truncate text-right lg:inline"
              >
                {formattedDate}
              </time>
            </>
          )}
          <code className="w-14 shrink-0 text-right font-mono">{row.commit.shortOid}</code>
        </span>
      </button>
    </div>
  );
}
