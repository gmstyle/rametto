import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import type { RepositoryDto } from '@/lib/bindings';

import { DetailPane } from './DetailPane';
import { useRepositoryLog } from './queries';
import { RefsSidebar } from './RefsSidebar';
import { RepositoryHeader } from './RepositoryHeader';
import type { Selection } from './selection';

const CommitGraph = lazy(() => import('./CommitGraph'));

interface RepositoryWorkspaceProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Closes the current repository view. */
  onClose: () => void;
}

/** Three-pane read-only repository browser. */
export function RepositoryWorkspace({ repository, onClose }: RepositoryWorkspaceProps) {
  const { t } = useTranslation();
  const [selection, setSelection] = useState<Selection>(null);
  const logQuery = useRepositoryLog(repository.repoId);
  const firstCommitOid = logQuery.data?.pages[0]?.commits[0]?.commit.oid ?? null;
  const effectiveSelection: Selection =
    selection ?? (firstCommitOid ? { kind: 'commit', oid: firstCommitOid } : null);
  const selectedCommitOid = effectiveSelection?.kind === 'commit' ? effectiveSelection.oid : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <RepositoryHeader repository={repository} onClose={onClose} />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(150px,0.75fr)_minmax(0,1.5fr)_minmax(230px,1fr)] overflow-hidden">
        <ErrorBoundary>
          <RefsSidebar
            repoId={repository.repoId}
            selectedCommitOid={selectedCommitOid}
            onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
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
            />
          </ErrorBoundary>
        </aside>
      </div>
    </div>
  );
}
