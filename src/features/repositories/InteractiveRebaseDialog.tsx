import { AlertTriangle, ArrowDown, ArrowUp, CornerDownRight, GripVertical } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type {
  CommitSummaryDto,
  InteractiveRebaseActionDto,
  InteractiveRebasePlanDto,
  InteractiveRebaseRequestDto,
} from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { useInteractiveRebasePlan } from './queries';
import type { HistoryOperationsController } from './use-history-operations';

interface InteractiveRebaseDialogProps {
  /** Repository identifier. */
  repoId: string;
  /** Exclusive base ancestor commit id, or `null` when closed. */
  baseOid: string | null;
  /** Current branch label shown in the header, when known. */
  branchName?: string | null;
  /** History controller executing the rebase. */
  history: HistoryOperationsController;
  /** Closes the modal. */
  onClose: () => void;
}

interface EditableRow {
  oid: string;
  commit: CommitSummaryDto;
  action: InteractiveRebaseActionDto;
  /** Manually edited message (null = use default). */
  customMessage: string | null;
}

const ACTION_SELECT_CLASS: Record<InteractiveRebaseActionDto, string> = {
  pick: 'text-foreground',
  reword: 'border-primary/60 text-primary',
  edit: 'border-warning/60 text-warning',
  squash: 'border-accent-foreground/40 text-accent-foreground',
  fixup: 'text-muted-foreground',
  drop: 'border-danger/60 text-danger',
};

function defaultSquashMessage(head: EditableRow, squashFollowers: EditableRow[]): string {
  const parts = [head.customMessage?.trim() || head.commit.message.trim()];
  for (const follower of squashFollowers) {
    parts.push(follower.commit.message.trim());
  }
  return parts.filter(Boolean).join('\n\n');
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) {
    return items;
  }
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) {
    next.splice(to, 0, moved);
  }
  return next;
}

/** Visual interactive rebase planner (`base_oid..HEAD`, oldest-first). */
export function InteractiveRebaseDialog({
  repoId,
  baseOid,
  branchName,
  history,
  onClose,
}: InteractiveRebaseDialogProps) {
  const { t } = useTranslation();
  const planQuery = useInteractiveRebasePlan(repoId, baseOid, baseOid !== null);

  return (
    <Dialog
      open={baseOid !== null}
      onOpenChange={(open) => {
        if (!open && !history.busy) {
          history.clearError();
          onClose();
        }
      }}
      title={t('interactiveRebase.title')}
      className="h-[min(46rem,calc(100vh-2rem))] max-h-[calc(100vh-2rem)] w-[min(60rem,calc(100vw-2rem))]"
      bodyClassName="mx-0 flex flex-col overflow-hidden px-0 py-0"
    >
      {baseOid === null ? null : planQuery.isPending ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {t('interactiveRebase.loading')}
        </p>
      ) : planQuery.isError ? (
        <div className="flex flex-col gap-3 p-4">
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
        <InteractiveRebasePlanner
          key={`${baseOid}:${planQuery.data.headOid}`}
          plan={planQuery.data}
          branchName={branchName}
          history={history}
          onClose={onClose}
        />
      ) : null}
    </Dialog>
  );
}

interface InteractiveRebasePlannerProps {
  plan: InteractiveRebasePlanDto;
  branchName?: string | null;
  history: HistoryOperationsController;
  onClose: () => void;
}

function InteractiveRebasePlanner({
  plan,
  branchName,
  history,
  onClose,
}: InteractiveRebasePlannerProps) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<EditableRow[]>(() =>
    plan.commits.map((commit) => ({
      oid: commit.oid,
      commit,
      action: 'pick',
      customMessage: null,
    })),
  );
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // Derive group topology and validation in a single pass.
  const analysis = useMemo(() => {
    const hasPrecedingActive = new Array<boolean>(rows.length).fill(false);
    const groupInfo = new Map<
      number,
      { headIndex: number; isLastSquash: boolean; defaultMessage: string; hasSquash: boolean }
    >();
    let lastActiveHeadIdx: number | null = null;
    let firstInvalidSquashIdx: number | null = null;

    // Collect groups first.
    const groups: { headIdx: number; squashIdxs: number[] }[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) {
        continue;
      }
      hasPrecedingActive[i] = lastActiveHeadIdx !== null;
      if (row.action === 'drop') {
        continue;
      }
      if (row.action === 'pick' || row.action === 'reword' || row.action === 'edit') {
        lastActiveHeadIdx = i;
        groups.push({ headIdx: i, squashIdxs: [] });
      } else if (lastActiveHeadIdx === null) {
        if (firstInvalidSquashIdx === null) {
          firstInvalidSquashIdx = i;
        }
      } else if (row.action === 'squash') {
        const currentGroup = groups[groups.length - 1];
        if (currentGroup) {
          currentGroup.squashIdxs.push(i);
        }
      }
    }

    for (const group of groups) {
      const headRow = rows[group.headIdx];
      if (!headRow) {
        continue;
      }
      const hasSquash = group.squashIdxs.length > 0;
      const squashRows = group.squashIdxs
        .map((idx) => rows[idx])
        .filter((item): item is EditableRow => item !== undefined);
      const combined = defaultSquashMessage(headRow, squashRows);
      groupInfo.set(group.headIdx, {
        headIndex: group.headIdx,
        isLastSquash: false,
        defaultMessage: headRow.commit.message.trim(),
        hasSquash,
      });
      const lastSquashIdx = group.squashIdxs[group.squashIdxs.length - 1];
      if (lastSquashIdx !== undefined) {
        groupInfo.set(lastSquashIdx, {
          headIndex: group.headIdx,
          isLastSquash: true,
          defaultMessage: combined,
          hasSquash: true,
        });
      }
    }

    let missingRewordMessage = false;
    const counts: Record<InteractiveRebaseActionDto, number> = {
      pick: 0,
      reword: 0,
      edit: 0,
      squash: 0,
      fixup: 0,
      drop: 0,
    };
    let resultCommits = 0;

    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) {
        continue;
      }
      counts[row.action] += 1;
      if (row.action === 'pick' || row.action === 'reword' || row.action === 'edit') {
        resultCommits += 1;
      }
      const info = groupInfo.get(i);
      if (row.action === 'reword' && !info?.hasSquash) {
        const value = row.customMessage ?? row.commit.message;
        if (!value.trim()) {
          missingRewordMessage = true;
        }
      }
      if (row.action === 'squash' && info?.isLastSquash) {
        const value = row.customMessage ?? info.defaultMessage;
        if (!value.trim()) {
          missingRewordMessage = true;
        }
      }
    }

    const unchanged =
      rows.length === plan.commits.length &&
      rows.every((row, idx) => row.oid === plan.commits[idx]?.oid && row.action === 'pick');

    return {
      hasPrecedingActive,
      groupInfo,
      firstInvalidSquashIdx,
      missingRewordMessage,
      counts,
      resultCommits,
      unchanged,
    };
  }, [plan.commits, rows]);

  const canStart =
    rows.length > 0 &&
    !plan.dirtyWorkingTree &&
    !analysis.unchanged &&
    analysis.firstInvalidSquashIdx === null &&
    !analysis.missingRewordMessage &&
    !history.busy;

  const updateAction = (index: number, nextAction: InteractiveRebaseActionDto) => {
    setRows((current) =>
      current.map((row, idx) => (idx === index ? { ...row, action: nextAction } : row)),
    );
  };

  const updateMessage = (index: number, value: string) => {
    setRows((current) =>
      current.map((row, idx) => (idx === index ? { ...row, customMessage: value } : row)),
    );
  };

  const moveRow = (from: number, to: number) => {
    setRows((current) => moveItem(current, from, to));
  };

  const handleSubmit = () => {
    if (!canStart) {
      return;
    }
    const items = rows.map((row, idx) => {
      const info = analysis.groupInfo.get(idx);
      let message: string | null = null;
      if (row.action === 'reword') {
        const raw = row.customMessage ?? row.commit.message;
        message = raw.trim() || null;
      } else if (row.action === 'squash' && info?.isLastSquash) {
        const raw = row.customMessage ?? info.defaultMessage;
        message = raw.trim() || null;
      }
      return { oid: row.oid, action: row.action, message };
    });

    const request: InteractiveRebaseRequestDto = {
      baseOid: plan.baseCommit.oid,
      items,
    };
    void history
      .runInteractiveRebase(request)
      .then(() => onClose())
      .catch(() => {
        /* error displayed inside dialog via history.errorKey */
      });
  };

  const summaryParts = (
    ['pick', 'reword', 'edit', 'squash', 'fixup', 'drop'] as InteractiveRebaseActionDto[]
  )
    .filter((key) => analysis.counts[key] > 0)
    .map((key) => `${String(analysis.counts[key])} ${key}`);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2 text-xs text-muted-foreground">
        {branchName ? (
          <Badge variant="branch" className="font-mono">
            {branchName}
          </Badge>
        ) : null}
        <Badge variant="outline" className="font-mono">
          {t('interactiveRebase.baseBadge', { oid: plan.baseCommit.shortOid })}
        </Badge>
        <span>{t('interactiveRebase.directionHint', { count: rows.length })}</span>
      </div>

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

      {analysis.firstInvalidSquashIdx !== null ? (
        <p role="alert" className="rounded-md bg-diff-deletion-bg px-3 py-1.5 text-xs text-danger">
          {t('interactiveRebase.invalidSquashOrder')}
        </p>
      ) : null}

      {analysis.missingRewordMessage ? (
        <p role="alert" className="rounded-md bg-diff-deletion-bg px-3 py-1.5 text-xs text-danger">
          {t('interactiveRebase.emptyMessageError')}
        </p>
      ) : null}

      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('interactiveRebase.emptyPlan')}</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border bg-surface">
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-muted/60 px-3 py-1.5 text-xs">
            <Badge variant="outline" className="shrink-0 font-mono">
              {t('interactiveRebase.baseLabel')}
            </Badge>
            <code className="shrink-0 font-mono text-muted-foreground">
              {plan.baseCommit.shortOid}
            </code>
            <span className="truncate text-muted-foreground">{plan.baseCommit.summary}</span>
          </div>

          <ul className="r-scroll min-h-0 flex-1 divide-y divide-border/70 overflow-auto">
            {rows.map((row, index) => {
              const canCombine = analysis.hasPrecedingActive[index] ?? false;
              const info = analysis.groupInfo.get(index);
              const showEditor =
                (row.action === 'reword' && !info?.hasSquash) ||
                (row.action === 'squash' && Boolean(info?.isLastSquash));
              const editorValue =
                row.customMessage ??
                (row.action === 'squash'
                  ? (info?.defaultMessage ?? row.commit.message)
                  : row.commit.message);
              const isDropped = row.action === 'drop';
              const isFollower = row.action === 'squash' || row.action === 'fixup';

              return (
                <li
                  key={row.oid}
                  draggable
                  onDragStart={(event) => {
                    setDragIndex(index);
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', row.oid);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (dragOverIndex !== index) {
                      setDragOverIndex(index);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverIndex === index) {
                      setDragOverIndex(null);
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragIndex !== null && dragIndex !== index) {
                      moveRow(dragIndex, index);
                    }
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  className={cn(
                    'flex flex-col gap-2 px-2.5 py-2 text-xs transition-colors',
                    isDropped && 'bg-surface-muted/30 opacity-65',
                    dragOverIndex === index && 'border-t-2 border-t-primary',
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden
                      title={t('interactiveRebase.dragHint')}
                      className="cursor-grab text-muted-foreground active:cursor-grabbing"
                    >
                      <GripVertical className="size-3.5" />
                    </span>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={index === 0 || history.busy}
                        aria-label={t('interactiveRebase.moveUp', { oid: row.commit.shortOid })}
                        onClick={() => moveRow(index, index - 1)}
                      >
                        <ArrowUp aria-hidden className="size-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={index === rows.length - 1 || history.busy}
                        aria-label={t('interactiveRebase.moveDown', { oid: row.commit.shortOid })}
                        onClick={() => moveRow(index, index + 1)}
                      >
                        <ArrowDown aria-hidden className="size-3" />
                      </Button>
                    </div>

                    <Select
                      aria-label={t('interactiveRebase.actionLabel', { oid: row.commit.shortOid })}
                      value={row.action}
                      disabled={history.busy}
                      onChange={(event) =>
                        updateAction(index, event.target.value as InteractiveRebaseActionDto)
                      }
                      className={cn(
                        'h-7 w-28 shrink-0 text-xs font-medium',
                        ACTION_SELECT_CLASS[row.action],
                      )}
                    >
                      <option value="pick">{t('interactiveRebase.actions.pick')}</option>
                      <option value="reword">{t('interactiveRebase.actions.reword')}</option>
                      <option value="edit">{t('interactiveRebase.actions.edit')}</option>
                      <option value="squash" disabled={!canCombine}>
                        {t('interactiveRebase.actions.squash')}
                      </option>
                      <option value="fixup" disabled={!canCombine}>
                        {t('interactiveRebase.actions.fixup')}
                      </option>
                      <option value="drop">{t('interactiveRebase.actions.drop')}</option>
                    </Select>

                    {isFollower ? (
                      <CornerDownRight
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : null}

                    <code
                      className={cn(
                        'shrink-0 font-mono text-muted-foreground',
                        isDropped && 'line-through',
                      )}
                    >
                      {row.commit.shortOid}
                    </code>

                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate font-medium',
                        isDropped && 'text-muted-foreground line-through',
                      )}
                    >
                      {row.commit.summary}
                    </span>

                    <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
                      {row.commit.authorName}
                    </span>
                  </div>

                  {showEditor ? (
                    <div className="pl-20">
                      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                        <span>
                          {row.action === 'squash'
                            ? t('interactiveRebase.squashMessageLabel')
                            : t('interactiveRebase.rewordMessageLabel')}
                        </span>
                        <Textarea
                          aria-label={t('interactiveRebase.messageInputLabel', {
                            oid: row.commit.shortOid,
                          })}
                          value={editorValue}
                          disabled={history.busy}
                          onChange={(event) => updateMessage(index, event.target.value)}
                          className="min-h-20 font-mono text-xs"
                        />
                      </label>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface-muted/60 px-3 py-1.5 text-xs text-muted-foreground">
            <span className="font-medium">
              {t('interactiveRebase.resultSummary', {
                count: analysis.resultCommits,
                base: plan.baseCommit.shortOid,
              })}
            </span>
            {analysis.resultCommits === 0 ? (
              <span className="font-medium text-warning">
                {t('interactiveRebase.dropAllWarning')}
              </span>
            ) : null}
          </div>
        </div>
      )}

      {history.errorKey ? (
        <p role="alert" className="text-xs text-danger">
          {t(history.errorKey)}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-xs text-muted-foreground">
          {summaryParts.length > 0
            ? `${summaryParts.join(' · ')} · ${t('interactiveRebase.rewriteNote')}`
            : t('interactiveRebase.rewriteNote')}
        </span>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" disabled={history.busy} onClick={onClose}>
            {t('dialog.cancel')}
          </Button>
          <Button type="button" disabled={!canStart} onClick={handleSubmit}>
            {history.busy ? t('dialog.working') : t('interactiveRebase.start')}
          </Button>
        </div>
      </div>
    </div>
  );
}
