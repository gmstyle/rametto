import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Check,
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
  DeleteRemoteRefRequestDto,
  MergeStrategyDto,
  PushTagsRequestDto_Deserialize,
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
  deleteRemoteRef,
  deleteTag,
  openExternalUrl,
  pushTags,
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
  useRepositoryRemotes,
  useRepositoryStashes,
  useRepositoryState,
  useRepositoryStatus,
} from './queries';
import {
  findMatchingRemoteBranch,
  sortTags,
  splitRemoteBranchName,
  type TagSortMode,
} from './ref-utils';
import { RemotesSection } from './RemotesSection';
import { SubmodulesSection } from './SubmodulesSection';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import {
  buildWebUrl,
  findRemoteWebInfo,
  isMergeRequestProvider,
  pickPrimaryWebRemote,
} from './web-links';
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
  /** Optional callback to push one tag or all tags via the workspace sync controller. */
  onPushTags?: (request: PushTagsRequestDto_Deserialize) => Promise<boolean>;
  /** Optional callback to delete a remote branch or tag via the workspace sync controller. */
  onDeleteRemoteRef?: (request: DeleteRemoteRefRequestDto) => Promise<boolean>;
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
  /** Optional callback to compare a branch or tag against HEAD. */
  onCompareWithHead?: (ref: RepositoryRefDto_Serialize) => void;
  /** Repository root path used to suggest sibling worktree folders. */
  repoRootPath?: string;
  /** Opens a linked worktree or initialized submodule directory in a tab. */
  onOpenPathInTab?: (path: RawPathDto) => void;
  /** Optional controlled open state for the Add Worktree dialog. */
  addWorktreeOpen?: boolean;
  /** Optional callback updating the controlled Add Worktree dialog state. */
  onAddWorktreeOpenChange?: (open: boolean) => void;
}

const groupOrder: readonly RefKindDto[] = ['localBranch', 'remoteBranch', 'other'];

const TAG_SORT_STORAGE_KEY = 'rametto:tag-sort-mode';

function readStoredTagSortMode(): TagSortMode {
  try {
    return window.localStorage.getItem(TAG_SORT_STORAGE_KEY) === 'name' ? 'name' : 'version';
  } catch {
    return 'version';
  }
}

const groupLabelKeys = {
  localBranch: 'refs.groups.local',
  remoteBranch: 'refs.groups.remote',
  tag: 'refs.groups.tags',
  other: 'refs.groups.other',
} as const satisfies Record<RefKindDto, string>;

type BranchDialogState =
  | {
      mode: 'create';
      name: string;
      targetOid: string | null;
      sourceLabel: string | null;
      checkout: boolean;
      trackUpstream: string | null;
    }
  | { mode: 'rename'; oldName: string; name: string };

interface TagDialogState {
  name: string;
  message: string;
  targetOid: string | null;
  sourceLabel: string | null;
  pushAfterCreate: boolean;
  pushRemote: string;
}

interface StashDialogState {
  message: string;
  includeUntracked: boolean;
}

type ConfirmState =
  | {
      kind: 'deleteBranch';
      name: string;
      alsoDeleteRemote: boolean;
      matchingRemote: { remote: string; branch: string } | null;
    }
  | { kind: 'deleteRemoteBranch'; remote: string; branch: string; fullLabel: string }
  | { kind: 'deleteTag'; name: string; alsoDeleteRemote: boolean; remote: string }
  | { kind: 'dropStash'; index: number; message: string };

type RefAction =
  | {
      kind: 'createBranch';
      name: string;
      targetOid: string | null;
      checkout: boolean;
      trackUpstream: string | null;
    }
  | { kind: 'renameBranch'; oldName: string; newName: string }
  | {
      kind: 'deleteBranch';
      name: string;
      remoteToDelete: { remote: string; branch: string } | null;
    }
  | { kind: 'deleteRemoteBranch'; remote: string; branch: string; fullLabel: string }
  | { kind: 'checkoutBranch'; name: string }
  | {
      kind: 'createTag';
      name: string;
      targetOid: string | null;
      message: string | null;
      pushRemote: string | null;
    }
  | { kind: 'deleteTag'; name: string; remoteToDelete: string | null }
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
  createBranch: ['head', 'refs', 'status', 'operations'],
  renameBranch: ['head', 'refs'],
  deleteBranch: ['head', 'refs'],
  deleteRemoteBranch: ['head', 'refs'],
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

interface RefActionResult {
  remoteOk?: boolean;
}

async function executeRefAction(
  repoId: string,
  action: RefAction,
  onPushTags?: (request: PushTagsRequestDto_Deserialize) => Promise<boolean>,
  onDeleteRemoteRef?: (request: DeleteRemoteRefRequestDto) => Promise<boolean>,
): Promise<RefActionResult> {
  const runDeleteRemote = async (request: DeleteRemoteRefRequestDto): Promise<boolean> => {
    if (onDeleteRemoteRef) {
      return onDeleteRemoteRef(request);
    }
    await deleteRemoteRef(repoId, request);
    return true;
  };
  switch (action.kind) {
    case 'createBranch':
      await createBranch(repoId, {
        name: action.name,
        targetOid: action.targetOid,
        checkout: action.checkout,
        trackUpstream: action.trackUpstream,
      });
      return {};
    case 'renameBranch':
      await renameBranch(repoId, { oldName: action.oldName, newName: action.newName });
      return {};
    case 'deleteBranch':
      await deleteBranch(repoId, action.name);
      if (action.remoteToDelete) {
        const remoteOk = await runDeleteRemote({
          remote: action.remoteToDelete.remote,
          kind: 'branch',
          name: action.remoteToDelete.branch,
        });
        return { remoteOk };
      }
      return {};
    case 'deleteRemoteBranch': {
      const remoteOk = await runDeleteRemote({
        remote: action.remote,
        kind: 'branch',
        name: action.branch,
      });
      return { remoteOk };
    }
    case 'checkoutBranch':
      await checkoutBranch(repoId, action.name);
      return {};
    case 'createTag':
      await createTag(repoId, {
        name: action.name,
        targetOid: action.targetOid,
        message: action.message,
      });
      if (action.pushRemote) {
        const req: PushTagsRequestDto_Deserialize = {
          remote: action.pushRemote,
          tagName: action.name,
        };
        if (onPushTags) {
          const remoteOk = await onPushTags(req);
          return { remoteOk };
        }
        await pushTags(repoId, req);
        return { remoteOk: true };
      }
      return {};
    case 'deleteTag':
      await deleteTag(repoId, action.name);
      if (action.remoteToDelete) {
        const remoteOk = await runDeleteRemote({
          remote: action.remoteToDelete,
          kind: 'tag',
          name: action.name,
        });
        return { remoteOk };
      }
      return {};
    case 'stashPush':
      await stashPush(repoId, {
        message: action.message,
        includeUntracked: action.includeUntracked,
      });
      return {};
    case 'stashApply':
      await stashApply(repoId, action.index);
      return {};
    case 'stashPop':
      await stashPop(repoId, action.index);
      return {};
    case 'stashDrop':
      await stashDrop(repoId, action.index);
      return {};
    case 'stageAll':
      await stageAll(repoId);
      return {};
    case 'unstageAll':
      await unstageAll(repoId);
      return {};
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
  onPushTags,
  onDeleteRemoteRef,
  onRemotesChanged,
  onMergeRef,
  onRebaseOnto,
  onCompareWithHead,
  repoRootPath,
  onOpenPathInTab,
  addWorktreeOpen,
  onAddWorktreeOpenChange,
}: RefsSidebarProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const query = useRepositoryRefs(repoId);
  const remotesQuery = useRepositoryRemotes(repoId);
  const stashesQuery = useRepositoryStashes(repoId);
  const stateQuery = useRepositoryState(repoId);
  const statusQuery = useRepositoryStatus(repoId);
  const [pinnedNames, setPinnedNames] = useState<string[]>([]);
  const [tagSortMode, setTagSortMode] = useState<TagSortMode>(readStoredTagSortMode);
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

  const remoteNames = useMemo(
    () => (remotesQuery.data ?? []).map((remote) => remote.name),
    [remotesQuery.data],
  );
  const defaultPushRemote = useMemo(
    () => (remoteNames.includes('origin') ? 'origin' : (remoteNames[0] ?? '')),
    [remoteNames],
  );
  const tagDateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [i18n.language],
  );

  const changeTagSortMode = (mode: TagSortMode) => {
    setTagSortMode(mode);
    try {
      window.localStorage.setItem(TAG_SORT_STORAGE_KEY, mode);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  };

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
    mutationFn: (action: RefAction) =>
      executeRefAction(repoId, action, onPushTags, onDeleteRemoteRef),
    onSuccess: (result, action) => {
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
      } else if (action.kind === 'createBranch' && action.checkout) {
        setNoticeText(t('refs.checkedOut', { name: action.name }));
      } else if (action.kind === 'createTag' && action.pushRemote && result.remoteOk) {
        setNoticeText(t('refs.tagPushed', { name: action.name }));
      } else if (action.kind === 'deleteRemoteBranch' && result.remoteOk) {
        setNoticeText(t('refs.remoteRefDeleted', { name: action.fullLabel }));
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
    groups.set('tag', []);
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

  const sortedTagEntries = useMemo(
    () => sortTags(grouped.get('tag') ?? [], tagSortMode),
    [grouped, tagSortMode],
  );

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

  const statusSummary = statusQuery.data?.summary;
  const pendingCount = statusSummary
    ? statusSummary.staged +
      statusSummary.unstaged +
      statusSummary.untracked +
      statusSummary.conflicted
    : 0;
  const tracking = stateQuery.data?.tracking ?? null;
  const headOid = stateQuery.data?.head.oid ?? null;
  const primaryWebRemote = useMemo(
    () => pickPrimaryWebRemote(remotesQuery.data ?? [], tracking?.remote),
    [remotesQuery.data, tracking?.remote],
  );

  const copyWebLink = (url: string) => {
    void navigator.clipboard?.writeText(url);
    setNoticeText(t('webLinks.linkCopied'));
  };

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

  const copyName = (value: string) => {
    void navigator.clipboard?.writeText(value);
    setNoticeText(t('refs.nameCopied', { name: value }));
  };

  const triggerPushTags = async (remote: string | null, tagName: string | null) => {
    setNoticeText(null);
    const req: PushTagsRequestDto_Deserialize = { remote, tagName };
    if (onPushTags) {
      const ok = await onPushTags(req);
      if (ok) {
        setNoticeText(tagName ? t('refs.tagPushed', { name: tagName }) : t('refs.tagsPushed'));
      }
      return;
    }
    try {
      await pushTags(repoId, req);
      setNoticeText(tagName ? t('refs.tagPushed', { name: tagName }) : t('refs.tagsPushed'));
      invalidateRepositoryScopesFor(queryClient, repoId, ['refs']);
    } catch {
      setNoticeText(t('refs.actionError'));
    }
  };

  const openCreateBranchDialog = (options: {
    name?: string;
    targetOid?: string | null;
    sourceLabel?: string | null;
    trackUpstream?: string | null;
  }) => {
    actionMutation.reset();
    setBranchDialog({
      mode: 'create',
      name: options.name ?? '',
      targetOid: options.targetOid !== undefined ? options.targetOid : targetOid,
      sourceLabel: options.sourceLabel ?? null,
      checkout: true,
      trackUpstream: options.trackUpstream ?? null,
    });
  };

  const openCreateTagDialog = (options: {
    targetOid?: string | null;
    sourceLabel?: string | null;
  }) => {
    actionMutation.reset();
    setTagDialog({
      name: '',
      message: '',
      targetOid: options.targetOid !== undefined ? options.targetOid : targetOid,
      sourceLabel: options.sourceLabel ?? null,
      pushAfterCreate: false,
      pushRemote: defaultPushRemote,
    });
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
      if (ref.commitOid !== null) {
        items.push({
          kind: 'item',
          key: 'branch-from',
          label: t('refs.newBranchFrom', { name: ref.name }),
          onSelect: () =>
            openCreateBranchDialog({
              targetOid: ref.commitOid,
              sourceLabel: ref.name,
            }),
        });
        items.push({
          kind: 'item',
          key: 'tag-on',
          label: t('refs.newTagOn', { name: ref.name }),
          onSelect: () =>
            openCreateTagDialog({
              targetOid: ref.commitOid,
              sourceLabel: ref.name,
            }),
        });
      }
      items.push({
        kind: 'item',
        key: 'pin',
        label: pinnedNames.includes(ref.name) ? t('refs.unpinBranch') : t('refs.pinBranch'),
        onSelect: () => togglePin(ref.name),
      });
    }
    if (ref.kind === 'remoteBranch') {
      const parsed = splitRemoteBranchName(ref.name, remoteNames);
      if (ref.commitOid !== null) {
        items.push({
          kind: 'item',
          key: 'branch-from',
          label: t('refs.newBranchFrom', { name: ref.name }),
          onSelect: () =>
            openCreateBranchDialog({
              name: parsed?.branch ?? '',
              targetOid: ref.commitOid,
              sourceLabel: ref.name,
              trackUpstream: ref.name,
            }),
        });
        items.push({
          kind: 'item',
          key: 'tag-on',
          label: t('refs.newTagOn', { name: ref.name }),
          onSelect: () =>
            openCreateTagDialog({
              targetOid: ref.commitOid,
              sourceLabel: ref.name,
            }),
        });
      }
    }
    if ((ref.kind === 'localBranch' || ref.kind === 'remoteBranch') && !ref.isHead) {
      if (
        onMergeRef ||
        onRebaseOnto ||
        (onCompareWithHead && ref.commitOid !== null && headOid !== null)
      ) {
        if (items.length > 0) {
          items.push({ kind: 'separator', key: 'sep-int' });
        }
        if (onCompareWithHead && ref.commitOid !== null && headOid !== null) {
          items.push({
            kind: 'item',
            key: 'compare-head',
            label: t('compare.compareWithHead'),
            onSelect: () => onCompareWithHead(ref),
          });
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
        key: 'copy-name',
        label: t('refs.copyBranchName'),
        onSelect: () => copyName(ref.name),
      });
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
        const matchingRemote = findMatchingRemoteBranch(ref.name, refs, remoteNames);
        items.push({
          kind: 'item',
          key: 'delete',
          label: t('refs.deleteBranch', { name: ref.name }),
          destructive: true,
          onSelect: () => {
            actionMutation.reset();
            setConfirm({
              kind: 'deleteBranch',
              name: ref.name,
              alsoDeleteRemote: false,
              matchingRemote,
            });
          },
        });
      }
      if (primaryWebRemote) {
        const branchUrl = buildWebUrl(primaryWebRemote, { kind: 'branch', name: ref.name });
        const prUrl = buildWebUrl(primaryWebRemote, { kind: 'createPr', headBranch: ref.name });
        items.push(
          { kind: 'separator', key: 'sep-local-web' },
          {
            kind: 'item',
            key: 'open-branch-web',
            label: t('webLinks.openOnProvider', { provider: primaryWebRemote.providerLabel }),
            onSelect: () => void openExternalUrl(branchUrl).catch(() => undefined),
          },
          {
            kind: 'item',
            key: 'copy-branch-web',
            label: t('webLinks.copyLink', { provider: primaryWebRemote.providerLabel }),
            onSelect: () => copyWebLink(branchUrl),
          },
          {
            kind: 'item',
            key: 'create-pr-web',
            label: t(
              isMergeRequestProvider(primaryWebRemote.provider)
                ? 'webLinks.createMr'
                : 'webLinks.createPr',
              { provider: primaryWebRemote.providerLabel },
            ),
            onSelect: () => void openExternalUrl(prUrl).catch(() => undefined),
          },
        );
      }
    }
    if (ref.kind === 'remoteBranch') {
      const parsed = splitRemoteBranchName(ref.name, remoteNames);
      const remoteWeb = parsed ? findRemoteWebInfo(remotesQuery.data ?? [], parsed.remote) : null;
      items.push({ kind: 'separator', key: 'sep-remote-edit' });
      items.push({
        kind: 'item',
        key: 'copy-name',
        label: t('refs.copyBranchName'),
        onSelect: () => copyName(ref.name),
      });
      if (parsed) {
        items.push({
          kind: 'item',
          key: 'delete-remote-branch',
          label: t('refs.deleteRemoteBranch', { name: ref.name }),
          destructive: true,
          onSelect: () => {
            actionMutation.reset();
            setConfirm({
              kind: 'deleteRemoteBranch',
              remote: parsed.remote,
              branch: parsed.branch,
              fullLabel: ref.name,
            });
          },
        });
      }
      if (parsed && remoteWeb) {
        const branchUrl = buildWebUrl(remoteWeb, { kind: 'branch', name: parsed.branch });
        const prUrl = buildWebUrl(remoteWeb, { kind: 'createPr', headBranch: parsed.branch });
        items.push(
          { kind: 'separator', key: 'sep-remote-web' },
          {
            kind: 'item',
            key: 'open-remote-branch-web',
            label: t('webLinks.openOnProvider', { provider: remoteWeb.providerLabel }),
            onSelect: () => void openExternalUrl(branchUrl).catch(() => undefined),
          },
          {
            kind: 'item',
            key: 'copy-remote-branch-web',
            label: t('webLinks.copyLink', { provider: remoteWeb.providerLabel }),
            onSelect: () => copyWebLink(branchUrl),
          },
          {
            kind: 'item',
            key: 'create-remote-pr-web',
            label: t(
              isMergeRequestProvider(remoteWeb.provider)
                ? 'webLinks.createMr'
                : 'webLinks.createPr',
              { provider: remoteWeb.providerLabel },
            ),
            onSelect: () => void openExternalUrl(prUrl).catch(() => undefined),
          },
        );
      }
    }
    if (ref.kind === 'tag') {
      if (remoteNames.length === 1) {
        const remote = remoteNames[0] ?? '';
        items.push({
          kind: 'item',
          key: 'push-tag',
          label: t('refs.pushTagTo', { remote }),
          onSelect: () => void triggerPushTags(remote, ref.name),
        });
      } else if (remoteNames.length > 1) {
        items.push({
          kind: 'submenu',
          key: 'push-tag-sub',
          label: t('refs.pushTagToSubmenu'),
          items: [
            {
              kind: 'item',
              key: 'push-tag-all',
              label: t('refs.allRemotes'),
              onSelect: () => void triggerPushTags(null, ref.name),
            },
            { kind: 'separator', key: 'sep-push-tag-remotes' },
            ...remoteNames.map((remote) => ({
              kind: 'item' as const,
              key: `push-tag-${remote}`,
              label: remote,
              onSelect: () => void triggerPushTags(remote, ref.name),
            })),
          ],
        });
      }
      if (ref.commitOid !== null) {
        items.push({
          kind: 'item',
          key: 'branch-from-tag',
          label: t('refs.newBranchFrom', { name: ref.name }),
          onSelect: () =>
            openCreateBranchDialog({
              targetOid: ref.commitOid,
              sourceLabel: ref.name,
            }),
        });
      }
      items.push({
        kind: 'item',
        key: 'copy-tag-name',
        label: t('refs.copyTagName'),
        onSelect: () => copyName(ref.name),
      });
      if (onCompareWithHead && ref.commitOid !== null && headOid !== null) {
        items.push({
          kind: 'item',
          key: 'compare-head',
          label: t('compare.compareWithHead'),
          onSelect: () => onCompareWithHead(ref),
        });
      }
      if (primaryWebRemote) {
        const tagUrl = buildWebUrl(primaryWebRemote, { kind: 'tag', name: ref.name });
        items.push(
          { kind: 'separator', key: 'sep-tag-web' },
          {
            kind: 'item',
            key: 'open-tag-web',
            label: t('webLinks.openOnProvider', { provider: primaryWebRemote.providerLabel }),
            onSelect: () => void openExternalUrl(tagUrl).catch(() => undefined),
          },
          {
            kind: 'item',
            key: 'copy-tag-web',
            label: t('webLinks.copyLink', { provider: primaryWebRemote.providerLabel }),
            onSelect: () => copyWebLink(tagUrl),
          },
        );
      }
      items.push({ kind: 'separator', key: 'sep-tag-del' });
      items.push({
        kind: 'item',
        key: 'delete-tag',
        label: t('refs.deleteTag', { name: ref.name }),
        destructive: true,
        onSelect: () => {
          actionMutation.reset();
          setConfirm({
            kind: 'deleteTag',
            name: ref.name,
            alsoDeleteRemote: false,
            remote: defaultPushRemote,
          });
        },
      });
    }
    return items;
  };

  const buildTagsHeaderMenu = (): MenuEntry[] => {
    const hasTags = sortedTagEntries.length > 0;
    const entries: MenuEntry[] = [
      {
        kind: 'item',
        key: 'new-tag-head',
        label: t('refs.newTagOnHead'),
        onSelect: () => openCreateTagDialog({ targetOid: null, sourceLabel: null }),
      },
    ];
    if (remoteNames.length === 1) {
      const remote = remoteNames[0] ?? '';
      entries.push({
        kind: 'item',
        key: 'push-all-tags',
        label: t('refs.pushAllTagsTo', { remote }),
        disabled: !hasTags,
        onSelect: () => void triggerPushTags(remote, null),
      });
    } else if (remoteNames.length > 1) {
      entries.push({
        kind: 'submenu',
        key: 'push-all-tags-sub',
        label: t('refs.pushAllTagsToSubmenu'),
        disabled: !hasTags,
        items: [
          {
            kind: 'item',
            key: 'push-all-tags-all',
            label: t('refs.allRemotes'),
            onSelect: () => void triggerPushTags(null, null),
          },
          { kind: 'separator', key: 'sep-push-all-remotes' },
          ...remoteNames.map((remote) => ({
            kind: 'item' as const,
            key: `push-all-tags-${remote}`,
            label: remote,
            onSelect: () => void triggerPushTags(remote, null),
          })),
        ],
      });
    }
    entries.push({ kind: 'separator', key: 'sep-sort-tags' });
    entries.push({
      kind: 'submenu',
      key: 'sort-tags',
      label: t('refs.sortTagsBy'),
      items: [
        {
          kind: 'item',
          key: 'sort-version',
          label: t('refs.sortTagsVersion'),
          icon: tagSortMode === 'version' ? <Check aria-hidden className="size-3.5" /> : undefined,
          onSelect: () => changeTagSortMode('version'),
        },
        {
          kind: 'item',
          key: 'sort-name',
          label: t('refs.sortTagsName'),
          icon: tagSortMode === 'name' ? <Check aria-hidden className="size-3.5" /> : undefined,
          onSelect: () => changeTagSortMode('name'),
        },
      ],
    });
    return entries;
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
          title={
            commitOid === null
              ? t('refs.targetUnavailable')
              : ref.kind === 'tag' && ref.isAnnotated
                ? [
                    ref.fullName,
                    ref.tagMessage,
                    ref.taggerDate
                      ? tagDateFormatter.format(new Date(ref.taggerDate * 1000))
                      : null,
                  ]
                    .filter(Boolean)
                    .join('\n')
                : ref.fullName
          }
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
            {ref.kind === 'tag' && ref.isAnnotated ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-warning"
                title={ref.tagMessage ?? undefined}
              />
            ) : null}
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
            onClick={() => openCreateBranchDialog({})}
          >
            <Plus aria-hidden className="size-3" />
            {t('refs.newBranchShort')}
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

        {query.isSuccess && (!filter.trim() || sortedTagEntries.length > 0) ? (
          <section aria-labelledby="refs-group-tag" className="mt-3 border-t border-border pt-2.5">
            <RowContextMenu items={buildTagsHeaderMenu()}>
              <div className="flex flex-wrap items-center justify-between gap-1 px-1">
                <h3
                  id="refs-group-tag"
                  className="flex min-w-0 items-center gap-1.5 text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase"
                >
                  <span>{t('refs.groups.tags')}</span>
                  <span className="font-mono tabular-nums">{sortedTagEntries.length}</span>
                </h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="ml-auto h-6 px-1.5 text-[0.6875rem]"
                  disabled={actionMutation.isPending}
                  aria-label={t('refs.newTag')}
                  title={t('refs.newTag')}
                  onClick={() => openCreateTagDialog({})}
                >
                  <Plus aria-hidden className="size-3" />
                  {t('refs.newTagShort')}
                </Button>
              </div>
            </RowContextMenu>
            {sortedTagEntries.length === 0 ? (
              <p className="mt-1 px-1 text-xs text-muted-foreground">{t('refs.emptyTags')}</p>
            ) : (
              <ul className="mt-1 space-y-0.5">
                {sortedTagEntries.map((ref) => renderRefRow(ref, ref.name, false))}
              </ul>
            )}
          </section>
        ) : null}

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
        description={
          branchDialog?.mode === 'rename'
            ? branchDialog.oldName
            : branchDialog?.sourceLabel
              ? t('refs.fromSource', { source: branchDialog.sourceLabel })
              : branchDialog?.targetOid
                ? t('refs.targetSelected', { oid: branchDialog.targetOid.slice(0, 7) })
                : t('refs.targetHead')
        }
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
                    targetOid: branchDialog.targetOid,
                    checkout: branchDialog.checkout,
                    trackUpstream: branchDialog.trackUpstream,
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
        <div className="flex flex-col gap-3">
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
                if (
                  event.key === 'Enter' &&
                  branchDialog?.name.trim() &&
                  !actionMutation.isPending
                ) {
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
                      targetOid: branchDialog.targetOid,
                      checkout: branchDialog.checkout,
                      trackUpstream: branchDialog.trackUpstream,
                    });
                  }
                }
              }}
            />
          </label>
          {branchDialog?.mode === 'create' ? (
            <div className="flex flex-col gap-1.5">
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={branchDialog.checkout}
                  onChange={(event) =>
                    setBranchDialog({ ...branchDialog, checkout: event.target.checked })
                  }
                />
                {t('refs.checkoutAfterCreate')}
              </label>
              {branchDialog.trackUpstream ? (
                <p className="text-xs text-muted-foreground">
                  {t('refs.tracksUpstream', { upstream: branchDialog.trackUpstream })}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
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
        description={
          tagDialog?.sourceLabel
            ? t('refs.fromSource', { source: tagDialog.sourceLabel })
            : tagDialog?.targetOid
              ? t('refs.targetSelected', { oid: tagDialog.targetOid.slice(0, 7) })
              : t('refs.targetHead')
        }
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
                  targetOid: tagDialog.targetOid,
                  message: tagDialog.message.trim() ? tagDialog.message.trim() : null,
                  pushRemote:
                    tagDialog.pushAfterCreate && tagDialog.pushRemote ? tagDialog.pushRemote : null,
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
          {remoteNames.length > 0 && tagDialog ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={tagDialog.pushAfterCreate}
                  onChange={(event) =>
                    setTagDialog({ ...tagDialog, pushAfterCreate: event.target.checked })
                  }
                />
                {t('refs.pushAfterCreate', { remote: tagDialog.pushRemote || defaultPushRemote })}
              </label>
              {remoteNames.length > 1 && tagDialog.pushAfterCreate ? (
                <Select
                  aria-label={t('refs.pushRemoteLabel')}
                  value={tagDialog.pushRemote || defaultPushRemote}
                  onChange={(event) =>
                    setTagDialog({ ...tagDialog, pushRemote: event.target.value })
                  }
                  className="h-7 w-auto text-xs"
                >
                  {remoteNames.map((remote) => (
                    <option key={remote} value={remote}>
                      {remote}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
          ) : null}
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
            : confirm?.kind === 'deleteRemoteBranch'
              ? t('refs.deleteRemoteBranchTitle')
              : confirm?.kind === 'deleteTag'
                ? t('refs.deleteTagTitle')
                : t('stashes.dropTitle')
        }
        description={
          confirm?.kind === 'deleteBranch'
            ? t('refs.deleteBranchDescription', { name: confirm.name })
            : confirm?.kind === 'deleteRemoteBranch'
              ? t('refs.deleteRemoteBranchDescription', { name: confirm.fullLabel })
              : confirm?.kind === 'deleteTag'
                ? t('refs.deleteTagDescription', { name: confirm.name })
                : t('stashes.dropDescription', {
                    index: confirm?.kind === 'dropStash' ? confirm.index : 0,
                  })
        }
        confirmLabel={
          confirm?.kind === 'deleteBranch'
            ? t('refs.deleteBranchAction')
            : confirm?.kind === 'deleteRemoteBranch'
              ? t('refs.deleteRemoteBranchAction')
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
            runAction({
              kind: 'deleteBranch',
              name: confirm.name,
              remoteToDelete: confirm.alsoDeleteRemote ? confirm.matchingRemote : null,
            });
          } else if (confirm.kind === 'deleteRemoteBranch') {
            runAction({
              kind: 'deleteRemoteBranch',
              remote: confirm.remote,
              branch: confirm.branch,
              fullLabel: confirm.fullLabel,
            });
          } else if (confirm.kind === 'deleteTag') {
            runAction({
              kind: 'deleteTag',
              name: confirm.name,
              remoteToDelete: confirm.alsoDeleteRemote && confirm.remote ? confirm.remote : null,
            });
          } else {
            runAction({ kind: 'stashDrop', index: confirm.index });
          }
        }}
      >
        {confirm?.kind === 'deleteBranch' && confirm.matchingRemote ? (
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={confirm.alsoDeleteRemote}
              onChange={(event) =>
                setConfirm({ ...confirm, alsoDeleteRemote: event.target.checked })
              }
            />
            {t('refs.alsoDeleteRemote', { remote: confirm.matchingRemote.remote })}
          </label>
        ) : confirm?.kind === 'deleteTag' && remoteNames.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={confirm.alsoDeleteRemote}
                onChange={(event) =>
                  setConfirm({ ...confirm, alsoDeleteRemote: event.target.checked })
                }
              />
              {t('refs.alsoDeleteRemote', { remote: confirm.remote || defaultPushRemote })}
            </label>
            {remoteNames.length > 1 && confirm.alsoDeleteRemote ? (
              <Select
                aria-label={t('refs.pushRemoteLabel')}
                value={confirm.remote || defaultPushRemote}
                onChange={(event) => setConfirm({ ...confirm, remote: event.target.value })}
                className="h-7 w-auto text-xs"
              >
                {remoteNames.map((remote) => (
                  <option key={remote} value={remote}>
                    {remote}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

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
