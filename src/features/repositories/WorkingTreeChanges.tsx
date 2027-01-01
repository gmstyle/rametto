import { useMutation, useQueryClient } from '@tanstack/react-query';
import { open as openFileDialog, save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { ChevronDown, ChevronRight, Folder, MoreHorizontal, Plus, X } from 'lucide-react';
import {
  lazy,
  Suspense,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { SplitHandle } from '@/components/ui/split-handle';
import type {
  AppendIgnoreRuleDto,
  ApplyPatchRequestDto_Deserialize,
  ChangeKindDto,
  DiffSideDto,
  ExportPatchRequestDto,
  FileDiffDto_Serialize,
  IgnoreTargetDto,
  RawPathDto,
  RemoteWebInfoDto,
  StatusEntryDto_Serialize,
} from '@/lib/bindings';
import {
  commandErrorMessageKey,
  contextualCommandErrorKey,
  extractCommandErrorDetails,
  type CommandMessageKey,
} from '@/lib/errors';
import { readStorageItem, writeStorageItem } from '@/lib/storage';
import { cn } from '@/lib/utils';

import {
  appendGitignoreRule,
  applyPatch,
  discardChanges,
  discardPaths,
  exportPatch,
  loadFullFileDiff,
  openExternalUrl,
  openInEditor,
  revealInFileManager,
  stageAll,
  stagePatch,
  stagePaths,
  stashPush,
  unstageAll,
  unstagePaths,
} from './api';
import { CommitComposer } from './CommitComposer';
import { ConflictResolver } from './ConflictResolver';
import type { FileInspectorTarget } from './FileInspectorDialog';
import { buildFolderIgnorePattern, buildIgnoreSuggestions } from './ignore-utils';
import { rawPathFromString } from './paths';
import { useRepositoryStatus, useWorktreeDiff } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { StatusSummary } from './StatusSummary';
import { buildWebUrl } from './web-links';
import { buildWorktreeTree, flattenVisibleTreeItems, type WorktreeTreeNode } from './worktree-tree';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface WorkingTreeChangesProps {
  /** Repository identifier. */
  repoId: string;
  /** Repository root path used when copying full file paths. */
  repoRootDisplay?: string;
  /** Optional callback to open file history or blame for a tracked file. */
  onInspectFile?: (target: FileInspectorTarget) => void;
  /** Optional callback to open repository settings (identity & commit signing). */
  onOpenRepoSettings?: () => void;
  /** Primary hosted remote web link metadata, when detected. */
  webRemote?: RemoteWebInfoDto | null;
  /** Current HEAD commit OID used to link tracked working-tree files on the web. */
  headOid?: string | null;
}

interface StashDialogState {
  message: string;
  includeUntracked: boolean;
  paths: RawPathDto[];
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

function uniqueRawPaths(items: readonly WorktreeItem[]): RawPathDto[] {
  const seen = new Set<string>();
  const result: RawPathDto[] = [];
  for (const item of items) {
    if (!seen.has(item.pathBase64)) {
      seen.add(item.pathBase64);
      result.push(item.entry.path);
    }
  }
  return result;
}

const CHANGES_COLUMN_WIDTH_KEY = 'rametto:changes-column-width';
const CHANGES_FILES_MODE_KEY = 'rametto:changes-files-mode';
const DEFAULT_CHANGES_COLUMN_WIDTH = 320;
const MIN_CHANGES_COLUMN_WIDTH = 240;
const MAX_CHANGES_COLUMN_WIDTH = 640;

function readStoredColumnWidth(): number {
  const raw = readStorageItem(CHANGES_COLUMN_WIDTH_KEY);
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isFinite(parsed)) {
    return Math.max(MIN_CHANGES_COLUMN_WIDTH, Math.min(MAX_CHANGES_COLUMN_WIDTH, parsed));
  }
  return DEFAULT_CHANGES_COLUMN_WIDTH;
}

function writeStoredColumnWidth(width: number): void {
  writeStorageItem(CHANGES_COLUMN_WIDTH_KEY, String(Math.round(width)));
}

function readStoredFilesMode(): 'flat' | 'tree' {
  return readStorageItem(CHANGES_FILES_MODE_KEY) === 'flat' ? 'flat' : 'tree';
}

function writeStoredFilesMode(mode: 'flat' | 'tree'): void {
  writeStorageItem(CHANGES_FILES_MODE_KEY, mode);
}

/** Fork-style two-column Local Changes view with multi-selection, Commit Composer, and ConflictResolver. */
export function WorkingTreeChanges({
  repoId,
  repoRootDisplay,
  onInspectFile,
  onOpenRepoSettings,
  webRemote = null,
  headOid = null,
}: WorkingTreeChangesProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const statusQuery = useRepositoryStatus(repoId);
  const stagedQuery = useWorktreeDiff(repoId, 'staged');
  const unstagedQuery = useWorktreeDiff(repoId, 'unstaged');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [discardTargets, setDiscardTargets] = useState<WorktreeItem[] | null>(null);
  const [stashDialog, setStashDialog] = useState<StashDialogState | null>(null);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [actionErrorText, setActionErrorText] = useState<string | null>(null);
  const [actionErrorDetails, setActionErrorDetails] = useState<string | null>(null);
  const [fullDiffs, setFullDiffs] = useState<Map<string, FileDiffDto_Serialize>>(() => new Map());
  const [columnWidth, setColumnWidth] = useState<number>(readStoredColumnWidth);
  const latestColumnWidthRef = useRef<number | null>(null);
  const [filesMode, setFilesMode] = useState<'flat' | 'tree'>(readStoredFilesMode);
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const items = useMemo(() => buildItems(statusQuery.data?.entries ?? []), [statusQuery.data]);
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
  const treesByGroup = useMemo(() => {
    const map = new Map<WorktreeGroup, WorktreeTreeNode<WorktreeItem>[]>();
    for (const group of groupOrder) {
      map.set(group, buildWorktreeTree(grouped.get(group) ?? []));
    }
    return map;
  }, [grouped]);
  const orderedItems = useMemo(() => {
    if (filesMode === 'flat') {
      return groupOrder.flatMap((group) => grouped.get(group) ?? []);
    }
    return groupOrder.flatMap((group) =>
      flattenVisibleTreeItems(treesByGroup.get(group) ?? [], (dirPath) =>
        Boolean(collapsedDirs[`${group}:${dirPath}`]),
      ),
    );
  }, [collapsedDirs, filesMode, grouped, treesByGroup]);
  const itemByKey = useMemo(() => {
    const map = new Map<string, WorktreeItem>();
    for (const item of orderedItems) {
      map.set(item.key, item);
    }
    return map;
  }, [orderedItems]);
  const effectiveSelectedKeys = useMemo(
    () => selectedKeys.filter((key) => itemByKey.has(key)),
    [selectedKeys, itemByKey],
  );
  const selectedSet = useMemo(() => new Set(effectiveSelectedKeys), [effectiveSelectedKeys]);
  const selectedItems = useMemo(
    () => orderedItems.filter((item) => selectedSet.has(item.key)),
    [orderedItems, selectedSet],
  );
  const selectedItem =
    (activeKey ? itemByKey.get(activeKey) : undefined) ?? selectedItems[0] ?? items[0];
  const selectedUnstaged = useMemo(
    () => selectedItems.filter((item) => item.group === 'unstaged'),
    [selectedItems],
  );
  const selectedStaged = useMemo(
    () => selectedItems.filter((item) => item.group === 'staged'),
    [selectedItems],
  );
  const selectedStashablePaths = useMemo(
    () => uniqueRawPaths(selectedItems.filter((item) => item.group !== 'conflicted')),
    [selectedItems],
  );
  const selectedSide: Exclude<DiffSideDto, 'commit'> | null =
    selectedItem?.group === 'staged'
      ? 'staged'
      : selectedItem?.group === 'unstaged'
        ? 'unstaged'
        : null;
  const diffQuery = selectedSide === 'staged' ? stagedQuery : unstagedQuery;
  const statusErrorKey = commandErrorMessageKey(statusQuery.error);
  const diffErrorKey = commandErrorMessageKey(diffQuery.error);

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
  const stagePathsMutation = useMutation({
    mutationFn: (paths: RawPathDto[]) => stagePaths(repoId, paths),
    onSuccess: (_data, paths) => {
      setActionErrorText(null);
      setSelectedKeys([]);
      setNoticeText(t('staging.stagedSelected', { count: paths.length }));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'staging.error'));
    },
  });
  const unstagePathsMutation = useMutation({
    mutationFn: (paths: RawPathDto[]) => unstagePaths(repoId, paths),
    onSuccess: (_data, paths) => {
      setActionErrorText(null);
      setSelectedKeys([]);
      setNoticeText(t('staging.unstagedSelected', { count: paths.length }));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'staging.error'));
    },
  });
  const stashMutation = useMutation({
    mutationFn: (request: {
      message: string | null;
      includeUntracked: boolean;
      paths: RawPathDto[];
    }) => stashPush(repoId, request),
    onSuccess: (_data, request) => {
      setStashDialog(null);
      setActionErrorText(null);
      setSelectedKeys([]);
      setNoticeText(
        request.paths.length > 0
          ? t('stashes.pushedSelected', { count: request.paths.length })
          : t('stashes.pushed'),
      );
      invalidateRepositoryScopesFor(queryClient, repoId, ['status', 'head', 'refs', 'stash']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(commandErrorMessageKey(error) ?? 'stashes.error'));
    },
  });
  const discardMutation = useMutation({
    mutationFn: (targets: WorktreeItem[]) => {
      const first = targets[0];
      if (targets.length === 1 && first) {
        return discardChanges(repoId, first.entry.path);
      }
      return discardPaths(repoId, uniqueRawPaths(targets));
    },
    onSuccess: () => {
      setDiscardTargets(null);
      setSelectedKeys([]);
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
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
  const fullDiffErrorKey = commandErrorMessageKey(fullDiffMutation.error);
  const visibleStageError: CommandMessageKey | null = stageMutation.isError
    ? (stageErrorKey ?? 'staging.error')
    : null;
  const visibleDiscardError: CommandMessageKey | null = discardMutation.isError
    ? (discardErrorKey ?? 'staging.error')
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

  const ignoreMutation = useMutation({
    mutationFn: (request: AppendIgnoreRuleDto) => appendGitignoreRule(repoId, request),
    onSuccess: (added, request) => {
      setActionErrorText(null);
      setActionErrorDetails(null);
      const targetFile = request.target === 'gitignore' ? '.gitignore' : '.git/info/exclude';
      setNoticeText(
        added
          ? t('changes.ignoreAdded', { pattern: request.pattern, target: targetFile })
          : t('changes.ignoreAlreadyExists', { pattern: request.pattern, target: targetFile }),
      );
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(contextualCommandErrorKey(error, 'changes.ignoreError')));
      setActionErrorDetails(extractCommandErrorDetails(error));
    },
  });
  const exportPatchMutation = useMutation({
    mutationFn: (request: ExportPatchRequestDto) => exportPatch(repoId, request),
    onSuccess: () => {
      setActionErrorText(null);
      setActionErrorDetails(null);
      setNoticeText(t('patch.exported'));
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(contextualCommandErrorKey(error, 'patch.exportError')));
      setActionErrorDetails(extractCommandErrorDetails(error));
    },
  });
  const applyPatchMutation = useMutation({
    mutationFn: (request: ApplyPatchRequestDto_Deserialize) => applyPatch(repoId, request),
    onSuccess: () => {
      setActionErrorText(null);
      setActionErrorDetails(null);
      setNoticeText(t('patch.applied'));
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (error) => {
      setNoticeText(null);
      setActionErrorText(t(contextualCommandErrorKey(error, 'patch.applyError')));
      setActionErrorDetails(extractCommandErrorDetails(error));
    },
  });

  const handleExportWorktreePatch = (side: 'unstaged' | 'staged') => {
    const defaultPath = side === 'staged' ? 'staged.patch' : 'unstaged.patch';
    void saveFileDialog({
      defaultPath,
      filters: [{ name: 'Patch', extensions: ['patch', 'diff'] }],
    })
      .then((destination) => {
        if (destination) {
          exportPatchMutation.mutate({
            source: { kind: side },
            destination: rawPathFromString(destination),
          });
        }
      })
      .catch(() => undefined);
  };

  const handleApplyPatchFile = () => {
    void openFileDialog({
      multiple: false,
      directory: false,
      filters: [{ name: 'Patch', extensions: ['patch', 'diff'] }],
    })
      .then((selected) => {
        if (typeof selected === 'string' && selected.length > 0) {
          applyPatchMutation.mutate({
            patchPath: rawPathFromString(selected),
            checkOnly: false,
          });
        }
      })
      .catch(() => undefined);
  };

  const batchBusy =
    stageMutation.isPending ||
    stageAllMutation.isPending ||
    unstageAllMutation.isPending ||
    stagePathsMutation.isPending ||
    unstagePathsMutation.isPending ||
    stashMutation.isPending ||
    ignoreMutation.isPending ||
    exportPatchMutation.isPending ||
    applyPatchMutation.isPending;

  const toggleItemKey = (item: WorktreeItem) => {
    setSelectedKeys((current) => {
      const pruned = current.filter((key) => itemByKey.has(key));
      if (pruned.length === 0) {
        if (selectedItem && selectedItem.key !== item.key) {
          return [selectedItem.key, item.key];
        }
        return [item.key];
      }
      if (pruned.includes(item.key)) {
        return pruned.filter((key) => key !== item.key);
      }
      return [...pruned, item.key];
    });
    setActiveKey(item.key);
    setAnchorKey(item.key);
  };

  const handleItemClick = (item: WorktreeItem, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.shiftKey) {
      const anchor = anchorKey ?? selectedItem?.key ?? item.key;
      const startIndex = orderedItems.findIndex((entry) => entry.key === anchor);
      const endIndex = orderedItems.findIndex((entry) => entry.key === item.key);
      if (startIndex !== -1 && endIndex !== -1) {
        const from = Math.min(startIndex, endIndex);
        const to = Math.max(startIndex, endIndex);
        setSelectedKeys(orderedItems.slice(from, to + 1).map((entry) => entry.key));
        setActiveKey(item.key);
        if (!anchorKey) {
          setAnchorKey(anchor);
        }
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      toggleItemKey(item);
      return;
    }
    setSelectedKeys([item.key]);
    setActiveKey(item.key);
    setAnchorKey(item.key);
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      target.closest('input, textarea, [contenteditable="true"]') !== null
    ) {
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      const groupItems = selectedItem ? (grouped.get(selectedItem.group) ?? []) : orderedItems;
      const next = groupItems.length > 0 ? groupItems : orderedItems;
      setSelectedKeys(next.map((entry) => entry.key));
      if (!activeKey && next[0]) {
        setActiveKey(next[0].key);
        setAnchorKey(next[0].key);
      }
    } else if (event.key === 'Escape' && selectedItems.length > 1) {
      event.preventDefault();
      const keep = selectedItem?.key ?? selectedItems[0]?.key ?? null;
      setSelectedKeys(keep ? [keep] : []);
    }
  };

  const fullPathFor = (relative: string): string => {
    if (!repoRootDisplay) {
      return relative;
    }
    const base = repoRootDisplay.replace(/\/+$/, '');
    return `${base}/${relative}`;
  };

  const buildFileContextMenu = (item: WorktreeItem): MenuEntry[] => {
    const targetItems =
      selectedSet.has(item.key) && selectedItems.length > 1 ? selectedItems : [item];
    const isMulti = targetItems.length > 1;
    const count = targetItems.length;
    const targetUnstaged = targetItems.filter((entry) => entry.group === 'unstaged');
    const targetStaged = targetItems.filter((entry) => entry.group === 'staged');
    const targetStashable = targetItems.filter((entry) => entry.group !== 'conflicted');
    const uniqueTargetPaths = uniqueRawPaths(targetStashable);
    const hasUntracked = targetStashable.some((entry) => entry.kind === 'untracked');
    const entries: MenuEntry[] = [];

    if (isMulti) {
      if (targetUnstaged.length > 0) {
        entries.push({
          kind: 'item',
          key: 'stage-selected',
          label: t('staging.stageSelected', { count: targetUnstaged.length }),
          disabled: batchBusy,
          onSelect: () => stagePathsMutation.mutate(uniqueRawPaths(targetUnstaged)),
        });
      }
      if (targetStaged.length > 0) {
        entries.push({
          kind: 'item',
          key: 'unstage-selected',
          label: t('staging.unstageSelected', { count: targetStaged.length }),
          disabled: batchBusy,
          onSelect: () => unstagePathsMutation.mutate(uniqueRawPaths(targetStaged)),
        });
      }
      if (uniqueTargetPaths.length > 0) {
        if (entries.length > 0) {
          entries.push({ kind: 'separator', key: 'sep-stash' });
        }
        entries.push(
          {
            kind: 'item',
            key: 'quick-stash-selected',
            label: t('stashes.quickStashSelected', { count: uniqueTargetPaths.length }),
            disabled: batchBusy,
            onSelect: () =>
              stashMutation.mutate({
                message: null,
                includeUntracked: true,
                paths: uniqueTargetPaths,
              }),
          },
          {
            kind: 'item',
            key: 'stash-selected',
            label: t('stashes.stashSelected', { count: uniqueTargetPaths.length }),
            disabled: batchBusy,
            onSelect: () => {
              setActionErrorText(null);
              setStashDialog({
                message: '',
                includeUntracked: hasUntracked,
                paths: uniqueTargetPaths,
              });
            },
          },
        );
      }
      entries.push(
        { kind: 'separator', key: 'sep-copy' },
        {
          kind: 'item',
          key: 'copy-rel-multi',
          label: t('changes.copySelectedRelativePaths', { count }),
          onSelect: () => {
            void navigator.clipboard?.writeText(
              targetItems.map((entry) => entry.pathDisplay).join('\n'),
            );
            setNoticeText(t('changes.pathCopied'));
          },
        },
        {
          kind: 'item',
          key: 'copy-full-multi',
          label: t('changes.copySelectedFullPaths', { count }),
          onSelect: () => {
            void navigator.clipboard?.writeText(
              targetItems.map((entry) => fullPathFor(entry.pathDisplay)).join('\n'),
            );
            setNoticeText(t('changes.pathCopied'));
          },
        },
      );
      if (targetUnstaged.length > 0) {
        entries.push(
          { kind: 'separator', key: 'sep-discard' },
          {
            kind: 'item',
            key: 'discard-selected',
            label: t('staging.discardSelected', { count: targetUnstaged.length }),
            destructive: true,
            disabled: batchBusy,
            onSelect: () => {
              discardMutation.reset();
              setDiscardTargets(targetUnstaged);
            },
          },
        );
      }
      return entries;
    }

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
          label: t('stashes.quickStashFile'),
          disabled: batchBusy,
          onSelect: () =>
            stashMutation.mutate({
              message: null,
              includeUntracked: true,
              paths: [item.entry.path],
            }),
        },
        {
          kind: 'item',
          key: 'stash-file',
          label: t('stashes.stashFile'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({
              message: '',
              includeUntracked: item.kind === 'untracked',
              paths: [item.entry.path],
            });
          },
        },
        {
          kind: 'item',
          key: 'stash-all-dialog',
          label: t('stashes.stashAllWithOptions'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({ message: '', includeUntracked: true, paths: [] });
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
          label: t('stashes.quickStashFile'),
          disabled: batchBusy,
          onSelect: () =>
            stashMutation.mutate({
              message: null,
              includeUntracked: true,
              paths: [item.entry.path],
            }),
        },
        {
          kind: 'item',
          key: 'stash-file',
          label: t('stashes.stashFile'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({
              message: '',
              includeUntracked: false,
              paths: [item.entry.path],
            });
          },
        },
        {
          kind: 'item',
          key: 'stash-all-dialog',
          label: t('stashes.stashAllWithOptions'),
          disabled: batchBusy,
          onSelect: () => {
            setActionErrorText(null);
            setStashDialog({ message: '', includeUntracked: true, paths: [] });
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
      ...(onInspectFile && item.kind !== 'untracked'
        ? [
            { kind: 'separator' as const, key: 'sep-inspect' },
            {
              kind: 'item' as const,
              key: 'file-history',
              label: t('fileInspector.historyMenu'),
              onSelect: () =>
                onInspectFile({ path: item.entry.path, revision: null, tab: 'history' }),
            },
            {
              kind: 'item' as const,
              key: 'file-blame',
              label: t('fileInspector.blameMenu'),
              onSelect: () =>
                onInspectFile({ path: item.entry.path, revision: null, tab: 'blame' }),
            },
          ]
        : []),
      ...(item.kind === 'untracked'
        ? (() => {
            const suggestions = buildIgnoreSuggestions(item.pathDisplay);
            const makeIgnoreItems = (target: IgnoreTargetDto): MenuEntry[] => [
              {
                kind: 'item',
                key: `ignore-file-${target}`,
                label: t('changes.ignoreFile', { name: suggestions.fileName }),
                disabled: batchBusy,
                onSelect: () => ignoreMutation.mutate({ pattern: suggestions.filePattern, target }),
              },
              ...(suggestions.extensionPattern
                ? [
                    {
                      kind: 'item' as const,
                      key: `ignore-ext-${target}`,
                      label: t('changes.ignoreExtension', {
                        pattern: suggestions.extensionPattern,
                      }),
                      disabled: batchBusy,
                      onSelect: () =>
                        ignoreMutation.mutate({
                          pattern: suggestions.extensionPattern!,
                          target,
                        }),
                    },
                  ]
                : []),
              ...(suggestions.folderPattern && suggestions.folderDisplay
                ? [
                    {
                      kind: 'item' as const,
                      key: `ignore-dir-${target}`,
                      label: t('changes.ignoreFolder', { path: suggestions.folderDisplay }),
                      disabled: batchBusy,
                      onSelect: () =>
                        ignoreMutation.mutate({
                          pattern: suggestions.folderPattern!,
                          target,
                        }),
                    },
                  ]
                : []),
            ];
            return [
              { kind: 'separator' as const, key: 'sep-ignore' },
              {
                kind: 'submenu' as const,
                key: 'ignore-gitignore',
                label: t('changes.ignoreInGitignore'),
                disabled: batchBusy,
                items: makeIgnoreItems('gitignore'),
              },
              {
                kind: 'submenu' as const,
                key: 'ignore-exclude',
                label: t('changes.ignoreInExclude'),
                disabled: batchBusy,
                items: makeIgnoreItems('infoExclude'),
              },
            ];
          })()
        : []),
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
      ...(webRemote &&
      headOid &&
      !item.entry.untracked &&
      item.entry.staged !== 'added' &&
      item.entry.unstaged !== 'deleted' &&
      item.entry.staged !== 'deleted'
        ? [
            { kind: 'separator' as const, key: 'sep-web' },
            {
              kind: 'item' as const,
              key: 'open-file-web',
              label: t('webLinks.openOnProvider', { provider: webRemote.providerLabel }),
              onSelect: () => {
                void openExternalUrl(
                  buildWebUrl(webRemote, {
                    kind: 'file',
                    revision: headOid,
                    path: item.entry.path.display,
                  }),
                ).catch((error) => {
                  setNoticeText(null);
                  setActionErrorText(t(commandErrorMessageKey(error) ?? 'external.openError'));
                });
              },
            },
            {
              kind: 'item' as const,
              key: 'copy-file-web',
              label: t('webLinks.copyLink', { provider: webRemote.providerLabel }),
              onSelect: () => {
                void navigator.clipboard?.writeText(
                  buildWebUrl(webRemote, {
                    kind: 'file',
                    revision: headOid,
                    path: item.entry.path.display,
                  }),
                );
                setNoticeText(t('webLinks.linkCopied'));
              },
            },
          ]
        : []),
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
            setDiscardTargets([item]);
          },
        },
      );
    }

    return entries;
  };

  const handleColumnResize = (deltaPx: number) => {
    const base = latestColumnWidthRef.current ?? columnWidth;
    const next = Math.max(
      MIN_CHANGES_COLUMN_WIDTH,
      Math.min(MAX_CHANGES_COLUMN_WIDTH, base + deltaPx),
    );
    latestColumnWidthRef.current = next;
    setColumnWidth(next);
  };

  const handleColumnResizeEnd = () => {
    const finalWidth = latestColumnWidthRef.current;
    latestColumnWidthRef.current = null;
    if (finalWidth !== null) {
      writeStoredColumnWidth(finalWidth);
    }
  };

  const handleFilesModeChange = (mode: 'flat' | 'tree') => {
    setFilesMode(mode);
    writeStoredFilesMode(mode);
  };

  const toggleDirCollapsed = (group: WorktreeGroup, dirPath: string) => {
    const key = `${group}:${dirPath}`;
    setCollapsedDirs((current) => ({ ...current, [key]: !current[key] }));
  };

  const renderWorktreeRow = (
    item: WorktreeItem,
    displayLabel: string = item.pathDisplay,
    depth = 0,
  ) => {
    const isChecked = selectedSet.has(item.key);
    const isFocused = selectedItem?.key === item.key;
    return (
      <li
        key={item.key}
        className={cn(
          'group relative flex items-center rounded-md transition-colors hover:bg-surface-muted',
          (isChecked || (selectedItems.length === 0 && isFocused)) &&
            'bg-accent text-accent-foreground',
        )}
        onContextMenu={() => {
          if (!selectedSet.has(item.key)) {
            setSelectedKeys([item.key]);
            setActiveKey(item.key);
            setAnchorKey(item.key);
          }
        }}
      >
        <RowContextMenu items={buildFileContextMenu(item)}>
          <button
            type="button"
            aria-pressed={isChecked || (selectedItems.length === 0 && isFocused)}
            title={item.pathDisplay}
            onClick={(event) => handleItemClick(item, event)}
            style={depth > 0 ? { paddingLeft: `${String(6 + depth * 14)}px` } : undefined}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-primary"
          >
            <Badge className={kindClass(item.kind)}>{t(changeLabelKeys[item.kind])}</Badge>
            <span className="min-w-0 truncate font-mono">{displayLabel}</span>
            {item.originalPathDisplay && item.originalPathDisplay !== item.pathDisplay ? (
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
                setDiscardTargets([item]);
              }}
            >
              {t('staging.discard')}
            </Button>
          </div>
        ) : null}
      </li>
    );
  };

  const renderTreeNodes = (
    group: WorktreeGroup,
    nodes: readonly WorktreeTreeNode<WorktreeItem>[],
    depth: number,
  ): ReactNode =>
    nodes.map((node) => {
      if (node.kind === 'file') {
        return renderWorktreeRow(node.item, node.label, depth);
      }
      const collapsed = Boolean(collapsedDirs[`${group}:${node.path}`]);
      const folderPaths = uniqueRawPaths(node.items);
      const hasUntracked = node.items.some((entry) => entry.kind === 'untracked');
      const folderMenu: MenuEntry[] =
        group === 'unstaged'
          ? [
              {
                kind: 'item',
                key: 'stage-folder',
                label: t('staging.stageFolder', { path: node.path }),
                disabled: batchBusy,
                onSelect: () => stagePathsMutation.mutate(folderPaths),
              },
              { kind: 'separator', key: 'sep-stash' },
              {
                kind: 'item',
                key: 'quick-stash-folder',
                label: t('stashes.quickStashFolder'),
                disabled: batchBusy,
                onSelect: () =>
                  stashMutation.mutate({
                    message: null,
                    includeUntracked: true,
                    paths: folderPaths,
                  }),
              },
              {
                kind: 'item',
                key: 'stash-folder',
                label: t('stashes.stashFolder'),
                disabled: batchBusy,
                onSelect: () => {
                  setActionErrorText(null);
                  setStashDialog({
                    message: '',
                    includeUntracked: hasUntracked,
                    paths: folderPaths,
                  });
                },
              },
              ...(hasUntracked
                ? [
                    { kind: 'separator' as const, key: 'sep-folder-ignore' },
                    {
                      kind: 'item' as const,
                      key: 'ignore-folder-gitignore',
                      label: t('changes.ignoreFolderGitignore'),
                      disabled: batchBusy,
                      onSelect: () =>
                        ignoreMutation.mutate({
                          pattern: buildFolderIgnorePattern(node.path),
                          target: 'gitignore',
                        }),
                    },
                    {
                      kind: 'item' as const,
                      key: 'ignore-folder-exclude',
                      label: t('changes.ignoreFolderExclude'),
                      disabled: batchBusy,
                      onSelect: () =>
                        ignoreMutation.mutate({
                          pattern: buildFolderIgnorePattern(node.path),
                          target: 'infoExclude',
                        }),
                    },
                  ]
                : []),
              { kind: 'separator', key: 'sep-discard' },
              {
                kind: 'item',
                key: 'discard-folder',
                label: t('staging.discardFolder', { path: node.path }),
                destructive: true,
                disabled: batchBusy,
                onSelect: () => {
                  discardMutation.reset();
                  setDiscardTargets(node.items);
                },
              },
            ]
          : group === 'staged'
            ? [
                {
                  kind: 'item',
                  key: 'unstage-folder',
                  label: t('staging.unstageFolder', { path: node.path }),
                  disabled: batchBusy,
                  onSelect: () => unstagePathsMutation.mutate(folderPaths),
                },
                { kind: 'separator', key: 'sep-stash' },
                {
                  kind: 'item',
                  key: 'quick-stash-folder',
                  label: t('stashes.quickStashFolder'),
                  disabled: batchBusy,
                  onSelect: () =>
                    stashMutation.mutate({
                      message: null,
                      includeUntracked: hasUntracked,
                      paths: folderPaths,
                    }),
                },
                {
                  kind: 'item',
                  key: 'stash-folder',
                  label: t('stashes.stashFolder'),
                  disabled: batchBusy,
                  onSelect: () => {
                    setActionErrorText(null);
                    setStashDialog({
                      message: '',
                      includeUntracked: hasUntracked,
                      paths: folderPaths,
                    });
                  },
                },
              ]
            : [];

      const row = (
        <div
          className="group relative flex items-center rounded-md transition-colors hover:bg-surface-muted"
          style={depth > 0 ? { paddingLeft: `${String(depth * 14)}px` } : undefined}
        >
          <button
            type="button"
            aria-expanded={!collapsed}
            title={node.path}
            onClick={() => toggleDirCollapsed(group, node.path)}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-1 text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-primary"
          >
            {collapsed ? (
              <ChevronRight aria-hidden className="size-3 shrink-0" />
            ) : (
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            )}
            <Folder aria-hidden className="size-3 shrink-0" />
            <span className="min-w-0 truncate font-mono">{node.name}</span>
            <span className="ml-auto shrink-0 pr-1 font-mono text-[0.6875rem] tabular-nums">
              {node.items.length}
            </span>
          </button>
          {group === 'staged' ? (
            <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center rounded bg-surface/95 pl-1 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy}
                aria-label={t('staging.unstageFolder', { path: node.path })}
                onClick={() => unstagePathsMutation.mutate(folderPaths)}
              >
                {t('staging.unstage')}
              </Button>
            </div>
          ) : null}
          {group === 'unstaged' ? (
            <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 rounded bg-surface/95 pl-1 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy}
                aria-label={t('staging.stageFolder', { path: node.path })}
                onClick={() => stagePathsMutation.mutate(folderPaths)}
              >
                {t('staging.stage')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem] text-danger"
                disabled={batchBusy}
                aria-label={t('staging.discardFolder', { path: node.path })}
                onClick={() => {
                  discardMutation.reset();
                  setDiscardTargets(node.items);
                }}
              >
                {t('staging.discard')}
              </Button>
            </div>
          ) : null}
        </div>
      );

      return (
        <li key={`${group}:dir:${node.path}`}>
          {folderMenu.length > 0 ? <RowContextMenu items={folderMenu}>{row}</RowContextMenu> : row}
          {!collapsed ? (
            <ul className="space-y-0.5">{renderTreeNodes(group, node.children, depth + 1)}</ul>
          ) : null}
        </li>
      );
    });

  const conflictedItems = grouped.get('conflicted') ?? [];
  const unstagedItems = grouped.get('unstaged') ?? [];
  const stagedItems = grouped.get('staged') ?? [];
  const conflictedTree = treesByGroup.get('conflicted') ?? [];
  const unstagedTree = treesByGroup.get('unstaged') ?? [];
  const stagedTree = treesByGroup.get('staged') ?? [];
  const hasTopBanner =
    statusQuery.isPending ||
    statusQuery.isError ||
    Boolean(visibleStageError) ||
    (Boolean(actionErrorText) && stashDialog === null) ||
    Boolean(noticeText);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left column: split conflicted / unstaged / staged panes + anchored Commit Composer */}
      <div
        className="flex shrink-0 flex-col overflow-hidden bg-surface"
        style={{ width: columnWidth }}
      >
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-background px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t('changes.title')}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <div
                role="group"
                className="inline-flex h-5 items-center overflow-hidden rounded border border-border bg-surface"
              >
                <button
                  type="button"
                  aria-pressed={filesMode === 'flat'}
                  onClick={() => handleFilesModeChange('flat')}
                  className={cn(
                    'h-full border-r border-border px-1.5 text-[0.6875rem] transition-colors',
                    filesMode === 'flat'
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                  )}
                >
                  {t('workspace.filesFlat')}
                </button>
                <button
                  type="button"
                  aria-pressed={filesMode === 'tree'}
                  onClick={() => handleFilesModeChange('tree')}
                  className={cn(
                    'h-full px-1.5 text-[0.6875rem] transition-colors',
                    filesMode === 'tree'
                      ? 'bg-accent font-medium text-accent-foreground'
                      : 'text-muted-foreground hover:bg-surface-muted hover:text-foreground',
                  )}
                >
                  {t('workspace.filesTree')}
                </button>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy || items.length === 0}
                aria-label={t('stashes.push')}
                onClick={() => {
                  setActionErrorText(null);
                  setActionErrorDetails(null);
                  setStashDialog({ message: '', includeUntracked: true, paths: [] });
                }}
              >
                <Plus aria-hidden className="size-3" />
                {t('stashes.pushShort')}
              </Button>
              <ActionMenu
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0"
                    disabled={batchBusy}
                    aria-label={t('patch.menuLabel')}
                    title={t('patch.menuLabel')}
                  >
                    <MoreHorizontal aria-hidden className="size-3.5" />
                  </Button>
                }
                items={[
                  {
                    kind: 'item',
                    key: 'export-unstaged',
                    label: t('patch.exportUnstaged'),
                    disabled: unstagedItems.length === 0 || batchBusy,
                    onSelect: () => handleExportWorktreePatch('unstaged'),
                  },
                  {
                    kind: 'item',
                    key: 'export-staged',
                    label: t('patch.exportStaged'),
                    disabled: stagedItems.length === 0 || batchBusy,
                    onSelect: () => handleExportWorktreePatch('staged'),
                  },
                  { kind: 'separator', key: 'sep-apply' },
                  {
                    kind: 'item',
                    key: 'apply-patch',
                    label: t('patch.applyFile'),
                    disabled: batchBusy,
                    onSelect: handleApplyPatchFile,
                  },
                ]}
              />
            </div>
          </div>
          {items.length === 0 ? <StatusSummary repoId={repoId} compact /> : null}
        </div>

        {selectedItems.length > 1 ? (
          <div
            role="toolbar"
            aria-label={t('changes.selectedCount', { count: selectedItems.length })}
            className="flex shrink-0 flex-wrap items-center gap-1 border-b border-primary/25 bg-accent px-2 py-1.5 text-xs text-accent-foreground"
          >
            <span className="mr-auto font-semibold tabular-nums">
              {t('changes.selectedCount', { count: selectedItems.length })}
            </span>
            {selectedUnstaged.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy}
                onClick={() => stagePathsMutation.mutate(uniqueRawPaths(selectedUnstaged))}
              >
                {t('staging.stageSelected', { count: selectedUnstaged.length })}
              </Button>
            ) : null}
            {selectedStaged.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy}
                onClick={() => unstagePathsMutation.mutate(uniqueRawPaths(selectedStaged))}
              >
                {t('staging.unstageSelected', { count: selectedStaged.length })}
              </Button>
            ) : null}
            {selectedStashablePaths.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem]"
                disabled={batchBusy}
                onClick={() => {
                  setActionErrorText(null);
                  setStashDialog({
                    message: '',
                    includeUntracked: selectedItems.some((entry) => entry.kind === 'untracked'),
                    paths: selectedStashablePaths,
                  });
                }}
              >
                {t('stashes.stashSelected', { count: selectedStashablePaths.length })}
              </Button>
            ) : null}
            {selectedUnstaged.length > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-1.5 text-[0.6875rem] text-danger"
                disabled={batchBusy}
                onClick={() => {
                  discardMutation.reset();
                  setDiscardTargets(selectedUnstaged);
                }}
              >
                {t('staging.discardSelected', { count: selectedUnstaged.length })}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-6"
              aria-label={t('changes.clearSelection')}
              title={t('changes.clearSelection')}
              onClick={() => setSelectedKeys([])}
            >
              <X aria-hidden className="size-3.5" />
            </Button>
          </div>
        ) : null}

        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden select-none"
          onKeyDown={handleListKeyDown}
        >
          {hasTopBanner ? (
            <div className="flex shrink-0 flex-col gap-1.5 border-b border-border p-2">
              {statusQuery.isPending ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t('changes.loading')}
                </p>
              ) : null}

              {statusQuery.isError ? (
                <p role="alert" className="text-xs text-danger">
                  {t(statusErrorKey ?? 'changes.error')}
                </p>
              ) : null}

              {visibleStageError ? (
                <p
                  role="alert"
                  className="rounded-md bg-diff-deletion-bg p-2 text-xs text-diff-deletion-foreground"
                >
                  {t(visibleStageError)}
                </p>
              ) : null}

              {actionErrorText && stashDialog === null ? (
                actionErrorDetails ? (
                  <div className="flex flex-col gap-1.5">
                    <CommandErrorAlert message={actionErrorText} details={actionErrorDetails} />
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-5 px-1.5 text-[0.6875rem]"
                        onClick={() => {
                          setActionErrorText(null);
                          setActionErrorDetails(null);
                        }}
                      >
                        {t('history.dismiss')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div
                    role="alert"
                    className="flex items-center justify-between gap-2 rounded-md bg-diff-deletion-bg px-2 py-1.5 text-xs text-diff-deletion-foreground"
                  >
                    <span className="min-w-0 break-words">{actionErrorText}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-5 shrink-0 px-1.5 text-[0.6875rem]"
                      onClick={() => {
                        setActionErrorText(null);
                        setActionErrorDetails(null);
                      }}
                    >
                      {t('history.dismiss')}
                    </Button>
                  </div>
                )
              ) : noticeText ? (
                <div
                  role="status"
                  className="flex items-center justify-between gap-2 rounded-md bg-surface-muted px-2 py-1 text-xs text-foreground"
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
            </div>
          ) : null}

          {statusQuery.isSuccess && items.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground">{t('changes.clean')}</p>
          ) : null}

          {items.length > 0 ? (
            <>
              {conflictedItems.length > 0 ? (
                <section
                  aria-labelledby="worktree-group-conflicted"
                  className="flex max-h-[30%] min-h-0 shrink-0 flex-col border-b border-border"
                >
                  <div className="flex shrink-0 items-center justify-between gap-2 bg-surface-muted/40 px-2.5 py-1.5">
                    <h3
                      id="worktree-group-conflicted"
                      className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                    >
                      <span>{t(groupLabelKeys.conflicted)}</span>
                      <span className="font-mono tabular-nums">{conflictedItems.length}</span>
                    </h3>
                  </div>
                  <div className="r-scroll min-h-0 flex-1 overflow-auto px-1.5 py-1">
                    <ul className="space-y-0.5">
                      {filesMode === 'flat'
                        ? conflictedItems.map((item) => renderWorktreeRow(item))
                        : renderTreeNodes('conflicted', conflictedTree, 0)}
                    </ul>
                  </div>
                </section>
              ) : null}

              <section
                aria-labelledby="worktree-group-unstaged"
                className="flex min-h-0 flex-1 flex-col border-b border-border"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 bg-surface-muted/40 px-2.5 py-1.5">
                  <h3
                    id="worktree-group-unstaged"
                    className="flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span className="truncate">{t(groupLabelKeys.unstaged)}</span>
                    <span className="shrink-0 font-mono tabular-nums">{unstagedItems.length}</span>
                  </h3>
                  {unstagedItems.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-5 shrink-0 px-1.5 text-[0.6875rem]"
                      disabled={batchBusy}
                      onClick={() => stageAllMutation.mutate()}
                    >
                      {t('staging.stageAll')}
                    </Button>
                  ) : null}
                </div>
                <div className="r-scroll min-h-0 flex-1 overflow-auto px-1.5 py-1">
                  {unstagedItems.length > 0 ? (
                    <ul className="space-y-0.5">
                      {filesMode === 'flat'
                        ? unstagedItems.map((item) => renderWorktreeRow(item))
                        : renderTreeNodes('unstaged', unstagedTree, 0)}
                    </ul>
                  ) : (
                    <p className="px-1.5 py-1.5 text-xs text-muted-foreground">
                      {t('changes.emptyUnstaged')}
                    </p>
                  )}
                </div>
              </section>

              <section
                aria-labelledby="worktree-group-staged"
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 bg-surface-muted/40 px-2.5 py-1.5">
                  <h3
                    id="worktree-group-staged"
                    className="flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span className="truncate">{t(groupLabelKeys.staged)}</span>
                    <span className="shrink-0 font-mono tabular-nums">{stagedItems.length}</span>
                  </h3>
                  {stagedItems.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-5 shrink-0 px-1.5 text-[0.6875rem]"
                      disabled={batchBusy}
                      onClick={() => unstageAllMutation.mutate()}
                    >
                      {t('staging.unstageAll')}
                    </Button>
                  ) : null}
                </div>
                <div className="r-scroll min-h-0 flex-1 overflow-auto px-1.5 py-1">
                  {stagedItems.length > 0 ? (
                    <ul className="space-y-0.5">
                      {filesMode === 'flat'
                        ? stagedItems.map((item) => renderWorktreeRow(item))
                        : renderTreeNodes('staged', stagedTree, 0)}
                    </ul>
                  ) : (
                    <p className="px-1.5 py-1.5 text-xs text-muted-foreground">
                      {t('changes.emptyStaged')}
                    </p>
                  )}
                </div>
              </section>
            </>
          ) : null}
        </div>

        <CommitComposer repoId={repoId} onOpenRepoSettings={onOpenRepoSettings} />
      </div>

      <SplitHandle
        orientation="vertical"
        label={t('changes.resizeChangesPane')}
        onDelta={handleColumnResize}
        onDragEnd={handleColumnResizeEnd}
      />

      {/* Right column: full-height DiffViewer or 3-way ConflictResolver */}
      <div
        className={cn(
          'min-h-0 min-w-0 flex-1 p-3',
          selectedItem?.group === 'conflicted'
            ? 'r-scroll overflow-auto'
            : 'flex flex-col overflow-hidden',
        )}
      >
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
                    onOpenFileHistory={
                      onInspectFile && selectedItem?.kind !== 'untracked'
                        ? () =>
                            onInspectFile({
                              path: effectiveSelectedFile.path,
                              revision: null,
                              tab: 'history',
                            })
                        : undefined
                    }
                    onOpenFileBlame={
                      onInspectFile && selectedItem?.kind !== 'untracked'
                        ? () =>
                            onInspectFile({
                              path: effectiveSelectedFile.path,
                              revision: null,
                              tab: 'blame',
                            })
                        : undefined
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
        description={
          stashDialog && stashDialog.paths.length > 0
            ? t('stashes.pushSelectedDescription', { count: stashDialog.paths.length })
            : t('stashes.pushDescription')
        }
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
                  paths: stashDialog.paths,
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
        open={discardTargets !== null && discardTargets.length > 0}
        title={
          discardTargets && discardTargets.length > 1
            ? t('staging.discardSelectedTitle', { count: discardTargets.length })
            : t('staging.discardTitle')
        }
        description={
          discardTargets && discardTargets.length > 1
            ? t('staging.discardSelectedDescription', { count: discardTargets.length })
            : t('staging.discardDescription', {
                path: discardTargets?.[0]?.pathDisplay ?? '',
              })
        }
        confirmLabel={t('staging.discardConfirm')}
        destructive
        pending={discardMutation.isPending}
        error={visibleDiscardError ? <span>{t(visibleDiscardError)}</span> : undefined}
        onCancel={() => {
          if (!discardMutation.isPending) {
            setDiscardTargets(null);
            discardMutation.reset();
          }
        }}
        onConfirm={() => {
          if (discardTargets && discardTargets.length > 0) {
            discardMutation.mutate(discardTargets);
          }
        }}
      />
    </div>
  );
}
