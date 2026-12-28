import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import { CommitDetail } from './CommitDetail';
import type { Selection } from './selection';
import type { HistoryOperationsController } from './use-history-operations';

const WorkingTreeChanges = lazy(() =>
  import('./WorkingTreeChanges').then((module) => ({ default: module.WorkingTreeChanges })),
);

interface DetailPaneProps {
  /** Repository identifier. */
  repoId: string;
  /** Selected commit or working-tree changes. */
  selection: Selection;
  /** Selects another commit, for example a parent link. */
  onSelectCommit: (oid: string) => void;
  /** Optional history operation controller for commit actions. */
  history?: HistoryOperationsController;
}

/** Right-hand details for the selected commit or working-tree changes. */
export function DetailPane({ repoId, selection, onSelectCommit, history }: DetailPaneProps) {
  const { t } = useTranslation();

  if (selection === null) {
    return (
      <p className="p-[var(--panel-padding)] text-sm text-muted-foreground">
        {t('detail.selectPrompt')}
      </p>
    );
  }

  if (selection.kind === 'changes') {
    return (
      <Suspense
        fallback={
          <p role="status" className="p-[var(--panel-padding)] text-sm text-muted-foreground">
            {t('changes.loading')}
          </p>
        }
      >
        <WorkingTreeChanges repoId={repoId} />
      </Suspense>
    );
  }

  return (
    <CommitDetail
      repoId={repoId}
      oid={selection.oid}
      onSelectCommit={onSelectCommit}
      history={history}
    />
  );
}
