import { useMutation, useQueryClient } from '@tanstack/react-query';
import { GitMerge, GitPullRequestArrow, LogIn, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { MergeStrategyDto, RefKindDto, RepositoryRefDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  checkoutBranch,
  createBranch,
  createTag,
  deleteBranch,
  deleteTag,
  renameBranch,
  stashApply,
  stashDrop,
  stashPop,
  stashPush,
} from './api';
import { useRepositoryRefs, useRepositoryStashes } from './queries';
import { RemotesSection } from './RemotesSection';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';

interface RefsSidebarProps {
  /** Repository identifier. */
  repoId: string;
  /** Currently selected commit, used to highlight matching references. */
  selectedCommitOid: string | null;
  /** Selects the commit a reference resolves to. */
  onSelectCommit: (oid: string) => void;
  /** Optional callback to fetch a specific remote. */
  onFetchRemote?: (remoteName: string) => void;
  /** Optional callback to merge a branch/ref into HEAD. */
  onMergeRef?: (
    target: string,
    strategy: MergeStrategyDto,
    message: string | null,
  ) => Promise<unknown>;
  /** Optional callback to rebase HEAD onto a branch/ref. */
  onRebaseOnto?: (onto: string) => Promise<unknown>;
}

const groupOrder: readonly RefKindDto[] = ['localBranch', 'remoteBranch', 'tag', 'other'];

const groupLabelKeys = {
  localBranch: 'refs.groups.local',
  remoteBranch: 'refs.groups.remote',
  tag: 'refs.groups.tags',
  other: 'refs.groups.other',
} as const satisfies Record<RefKindDto, string>;

function badgeVariantForKind(kind: RefKindDto): 'branch' | 'remote' | 'tag' | 'outline' {
  switch (kind) {
    case 'localBranch':
      return 'branch';
    case 'remoteBranch':
      return 'remote';
    case 'tag':
      return 'tag';
    case 'other':
      return 'outline';
  }
}

type BranchDialogState =
  { mode: 'create'; name: string } | { mode: 'rename'; oldName: string; name: string };

interface TagDialogState {
  name: string;
  message: string;
}

interface StashDialogState {
  message: string;
  includeUntracked: boolean;
}

type ConfirmState =
  | { kind: 'deleteBranch'; name: string }
  | { kind: 'deleteTag'; name: string }
  | { kind: 'dropStash'; index: number; message: string };

type RefAction =
  | { kind: 'createBranch'; name: string; targetOid: string | null }
  | { kind: 'renameBranch'; oldName: string; newName: string }
  | { kind: 'deleteBranch'; name: string }
  | { kind: 'checkoutBranch'; name: string }
  | { kind: 'createTag'; name: string; targetOid: string | null; message: string | null }
  | { kind: 'deleteTag'; name: string }
  | { kind: 'stashPush'; message: string | null; includeUntracked: boolean }
  | { kind: 'stashApply'; index: number }
  | { kind: 'stashPop'; index: number }
  | { kind: 'stashDrop'; index: number };

const actionScopes: Record<
  RefAction['kind'],
  readonly ('status' | 'head' | 'refs' | 'stash' | 'operations')[]
> = {
  createBranch: ['head', 'refs'],
  renameBranch: ['head', 'refs'],
  deleteBranch: ['head', 'refs'],
  checkoutBranch: ['head', 'refs', 'status', 'operations'],
  createTag: ['refs'],
  deleteTag: ['refs'],
  stashPush: ['status', 'head', 'refs', 'stash'],
  stashApply: ['status'],
  stashPop: ['status', 'head', 'refs', 'stash'],
  stashDrop: ['stash'],
};

function executeRefAction(repoId: string, action: RefAction): Promise<unknown> {
  switch (action.kind) {
    case 'createBranch':
      return createBranch(repoId, { name: action.name, targetOid: action.targetOid });
    case 'renameBranch':
      return renameBranch(repoId, { oldName: action.oldName, newName: action.newName });
    case 'deleteBranch':
      return deleteBranch(repoId, action.name);
    case 'checkoutBranch':
      return checkoutBranch(repoId, action.name);
    case 'createTag':
      return createTag(repoId, {
        name: action.name,
        targetOid: action.targetOid,
        message: action.message,
      });
    case 'deleteTag':
      return deleteTag(repoId, action.name);
    case 'stashPush':
      return stashPush(repoId, {
        message: action.message,
        includeUntracked: action.includeUntracked,
      });
    case 'stashApply':
      return stashApply(repoId, action.index);
    case 'stashPop':
      return stashPop(repoId, action.index);
    case 'stashDrop':
      return stashDrop(repoId, action.index);
  }
}

/** Searchable references and stash pane with local branch, tag and stash actions. */
export function RefsSidebar({
  repoId,
  selectedCommitOid,
  onSelectCommit,
  onFetchRemote,
  onMergeRef,
  onRebaseOnto,
}: RefsSidebarProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const query = useRepositoryRefs(repoId);
  const stashesQuery = useRepositoryStashes(repoId);
  const [branchDialog, setBranchDialog] = useState<BranchDialogState | null>(null);
  const [tagDialog, setTagDialog] = useState<TagDialogState | null>(null);
  const [stashDialog, setStashDialog] = useState<StashDialogState | null>(null);
  const [mergeDialog, setMergeDialog] = useState<{
    target: string;
    strategy: MergeStrategyDto;
    message: string;
  } | null>(null);
  const [rebaseTarget, setRebaseTarget] = useState<string | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const actionMutation = useMutation({
    mutationFn: (action: RefAction) => executeRefAction(repoId, action),
    onSuccess: (_data, action) => {
      setBranchDialog(null);
      setTagDialog(null);
      setStashDialog(null);
      setConfirm(null);
      invalidateRepositoryScopesFor(queryClient, repoId, actionScopes[action.kind]);
    },
  });

  const errorKey = commandErrorMessageKey(query.error);
  const stashErrorKey = commandErrorMessageKey(stashesQuery.error);
  const actionErrorKey = commandErrorMessageKey(actionMutation.error);
  const actionErrorText = actionMutation.isError ? t(actionErrorKey ?? 'refs.actionError') : null;
  const hasOpenDialog =
    branchDialog !== null || tagDialog !== null || stashDialog !== null || confirm !== null;

  const refs = useMemo(() => query.data ?? [], [query.data]);

  const grouped = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const filtered = needle
      ? refs.filter(
          (ref) =>
            ref.name.toLowerCase().includes(needle) || ref.fullName.toLowerCase().includes(needle),
        )
      : refs;
    const groups = new Map<RefKindDto, RepositoryRefDto_Serialize[]>();
    for (const kind of groupOrder) {
      groups.set(kind, []);
    }
    for (const ref of filtered) {
      const list = groups.get(ref.kind);
      if (list) {
        list.push(ref);
      } else {
        const other = groups.get('other');
        if (other) {
          other.push(ref);
        }
      }
    }
    return groups;
  }, [filter, refs]);

  const hasAny = refs.length > 0;
  const hasMatches = [...grouped.values()].some((entries) => entries.length > 0);
  const targetOid = selectedCommitOid;
  const targetLabel = targetOid
    ? t('refs.targetSelected', { oid: targetOid.slice(0, 7) })
    : t('refs.targetHead');

  const runAction = (action: RefAction) => {
    actionMutation.reset();
    actionMutation.mutate(action);
  };

  const closeDialogs = () => {
    if (actionMutation.isPending) {
      return;
    }
    setBranchDialog(null);
    setTagDialog(null);
    setStashDialog(null);
    setConfirm(null);
    actionMutation.reset();
  };

  return (
    <aside
      aria-label={t('refs.title')}
      className="flex min-h-0 flex-col border-r border-border bg-surface p-[var(--panel-padding)]"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">{t('refs.title')}</h2>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[0.6875rem]"
            disabled={actionMutation.isPending}
            aria-label={t('refs.newBranch')}
            onClick={() => {
              actionMutation.reset();
              setBranchDialog({ mode: 'create', name: '' });
            }}
          >
            <Plus aria-hidden className="size-3" />
            {t('refs.newBranchShort')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[0.6875rem]"
            disabled={actionMutation.isPending}
            aria-label={t('refs.newTag')}
            onClick={() => {
              actionMutation.reset();
              setTagDialog({ name: '', message: '' });
            }}
          >
            <Plus aria-hidden className="size-3" />
            {t('refs.newTagShort')}
          </Button>
        </div>
      </div>

      <div className="relative mt-3">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={t('refs.searchLabel')}
          placeholder={t('refs.searchPlaceholder')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="pl-8"
        />
      </div>

      {actionErrorText && !hasOpenDialog ? (
        <p role="alert" className="mt-2 text-xs text-danger">
          {actionErrorText}
        </p>
      ) : null}

      <div className="mt-3 min-h-0 flex-1 overflow-auto">
        {query.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('refs.loading')}
          </p>
        ) : null}

        {query.isError ? (
          <p role="alert" className="text-sm text-danger">
            {t(errorKey ?? 'refs.error')}
          </p>
        ) : null}

        {query.isSuccess && !hasAny ? (
          <p className="text-sm text-muted-foreground">{t('refs.empty')}</p>
        ) : null}

        {query.isSuccess && hasAny && !hasMatches ? (
          <p className="text-sm text-muted-foreground">{t('refs.noMatches')}</p>
        ) : null}

        {query.isSuccess && hasMatches
          ? groupOrder.map((kind) => {
              const entries = grouped.get(kind) ?? [];
              if (entries.length === 0) {
                return null;
              }
              const headingId = `refs-group-${kind}`;
              return (
                <section key={kind} aria-labelledby={headingId} className="mb-4 last:mb-0">
                  <h3
                    id={headingId}
                    className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span>{t(groupLabelKeys[kind])}</span>
                    <span className="tabular-nums">{entries.length}</span>
                  </h3>
                  <ul className="mt-1.5 space-y-0.5">
                    {entries.map((ref) => {
                      const commitOid = ref.commitOid;
                      const selected = commitOid !== null && commitOid === selectedCommitOid;
                      return (
                        <li
                          key={`${ref.fullName}:${ref.kind}`}
                          className="flex items-center gap-0.5"
                        >
                          <button
                            type="button"
                            disabled={commitOid === null}
                            aria-pressed={selected}
                            aria-label={t('refs.selectRef', { name: ref.name })}
                            title={commitOid === null ? t('refs.targetUnavailable') : ref.fullName}
                            onClick={() => {
                              if (commitOid !== null) {
                                onSelectCommit(commitOid);
                              }
                            }}
                            className={cn(
                              'flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50',
                              selected && 'bg-accent text-accent-foreground',
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Badge
                                variant={badgeVariantForKind(ref.kind)}
                                className="max-w-full truncate"
                              >
                                {ref.name}
                              </Badge>
                            </span>
                            {ref.isHead ? (
                              <Badge variant="outline" aria-label={t('refs.head')}>
                                {t('refs.head')}
                              </Badge>
                            ) : null}
                          </button>
                          {ref.kind === 'localBranch' || ref.kind === 'remoteBranch' ? (
                            <>
                              {!ref.isHead && onMergeRef ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-7 shrink-0"
                                  disabled={actionMutation.isPending || historyBusy}
                                  aria-label={t('history.mergeAction', { name: ref.name })}
                                  title={t('history.mergeAction', { name: ref.name })}
                                  onClick={() =>
                                    setMergeDialog({
                                      target: ref.name,
                                      strategy: 'default',
                                      message: '',
                                    })
                                  }
                                >
                                  <GitMerge aria-hidden className="size-3.5" />
                                </Button>
                              ) : null}
                              {!ref.isHead && onRebaseOnto ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-7 shrink-0"
                                  disabled={actionMutation.isPending || historyBusy}
                                  aria-label={t('history.rebaseAction', { name: ref.name })}
                                  title={t('history.rebaseAction', { name: ref.name })}
                                  onClick={() => setRebaseTarget(ref.name)}
                                >
                                  <GitPullRequestArrow aria-hidden className="size-3.5" />
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                          {ref.kind === 'localBranch' ? (
                            <>
                              {!ref.isHead ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-7 shrink-0"
                                  disabled={actionMutation.isPending}
                                  aria-label={t('refs.checkoutBranch', { name: ref.name })}
                                  title={t('refs.checkoutBranch', { name: ref.name })}
                                  onClick={() =>
                                    runAction({ kind: 'checkoutBranch', name: ref.name })
                                  }
                                >
                                  <LogIn aria-hidden className="size-3.5" />
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7 shrink-0"
                                disabled={actionMutation.isPending}
                                aria-label={t('refs.renameBranch', { name: ref.name })}
                                title={t('refs.renameBranch', { name: ref.name })}
                                onClick={() => {
                                  actionMutation.reset();
                                  setBranchDialog({
                                    mode: 'rename',
                                    oldName: ref.name,
                                    name: ref.name,
                                  });
                                }}
                              >
                                <Pencil aria-hidden className="size-3.5" />
                              </Button>
                              {!ref.isHead ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-7 shrink-0"
                                  disabled={actionMutation.isPending}
                                  aria-label={t('refs.deleteBranch', { name: ref.name })}
                                  title={t('refs.deleteBranch', { name: ref.name })}
                                  onClick={() => {
                                    actionMutation.reset();
                                    setConfirm({ kind: 'deleteBranch', name: ref.name });
                                  }}
                                >
                                  <Trash2 aria-hidden className="size-3.5" />
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                          {ref.kind === 'tag' ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7 shrink-0"
                              disabled={actionMutation.isPending}
                              aria-label={t('refs.deleteTag', { name: ref.name })}
                              title={t('refs.deleteTag', { name: ref.name })}
                              onClick={() => {
                                actionMutation.reset();
                                setConfirm({ kind: 'deleteTag', name: ref.name });
                              }}
                            >
                              <Trash2 aria-hidden className="size-3.5" />
                            </Button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })
          : null}

        <section aria-label={t('stashes.title')} className="mt-4 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('stashes.title')}
            </h3>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-[0.6875rem]"
              disabled={actionMutation.isPending}
              aria-label={t('stashes.push')}
              onClick={() => {
                actionMutation.reset();
                setStashDialog({ message: '', includeUntracked: false });
              }}
            >
              {t('stashes.pushShort')}
            </Button>
          </div>
          {stashesQuery.isPending ? (
            <p role="status" className="mt-1.5 text-xs text-muted-foreground">
              {t('stashes.loading')}
            </p>
          ) : null}
          {stashesQuery.isError ? (
            <p role="alert" className="mt-1.5 text-xs text-danger">
              {t(stashErrorKey ?? 'stashes.error')}
            </p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length === 0 ? (
            <p className="mt-1.5 text-xs text-muted-foreground">{t('stashes.empty')}</p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length > 0 ? (
            <ul className="mt-1.5 space-y-1">
              {stashesQuery.data.map((entry) => (
                <li
                  key={`${String(entry.index)}:${entry.oid}`}
                  className="rounded-md border border-border/70 px-2 py-1.5 text-xs"
                >
                  <p className="truncate font-medium" title={entry.message}>
                    {entry.message || t('stashes.unnamed', { index: entry.index })}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-1.5 text-[0.6875rem]"
                      disabled={actionMutation.isPending}
                      aria-label={t('stashes.applyAria', { index: entry.index })}
                      onClick={() => runAction({ kind: 'stashApply', index: entry.index })}
                    >
                      {t('stashes.apply')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-1.5 text-[0.6875rem]"
                      disabled={actionMutation.isPending}
                      aria-label={t('stashes.popAria', { index: entry.index })}
                      onClick={() => runAction({ kind: 'stashPop', index: entry.index })}
                    >
                      {t('stashes.pop')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-[0.6875rem]"
                      disabled={actionMutation.isPending}
                      aria-label={t('stashes.dropAria', { index: entry.index })}
                      onClick={() => {
                        actionMutation.reset();
                        setConfirm({
                          kind: 'dropStash',
                          index: entry.index,
                          message: entry.message,
                        });
                      }}
                    >
                      {t('stashes.drop')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <RemotesSection repoId={repoId} onFetchRemote={onFetchRemote} />
      </div>

      <Dialog
        open={branchDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={
          branchDialog?.mode === 'rename'
            ? t('refs.renameBranchTitle')
            : t('refs.createBranchTitle')
        }
        description={branchDialog?.mode === 'rename' ? branchDialog.oldName : targetLabel}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={actionMutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={actionMutation.isPending || !branchDialog?.name.trim()}
              onClick={() => {
                if (!branchDialog) {
                  return;
                }
                if (branchDialog.mode === 'rename') {
                  runAction({
                    kind: 'renameBranch',
                    oldName: branchDialog.oldName,
                    newName: branchDialog.name.trim(),
                  });
                } else {
                  runAction({
                    kind: 'createBranch',
                    name: branchDialog.name.trim(),
                    targetOid,
                  });
                }
              }}
            >
              {actionMutation.isPending
                ? t('dialog.working')
                : branchDialog?.mode === 'rename'
                  ? t('refs.renameAction')
                  : t('refs.createBranchAction')}
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1.5 text-sm">
          <span>{t('refs.branchNameLabel')}</span>
          <Input
            autoFocus
            value={branchDialog?.name ?? ''}
            placeholder={t('refs.branchNamePlaceholder')}
            onChange={(event) => {
              if (branchDialog) {
                setBranchDialog({ ...branchDialog, name: event.target.value });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && branchDialog?.name.trim() && !actionMutation.isPending) {
                if (branchDialog.mode === 'rename') {
                  runAction({
                    kind: 'renameBranch',
                    oldName: branchDialog.oldName,
                    newName: branchDialog.name.trim(),
                  });
                } else {
                  runAction({
                    kind: 'createBranch',
                    name: branchDialog.name.trim(),
                    targetOid,
                  });
                }
              }
            }}
          />
        </label>
        {actionErrorText ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {actionErrorText}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={tagDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={t('refs.createTagTitle')}
        description={targetLabel}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={actionMutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={actionMutation.isPending || !tagDialog?.name.trim()}
              onClick={() => {
                if (!tagDialog) {
                  return;
                }
                runAction({
                  kind: 'createTag',
                  name: tagDialog.name.trim(),
                  targetOid,
                  message: tagDialog.message.trim() ? tagDialog.message.trim() : null,
                });
              }}
            >
              {actionMutation.isPending ? t('dialog.working') : t('refs.createTagAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('refs.tagNameLabel')}</span>
            <Input
              autoFocus
              value={tagDialog?.name ?? ''}
              placeholder={t('refs.tagNamePlaceholder')}
              onChange={(event) => {
                if (tagDialog) {
                  setTagDialog({ ...tagDialog, name: event.target.value });
                }
              }}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('refs.tagMessageLabel')}</span>
            <Textarea
              value={tagDialog?.message ?? ''}
              placeholder={t('refs.tagMessagePlaceholder')}
              onChange={(event) => {
                if (tagDialog) {
                  setTagDialog({ ...tagDialog, message: event.target.value });
                }
              }}
            />
          </label>
        </div>
        {actionErrorText ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {actionErrorText}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={stashDialog !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={t('stashes.pushTitle')}
        description={t('stashes.pushDescription')}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={actionMutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={actionMutation.isPending}
              onClick={() => {
                if (!stashDialog) {
                  return;
                }
                runAction({
                  kind: 'stashPush',
                  message: stashDialog.message.trim() ? stashDialog.message.trim() : null,
                  includeUntracked: stashDialog.includeUntracked,
                });
              }}
            >
              {actionMutation.isPending ? t('dialog.working') : t('stashes.pushAction')}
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
        open={confirm !== null}
        title={
          confirm?.kind === 'deleteBranch'
            ? t('refs.deleteBranchTitle')
            : confirm?.kind === 'deleteTag'
              ? t('refs.deleteTagTitle')
              : t('stashes.dropTitle')
        }
        description={
          confirm?.kind === 'deleteBranch'
            ? t('refs.deleteBranchDescription', { name: confirm.name })
            : confirm?.kind === 'deleteTag'
              ? t('refs.deleteTagDescription', { name: confirm.name })
              : t('stashes.dropDescription', {
                  index: confirm?.kind === 'dropStash' ? confirm.index : 0,
                })
        }
        confirmLabel={
          confirm?.kind === 'deleteBranch'
            ? t('refs.deleteBranchAction')
            : confirm?.kind === 'deleteTag'
              ? t('refs.deleteTagAction')
              : t('stashes.dropConfirm')
        }
        destructive
        pending={actionMutation.isPending}
        error={actionErrorText ? <span>{actionErrorText}</span> : undefined}
        onCancel={closeDialogs}
        onConfirm={() => {
          if (!confirm) {
            return;
          }
          if (confirm.kind === 'deleteBranch') {
            runAction({ kind: 'deleteBranch', name: confirm.name });
          } else if (confirm.kind === 'deleteTag') {
            runAction({ kind: 'deleteTag', name: confirm.name });
          } else {
            runAction({ kind: 'stashDrop', index: confirm.index });
          }
        }}
      />

      <Dialog
        open={mergeDialog !== null}
        onOpenChange={(open) => {
          if (!open && !historyBusy) {
            setMergeDialog(null);
          }
        }}
        title={t('history.mergeTitle')}
        description={t('history.mergeDescription', { target: mergeDialog?.target ?? '' })}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={historyBusy}
              onClick={() => setMergeDialog(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={historyBusy || !mergeDialog || !onMergeRef}
              onClick={() => {
                if (!mergeDialog || !onMergeRef) {
                  return;
                }
                setHistoryBusy(true);
                void onMergeRef(
                  mergeDialog.target,
                  mergeDialog.strategy,
                  mergeDialog.message.trim() ? mergeDialog.message.trim() : null,
                ).finally(() => {
                  setHistoryBusy(false);
                  setMergeDialog(null);
                });
              }}
            >
              {historyBusy ? t('dialog.working') : t('history.mergeConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span>{t('history.mergeStrategyLabel')}</span>
            <Select
              value={mergeDialog?.strategy ?? 'default'}
              onChange={(event) => {
                if (mergeDialog) {
                  setMergeDialog({
                    ...mergeDialog,
                    strategy: event.target.value as MergeStrategyDto,
                  });
                }
              }}
            >
              <option value="default">{t('history.strategyDefault')}</option>
              <option value="noFastForward">{t('history.strategyNoFastForward')}</option>
              <option value="fastForwardOnly">{t('history.strategyFastForwardOnly')}</option>
              <option value="squash">{t('history.strategySquash')}</option>
            </Select>
          </label>
          {mergeDialog?.strategy !== 'squash' ? (
            <label className="flex flex-col gap-1">
              <span>{t('history.mergeMessageLabel')}</span>
              <Input
                value={mergeDialog?.message ?? ''}
                placeholder={t('history.mergeMessagePlaceholder')}
                onChange={(event) => {
                  if (mergeDialog) {
                    setMergeDialog({ ...mergeDialog, message: event.target.value });
                  }
                }}
              />
            </label>
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={rebaseTarget !== null}
        title={t('history.rebaseTitle')}
        description={t('history.rebaseDescription', { onto: rebaseTarget ?? '' })}
        confirmLabel={t('history.rebaseConfirm')}
        pending={historyBusy}
        onCancel={() => {
          if (!historyBusy) {
            setRebaseTarget(null);
          }
        }}
        onConfirm={() => {
          if (!rebaseTarget || !onRebaseOnto) {
            return;
          }
          setHistoryBusy(true);
          void onRebaseOnto(rebaseTarget).finally(() => {
            setHistoryBusy(false);
            setRebaseTarget(null);
          });
        }}
      />
    </aside>
  );
}
