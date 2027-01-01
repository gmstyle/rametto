import { useMutation, useQueryClient } from '@tanstack/react-query';
import { open as openDirectoryDialog } from '@tauri-apps/plugin-dialog';
import {
  ChevronDown,
  ChevronRight,
  FolderGit2,
  FolderOpen,
  Lock,
  MoreHorizontal,
  Plus,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import { Select } from '@/components/ui/select';
import type { RawPathDto, WorktreeInfoDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';
import { cn } from '@/lib/utils';

import {
  addWorktree,
  lockWorktree,
  openLinkedDirectoryExternal,
  pruneWorktrees,
  removeWorktree,
  unlockWorktree,
} from './api';
import { rawPathFromString } from './paths';
import { useRepositoryRefs, useRepositoryWorktrees } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { useSidebarSectionCollapsed } from './use-sidebar-sections';

interface WorktreesSectionProps {
  /** Repository identifier. */
  repoId: string;
  /** Current repository root path used to suggest sibling destination folders. */
  repoRootPath?: string;
  /** Opens a worktree path in a new tab (or focuses the existing tab). */
  onOpenPathInTab?: (path: RawPathDto) => void;
  /** Optional controlled open state for the Add Worktree dialog. */
  createDialogOpen?: boolean;
  /** Optional callback updating the controlled Add Worktree dialog state. */
  onCreateDialogOpenChange?: (open: boolean) => void;
}

type BranchMode = 'newBranch' | 'existing' | 'detached';

function suggestWorktreePath(repoRootPath: string | undefined, suffix: string): string {
  if (!repoRootPath) {
    return '';
  }
  const normalized = repoRootPath.replace(/\/+$/, '');
  const lastSlash = normalized.lastIndexOf('/');
  const parent = lastSlash > 0 ? normalized.slice(0, lastSlash) : '';
  const baseName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const sanitizedSuffix = suffix
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!sanitizedSuffix) {
    return parent ? `${parent}/${baseName}-worktree` : `${baseName}-worktree`;
  }
  return parent ? `${parent}/${baseName}-${sanitizedSuffix}` : `${baseName}-${sanitizedSuffix}`;
}

/** Sidebar section listing main and linked Git worktrees with lifecycle dialogs. */
export function WorktreesSection({
  repoId,
  repoRootPath,
  onOpenPathInTab,
  createDialogOpen: controlledCreateOpen,
  onCreateDialogOpenChange,
}: WorktreesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const worktreesQuery = useRepositoryWorktrees(repoId);
  const [localCreateOpen, setLocalCreateOpen] = useState(false);
  const [lockTarget, setLockTarget] = useState<WorktreeInfoDto_Serialize | null>(null);
  const [lockReason, setLockReason] = useState('');
  const [removeTarget, setRemoveTarget] = useState<WorktreeInfoDto_Serialize | null>(null);
  const [forceRemove, setForceRemove] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const createOpen = controlledCreateOpen ?? localCreateOpen;
  const setCreateOpen = (open: boolean) => {
    if (onCreateDialogOpenChange) {
      onCreateDialogOpenChange(open);
    } else {
      setLocalCreateOpen(open);
    }
  };

  const worktrees = worktreesQuery.data ?? [];
  const hasPrunable = worktrees.some((entry) => entry.isPrunable);
  const showList = worktrees.length > 1;
  const [collapsed, toggleCollapsed] = useSidebarSectionCollapsed('worktrees', false);
  const isCollapsible = showList || worktreesQuery.isError;

  const pruneMutation = useMutation({
    mutationFn: () => pruneWorktrees(repoId),
    onSuccess: () => {
      setActionError(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['config']);
    },
    onError: (err) => setActionError(err),
  });

  const lockMutation = useMutation({
    mutationFn: (args: { path: RawPathDto; reason: string | null }) => lockWorktree(repoId, args),
    onSuccess: () => {
      setLockTarget(null);
      setLockReason('');
      setActionError(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['config']);
    },
  });

  const unlockMutation = useMutation({
    mutationFn: (path: RawPathDto) => unlockWorktree(repoId, path),
    onSuccess: () => {
      setActionError(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['config']);
    },
    onError: (err) => setActionError(err),
  });

  const removeMutation = useMutation({
    mutationFn: (args: { path: RawPathDto; force: boolean }) => removeWorktree(repoId, args),
    onSuccess: () => {
      setRemoveTarget(null);
      setForceRemove(false);
      setActionError(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['refs', 'config']);
    },
  });

  const openExternal = (path: RawPathDto, target: 'terminal' | 'fileManager') => {
    setActionError(null);
    void openLinkedDirectoryExternal(repoId, path, target).catch((err) => {
      setActionError(err);
    });
  };

  const anyBusy =
    pruneMutation.isPending ||
    lockMutation.isPending ||
    unlockMutation.isPending ||
    removeMutation.isPending;

  return (
    <section aria-label={t('worktrees.title')} className="mt-3 border-t border-border pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {isCollapsible ? (
            <h3 className="flex min-w-0 items-center text-[0.6875rem] font-semibold tracking-wide">
              <button
                type="button"
                aria-expanded={!collapsed}
                onClick={toggleCollapsed}
                className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left text-muted-foreground uppercase transition-colors hover:bg-surface-muted hover:text-foreground"
              >
                {collapsed ? (
                  <ChevronRight aria-hidden className="size-3 shrink-0" />
                ) : (
                  <ChevronDown aria-hidden className="size-3 shrink-0" />
                )}
                <span className="truncate">{t('worktrees.title')}</span>
                {showList ? (
                  <Badge variant="muted" className="shrink-0 px-1.5 py-0 text-[0.625rem]">
                    {worktrees.length}
                  </Badge>
                ) : null}
              </button>
            </h3>
          ) : (
            <h3 className="truncate text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
              {t('worktrees.title')}
            </h3>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {hasPrunable ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-[0.6875rem] text-warning hover:text-warning"
              disabled={anyBusy}
              onClick={() => pruneMutation.mutate()}
            >
              <Trash2 aria-hidden className="size-3" />
              {t('worktrees.prune')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[0.6875rem]"
            disabled={anyBusy}
            aria-label={t('worktrees.add')}
            onClick={() => {
              setActionError(null);
              setCreateOpen(true);
            }}
          >
            <Plus aria-hidden className="size-3" />
            {t('worktrees.addShort')}
          </Button>
        </div>
      </div>

      {!collapsed && worktreesQuery.isError ? (
        <p role="alert" className="mt-1.5 text-xs text-danger">
          {t(commandErrorMessageKey(worktreesQuery.error) ?? 'worktrees.error')}
        </p>
      ) : null}

      {!collapsed && showList ? (
        <ul className="mt-1.5 flex flex-col gap-0.5">
          {worktrees.map((entry) => {
            const canOpen =
              !entry.isCurrent && !entry.isPrunable && !entry.isBare && Boolean(onOpenPathInTab);
            const subtitle = entry.isBare
              ? t('worktrees.bare')
              : entry.branch
                ? entry.branch
                : entry.isDetached
                  ? t('worktrees.detached', { oid: entry.shortOid ?? '' })
                  : (entry.shortOid ?? '');
            const menuItems: MenuEntry[] = [
              ...(canOpen
                ? [
                    {
                      kind: 'item' as const,
                      key: 'open',
                      label: t('worktrees.openInTab'),
                      onSelect: () => onOpenPathInTab?.(entry.path),
                    },
                  ]
                : []),
              ...(!entry.isPrunable
                ? [
                    {
                      kind: 'item' as const,
                      key: 'terminal',
                      label: t('external.openInTerminal'),
                      onSelect: () => openExternal(entry.path, 'terminal'),
                    },
                    {
                      kind: 'item' as const,
                      key: 'reveal',
                      label: t('external.revealInFileManager'),
                      onSelect: () => openExternal(entry.path, 'fileManager'),
                    },
                  ]
                : []),
              {
                kind: 'item',
                key: 'copy',
                label: t('worktrees.copyPath'),
                onSelect: () => {
                  void navigator.clipboard?.writeText(entry.path.display);
                },
              },
              ...(!entry.isMain
                ? [
                    { kind: 'separator' as const, key: 'sep' },
                    ...(!entry.isPrunable
                      ? [
                          entry.isLocked
                            ? {
                                kind: 'item' as const,
                                key: 'unlock',
                                label: t('worktrees.unlock'),
                                onSelect: () => unlockMutation.mutate(entry.path),
                              }
                            : {
                                kind: 'item' as const,
                                key: 'lock',
                                label: t('worktrees.lock'),
                                onSelect: () => {
                                  lockMutation.reset();
                                  setLockReason('');
                                  setLockTarget(entry);
                                },
                              },
                        ]
                      : []),
                    ...(!entry.isCurrent
                      ? [
                          {
                            kind: 'item' as const,
                            key: 'remove',
                            label: t('worktrees.remove'),
                            destructive: true,
                            onSelect: () => {
                              removeMutation.reset();
                              setForceRemove(false);
                              setRemoveTarget(entry);
                            },
                          },
                        ]
                      : []),
                  ]
                : []),
            ];

            return (
              <li key={entry.path.bytesBase64}>
                <RowContextMenu items={menuItems}>
                  <div
                    className={cn(
                      'group flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-surface-muted',
                      entry.isCurrent && 'bg-accent/60',
                    )}
                    title={entry.path.display}
                    onDoubleClick={() => {
                      if (canOpen) {
                        onOpenPathInTab?.(entry.path);
                      }
                    }}
                  >
                    <FolderGit2
                      aria-hidden
                      className={cn(
                        'size-3.5 shrink-0',
                        entry.isPrunable
                          ? 'text-warning'
                          : entry.isCurrent
                            ? 'text-primary'
                            : 'text-muted-foreground',
                      )}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-xs font-medium text-foreground">
                          {entry.name}
                        </span>
                        {entry.isCurrent ? (
                          <Badge variant="default" className="px-1 py-0 text-[0.5625rem]">
                            {t('worktrees.current')}
                          </Badge>
                        ) : entry.isMain ? (
                          <Badge variant="muted" className="px-1 py-0 text-[0.5625rem]">
                            {t('worktrees.main')}
                          </Badge>
                        ) : null}
                        {entry.isLocked ? (
                          <span
                            title={entry.lockReason ?? t('worktrees.locked')}
                            className="inline-flex shrink-0 items-center text-warning"
                            aria-label={t('worktrees.locked')}
                          >
                            <Lock aria-hidden className="size-3" />
                          </span>
                        ) : null}
                        {entry.isPrunable ? (
                          <Badge variant="warning" className="px-1 py-0 text-[0.5625rem]">
                            {t('worktrees.missing')}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">
                        {subtitle}
                      </p>
                    </div>
                    <ActionMenu
                      trigger={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                          aria-label={t('refs.actionsFor', { name: entry.name })}
                        >
                          <MoreHorizontal aria-hidden className="size-3.5" />
                        </Button>
                      }
                      items={menuItems}
                    />
                  </div>
                </RowContextMenu>
              </li>
            );
          })}
        </ul>
      ) : null}

      {actionError ? (
        <div className="mt-2">
          <CommandErrorAlert
            message={t(commandErrorMessageKey(actionError) ?? 'worktrees.error')}
            details={extractCommandErrorDetails(actionError)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1 h-6 px-2 text-xs"
            onClick={() => setActionError(null)}
          >
            {t('history.dismiss')}
          </Button>
        </div>
      ) : null}

      <AddWorktreeDialog
        repoId={repoId}
        repoRootPath={repoRootPath}
        open={createOpen}
        existingWorktrees={worktrees}
        onOpenChange={setCreateOpen}
        onCreated={(created, openInTab) => {
          if (openInTab) {
            onOpenPathInTab?.(created.path);
          }
        }}
      />

      <Dialog
        open={lockTarget !== null}
        onOpenChange={(open) => {
          if (!open && !lockMutation.isPending) {
            setLockTarget(null);
            lockMutation.reset();
          }
        }}
        title={t('worktrees.lockTitle')}
        description={lockTarget?.path.display}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={lockMutation.isPending}
              onClick={() => setLockTarget(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={lockMutation.isPending || !lockTarget}
              onClick={() => {
                if (!lockTarget) {
                  return;
                }
                lockMutation.mutate({
                  path: lockTarget.path,
                  reason: lockReason.trim() ? lockReason.trim() : null,
                });
              }}
            >
              {lockMutation.isPending ? t('dialog.working') : t('worktrees.lockConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span>{t('worktrees.lockReasonLabel')}</span>
            <Input
              autoFocus
              value={lockReason}
              placeholder={t('worktrees.lockReasonPlaceholder')}
              onChange={(event) => setLockReason(event.target.value)}
            />
          </label>
          {lockMutation.isError ? (
            <CommandErrorAlert
              message={t(commandErrorMessageKey(lockMutation.error) ?? 'worktrees.error')}
              details={extractCommandErrorDetails(lockMutation.error)}
            />
          ) : null}
        </div>
      </Dialog>

      <Dialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open && !removeMutation.isPending) {
            setRemoveTarget(null);
            removeMutation.reset();
          }
        }}
        title={t('worktrees.removeTitle')}
        description={
          removeTarget ? t('worktrees.removeDescription', { name: removeTarget.name }) : undefined
        }
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={removeMutation.isPending}
              onClick={() => setRemoveTarget(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={removeMutation.isPending || !removeTarget}
              onClick={() => {
                if (!removeTarget) {
                  return;
                }
                removeMutation.mutate({
                  path: removeTarget.path,
                  force: forceRemove,
                });
              }}
            >
              {removeMutation.isPending ? t('dialog.working') : t('worktrees.removeConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p className="font-mono text-xs break-all text-muted-foreground">
            {removeTarget?.path.display}
          </p>
          {removeTarget?.isLocked ? (
            <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
              {t('worktrees.removeLockedWarning')}
            </p>
          ) : null}
          <label className="inline-flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              checked={forceRemove}
              onChange={(event) => setForceRemove(event.target.checked)}
            />
            {t('worktrees.forceRemove')}
          </label>
          {removeMutation.isError ? (
            <CommandErrorAlert
              message={t(commandErrorMessageKey(removeMutation.error) ?? 'worktrees.error')}
              details={extractCommandErrorDetails(removeMutation.error)}
            />
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}

interface AddWorktreeDialogProps {
  repoId: string;
  repoRootPath?: string;
  open: boolean;
  existingWorktrees: WorktreeInfoDto_Serialize[];
  onOpenChange: (open: boolean) => void;
  onCreated: (created: WorktreeInfoDto_Serialize, openInTab: boolean) => void;
}

function AddWorktreeDialog({
  repoId,
  repoRootPath,
  open,
  existingWorktrees,
  onOpenChange,
  onCreated,
}: AddWorktreeDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const refsQuery = useRepositoryRefs(repoId);
  const [mode, setMode] = useState<BranchMode>('newBranch');
  const [newBranch, setNewBranch] = useState('');
  const [startPoint, setStartPoint] = useState('');
  const [existingBranch, setExistingBranch] = useState('');
  const [detachedTarget, setDetachedTarget] = useState('');
  const [destination, setDestination] = useState(() => suggestWorktreePath(repoRootPath, ''));
  const [pathEdited, setPathEdited] = useState(false);
  const [openInTab, setOpenInTab] = useState(true);

  const checkedOutBranches = useMemo(() => {
    const set = new Set<string>();
    for (const wt of existingWorktrees) {
      if (wt.branch) {
        set.add(wt.branch);
      }
    }
    return set;
  }, [existingWorktrees]);

  const availableBranches = useMemo(
    () =>
      (refsQuery.data ?? [])
        .filter((ref) => ref.kind === 'localBranch' && !checkedOutBranches.has(ref.name))
        .map((ref) => ref.name),
    [refsQuery.data, checkedOutBranches],
  );

  const effectiveExistingBranch = existingBranch || availableBranches[0] || '';

  const resetForm = () => {
    setMode('newBranch');
    setNewBranch('');
    setStartPoint('');
    setExistingBranch('');
    setDetachedTarget('');
    setDestination(suggestWorktreePath(repoRootPath, ''));
    setPathEdited(false);
    setOpenInTab(true);
  };

  const addMutation = useMutation({
    mutationFn: () => {
      const trimmedDest = destination.trim();
      const modePayload =
        mode === 'newBranch'
          ? {
              kind: 'newBranch' as const,
              branch: newBranch.trim(),
              startPoint: startPoint.trim() || null,
            }
          : mode === 'existing'
            ? {
                kind: 'existing' as const,
                branch: effectiveExistingBranch,
              }
            : {
                kind: 'detached' as const,
                target: detachedTarget.trim() || null,
              };
      return addWorktree(repoId, {
        path: rawPathFromString(trimmedDest),
        mode: modePayload,
      });
    },
    onSuccess: (created) => {
      invalidateRepositoryScopesFor(queryClient, repoId, ['refs', 'config']);
      const shouldOpen = openInTab;
      resetForm();
      onOpenChange(false);
      onCreated(created, shouldOpen);
    },
  });

  const canSubmit =
    destination.trim().length > 0 &&
    !addMutation.isPending &&
    (mode === 'newBranch'
      ? newBranch.trim().length > 0
      : mode === 'existing'
        ? effectiveExistingBranch.length > 0
        : true);

  const browseDestination = async () => {
    const picked = await openDirectoryDialog({ directory: true, multiple: false });
    if (typeof picked === 'string' && picked.length > 0) {
      setPathEdited(true);
      setDestination(picked);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !addMutation.isPending) {
          addMutation.reset();
          resetForm();
          onOpenChange(false);
        }
      }}
      title={t('worktrees.addTitle')}
      description={t('worktrees.addDescription')}
      className="w-[min(34rem,calc(100vw-2rem))]"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={addMutation.isPending}
            onClick={() => {
              addMutation.reset();
              resetForm();
              onOpenChange(false);
            }}
          >
            {t('dialog.cancel')}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={() => addMutation.mutate()}>
            {addMutation.isPending ? t('dialog.working') : t('worktrees.addConfirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-xs">
        <label className="flex flex-col gap-1">
          <span className="font-medium text-muted-foreground">{t('worktrees.modeLabel')}</span>
          <Select
            aria-label={t('worktrees.modeLabel')}
            value={mode}
            onChange={(event) => {
              const nextMode = event.target.value as BranchMode;
              setMode(nextMode);
              if (!pathEdited) {
                const suffix =
                  nextMode === 'newBranch'
                    ? newBranch
                    : nextMode === 'existing'
                      ? effectiveExistingBranch
                      : 'detached';
                setDestination(suggestWorktreePath(repoRootPath, suffix));
              }
            }}
          >
            <option value="newBranch">{t('worktrees.modeNewBranch')}</option>
            <option value="existing">{t('worktrees.modeExisting')}</option>
            <option value="detached">{t('worktrees.modeDetached')}</option>
          </Select>
        </label>

        {mode === 'newBranch' ? (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('worktrees.branchNameLabel')}</span>
              <Input
                autoFocus
                aria-label={t('worktrees.branchNameLabel')}
                value={newBranch}
                placeholder={t('worktrees.branchNamePlaceholder')}
                onChange={(event) => {
                  const val = event.target.value;
                  setNewBranch(val);
                  if (!pathEdited) {
                    setDestination(suggestWorktreePath(repoRootPath, val));
                  }
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">{t('worktrees.startPointLabel')}</span>
              <Input
                aria-label={t('worktrees.startPointLabel')}
                value={startPoint}
                placeholder="HEAD"
                onChange={(event) => setStartPoint(event.target.value)}
              />
            </label>
          </>
        ) : mode === 'existing' ? (
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t('worktrees.existingBranchLabel')}</span>
            {availableBranches.length === 0 ? (
              <p className="rounded-md border border-border bg-surface-muted/40 p-2 text-xs text-muted-foreground">
                {t('worktrees.noAvailableBranches')}
              </p>
            ) : (
              <Select
                aria-label={t('worktrees.existingBranchLabel')}
                value={effectiveExistingBranch}
                onChange={(event) => {
                  const val = event.target.value;
                  setExistingBranch(val);
                  if (!pathEdited) {
                    setDestination(suggestWorktreePath(repoRootPath, val));
                  }
                }}
              >
                {availableBranches.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            )}
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t('worktrees.detachedTargetLabel')}</span>
            <Input
              aria-label={t('worktrees.detachedTargetLabel')}
              value={detachedTarget}
              placeholder="HEAD"
              onChange={(event) => setDetachedTarget(event.target.value)}
            />
          </label>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-muted-foreground">{t('worktrees.destinationLabel')}</span>
          <div className="flex items-center gap-1.5">
            <Input
              aria-label={t('worktrees.destinationLabel')}
              className="font-mono text-xs"
              value={destination}
              placeholder={t('worktrees.destinationPlaceholder')}
              onChange={(event) => {
                setPathEdited(true);
                setDestination(event.target.value);
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => void browseDestination()}
            >
              <FolderOpen aria-hidden className="size-3.5" />
              {t('worktrees.browse')}
            </Button>
          </div>
        </label>

        <label className="inline-flex items-center gap-2 pt-1 text-foreground">
          <input
            type="checkbox"
            checked={openInTab}
            onChange={(event) => setOpenInTab(event.target.checked)}
          />
          {t('worktrees.openAfterCreate')}
        </label>

        {addMutation.isError ? (
          <CommandErrorAlert
            message={t(commandErrorMessageKey(addMutation.error) ?? 'worktrees.error')}
            details={extractCommandErrorDetails(addMutation.error)}
          />
        ) : null}
      </div>
    </Dialog>
  );
}
