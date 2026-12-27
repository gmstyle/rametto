import { useMutation, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type {
  ChangeKindDto,
  DiffSideDto,
  FileDiffDto_Serialize,
  StatusEntryDto_Serialize,
} from '@/lib/bindings';
import { BackendCommandError, commandErrorMessageKey, type CommandMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { commitChanges, discardChanges, loadFullFileDiff, stagePatch } from './api';
import { useRepositoryLog, useRepositoryStatus, useWorktreeDiff } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { StatusSummary } from './StatusSummary';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface WorkingTreeChangesProps {
  /** Repository identifier. */
  repoId: string;
}

type WorktreeGroup = 'staged' | 'unstaged' | 'conflicted';
type WorktreeKind = ChangeKindDto | 'untracked' | 'conflict';

interface WorktreeItem {
  key: string;
  group: WorktreeGroup;
  kind: WorktreeKind;
  pathDisplay: string;
  pathBase64: string;
  originalPathDisplay: string | null;
  entry: StatusEntryDto_Serialize;
}

const changeLabelKeys = {
  added: 'fileStatus.added',
  modified: 'fileStatus.modified',
  deleted: 'fileStatus.deleted',
  renamed: 'fileStatus.renamed',
  copied: 'fileStatus.copied',
  typeChange: 'fileStatus.typeChange',
  other: 'fileStatus.other',
  untracked: 'changes.untracked',
  conflict: 'changes.conflicted',
} as const satisfies Record<WorktreeKind, string>;

function buildItems(entries: StatusEntryDto_Serialize[]): WorktreeItem[] {
  const items: WorktreeItem[] = [];
  for (const entry of entries) {
    const pathDisplay = entry.path.display;
    const pathBase64 = entry.path.bytesBase64;
    const originalPathDisplay = entry.originalPath?.display ?? null;
    if (entry.conflicted) {
      items.push({
        key: `conflicted:${pathBase64}`,
        group: 'conflicted',
        kind: 'conflict',
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
      continue;
    }
    if (entry.staged) {
      items.push({
        key: `staged:${pathBase64}`,
        group: 'staged',
        kind: entry.staged,
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
    }
    if (entry.unstaged || entry.untracked) {
      items.push({
        key: `unstaged:${pathBase64}`,
        group: 'unstaged',
        kind: entry.untracked ? 'untracked' : (entry.unstaged ?? 'other'),
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
    }
  }
  return items;
}

const groupOrder: readonly WorktreeGroup[] = ['staged', 'unstaged', 'conflicted'];
const groupLabelKeys = {
  staged: 'changes.groupStaged',
  unstaged: 'changes.groupUnstaged',
  conflicted: 'changes.groupConflicted',
} as const satisfies Record<WorktreeGroup, string>;

function kindClass(kind: WorktreeKind): string {
  switch (kind) {
    case 'added':
    case 'untracked':
      return 'bg-diff-addition-bg text-diff-addition-foreground';
    case 'deleted':
    case 'conflict':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'bg-diff-notice-bg text-diff-notice-foreground';
    default:
      return 'bg-surface-muted text-muted-foreground';
  }
}

/** Grouped working-tree status with commit form, staging actions and diff preview. */
export function WorkingTreeChanges({ repoId }: WorkingTreeChangesProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const statusQuery = useRepositoryStatus(repoId);
  const stagedQuery = useWorktreeDiff(repoId, 'staged');
  const unstagedQuery = useWorktreeDiff(repoId, 'unstaged');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<WorktreeItem | null>(null);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
  const [amend, setAmend] = useState(false);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const logQuery = useRepositoryLog(repoId, amend);
  const items = useMemo(() => buildItems(statusQuery.data?.entries ?? []), [statusQuery.data]);
  const selectedItem = items.find((item) => item.key === selectedKey) ?? items[0];
  const selectedSide: Exclude<DiffSideDto, 'commit'> | null =
    selectedItem?.group === 'staged'
      ? 'staged'
      : selectedItem?.group === 'unstaged'
        ? 'unstaged'
        : null;
  const diffQuery = selectedSide === 'staged' ? stagedQuery : unstagedQuery;
  const statusErrorKey = commandErrorMessageKey(statusQuery.error);
  const diffErrorKey = commandErrorMessageKey(diffQuery.error);
  const headCommit = logQuery.data?.pages[0]?.commits[0]?.commit;
  const effectiveMessage = commitMessage ?? (amend ? (headCommit?.message ?? '') : '');

  const stageMutation = useMutation({
    mutationFn: (request: Parameters<typeof stagePatch>[1]) => stagePatch(repoId, request),
    onSuccess: () => invalidateRepositoryScopesFor(queryClient, repoId, ['status']),
  });
  const discardMutation = useMutation({
    mutationFn: (item: WorktreeItem) => discardChanges(repoId, item.entry.path),
    onSuccess: () => {
      setDiscardTarget(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
  });
  const commitMutation = useMutation({
    mutationFn: (request: { message: string; amend: boolean }) => commitChanges(repoId, request),
    onSuccess: () => {
      setCommitMessage(null);
      setAmend(false);
      invalidateRepositoryScopesFor(queryClient, repoId, ['head', 'refs', 'status']);
    },
  });
  const fullDiffMutation = useMutation({
    mutationFn: (args: { side: Exclude<DiffSideDto, 'commit'>; file: FileDiffDto_Serialize }) =>
      loadFullFileDiff(repoId, args.side, null, args.file.path),
    onSuccess: (loaded, variables) => {
      const key = `${variables.side}:${variables.file.stateToken}:${variables.file.path.bytesBase64}`;
      setFullDiffs((current) => {
        const next = new Map(current);
        next.set(key, loaded);
        return next;
      });
    },
  });

  const stageErrorKey = commandErrorMessageKey(stageMutation.error);
  const discardErrorKey = commandErrorMessageKey(discardMutation.error);
  const commitErrorKey = commandErrorMessageKey(commitMutation.error);
  const fullDiffErrorKey = commandErrorMessageKey(fullDiffMutation.error);
  const visibleStageError: CommandMessageKey | null = stageMutation.isError
    ? (stageErrorKey ?? 'staging.error')
    : null;
  const visibleDiscardError: CommandMessageKey | null = discardMutation.isError
    ? (discardErrorKey ?? 'staging.error')
    : null;
  const visibleCommitError: CommandMessageKey | null = commitMutation.isError
    ? (commitErrorKey ?? 'commit.error')
    : null;
  const hookOutput =
    commitMutation.error instanceof BackendCommandError &&
    commitMutation.error.code === 'hook_failed'
      ? (commitMutation.error.details?.output ?? null)
      : null;

  const selectedFile = useMemo(() => {
    if (!selectedItem || !selectedSide || !diffQuery.data) {
      return undefined;
    }
    return diffQuery.data.files.find((file) => file.path.bytesBase64 === selectedItem.pathBase64);
  }, [diffQuery.data, selectedItem, selectedSide]);
  const effectiveSelectedFile = useMemo(() => {
    if (!selectedFile || !selectedSide) {
      return undefined;
    }
    const key = `${selectedSide}:${selectedFile.stateToken}:${selectedFile.path.bytesBase64}`;
    return fullDiffs.get(key) ?? selectedFile;
  }, [fullDiffs, selectedFile, selectedSide]);
  const canPartialPatch =
    effectiveSelectedFile !== undefined &&
    !effectiveSelectedFile.isBinary &&
    !effectiveSelectedFile.truncated &&
    !effectiveSelectedFile.encodingLossy &&
    effectiveSelectedFile.oldPath === null &&
    effectiveSelectedFile.status !== 'renamed' &&
    effectiveSelectedFile.status !== 'copied' &&
    effectiveSelectedFile.status !== 'typeChange';

  const grouped = useMemo(() => {
    const map = new Map<WorktreeGroup, WorktreeItem[]>();
    for (const group of groupOrder) {
      map.set(group, []);
    }
    for (const item of items) {
      map.get(item.group)?.push(item);
    }
    return map;
  }, [items]);

  const tokenFor = (side: Exclude<DiffSideDto, 'commit'>, item: WorktreeItem): string | null => {
    const files = side === 'staged' ? stagedQuery.data?.files : unstagedQuery.data?.files;
    return files?.find((file) => file.path.bytesBase64 === item.pathBase64)?.stateToken ?? null;
  };

  const runWholeFile = (side: Exclude<DiffSideDto, 'commit'>, item: WorktreeItem) => {
    const stateToken = tokenFor(side, item);
    if (!stateToken) {
      return;
    }
    stageMutation.mutate({
      side,
      path: item.entry.path,
      stateToken,
      hunkId: null,
      lineIds: [],
    });
  };

  const applyHunk = (hunkId: string) => {
    if (!selectedFile || !selectedSide) {
      return;
    }
    stageMutation.mutate({
      side: selectedSide,
      path: selectedFile.path,
      stateToken: selectedFile.stateToken,
      hunkId,
      lineIds: [],
    });
  };

  const applyLine = (hunkId: string, lineId: string) => {
    if (!selectedFile || !selectedSide) {
      return;
    }
    stageMutation.mutate({
      side: selectedSide,
      path: selectedFile.path,
      stateToken: selectedFile.stateToken,
      hunkId,
      lineIds: [lineId],
    });
  };

  const canCommit = effectiveMessage.trim().length > 0 && !commitMutation.isPending;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-[var(--panel-padding)]">
      <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {t('changes.title')}
      </p>
      <StatusSummary repoId={repoId} />

      <section
        aria-label={t('commit.title')}
        className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted/40 p-3"
      >
        <h3 className="text-sm font-semibold">{t('commit.title')}</h3>
        <Textarea
          aria-label={t('commit.messageLabel')}
          placeholder={
            amend && headCommit
              ? t('commit.amendPlaceholder', { summary: headCommit.summary })
              : t('commit.messagePlaceholder')
          }
          value={effectiveMessage}
          onChange={(event) => setCommitMessage(event.target.value)}
          rows={4}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={amend}
              onChange={(event) => {
                setAmend(event.target.checked);
                setCommitMessage(null);
              }}
            />
            {t('commit.amend')}
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!canCommit}
            onClick={() => commitMutation.mutate({ message: effectiveMessage, amend })}
          >
            {commitMutation.isPending
              ? t('commit.working')
              : amend
                ? t('commit.amendButton')
                : t('commit.commitButton')}
          </Button>
        </div>
        {visibleCommitError ? (
          <p role="alert" className="text-xs text-danger">
            {t(visibleCommitError)}
          </p>
        ) : null}
        {hookOutput ? (
          <pre
            aria-label={t('commit.hookOutputLabel')}
            className="max-h-40 overflow-auto rounded-md border border-border bg-surface p-2 font-mono text-xs break-words whitespace-pre-wrap text-foreground"
          >
            {hookOutput}
          </pre>
        ) : null}
      </section>

      {statusQuery.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('changes.loading')}
        </p>
      ) : null}

      {statusQuery.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t(statusErrorKey ?? 'changes.error')}
        </p>
      ) : null}

      {visibleStageError ? (
        <p role="alert" className="text-sm text-danger">
          {t(visibleStageError)}
        </p>
      ) : null}

      {statusQuery.isSuccess && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('changes.clean')}</p>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="flex flex-col gap-3">
            {groupOrder.map((group) => {
              const groupItems = grouped.get(group) ?? [];
              if (groupItems.length === 0) {
                return null;
              }
              const headingId = `worktree-group-${group}`;
              return (
                <section key={group} aria-labelledby={headingId}>
                  <h3
                    id={headingId}
                    className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span>{t(groupLabelKeys[group])}</span>
                    <span className="tabular-nums">{groupItems.length}</span>
                  </h3>
                  <ul className="mt-1.5 space-y-0.5">
                    {groupItems.map((item) => {
                      const selected = selectedItem?.key === item.key;
                      return (
                        <li key={item.key} className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setSelectedKey(item.key)}
                            className={cn(
                              'flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent',
                              selected && 'bg-accent',
                            )}
                          >
                            <Badge className={kindClass(item.kind)}>
                              {t(changeLabelKeys[item.kind])}
                            </Badge>
                            <span className="min-w-0 truncate font-mono">{item.pathDisplay}</span>
                            {item.originalPathDisplay &&
                            item.originalPathDisplay !== item.pathDisplay ? (
                              <span className="min-w-0 truncate font-mono text-muted-foreground">
                                ← {item.originalPathDisplay}
                              </span>
                            ) : null}
                          </button>
                          {item.group === 'staged' ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-6 px-1.5 text-[0.6875rem]"
                              disabled={
                                stageMutation.isPending || tokenFor('staged', item) === null
                              }
                              aria-label={t('staging.unstageFile', { path: item.pathDisplay })}
                              onClick={() => runWholeFile('staged', item)}
                            >
                              {t('staging.unstage')}
                            </Button>
                          ) : null}
                          {item.group === 'unstaged' ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-6 px-1.5 text-[0.6875rem]"
                                disabled={
                                  stageMutation.isPending || tokenFor('unstaged', item) === null
                                }
                                aria-label={t('staging.stageFile', { path: item.pathDisplay })}
                                onClick={() => runWholeFile('unstaged', item)}
                              >
                                {t('staging.stage')}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-[0.6875rem]"
                                disabled={stageMutation.isPending}
                                aria-label={t('staging.discardFile', { path: item.pathDisplay })}
                                onClick={() => {
                                  discardMutation.reset();
                                  setDiscardTarget(item);
                                }}
                              >
                                {t('staging.discard')}
                              </Button>
                            </>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>

          {selectedItem ? (
            <div className="min-h-0 border-t border-border pt-3">
              {selectedItem.group === 'conflicted' ? (
                <p
                  role="note"
                  className="rounded-md bg-diff-notice-bg px-3 py-2 text-xs text-diff-notice-foreground"
                >
                  {t('changes.conflictNotice')}
                </p>
              ) : (
                <>
                  {diffQuery.isPending ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      {t('changes.diffLoading')}
                    </p>
                  ) : null}
                  {diffQuery.isError ? (
                    <p role="alert" className="text-sm text-danger">
                      {t(diffErrorKey ?? 'changes.diffError')}
                    </p>
                  ) : null}
                  {diffQuery.isSuccess && effectiveSelectedFile && selectedFile ? (
                    <Suspense
                      fallback={
                        <p role="status" className="text-sm text-muted-foreground">
                          {t('diff.loading')}
                        </p>
                      }
                    >
                      <DiffViewer
                        file={effectiveSelectedFile}
                        actions={
                          selectedSide && canPartialPatch
                            ? {
                                mode: selectedSide === 'staged' ? 'unstage' : 'stage',
                                disabled: stageMutation.isPending,
                                onHunk: applyHunk,
                                onLine: (hunkId, line) => applyLine(hunkId, line.id),
                              }
                            : undefined
                        }
                        onLoadFullDiff={
                          selectedSide
                            ? () =>
                                fullDiffMutation.mutate({ side: selectedSide, file: selectedFile })
                            : undefined
                        }
                        loadingFullDiff={fullDiffMutation.isPending}
                        fullDiffError={
                          fullDiffMutation.isError
                            ? t(fullDiffErrorKey ?? 'diff.loadFullError')
                            : null
                        }
                      />
                    </Suspense>
                  ) : null}
                  {diffQuery.isSuccess && !selectedFile ? (
                    <p className="text-sm text-muted-foreground">{t('changes.fileNotFound')}</p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </>
      ) : null}

      <ConfirmDialog
        open={discardTarget !== null}
        title={t('staging.discardTitle')}
        description={t('staging.discardDescription', {
          path: discardTarget?.pathDisplay ?? '',
        })}
        confirmLabel={t('staging.discardConfirm')}
        destructive
        pending={discardMutation.isPending}
        error={visibleDiscardError ? <span>{t(visibleDiscardError)}</span> : undefined}
        onCancel={() => {
          if (!discardMutation.isPending) {
            setDiscardTarget(null);
            discardMutation.reset();
          }
        }}
        onConfirm={() => {
          if (discardTarget) {
            discardMutation.mutate(discardTarget);
          }
        }}
      />
    </div>
  );
}
