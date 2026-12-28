import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Dialog } from '@/components/ui/dialog';
import type { RepositoryDto } from '@/lib/bindings';

import { CommandPalette } from './CommandPalette';
import { DetailPane } from './DetailPane';
import { OperationBanner } from './OperationBanner';
import { useRepositoryLog, useRepositoryState, useRepositoryStatus } from './queries';
import { ReflogDialog } from './ReflogDialog';
import { RefsSidebar } from './RefsSidebar';
import { RepositoryHeader } from './RepositoryHeader';
import type { Selection } from './selection';
import { useHistoryOperations } from './use-history-operations';
import { useSyncOperations } from './use-sync-operations';

const CommitGraph = lazy(() => import('./CommitGraph'));

interface RepositoryWorkspaceProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Closes the current repository view. */
  onClose: () => void;
  /** Opens the global repository picker from the command palette. */
  onOpenRepository?: () => void;
}

/** Three-pane repository browser. */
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
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(150px,0.75fr)_minmax(0,1.5fr)_minmax(230px,1fr)] overflow-hidden">
        <ErrorBoundary>
          <RefsSidebar
            repoId={repository.repoId}
            selectedCommitOid={selectedCommitOid}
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

        <ErrorBoundary>
          <Suspense
            fallback={
              <p role="status" className="p-[var(--panel-padding)] text-sm text-muted-foreground">
                {t('graph.loading')}
              </p>
            }
          >
            <CommitGraph
              repoId={repository.repoId}
              selection={effectiveSelection}
              onSelectChanges={() => setSelection({ kind: 'changes' })}
              onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
            />
          </Suspense>
        </ErrorBoundary>

        <aside
          aria-label={t('detail.title')}
          className="flex min-h-0 min-w-0 flex-col overflow-hidden border-l border-border bg-surface"
        >
          <ErrorBoundary>
            <DetailPane
              repoId={repository.repoId}
              selection={effectiveSelection}
              onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
              history={history}
            />
          </ErrorBoundary>
        </aside>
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
