import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Dialog } from '@/components/ui/dialog';
import { SplitHandle } from '@/components/ui/split-handle';
import type { RepositoryDto } from '@/lib/bindings';

import { CommandPalette } from './CommandPalette';
import { CommitDetail } from './CommitDetail';
import { OperationBanner } from './OperationBanner';
import { useRepositoryLog, useRepositoryState, useRepositoryStatus } from './queries';
import { ReflogDialog } from './ReflogDialog';
import { RefsSidebar } from './RefsSidebar';
import { RepositoryHeader } from './RepositoryHeader';
import type { Selection } from './selection';
import { useHistoryOperations } from './use-history-operations';
import { useSyncOperations } from './use-sync-operations';

const CommitGraph = lazy(() => import('./CommitGraph'));
const WorkingTreeChanges = lazy(() =>
  import('./WorkingTreeChanges').then((module) => ({ default: module.WorkingTreeChanges })),
);

interface RepositoryWorkspaceProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Closes the current repository view. */
  onClose: () => void;
  /** Opens the global repository picker from the command palette. */
  onOpenRepository?: () => void;
}

/** Fork-style viewport-locked repository workspace with resizable splits and Diff Peek. */
export function RepositoryWorkspace({
  repository,
  onClose,
  onOpenRepository,
}: RepositoryWorkspaceProps) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<Selection>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [reflogOpen, setReflogOpen] = useState(false);
  const [peekOid, setPeekOid] = useState<string | null>(null);
  const [layout, setLayout] = useState<'bottom' | 'right'>('bottom');
  const [sidebarWidth, setSidebarWidth] = useState(236);
  const [graphPct, setGraphPct] = useState(52);
  const commitsAreaRef = useRef<HTMLDivElement>(null);

  const stateQuery = useRepositoryState(repository.repoId);
  const statusQuery = useRepositoryStatus(repository.repoId);
  const logQuery = useRepositoryLog(repository.repoId);
  const sync = useSyncOperations(repository.repoId);
  const history = useHistoryOperations(repository.repoId, () => setSelection({ kind: 'changes' }));
  const operation = stateQuery.data?.operation ?? null;
  const conflictedCount = statusQuery.data?.summary.conflicted ?? 0;
  const firstCommitOid = logQuery.data?.pages[0]?.commits[0]?.commit.oid ?? null;
  const effectiveSelection: Selection =
    selection ?? (firstCommitOid ? { kind: 'commit', oid: firstCommitOid } : null);
  const selectedCommitOid = effectiveSelection?.kind === 'commit' ? effectiveSelection.oid : null;
  const isChangesMode = effectiveSelection?.kind === 'changes';

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (
        event.key === '?' &&
        !typing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (
        event.code === 'Space' &&
        !typing &&
        !paletteOpen &&
        !reflogOpen &&
        !shortcutsOpen &&
        !isChangesMode &&
        selectedCommitOid
      ) {
        event.preventDefault();
        setPeekOid((current) => (current ? null : selectedCommitOid));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isChangesMode, paletteOpen, reflogOpen, selectedCommitOid, shortcutsOpen]);

  const handleInspectorResize = (deltaPx: number) => {
    const container = commitsAreaRef.current;
    if (!container) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const total = layout === 'right' ? rect.width : rect.height;
    if (total <= 0) {
      return;
    }
    setGraphPct((current) => Math.max(24, Math.min(78, current + (deltaPx / total) * 100)));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <RepositoryHeader
        repository={repository}
        onClose={onClose}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenReflog={() => setReflogOpen(true)}
        sync={sync}
      />
      <OperationBanner
        operation={operation}
        conflictedCount={conflictedCount}
        history={history}
        onViewConflicts={() => setSelection({ kind: 'changes' })}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="flex min-h-0 shrink-0 flex-col overflow-hidden"
          style={{ width: sidebarWidth }}
        >
          <ErrorBoundary>
            <RefsSidebar
              repoId={repository.repoId}
              selectedCommitOid={selectedCommitOid}
              activeView={isChangesMode ? 'changes' : 'commits'}
              onSelectChanges={() => setSelection({ kind: 'changes' })}
              onSelectCommits={() =>
                setSelection(firstCommitOid ? { kind: 'commit', oid: firstCommitOid } : null)
              }
              onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
              onFetchRemote={(remoteName) =>
                void sync.runFetch({ remote: remoteName, prune: false, tags: false })
              }
              onMergeRef={(target, strategy, message) =>
                history.runMerge({ target, strategy, message })
              }
              onRebaseOnto={(onto) => history.runRebase({ onto })}
            />
          </ErrorBoundary>
        </div>

        <SplitHandle
          orientation="vertical"
          label={t('workspace.resizeSidebar')}
          onDelta={(delta) =>
            setSidebarWidth((current) => Math.max(176, Math.min(380, current + delta)))
          }
        />

        {isChangesMode ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
            <ErrorBoundary>
              <Suspense
                fallback={
                  <p
                    role="status"
                    className="p-[var(--panel-padding)] text-sm text-muted-foreground"
                  >
                    {t('changes.loading')}
                  </p>
                }
              >
                <WorkingTreeChanges repoId={repository.repoId} />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : (
          <div
            ref={commitsAreaRef}
            className={
              layout === 'right'
                ? 'flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden'
                : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
            }
          >
            <div
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={
                layout === 'right'
                  ? { width: `${String(graphPct)}%` }
                  : { height: `${String(graphPct)}%` }
              }
            >
              <ErrorBoundary>
                <Suspense
                  fallback={
                    <p
                      role="status"
                      className="p-[var(--panel-padding)] text-sm text-muted-foreground"
                    >
                      {t('graph.loading')}
                    </p>
                  }
                >
                  <CommitGraph
                    repoId={repository.repoId}
                    selection={effectiveSelection}
                    onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
                    layout={layout}
                    onLayoutChange={setLayout}
                    onPeekCommit={(oid) => setPeekOid(oid)}
                    onCherryPick={(oid) =>
                      void history.runCherryPick({
                        commitOid: oid,
                        noCommit: false,
                        mainline: null,
                      })
                    }
                    onRevert={(oid) =>
                      void history.runRevert({ commitOid: oid, noCommit: false, mainline: null })
                    }
                    onResetCommit={(oid) => void history.runReset({ target: oid, mode: 'mixed' })}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>

            <SplitHandle
              orientation={layout === 'right' ? 'vertical' : 'horizontal'}
              label={t('workspace.resizeInspector')}
              onDelta={handleInspectorResize}
            />

            <aside
              aria-label={t('detail.title')}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
            >
              <ErrorBoundary>
                {selectedCommitOid ? (
                  <CommitDetail
                    repoId={repository.repoId}
                    oid={selectedCommitOid}
                    onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
                    history={history}
                  />
                ) : (
                  <p className="p-[var(--panel-padding)] text-sm text-muted-foreground">
                    {t('detail.selectPrompt')}
                  </p>
                )}
              </ErrorBoundary>
            </aside>
          </div>
        )}
      </div>

      <CommandPalette
        repoId={repository.repoId}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onSelectChanges={() => setSelection({ kind: 'changes' })}
        onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
        onOpenRepository={() => onOpenRepository?.()}
        onShowShortcuts={() => setShortcutsOpen(true)}
        onOpenReflog={() => setReflogOpen(true)}
        onContinueOperation={
          operation && operation !== 'bisect' ? () => void history.runContinue() : undefined
        }
        onSkipOperation={
          operation === 'rebase' || operation === 'cherryPick' || operation === 'revert'
            ? () => void history.runSkip()
            : undefined
        }
        onAbortOperation={
          operation && operation !== 'bisect' ? () => void history.runAbort() : undefined
        }
        onFetch={() => void sync.runFetch({ remote: null, prune: false, tags: false })}
        onPull={() =>
          void sync.runPull({ remote: null, branch: null, strategy: 'fastForwardOnly' })
        }
        onPush={() =>
          void sync.runPush({
            remote: null,
            branch: null,
            setUpstream: false,
            forceWithLease: false,
            tags: false,
          })
        }
      />

      <Dialog
        open={peekOid !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPeekOid(null);
          }
        }}
        title={t('workspace.diffPeek')}
        className="w-[min(56rem,calc(100vw-2rem))]"
      >
        {peekOid ? (
          <div className="max-h-[70vh] overflow-auto">
            <CommitDetail
              repoId={repository.repoId}
              oid={peekOid}
              onSelectCommit={(oid) => {
                setPeekOid(null);
                setSelection({ kind: 'commit', oid });
              }}
            />
          </div>
        ) : null}
      </Dialog>

      <ReflogDialog
        repoId={repository.repoId}
        open={reflogOpen}
        onOpenChange={setReflogOpen}
        onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
        history={history}
      />

      <Dialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        title={t('shortcuts.title')}
        description={t('shortcuts.description')}
      >
        <ul className="flex flex-col gap-2 text-sm">
          {[
            ['Ctrl/Cmd+K', t('shortcuts.commandPalette')],
            ['Space', t('workspace.diffPeek')],
            ['Ctrl/Cmd+O', t('shortcuts.openRepository')],
            ['Ctrl/Cmd+W', t('shortcuts.closeTab')],
            ['?', t('shortcuts.help')],
            ['Esc', t('shortcuts.closeDialog')],
          ].map(([keys, label]) => (
            <li key={keys} className="flex items-center justify-between gap-4">
              <span>{label}</span>
              <kbd className="rounded-md border border-border bg-surface-muted px-2 py-0.5 font-mono text-xs">
                {keys}
              </kbd>
            </li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
