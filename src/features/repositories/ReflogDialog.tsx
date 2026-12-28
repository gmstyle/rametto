import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import type { ReflogEntryDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryReflog } from './queries';
import type { HistoryOperationsController } from './use-history-operations';

interface ReflogDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Whether the dialog is open. */
  open: boolean;
  /** Opens or closes the dialog. */
  onOpenChange: (open: boolean) => void;
  /** Selects a commit in the workspace. */
  onSelectCommit: (oid: string) => void;
  /** History controller used for restore actions. */
  history: HistoryOperationsController;
}

/** Dialog displaying HEAD reflog entries with inspect and restore actions. */
export function ReflogDialog({
  repoId,
  open,
  onOpenChange,
  onSelectCommit,
  history,
}: ReflogDialogProps) {
  const { t, i18n } = useTranslation();
  const query = useRepositoryReflog(repoId, open, 100);
  const [hardTarget, setHardTarget] = useState<ReflogEntryDto_Serialize | null>(null);
  const errorKey = commandErrorMessageKey(query.error);
  const dateFormatter = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'short',
    timeStyle: 'short',
  });

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={t('reflog.title')}
        description={t('reflog.description')}
        className="top-0 right-0 left-auto h-screen max-h-screen w-[min(28rem,92vw)] translate-x-0 translate-y-0 rounded-none border-y-0 border-r-0 border-l border-border-strong"
      >
        <div className="r-scroll flex h-full flex-col gap-2 overflow-auto pr-1">
          {query.isPending ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('reflog.loading')}
            </p>
          ) : null}

          {query.isError ? (
            <p role="alert" className="text-sm text-danger">
              {t(errorKey ?? 'reflog.error')}
            </p>
          ) : null}

          {query.isSuccess && query.data.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('reflog.empty')}</p>
          ) : null}

          {query.isSuccess && query.data.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {query.data.map((entry) => (
                <li
                  key={`${String(entry.index)}:${entry.newOid}`}
                  className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-muted/40 p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <code className="rounded bg-surface px-1.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground">
                        {entry.selector}
                      </code>
                      <code className="font-mono text-primary">{entry.shortOid}</code>
                      <span className="truncate font-medium">{entry.message}</span>
                    </div>
                    <time
                      dateTime={new Date(entry.timestamp * 1000).toISOString()}
                      className="text-muted-foreground"
                    >
                      {dateFormatter.format(new Date(entry.timestamp * 1000))}
                    </time>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-muted-foreground">
                      {entry.committerName} &lt;{entry.committerEmail}&gt;
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem]"
                        onClick={() => {
                          onSelectCommit(entry.newOid);
                          onOpenChange(false);
                        }}
                      >
                        {t('reflog.inspect')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem]"
                        disabled={history.busy}
                        onClick={() => {
                          void history
                            .runReset({ target: entry.newOid, mode: 'mixed' })
                            .then(() => onOpenChange(false));
                        }}
                      >
                        {t('reflog.restoreMixed')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-[0.6875rem] text-danger"
                        disabled={history.busy}
                        onClick={() => setHardTarget(entry)}
                      >
                        {t('reflog.restoreHard')}
                      </Button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={hardTarget !== null}
        title={t('reflog.hardTitle', { selector: hardTarget?.selector ?? '' })}
        description={t('reflog.hardDescription', { oid: hardTarget?.shortOid ?? '' })}
        confirmLabel={t('reflog.hardConfirm')}
        destructive
        pending={history.busy}
        onCancel={() => {
          if (!history.busy) {
            setHardTarget(null);
          }
        }}
        onConfirm={() => {
          if (!hardTarget) {
            return;
          }
          void history.runReset({ target: hardTarget.newOid, mode: 'hard' }).finally(() => {
            setHardTarget(null);
            onOpenChange(false);
          });
        }}
      />
    </>
  );
}
