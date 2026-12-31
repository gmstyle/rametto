import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  CircleDot,
  Cloud,
  GitBranch,
  MoreHorizontal,
  Plus,
  Search,
  Tag,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type {
  MergeStrategyDto,
  RawPathDto,
  RefKindDto,
  RepositoryRefDto_Serialize,
  StashEntryDto,
} from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  checkoutBranch,
  createBranch,
  createTag,
  deleteBranch,
  deleteTag,
  renameBranch,
  stageAll,
  stashApply,
  stashDrop,
  stashPop,
  stashPush,
  unstageAll,
} from './api';
import {
  useRepositoryRefs,
  useRepositoryStashes,
  useRepositoryState,
  useRepositoryStatus,
} from './queries';
import { RemotesSection } from './RemotesSection';
import { SubmodulesSection } from './SubmodulesSection';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { WorktreesSection } from './WorktreesSection';

interface RefsSidebarProps {
  /** Repository identifier. */
  repoId: string;
  /** Currently selected commit, used to highlight matching references. */
  selectedCommitOid: string | null;
  /** Currently selected stash index, used to highlight the active stash row. */
  selectedStashIndex?: number | null;
  /** Active top-level workspace view. */
  activeView?: 'changes' | 'commits';
  /** Switches to the Local Changes view. */
  onSelectChanges?: () => void;
  /** Switches to the All Commits view. */
  onSelectCommits?: () => void;
  /** Selects the commit a reference resolves to. */
  onSelectCommit: (oid: string) => void;
  /** Selects a stash entry to preview its diff. */
  onSelectStash?: (entry: StashEntryDto) => void;
  /** Optional callback to fetch a specific remote. */
  onFetchRemote?: (remoteName: string) => void;
  /** Optional callback invoked when remotes change (used to clear stale sync errors). */
  onRemotesChanged?: () => void;
  /** Optional callback to merge a branch/ref into HEAD. */
  onMergeRef?: (
    target: string,
    strategy: MergeStrategyDto,
    message: string | null,
  ) => Promise<unknown>;
  /** Optional callback to rebase HEAD onto a branch/ref. */
  onRebaseOnto?: (onto: string) => Promise<unknown>;
  /** Repository root path used to suggest sibling worktree folders. */
  repoRootPath?: string;
  /** Opens a linked worktree or initialized submodule directory in a tab. */
  onOpenPathInTab?: (path: RawPathDto) => void;
  /** Optional controlled open state for the Add Worktree dialog. */
  addWorktreeOpen?: boolean;
  /** Optional callback updating the controlled Add Worktree dialog state. */
  onAddWorktreeOpenChange?: (open: boolean) => void;
}

const groupOrder: readonly RefKindDto[] = ['localBranch', 'remoteBranch', 'tag', 'other'];

const groupLabelKeys = {
  localBranch: 'refs.groups.local',
  remoteBranch: 'refs.groups.remote',
  tag: 'refs.groups.tags',
  other: 'refs.groups.other',
} as const satisfies Record<RefKindDto, string>;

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
  | { kind: 'stashDrop'; index: number }
  | { kind: 'stageAll' }
  | { kind: 'unstageAll' };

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
  stageAll: ['status'],
  unstageAll: ['status'],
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
    case 'stageAll':
      return stageAll(repoId);
    case 'unstageAll':
      return unstageAll(repoId);
  }
}

/** Zero-clutter Fork-style sidebar with Pinned, folder-grouped branches, and context menus. */
export function RefsSidebar({
  repoId,
  selectedCommitOid,
  selectedStashIndex = null,
  activeView = 'commits',
  onSelectChanges,
  onSelectCommits,
  onSelectCommit,
  onSelectStash,
  onFetchRemote,
  onRemotesChanged,
  onMergeRef,
  onRebaseOnto,
  repoRootPath,
  onOpenPathInTab,
  addWorktreeOpen,
  onAddWorktreeOpenChange,
}: RefsSidebarProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const query = useRepositoryRefs(repoId);
  const stashesQuery = useRepositoryStashes(repoId);
  const stateQuery = useRepositoryState(repoId);
  const statusQuery = useRepositoryStatus(repoId);
  const [pinnedNames, setPinnedNames] = useState<string[]>([]);
  const [selectedRef, setSelectedRef] = useState<{ fullName: string; commitOid: string } | null>(
    null,
  );
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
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
  const [noticeText, setNoticeText] = useState<string | null>(null);

  useEffect(() => {
    if (!noticeText) {
      return;
    }
    const timer = window.setTimeout(() => {
      setNoticeText(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [noticeText]);

  const actionMutation = useMutation({
    mutationFn: (action: RefAction) => executeRefAction(repoId, action),
    onSuccess: (_data, action) => {
      setBranchDialog(null);
      setTagDialog(null);
      setStashDialog(null);
      setConfirm(null);
      if (action.kind === 'stashPush') {
        setNoticeText(t('stashes.pushed'));
      } else if (action.kind === 'stashApply') {
        setNoticeText(t('stashes.applied'));
      } else if (action.kind === 'stashPop') {
        setNoticeText(t('stashes.popped'));
      } else if (action.kind === 'stashDrop') {
        setNoticeText(t('stashes.dropped'));
      } else if (action.kind === 'stageAll') {
        setNoticeText(t('staging.stagedAll'));
      } else if (action.kind === 'unstageAll') {
        setNoticeText(t('staging.unstagedAll'));
      } else if (action.kind === 'checkoutBranch') {
        setNoticeText(t('refs.checkedOut', { name: action.name }));
      }
      invalidateRepositoryScopesFor(queryClient, repoId, actionScopes[action.kind]);
    },
    onSettled: (_data, error, action) => {
      if (error && (action.kind === 'stashApply' || action.kind === 'stashPop')) {
        setNoticeText(null);
        invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'stash']);
      }
    },
  });

  const errorKey = commandErrorMessageKey(query.error);
  const stashErrorKey = commandErrorMessageKey(stashesQuery.error);
  const actionErrorKey = commandErrorMessageKey(actionMutation.error);
  const actionErrorText = actionMutation.isError ? t(actionErrorKey ?? 'refs.actionError') : null;
  const actionErrorIsConflict = actionErrorKey === 'errors.unresolvedConflicts';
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
        groups.get('other')?.push(ref);
      }
    }
    return groups;
  }, [filter, refs]);

  const activeSelectedRefFullName = useMemo(() => {
    if (!selectedCommitOid) {
      return null;
    }
    if (selectedRef && selectedRef.commitOid === selectedCommitOid) {
      return selectedRef.fullName;
    }
    const matching = refs.filter((ref) => ref.commitOid === selectedCommitOid);
    if (matching.length === 0) {
      return null;
    }
    return (
      matching.find((ref) => ref.isHead)?.fullName ??
      matching.find((ref) => ref.kind === 'localBranch')?.fullName ??
      matching.find((ref) => ref.kind === 'remoteBranch')?.fullName ??
      matching.find((ref) => ref.kind === 'tag')?.fullName ??
      matching[0]?.fullName ??
      null
    );
  }, [refs, selectedCommitOid, selectedRef]);

  const hasAny = refs.length > 0;
  const hasMatches = [...grouped.values()].some((entries) => entries.length > 0);
  const targetOid = selectedCommitOid;
  const targetLabel = targetOid
    ? t('refs.targetSelected', { oid: targetOid.slice(0, 7) })
    : t('refs.targetHead');

  const statusSummary = statusQuery.data?.summary;
  const pendingCount = statusSummary
    ? statusSummary.staged +
      statusSummary.unstaged +
      statusSummary.untracked +
      statusSummary.conflicted
    : 0;
  const tracking = stateQuery.data?.tracking ?? null;

  const runAction = (action: RefAction) => {
    setNoticeText(null);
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

  const togglePin = (name: string) => {
    setPinnedNames((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    );
  };

  const toggleFolder = (prefix: string) => {
    setCollapsedFolders((current) => ({ ...current, [prefix]: !current[prefix] }));
  };

  const buildRefMenu = (ref: RepositoryRefDto_Serialize): MenuEntry[] => {
    const items: MenuEntry[] = [];
    if (ref.kind === 'localBranch') {
      if (!ref.isHead) {
        items.push({
          kind: 'item',
          key: 'checkout',
          label: t('refs.checkoutBranch', { name: ref.name }),
          onSelect: () => runAction({ kind: 'checkoutBranch', name: ref.name }),
        });
      }
      items.push({
        kind: 'item',
        key: 'pin',
        label: pinnedNames.includes(ref.name) ? t('refs.unpinBranch') : t('refs.pinBranch'),
        onSelect: () => togglePin(ref.name),
      });
    }
    if ((ref.kind === 'localBranch' || ref.kind === 'remoteBranch') && !ref.isHead) {
      if (onMergeRef || onRebaseOnto) {
        if (items.length > 0) {
          items.push({ kind: 'separator', key: 'sep-int' });
        }
        if (onMergeRef) {
          items.push({
            kind: 'item',
            key: 'merge',
            label: t('history.mergeAction', { name: ref.name }),
            onSelect: () => setMergeDialog({ target: ref.name, strategy: 'default', message: '' }),
          });
        }
        if (onRebaseOnto) {
          items.push({
            kind: 'item',
            key: 'rebase',
            label: t('history.rebaseAction', { name: ref.name }),
            onSelect: () => setRebaseTarget(ref.name),
          });
        }
      }
    }
    if (ref.kind === 'localBranch') {
      items.push({ kind: 'separator', key: 'sep-edit' });
      items.push({
        kind: 'item',
        key: 'rename',
        label: t('refs.renameBranch', { name: ref.name }),
        onSelect: () => {
          actionMutation.reset();
          setBranchDialog({ mode: 'rename', oldName: ref.name, name: ref.name });
        },
      });
      if (!ref.isHead) {
        items.push({
          kind: 'item',
          key: 'delete',
          label: t('refs.deleteBranch', { name: ref.name }),
          destructive: true,
          onSelect: () => {
            actionMutation.reset();
            setConfirm({ kind: 'deleteBranch', name: ref.name });
          },
        });
      }
    }
    if (ref.kind === 'tag') {
      items.push({
        kind: 'item',
        key: 'delete-tag',
        label: t('refs.deleteTag', { name: ref.name }),
        destructive: true,
        onSelect: () => {
          actionMutation.reset();
          setConfirm({ kind: 'deleteTag', name: ref.name });
        },
      });
    }
    return items;
  };

  const renderRefRow = (
    ref: RepositoryRefDto_Serialize,
    displayLabel: string,
    indented = false,
  ) => {
    const commitOid = ref.commitOid;
    const selected = ref.fullName === activeSelectedRefFullName;
    const menuItems = buildRefMenu(ref);
    const Icon = ref.kind === 'tag' ? Tag : ref.kind === 'remoteBranch' ? Cloud : GitBranch;

    const row = (
      <div
        className={cn(
          'group flex items-center gap-0.5 rounded-md transition-colors hover:bg-surface-muted',
          indented && 'pl-3',
          ref.isHead && 'font-semibold',
          selected && 'bg-accent text-accent-foreground',
        )}
      >
        <button
          type="button"
          disabled={commitOid === null}
          aria-pressed={selected}
          aria-label={t('refs.selectRef', { name: ref.name })}
          title={commitOid === null ? t('refs.targetUnavailable') : ref.fullName}
          onClick={() => {
            if (commitOid !== null) {
              setSelectedRef({ fullName: ref.fullName, commitOid });
              onSelectCommit(commitOid);
            }
          }}
          onDoubleClick={() => {
            if (ref.kind === 'localBranch' && !ref.isHead) {
              runAction({ kind: 'checkoutBranch', name: ref.name });
            }
          }}
          className="flex min-w-0 flex-1 items-center justify-between gap-1.5 px-1.5 py-1 text-left text-xs disabled:pointer-events-none disabled:opacity-50"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <Icon
              aria-hidden
              className={cn(
                'size-3 shrink-0',
                ref.isHead ? 'text-primary' : 'text-muted-foreground',
              )}
            />
            <span className="truncate">{displayLabel}</span>
            {ref.isHead ? (
              <span aria-label={t('refs.head')} className="sr-only">
                {t('refs.head')}
              </span>
            ) : null}
          </span>
          {ref.isHead && tracking && (tracking.ahead > 0 || tracking.behind > 0) ? (
            <span className="shrink-0 font-mono text-[0.6875rem] text-muted-foreground tabular-nums">
              {tracking.ahead > 0 ? `↑${tracking.ahead}` : ''}
              {tracking.behind > 0 ? ` ↓${tracking.behind}` : ''}
            </span>
          ) : null}
        </button>
        {menuItems.length > 0 ? (
          <ActionMenu
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="mr-0.5 size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                disabled={actionMutation.isPending || historyBusy}
                aria-label={t('refs.actionsFor', { name: ref.name })}
                title={t('refs.actionsFor', { name: ref.name })}
              >
                <MoreHorizontal aria-hidden className="size-3.5" />
              </Button>
            }
            items={menuItems}
          />
        ) : null}
      </div>
    );

    return (
      <li key={`${ref.fullName}:${ref.kind}`}>
        {menuItems.length > 0 ? <RowContextMenu items={menuItems}>{row}</RowContextMenu> : row}
      </li>
    );
  };

  const pinnedRefs = refs.filter(
    (ref) => ref.kind === 'localBranch' && pinnedNames.includes(ref.name),
  );

  return (
    <aside aria-label={t('refs.title')} className="flex min-h-0 flex-1 flex-col bg-surface">
      {onSelectChanges || onSelectCommits ? (
        <div className="flex shrink-0 flex-col gap-0.5 border-b border-border p-2">
          {onSelectChanges ? (
            <RowContextMenu
              items={[
                {
                  kind: 'item',
                  key: 'stash-dialog',
                  label: t('stashes.pushWithOptions'),
                  disabled: actionMutation.isPending || pendingCount === 0,
                  onSelect: () => {
                    actionMutation.reset();
                    setStashDialog({ message: '', includeUntracked: true });
                  },
                },
                {
                  kind: 'item',
                  key: 'quick-stash',
                  label: t('stashes.quickStash'),
                  disabled: actionMutation.isPending || pendingCount === 0,
                  onSelect: () =>
                    runAction({ kind: 'stashPush', message: null, includeUntracked: true }),
                },
                { kind: 'separator', key: 'sep-stage' },
                {
                  kind: 'item',
                  key: 'stage-all',
                  label: t('staging.stageAll'),
                  disabled:
                    actionMutation.isPending ||
                    (statusSummary?.unstaged ?? 0) + (statusSummary?.untracked ?? 0) === 0,
                  onSelect: () => runAction({ kind: 'stageAll' }),
                },
                {
                  kind: 'item',
                  key: 'unstage-all',
                  label: t('staging.unstageAll'),
                  disabled: actionMutation.isPending || (statusSummary?.staged ?? 0) === 0,
                  onSelect: () => runAction({ kind: 'unstageAll' }),
                },
              ]}
            >
              <button
                type="button"
                aria-current={activeView === 'changes' ? 'page' : undefined}
                onClick={onSelectChanges}
                className={cn(
                  'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-surface-muted',
                  activeView === 'changes' && 'bg-accent text-accent-foreground',
                )}
              >
                <span className="flex items-center gap-2">
                  <CircleDot aria-hidden className="size-3.5" />
                  <span>{t('refs.localChanges')}</span>
                </span>
                <Badge
                  variant={
                    statusSummary && statusSummary.conflicted > 0
                      ? 'danger'
                      : pendingCount > 0
                        ? 'default'
                        : 'muted'
                  }
                  className="font-mono tabular-nums"
                >
                  {pendingCount}
                </Badge>
              </button>
            </RowContextMenu>
          ) : null}
          {onSelectCommits ? (
            <button
              type="button"
              aria-current={activeView === 'commits' ? 'page' : undefined}
              onClick={onSelectCommits}
              className={cn(
                'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors hover:bg-surface-muted',
                activeView === 'commits' && 'bg-accent text-accent-foreground',
              )}
            >
              <span className="flex items-center gap-2">
                <GitBranch aria-hidden className="size-3.5" />
                <span>{t('refs.allCommits')}</span>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="flex shrink-0 items-center justify-between gap-1 px-2.5 pt-2.5">
        <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t('refs.title')}
        </h2>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[0.6875rem]"
            disabled={actionMutation.isPending}
            aria-label={t('refs.newBranch')}
            title={t('refs.newBranch')}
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
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[0.6875rem]"
            disabled={actionMutation.isPending}
            aria-label={t('refs.newTag')}
            title={t('refs.newTag')}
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

      <div className="relative mt-2 shrink-0 px-2">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-4 size-3 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={t('refs.searchLabel')}
          placeholder={t('refs.searchPlaceholder')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="h-7 pl-7 text-xs"
        />
      </div>

      <div className="r-scroll mt-2 min-h-0 flex-1 overflow-auto px-2 pb-3">
        {query.isPending ? (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            {t('refs.loading')}
          </p>
        ) : null}

        {query.isError ? (
          <p role="alert" className="px-1 text-xs text-danger">
            {t(errorKey ?? 'refs.error')}
          </p>
        ) : null}

        {query.isSuccess && !hasAny ? (
          <p className="px-1 text-xs text-muted-foreground">{t('refs.empty')}</p>
        ) : null}

        {query.isSuccess && hasAny && !hasMatches ? (
          <p className="px-1 text-xs text-muted-foreground">{t('refs.noMatches')}</p>
        ) : null}

        {query.isSuccess && hasMatches && pinnedRefs.length > 0 ? (
          <section aria-label={t('refs.pinned')} className="mb-3">
            <h3 className="flex items-center justify-between px-1 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
              <span>{t('refs.pinned')}</span>
              <span className="font-mono tabular-nums">{pinnedRefs.length}</span>
            </h3>
            <ul className="mt-1 space-y-0.5">
              {pinnedRefs.map((ref) => renderRefRow(ref, ref.name, false))}
            </ul>
          </section>
        ) : null}

        {query.isSuccess && hasMatches
          ? groupOrder.map((kind) => {
              const entries = grouped.get(kind) ?? [];
              if (entries.length === 0) {
                return null;
              }
              const headingId = `refs-group-${kind}`;
              if (kind === 'localBranch') {
                const rootEntries: RepositoryRefDto_Serialize[] = [];
                const folders = new Map<string, RepositoryRefDto_Serialize[]>();
                for (const ref of entries) {
                  const slash = ref.name.indexOf('/');
                  if (slash > 0) {
                    const prefix = ref.name.slice(0, slash + 1);
                    const list = folders.get(prefix);
                    if (list) {
                      list.push(ref);
                    } else {
                      folders.set(prefix, [ref]);
                    }
                  } else {
                    rootEntries.push(ref);
                  }
                }
                return (
                  <section key={kind} aria-labelledby={headingId} className="mb-3 last:mb-0">
                    <h3
                      id={headingId}
                      className="flex items-center justify-between px-1 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase"
                    >
                      <span>{t(groupLabelKeys[kind])}</span>
                      <span className="font-mono tabular-nums">{entries.length}</span>
                    </h3>
                    <ul className="mt-1 space-y-0.5">
                      {rootEntries.map((ref) => renderRefRow(ref, ref.name, false))}
                    </ul>
                    {[...folders.entries()].map(([prefix, folderRefs]) => {
                      const collapsed = Boolean(collapsedFolders[prefix]);
                      return (
                        <div key={prefix} className="mt-0.5">
                          <button
                            type="button"
                            aria-expanded={!collapsed}
                            onClick={() => toggleFolder(prefix)}
                            className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-xs text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                          >
                            {collapsed ? (
                              <ChevronRight aria-hidden className="size-3" />
                            ) : (
                              <ChevronDown aria-hidden className="size-3" />
                            )}
                            <span className="truncate font-medium">{prefix}</span>
                            <span className="ml-auto font-mono text-[0.6875rem] tabular-nums">
                              {folderRefs.length}
                            </span>
                          </button>
                          {!collapsed ? (
                            <ul className="space-y-0.5">
                              {folderRefs.map((ref) =>
                                renderRefRow(ref, ref.name.slice(prefix.length), true),
                              )}
                            </ul>
                          ) : null}
                        </div>
                      );
                    })}
                  </section>
                );
              }
              return (
                <section key={kind} aria-labelledby={headingId} className="mb-3 last:mb-0">
                  <h3
                    id={headingId}
                    className="flex items-center justify-between px-1 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span>{t(groupLabelKeys[kind])}</span>
                    <span className="font-mono tabular-nums">{entries.length}</span>
                  </h3>
                  <ul className="mt-1 space-y-0.5">
                    {entries.map((ref) => renderRefRow(ref, ref.name, false))}
                  </ul>
                </section>
              );
            })
          : null}

        <section aria-label={t('stashes.title')} className="mt-3 border-t border-border pt-2.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <h3 className="text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
              {t('stashes.title')}
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[0.6875rem]"
              disabled={actionMutation.isPending}
              aria-label={t('stashes.push')}
              onClick={() => {
                actionMutation.reset();
                setStashDialog({ message: '', includeUntracked: false });
              }}
            >
              <Plus aria-hidden className="size-3" />
              {t('stashes.pushShort')}
            </Button>
          </div>
          {stashesQuery.isPending ? (
            <p role="status" className="mt-1 px-1 text-xs text-muted-foreground">
              {t('stashes.loading')}
            </p>
          ) : null}
          {stashesQuery.isError ? (
            <p role="alert" className="mt-1 px-1 text-xs text-danger">
              {t(stashErrorKey ?? 'stashes.error')}
            </p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length === 0 ? (
            <p className="mt-1 px-1 text-xs text-muted-foreground">{t('stashes.empty')}</p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length > 0 ? (
            <ul className="mt-1 space-y-0.5">
              {stashesQuery.data.map((entry) => {
                const label = entry.message || t('stashes.unnamed', { index: entry.index });
                const stashMenu: MenuEntry[] = [
                  {
                    kind: 'item',
                    key: 'apply',
                    label: t('stashes.applyAria', { index: entry.index }),
                    onSelect: () => runAction({ kind: 'stashApply', index: entry.index }),
                  },
                  {
                    kind: 'item',
                    key: 'pop',
                    label: t('stashes.popAria', { index: entry.index }),
                    onSelect: () => runAction({ kind: 'stashPop', index: entry.index }),
                  },
                  { kind: 'separator', key: 'sep' },
                  {
                    kind: 'item',
                    key: 'drop',
                    label: t('stashes.dropAria', { index: entry.index }),
                    destructive: true,
                    onSelect: () => {
                      actionMutation.reset();
                      setConfirm({
                        kind: 'dropStash',
                        index: entry.index,
                        message: entry.message,
                      });
                    },
                  },
                ];
                const stashSelected = selectedStashIndex === entry.index;
                return (
                  <li key={`${String(entry.index)}:${entry.oid}`}>
                    <RowContextMenu items={stashMenu}>
                      <div
                        className={cn(
                          'group flex items-center gap-0.5 rounded-md transition-colors hover:bg-surface-muted',
                          stashSelected && 'bg-accent text-accent-foreground',
                        )}
                      >
                        <button
                          type="button"
                          aria-pressed={stashSelected}
                          onClick={() => onSelectStash?.(entry)}
                          className="min-w-0 flex-1 truncate px-1.5 py-1 text-left text-xs"
                          title={label}
                        >
                          {label}
                        </button>
                        <ActionMenu
                          trigger={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="mr-0.5 size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              aria-label={t('refs.actionsFor', { name: label })}
                            >
                              <MoreHorizontal aria-hidden className="size-3.5" />
                            </Button>
                          }
                          items={stashMenu}
                        />
                      </div>
                    </RowContextMenu>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <RemotesSection
          repoId={repoId}
          onFetchRemote={onFetchRemote}
          onRemotesChanged={onRemotesChanged}
        />

        <WorktreesSection
          repoId={repoId}
          repoRootPath={repoRootPath}
          onOpenPathInTab={onOpenPathInTab}
          createDialogOpen={addWorktreeOpen}
          onCreateDialogOpenChange={onAddWorktreeOpenChange}
        />

        <SubmodulesSection repoId={repoId} onOpenPathInTab={onOpenPathInTab} />
      </div>

      {actionErrorText && !hasOpenDialog ? (
        <div
          role="alert"
          className="flex shrink-0 flex-col gap-1.5 border-t border-danger/30 bg-diff-deletion-bg px-2.5 py-2 text-xs text-diff-deletion-foreground"
        >
          <p className="break-words">{actionErrorText}</p>
          <div className="flex items-center justify-end gap-1.5">
            {actionErrorIsConflict && onSelectChanges ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => {
                  actionMutation.reset();
                  onSelectChanges();
                }}
              >
                {t('history.viewConflicts')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => actionMutation.reset()}
            >
              {t('history.dismiss')}
            </Button>
          </div>
        </div>
      ) : noticeText ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface-muted px-2.5 py-1.5 text-xs text-foreground"
        >
          <span className="truncate">{noticeText}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-xs"
            onClick={() => setNoticeText(null)}
          >
            {t('history.dismiss')}
          </Button>
        </div>
      ) : null}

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
