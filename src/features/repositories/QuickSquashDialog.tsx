import { AlertTriangle, CornerDownRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import type { InteractiveRebasePlanDto } from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';

import { useInteractiveRebasePlan } from './queries';
import {
  buildQuickSquashRequest,
  defaultQuickSquashMessage,
  type QuickSquashTarget,
} from './quick-squash';
import type { HistoryOperationsController } from './use-history-operations';

interface QuickSquashDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Resolved quick squash target, or `null` when closed. */
  target: QuickSquashTarget | null;
  /** Whether non-contiguous selection requires reordering intermediate commits. */
  reordersIntermediate: boolean;
  /** History controller executing the underlying interactive rebase. */
  history: HistoryOperationsController;
  /** Called after a successful squash with the resulting HEAD OID. */
  onCompleted?: (headOid: string | null) => void;
  /** Closes the dialog. */
  onClose: () => void;
}

/** Fork-style dialog for squashing 1 or N commits with an editable combined message. */
export function QuickSquashDialog({
  repoId,
  target,
  reordersIntermediate,
  history,
  onCompleted,
  onClose,
}: QuickSquashDialogProps) {
  const { t } = useTranslation();
  const planQuery = useInteractiveRebasePlan(repoId, target?.baseOid ?? null, target !== null);

  const title = !target
    ? ''
    : target.mode === 'squashSelected'
      ? t('quickSquash.titleSelected', { count: target.squashOids.length + 1 })
      : target.squashOids.length > 1
        ? t('quickSquash.titleSelectedIntoParent', { count: target.squashOids.length })
        : t('quickSquash.titleIntoParent');

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !history.busy) {
          history.clearError();
          onClose();
        }
      }}
      title={title}
      className="w-[min(42rem,calc(100vw-2rem))]"
    >
      {target === null ? null : planQuery.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('interactiveRebase.loading')}
        </p>
      ) : planQuery.isError ? (
        <div className="flex flex-col gap-3">
          <CommandErrorAlert
            message={t(commandErrorMessageKey(planQuery.error) ?? 'interactiveRebase.loadError')}
            details={extractCommandErrorDetails(planQuery.error)}
          />
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={onClose}>
              {t('dialog.cancel')}
            </Button>
          </div>
        </div>
      ) : planQuery.data ? (
        <QuickSquashForm
          key={`${target.baseOid}:${target.targetOid}:${target.squashOids.join(',')}:${planQuery.data.headOid}`}
          plan={planQuery.data}
          target={target}
          reordersIntermediate={reordersIntermediate}
          history={history}
          onCompleted={onCompleted}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}

function QuickSquashForm({
  plan,
  target,
  reordersIntermediate,
  history,
  onCompleted,
  onClose,
}: {
  plan: InteractiveRebasePlanDto;
  target: QuickSquashTarget;
  reordersIntermediate: boolean;
  history: HistoryOperationsController;
  onCompleted?: (headOid: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [message, setMessage] = useState(() =>
    defaultQuickSquashMessage(plan, target.targetOid, target.squashOids),
  );

  const byOid = new Map(plan.commits.map((commit) => [commit.oid, commit]));
  const targetCommit = byOid.get(target.targetOid);
  const squashedCommits = target.squashOids
    .map((oid) => byOid.get(oid))
    .filter((commit) => commit !== undefined);
  const validPlan = Boolean(targetCommit) && squashedCommits.length === target.squashOids.length;
  const emptyMessage = message.trim().length === 0;
  const canSubmit = validPlan && !plan.dirtyWorkingTree && !emptyMessage && !history.busy;

  const handleSubmit = () => {
    if (!canSubmit) {
      return;
    }
    const request = buildQuickSquashRequest(
      plan,
      target.targetOid,
      target.squashOids,
      'squash',
      message,
    );
    if (!request) {
      return;
    }
    const undoLabel = t('quickSquash.squashUndoLabel', {
      count:
        target.mode === 'squashSelected' ? target.squashOids.length + 1 : target.squashOids.length,
    });
    void history
      .runInteractiveRebase(request, undoLabel)
      .then((result) => {
        onCompleted?.(result.headOid);
        onClose();
      })
      .catch(() => {
        /* error surfaced inside dialog via history.errorKey */
      });
  };

  return (
    <div className="flex flex-col gap-3">
      {plan.dirtyWorkingTree ? (
        <p
          role="alert"
          className="flex items-center gap-2 rounded-md bg-diff-deletion-bg px-3 py-2 text-xs text-diff-deletion-foreground"
        >
          <AlertTriangle aria-hidden className="size-4 shrink-0" />
          {t('interactiveRebase.dirtyWarning')}
        </p>
      ) : null}

      {plan.hasMergeCommits ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-3 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('interactiveRebase.mergeNotice')}
        </p>
      ) : null}

      {reordersIntermediate ? (
        <p
          role="note"
          className="rounded-md bg-diff-notice-bg px-3 py-1.5 text-xs text-diff-notice-foreground"
        >
          {t('quickSquash.reorderNotice')}
        </p>
      ) : null}

      {!validPlan ? (
        <p role="alert" className="rounded-md bg-diff-deletion-bg px-3 py-2 text-xs text-danger">
          {t('quickSquash.invalidPlanError')}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-muted/40 p-2.5 text-xs">
          <span className="font-medium text-muted-foreground">
            {t('quickSquash.targetCommitLabel')}
          </span>
          {targetCommit ? (
            <div className="flex items-center gap-2">
              <code className="shrink-0 font-mono text-primary">{targetCommit.shortOid}</code>
              <span className="truncate font-medium">{targetCommit.summary}</span>
            </div>
          ) : null}
          <span className="mt-1 font-medium text-muted-foreground">
            {t('quickSquash.squashingLabel')}
          </span>
          {squashedCommits.map((commit) => (
            <div key={commit.oid} className="flex items-center gap-2 pl-2">
              <CornerDownRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <code className="shrink-0 font-mono text-muted-foreground">{commit.shortOid}</code>
              <span className="truncate">{commit.summary}</span>
            </div>
          ))}
        </div>
      )}

      <label className="flex flex-col gap-1.5 text-xs">
        <span className="font-medium text-muted-foreground">{t('quickSquash.messageLabel')}</span>
        <Textarea
          autoFocus
          value={message}
          disabled={history.busy}
          onChange={(event) => setMessage(event.target.value)}
          className="min-h-28 font-mono text-xs"
        />
      </label>

      {emptyMessage ? (
        <p role="alert" className="text-xs text-danger">
          {t('quickSquash.emptyMessageError')}
        </p>
      ) : null}

      {history.errorKey ? (
        <p role="alert" className="text-xs text-danger">
          {t(history.errorKey)}
        </p>
      ) : null}

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="outline" disabled={history.busy} onClick={onClose}>
          {t('dialog.cancel')}
        </Button>
        <Button type="button" disabled={!canSubmit} onClick={handleSubmit}>
          {history.busy ? t('dialog.working') : t('quickSquash.submit')}
        </Button>
      </div>
    </div>
  );
}
