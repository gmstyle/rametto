import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { Textarea } from '@/components/ui/textarea';
import type {
  ChangeKindDto,
  DiffSideDto,
  FileDiffDto_Serialize,
  StatusEntryDto_Serialize,
} from '@/lib/bindings';
import { BackendCommandError, commandErrorMessageKey, type CommandMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  commitChanges,
  discardChanges,
  loadFullFileDiff,
  openInEditor,
  revealInFileManager,
  stageAll,
  stagePatch,
  stashPush,
  unstageAll,
} from './api';
import { ConflictResolver } from './ConflictResolver';
import { useRepositoryLog, useRepositoryStatus, useWorktreeDiff } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { StatusSummary } from './StatusSummary';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface WorkingTreeChangesProps {
  /** Repository identifier. */
  repoId: string;
  /** Repository root path used when copying full file paths. */
  repoRootDisplay?: string;
}

interface StashDialogState {
  message: string;
  includeUntracked: boolean;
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

const groupOrder: readonly WorktreeGroup[] = ['conflicted', 'unstaged', 'staged'];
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

/** Fork-style two-column Local Changes view with anchored Commit Composer and ConflictResolver. */
export function WorkingTreeChanges({ repoId, repoRootDisplay }: WorkingTreeChangesProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const statusQuery = useRepositoryStatus(repoId);
  const stagedQuery = useWorktreeDiff(repoId, 'staged');
  const unstagedQuery = useWorktreeDiff(repoId, 'unstaged');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<WorktreeItem | null>(null);
  const [stashDialog, setStashDialog] = useState<StashDialogState | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [actionErrorText, setActionErrorText] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState<string | null>(null);
  const [amend, setAmend] = useState(false);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const logQuery = useRepositoryLog(repoId, amend, 'head');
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
  const subjectLine = effectiveMessage.split('\n')[0] ?? '';
  const subjectRemaining = 50 - subjectLine.length;

  const stageMutation = useMutation({
    mutationFn: (request: Parameters<typeof stagePatch>[1]) => stagePatch(repoId, request),
    onSuccess: () => {
      setActionErrorText(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
  });
  const stageAllMutation = useMutation({
    mutationFn: () => stageAll(repoId),
    onSuccess: () => {
      setActionErrorText(null);
      setNoticeText(t('staging.stagedAll'));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'staging.error'));
    },
  });
  const unstageAllMutation = useMutation({
    mutationFn: () => unstageAll(repoId),
    onSuccess: () => {
      setActionErrorText(null);
      setNoticeText(t('staging.unstagedAll'));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'staging.error'));
    },
  });
  const stashMutation = useMutation({
    mutationFn: (request: { message: string | null; includeUntracked: boolean }) =>
      stashPush(repoId, request),
    onSuccess: () => {
      setStashDialog(null);
      setActionErrorText(null);
      setNoticeText(t('stashes.pushed'));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'head', 'refs', 'stash']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'stashes.error'));
    },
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
  const batchBusy =
    stageMutation.isPending ||
    stageAllMutation.isPending ||
    unstageAllMutation.isPending ||
    stashMutation.isPending;

  const fullPathFor = (relative: string): string => {
    if (!repoRootDisplay) {
      return relative;
    }
    const base = repoRootDisplay.replace(/\/+$/, '');
    return `${base}/${relative}`;
  };

  const buildFileContextMenu = (item: WorktreeItem): MenuEntry[] => {
    const entries: MenuEntry[] = [];
    if (item.group === 'unstaged') {
      entries.push(
        {
          kind: 'item',
          key: 'stage',
          label: t('staging.stage'),
          disabled: batchBusy || tokenFor('unstaged', item) === null,
          onSelect: () => runWholeFile('unstaged', item),
        },
        {
          kind: 'item',
          key: 'stage-all',
          label: t('staging.stageAll'),
          disabled: batchBusy,
          onSelect: () => stageAllMutation.mutate(),
        },
        { kind: 'separator', key: 'sep-stash' },
        {
          kind: 'item',
          key: 'quick-stash',
          label: t('stashes.quickStash'),
          disabled: batchBusy,
          onSelect: () => stashMutation.mutate({ message: null, includeUntracked: true }),
        },
        {
          kind: 'item',
          key: 'stash-dialog',
          label: t('stashes.pushWithOptions'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({ message: '', includeUntracked: item.kind === 'untracked' });
          },
        },
        { kind: 'separator', key: 'sep-open' },
      );
    } else if (item.group === 'staged') {
      entries.push(
        {
          kind: 'item',
          key: 'unstage',
          label: t('staging.unstage'),
          disabled: batchBusy || tokenFor('staged', item) === null,
          onSelect: () => runWholeFile('staged', item),
        },
        {
          kind: 'item',
          key: 'unstage-all',
          label: t('staging.unstageAll'),
          disabled: batchBusy,
          onSelect: () => unstageAllMutation.mutate(),
        },
        { kind: 'separator', key: 'sep-stash' },
        {
          kind: 'item',
          key: 'quick-stash',
          label: t('stashes.quickStash'),
          disabled: batchBusy,
          onSelect: () => stashMutation.mutate({ message: null, includeUntracked: true }),
        },
        {
          kind: 'item',
          key: 'stash-dialog',
          label: t('stashes.pushWithOptions'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({ message: '', includeUntracked: false });
          },
        },
        { kind: 'separator', key: 'sep-open' },
      );
    }

    entries.push(
      {
        kind: 'item',
        key: 'open-editor',
        label: t('external.openFile'),
        onSelect: () => {
          void openInEditor(repoId, item.entry.path).catch((error) => {
            setNoticeText(null);
            setActionErrorText(t(commandErrorMessageKey(error) ?? 'external.openError'));
          });
        },
      },
      {
        kind: 'item',
        key: 'reveal',
        label: t('external.revealInFileManager'),
        onSelect: () => {
          void revealInFileManager(repoId, item.entry.path).catch((error) => {
            setNoticeText(null);
            setActionErrorText(t(commandErrorMessageKey(error) ?? 'external.openError'));
          });
        },
      },
      {
        kind: 'item',
        key: 'copy-rel',
        label: t('changes.copyRelativePath'),
        onSelect: () => {
          void navigator.clipboard?.writeText(item.pathDisplay);
          setNoticeText(t('changes.pathCopied'));
        },
      },
      {
        kind: 'item',
        key: 'copy-full',
        label: t('changes.copyFullPath'),
        onSelect: () => {
          void navigator.clipboard?.writeText(fullPathFor(item.pathDisplay));
          setNoticeText(t('changes.pathCopied'));
        },
      },
    );

    if (item.group === 'unstaged') {
      entries.push(
        { kind: 'separator', key: 'sep-discard' },
        {
          kind: 'item',
          key: 'discard',
          label: t('staging.discard'),
          destructive: true,
          disabled: batchBusy,
          onSelect: () => {
            discardMutation.reset();
            setDiscardTarget(item);
          },
        },
      );
    }

    return entries;
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left column: scrollable status groups + anchored Commit Composer */}
      <div className="flex w-80 shrink-0 flex-col overflow-hidden border-r border-border bg-surface">
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-background px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('changes.title')}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[0.6875rem]"
              disabled={batchBusy || items.length === 0}
              aria-label={t('stashes.push')}
              onClick={() => {
                setActionErrorText(null);
                setStashDialog({ message: '', includeUntracked: true });
              }}
            >
              <Plus aria-hidden className="size-3" />
              {t('stashes.pushShort')}
            </Button>
          </div>
          <StatusSummary repoId={repoId} compact />
        </div>

        <div className="r-scroll min-h-0 flex-1 overflow-auto p-2">
          {statusQuery.isPending ? (
            <p role="status" className="p-2 text-xs text-muted-foreground">
              {t('changes.loading')}
            </p>
          ) : null}

          {statusQuery.isError ? (
            <p role="alert" className="p-2 text-xs text-danger">
              {t(statusErrorKey ?? 'changes.error')}
            </p>
          ) : null}

          {visibleStageError ? (
            <p
              role="alert"
              className="mb-2 rounded-md bg-diff-deletion-bg p-2 text-xs text-diff-deletion-foreground"
            >
              {t(visibleStageError)}
            </p>
          ) : null}

          {actionErrorText && stashDialog === null ? (
            <div
              role="alert"
              className="mb-2 flex items-center justify-between gap-2 rounded-md bg-diff-deletion-bg px-2 py-1.5 text-xs text-diff-deletion-foreground"
            >
              <span className="min-w-0 break-words">{actionErrorText}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-5 shrink-0 px-1.5 text-[0.6875rem]"
                onClick={() => setActionErrorText(null)}
              >
                {t('history.dismiss')}
              </Button>
            </div>
          ) : noticeText ? (
            <div
              role="status"
              className="mb-2 flex items-center justify-between gap-2 rounded-md bg-surface-muted px-2 py-1 text-xs text-foreground"
            >
              <span className="min-w-0 truncate">{noticeText}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-5 shrink-0 px-1.5 text-[0.6875rem]"
                onClick={() => setNoticeText(null)}
              >
                {t('history.dismiss')}
              </Button>
            </div>
          ) : null}

          {statusQuery.isSuccess && items.length === 0 ? (
            <p className="p-2 text-xs text-muted-foreground">{t('changes.clean')}</p>
          ) : null}

          {items.length > 0 ? (
            <div className="flex flex-col gap-3">
              {groupOrder.map((group) => {
                const groupItems = grouped.get(group) ?? [];
                if (groupItems.length === 0) {
                  return null;
                }
                const headingId = `worktree-group-${group}`;
                return (
                  <section key={group} aria-labelledby={headingId}>
                    <div className="flex items-center justify-between gap-2 px-1">
                      <h3
                        id={headingId}
                        className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                      >
                        <span>{t(groupLabelKeys[group])}</span>
                        <span className="font-mono tabular-nums">{groupItems.length}</span>
                      </h3>
                      {group === 'unstaged' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-5 px-1.5 text-[0.6875rem]"
                          disabled={batchBusy}
                          onClick={() => stageAllMutation.mutate()}
                        >
                          {t('staging.stageAll')}
                        </Button>
                      ) : group === 'staged' ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-5 px-1.5 text-[0.6875rem]"
                          disabled={batchBusy}
                          onClick={() => unstageAllMutation.mutate()}
                        >
                          {t('staging.unstageAll')}
                        </Button>
                      ) : null}
                    </div>
                    <ul className="mt-1 space-y-0.5">
                      {groupItems.map((item) => {
                        const selected = selectedItem?.key === item.key;
                        return (
                          <li
                            key={item.key}
                            className="group relative flex items-center rounded-md"
                          >
                            <RowContextMenu items={buildFileContextMenu(item)}>
                              <button
                                type="button"
                                aria-pressed={selected}
                                title={item.pathDisplay}
                                onClick={() => setSelectedKey(item.key)}
                                className={cn(
                                  'flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-surface-muted focus-visible:bg-accent',
                                  selected && 'bg-accent text-accent-foreground',
                                )}
                              >
                                <Badge className={kindClass(item.kind)}>
                                  {t(changeLabelKeys[item.kind])}
                                </Badge>
                                <span className="min-w-0 truncate font-mono">
                                  {item.pathDisplay}
                                </span>
                                {item.originalPathDisplay &&
                                item.originalPathDisplay !== item.pathDisplay ? (
                                  <span className="min-w-0 truncate font-mono text-muted-foreground">
                                    ← {item.originalPathDisplay}
                                  </span>
                                ) : null}
                              </button>
                            </RowContextMenu>
                            {item.group === 'staged' ? (
                              <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center rounded bg-surface/95 pl-1 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-6 px-1.5 text-[0.6875rem]"
                                  disabled={batchBusy || tokenFor('staged', item) === null}
                                  aria-label={t('staging.unstageFile', { path: item.pathDisplay })}
                                  onClick={() => runWholeFile('staged', item)}
                                >
                                  {t('staging.unstage')}
                                </Button>
                              </div>
                            ) : null}
                            {item.group === 'unstaged' ? (
                              <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 rounded bg-surface/95 pl-1 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-6 px-1.5 text-[0.6875rem]"
                                  disabled={batchBusy || tokenFor('unstaged', item) === null}
                                  aria-label={t('staging.stageFile', { path: item.pathDisplay })}
                                  onClick={() => runWholeFile('unstaged', item)}
                                >
                                  {t('staging.stage')}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 px-1.5 text-[0.6875rem] text-danger"
                                  disabled={batchBusy}
                                  aria-label={t('staging.discardFile', { path: item.pathDisplay })}
                                  onClick={() => {
                                    discardMutation.reset();
                                    setDiscardTarget(item);
                                  }}
                                >
                                  {t('staging.discard')}
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Anchored Commit Composer */}
        <section
          aria-label={t('commit.title')}
          className="flex shrink-0 flex-col gap-2 border-t border-border bg-background p-2.5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold">{t('commit.title')}</h3>
            <span
              aria-label={t('workspace.subjectRemaining', { count: subjectRemaining })}
              className={cn(
                'font-mono text-xs tabular-nums',
                subjectRemaining < 0 ? 'text-danger' : 'text-muted-foreground',
              )}
            >
              {subjectRemaining}
            </span>
          </div>
          <Textarea
            aria-label={t('commit.messageLabel')}
            placeholder={
              amend && headCommit
                ? t('commit.amendPlaceholder', { summary: headCommit.summary })
                : t('commit.messagePlaceholder')
            }
            value={effectiveMessage}
            onChange={(event) => setCommitMessage(event.target.value)}
            rows={3}
            className="resize-none text-xs"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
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
              className="h-7 text-xs"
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
              className="max-h-32 overflow-auto rounded-md border border-border bg-surface p-2 font-mono text-xs break-words whitespace-pre-wrap text-foreground"
            >
              {hookOutput}
            </pre>
          ) : null}
        </section>
      </div>

      {/* Right column: full-height DiffViewer or 3-way ConflictResolver */}
      <div className="r-scroll min-h-0 min-w-0 flex-1 overflow-auto p-3">
        {selectedItem ? (
          selectedItem.group === 'conflicted' ? (
            <ConflictResolver repoId={repoId} path={selectedItem.entry.path} />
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
                        ? () => fullDiffMutation.mutate({ side: selectedSide, file: selectedFile })
                        : undefined
                    }
                    loadingFullDiff={fullDiffMutation.isPending}
                    fullDiffError={
                      fullDiffMutation.isError ? t(fullDiffErrorKey ?? 'diff.loadFullError') : null
                    }
                  />
                </Suspense>
              ) : null}
              {diffQuery.isSuccess && !selectedFile ? (
                <p className="text-sm text-muted-foreground">{t('changes.fileNotFound')}</p>
              ) : null}
            </>
          )
        ) : statusQuery.isSuccess ? (
          <p className="text-sm text-muted-foreground">{t('changes.clean')}</p>
        ) : null}
      </div>

      <Dialog
        open={stashDialog !== null}
        onOpenChange={(open) => {
          if (!open && !stashMutation.isPending) {
            setStashDialog(null);
            setActionErrorText(null);
          }
        }}
        title={t('stashes.pushTitle')}
        description={t('stashes.pushDescription')}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={stashMutation.isPending}
              onClick={() => {
                setStashDialog(null);
                setActionErrorText(null);
              }}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={stashMutation.isPending}
              onClick={() => {
                if (!stashDialog) {
                  return;
                }
                stashMutation.mutate({
                  message: stashDialog.message.trim() ? stashDialog.message.trim() : null,
                  includeUntracked: stashDialog.includeUntracked,
                });
              }}
            >
              {stashMutation.isPending ? t('dialog.working') : t('stashes.pushAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('stashes.messageLabel')}</span>
            <Input
              autoFocus
              value={stashDialog?.message ?? ''}
              placeholder={t('stashes.messagePlaceholder')}
              onChange={(event) => {
                if (stashDialog) {
                  setStashDialog({ ...stashDialog, message: event.target.value });
                }
              }}
            />
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={stashDialog?.includeUntracked ?? false}
              onChange={(event) => {
                if (stashDialog) {
                  setStashDialog({ ...stashDialog, includeUntracked: event.target.checked });
                }
              }}
            />
            {t('stashes.includeUntracked')}
          </label>
        </div>
        {actionErrorText ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {actionErrorText}
          </p>
        ) : null}
      </Dialog>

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
