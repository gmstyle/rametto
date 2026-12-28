import { AlertTriangle, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import type { RepositoryOperationDto } from '@/lib/bindings';

import type { HistoryOperationsController } from './use-history-operations';

interface OperationBannerProps {
  /** Active in-progress operation marker, if any. */
  operation: RepositoryOperationDto | null;
  /** Number of unresolved conflicted files in the working tree. */
  conflictedCount: number;
  /** History operation controller. */
  history: HistoryOperationsController;
  /** Focuses the working-tree changes pane. */
  onViewConflicts: () => void;
}

/** Banner showing active merge/rebase/cherry-pick/revert controls or a safe Undo prompt. */
export function OperationBanner({
  operation,
  conflictedCount,
  history,
  onViewConflicts,
}: OperationBannerProps) {
  const { t } = useTranslation();
  const [abortOpen, setAbortOpen] = useState(false);

  const canSkip = operation === 'rebase' || operation === 'cherryPick' || operation === 'revert';
  const operationLabel = operation ? t(`history.operations.${operation}`) : '';

  if (operation) {
    return (
      <>
        <section
          role="region"
          aria-label={t('history.operationBanner', { operation: operationLabel })}
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-diff-notice-bg px-5 py-2 text-xs text-diff-notice-foreground"
        >
          <div className="flex flex-wrap items-center gap-2">
            <AlertTriangle aria-hidden className="size-4 shrink-0 text-warning" />
            <span className="font-semibold">
              {t('history.operationBanner', { operation: operationLabel })}
            </span>
            {conflictedCount > 0 ? (
              <span className="rounded-md bg-diff-deletion-bg px-1.5 py-0.5 font-medium text-diff-deletion-foreground tabular-nums">
                {t('history.conflictsRemaining', { count: conflictedCount })}
              </span>
            ) : null}
            {history.errorKey ? (
              <span role="alert" className="font-medium text-danger">
                {t(history.errorKey)}
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {conflictedCount > 0 ? (
              <Button type="button" variant="outline" size="sm" onClick={onViewConflicts}>
                {t('history.viewConflicts')}
              </Button>
            ) : null}
            {operation !== 'bisect' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  disabled={history.busy || conflictedCount > 0}
                  onClick={() => void history.runContinue()}
                >
                  {t('history.continue')}
                </Button>
                {canSkip ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={history.busy}
                    onClick={() => void history.runSkip()}
                  >
                    {t('history.skip')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={history.busy}
                  onClick={() => setAbortOpen(true)}
                >
                  {t('history.abort')}
                </Button>
              </>
            ) : null}
          </div>
        </section>

        <ConfirmDialog
          open={abortOpen}
          title={t('history.abortTitle', { operation: operationLabel })}
          description={t('history.abortDescription', { operation: operationLabel })}
          confirmLabel={t('history.abortConfirm')}
          destructive
          pending={history.busy}
          onCancel={() => {
            if (!history.busy) {
              setAbortOpen(false);
            }
          }}
          onConfirm={() => {
            void history.runAbort().finally(() => setAbortOpen(false));
          }}
        />
      </>
    );
  }

  if (history.undoEntry || history.notice || history.errorKey) {
    return (
      <section
        role="status"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-muted px-5 py-1.5 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          {history.errorKey ? (
            <span role="alert" className="font-medium text-danger">
              {t(history.errorKey)}
            </span>
          ) : null}
          {!history.errorKey && history.notice ? <span>{history.notice}</span> : null}
          {!history.errorKey && !history.notice && history.undoEntry ? (
            <span>{t('history.undoReady', { label: history.undoEntry.label })}</span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5">
          {history.undoEntry ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={history.busy}
              onClick={() => void history.runUndo()}
            >
              <Undo2 aria-hidden className="size-3.5" />
              {t('history.undo')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={t('history.dismiss')}
            onClick={() => {
              history.clearError();
              history.dismissNotice();
              history.dismissUndo();
            }}
          >
            <X aria-hidden className="size-3.5" />
          </Button>
        </div>
      </section>
    );
  }

  return null;
}
