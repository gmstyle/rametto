import { useMutation, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SplitHandle } from '@/components/ui/split-handle';
import { Textarea } from '@/components/ui/textarea';
import type { RawPathDto, RepositoryDto, ResetModeDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import {
  createBranch,
  createTag,
  fetchInteractiveRebasePlan,
  openExternalUrl,
  openInEditor,
  openInTerminal,
  revealInFileManager,
  updateSubmodules,
} from './api';
import { CommandPalette } from './CommandPalette';
import { CommitDetail } from './CommitDetail';
import { CompareDialog, type CompareTarget } from './CompareDialog';
import { FileInspectorDialog, type FileInspectorTarget } from './FileInspectorDialog';
import { InteractiveRebaseDialog } from './InteractiveRebaseDialog';
import { OperationBanner } from './OperationBanner';
import {
  repositoryKeys,
  useRepositoryLog,
  useRepositoryRemotes,
  useRepositoryState,
  useRepositoryStatus,
  useRepositorySubmodules,
  useRepositoryWorktrees,
} from './queries';
import { buildQuickSquashRequest, type QuickSquashTarget } from './quick-squash';
import { QuickSquashDialog } from './QuickSquashDialog';
import { ReflogDialog } from './ReflogDialog';
import { RefsSidebar } from './RefsSidebar';
import { RepositoryHeader } from './RepositoryHeader';
import { RepositorySettingsDialog } from './RepositorySettingsDialog';
import type { Selection } from './selection';
import { StashDetail } from './StashDetail';
import { useHistoryOperations } from './use-history-operations';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { useSyncOperations } from './use-sync-operations';
import { buildWebUrl, pickPrimaryWebRemote } from './web-links';
import { ShortcutsDialog } from '../settings/ShortcutsDialog';
import { usePreferencesContext } from '../settings/preferences-context';

const CommitGraph = lazy(() => import('./CommitGraph'));
const WorkingTreeChanges = lazy(() =>
  import('./WorkingTreeChanges').then((module) => ({ default: module.WorkingTreeChanges })),
);

interface RepositoryWorkspaceProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Opens the global repository picker from the command palette. */
  onOpenRepository?: () => void;
  /** Opens the clone repository dialog from the command palette. */
  onCloneRepository?: () => void;
  /** Opens the initialize repository dialog from the command palette. */
  onInitRepository?: () => void;
  /** Optional controlled open state for the command palette. */
  paletteOpen?: boolean;
  /** Optional callback updating the controlled command palette open state. */
  onPaletteOpenChange?: (open: boolean) => void;
  /** Optional controlled open state for the repository settings dialog. */
  repoSettingsOpen?: boolean;
  /** Optional callback updating the controlled repository settings open state. */
  onRepoSettingsOpenChange?: (open: boolean) => void;
  /** Optional callback to open the global keyboard shortcuts dialog. */
  onOpenShortcuts?: () => void;
  /** Opens a linked worktree or initialized submodule directory in a tab. */
  onOpenPathInTab?: (path: RawPathDto) => void;
  /** Whether a shell-level modal dialog is currently open. */
  globalDialogOpen?: boolean;
}

/** Fork-style viewport-locked repository workspace with resizable splits and Diff Peek. */
export function RepositoryWorkspace({
  repository,
  onOpenRepository,
  onCloneRepository,
  onInitRepository,
  paletteOpen: controlledPaletteOpen,
  onPaletteOpenChange,
  repoSettingsOpen: controlledRepoSettingsOpen,
  onRepoSettingsOpenChange,
  onOpenShortcuts,
  onOpenPathInTab,
  globalDialogOpen = false,
}: RepositoryWorkspaceProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const preferences = usePreferencesContext();
  const [selection, setSelection] = useState<Selection>(null);
  const [scrollRequest, setScrollRequest] = useState<{ oid: string; seq: number } | null>(null);
  const [localPaletteOpen, setLocalPaletteOpen] = useState(false);
  const [localShortcutsOpen, setLocalShortcutsOpen] = useState(false);
  const paletteOpen = controlledPaletteOpen ?? localPaletteOpen;
  const setPaletteOpen = (next: boolean | ((open: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(paletteOpen) : next;
    if (onPaletteOpenChange) {
      onPaletteOpenChange(resolved);
    } else {
      setLocalPaletteOpen(resolved);
    }
  };
  const shortcutsOpen = localShortcutsOpen;
  const setShortcutsOpen = (open: boolean) => {
    if (onOpenShortcuts && open) {
      onOpenShortcuts();
    } else {
      setLocalShortcutsOpen(open);
    }
  };
  const [reflogOpen, setReflogOpen] = useState(false);
  const [localRepoSettingsOpen, setLocalRepoSettingsOpen] = useState(false);
  const repoSettingsOpen = controlledRepoSettingsOpen ?? localRepoSettingsOpen;
  const setRepoSettingsOpen = (open: boolean) => {
    if (onRepoSettingsOpenChange) {
      onRepoSettingsOpenChange(open);
    } else {
      setLocalRepoSettingsOpen(open);
    }
  };
  const [fileInspector, setFileInspector] = useState<FileInspectorTarget | null>(null);
  const [rebaseBaseOid, setRebaseBaseOid] = useState<string | null>(null);
  const [compareTarget, setCompareTarget] = useState<CompareTarget | null>(null);
  const [quickSquashDialog, setQuickSquashDialog] = useState<{
    target: QuickSquashTarget;
    reordersIntermediate: boolean;
  } | null>(null);
  const [addWorktreeOpen, setAddWorktreeOpen] = useState(false);
  const [peekOid, setPeekOid] = useState<string | null>(null);
  const [branchAtOid, setBranchAtOid] = useState<{
    oid: string;
    name: string;
    checkout: boolean;
  } | null>(null);
  const [tagAtOid, setTagAtOid] = useState<{
    oid: string;
    name: string;
    message: string;
    pushAfterCreate: boolean;
    pushRemote: string;
  } | null>(null);
  const [resetAtOid, setResetAtOid] = useState<{ oid: string; mode: ResetModeDto } | null>(null);
  const [dragSidebarWidth, setDragSidebarWidth] = useState<number | null>(null);
  const [dragGraphPct, setDragGraphPct] = useState<number | null>(null);
  const latestSidebarWidthRef = useRef<number | null>(null);
  const latestGraphPctRef = useRef<number | null>(null);
  const commitsAreaRef = useRef<HTMLDivElement>(null);

  const layout = preferences.preferences.inspectorLayout ?? 'bottom';
  const sidebarWidth = dragSidebarWidth ?? preferences.preferences.sidebarWidth ?? 236;
  const graphPct = dragGraphPct ?? preferences.preferences.graphSplitPct ?? 52;

  const stateQuery = useRepositoryState(repository.repoId);
  const statusQuery = useRepositoryStatus(repository.repoId);
  const logQuery = useRepositoryLog(repository.repoId);
  const worktreesQuery = useRepositoryWorktrees(repository.repoId);
  const submodulesQuery = useRepositorySubmodules(repository.repoId);
  const remotesQuery = useRepositoryRemotes(repository.repoId);
  const remoteNames = (remotesQuery.data ?? []).map((remote) => remote.name);
  const defaultPushRemote = remoteNames.includes('origin') ? 'origin' : (remoteNames[0] ?? '');
  const primaryWebRemote = pickPrimaryWebRemote(
    remotesQuery.data ?? [],
    stateQuery.data?.tracking?.remote,
  );
  const headBranch =
    stateQuery.data && !stateQuery.data.head.detached && !stateQuery.data.head.unborn
      ? stateQuery.data.head.branch
      : null;
  const isLinkedWorktree = (worktreesQuery.data ?? []).some(
    (entry) => entry.isCurrent && !entry.isMain,
  );
  const hasSubmodules = (submodulesQuery.data?.length ?? 0) > 0;
  const updateAllSubmodulesMutation = useMutation({
    mutationFn: () =>
      updateSubmodules(repository.repoId, { paths: [], init: true, recursive: true }),
    onSuccess: (updated) => {
      queryClient.setQueryData(repositoryKeys.submodules(repository.repoId), updated);
      invalidateRepositoryScopesFor(queryClient, repository.repoId, ['status']);
    },
  });
  const sync = useSyncOperations(repository.repoId);
  const headOid = stateQuery.data?.head.oid ?? null;
  const history = useHistoryOperations(
    repository.repoId,
    () => setSelection({ kind: 'changes' }),
    headOid,
  );
  const operation = stateQuery.data?.operation ?? null;
  const conflictedCount = statusQuery.data?.summary.conflicted ?? 0;
  const firstCommitOid = logQuery.data?.pages[0]?.commits[0]?.commit.oid ?? null;
  const effectiveSelection: Selection =
    selection ?? (firstCommitOid ? { kind: 'commit', oid: firstCommitOid } : null);
  const selectedCommitOid = effectiveSelection?.kind === 'commit' ? effectiveSelection.oid : null;
  const selectedStash = effectiveSelection?.kind === 'stash' ? effectiveSelection : null;
  const isChangesMode = effectiveSelection?.kind === 'changes';

  const createBranchMutation = useMutation({
    mutationFn: (args: { name: string; targetOid: string; checkout: boolean }) =>
      createBranch(repository.repoId, args),
    onSuccess: () => {
      setBranchAtOid(null);
      invalidateRepositoryScopesFor(queryClient, repository.repoId, [
        'head',
        'refs',
        'status',
        'operations',
      ]);
    },
  });
  const createTagMutation = useMutation({
    mutationFn: async (args: {
      name: string;
      targetOid: string;
      message: string | null;
      pushRemote: string | null;
    }) => {
      await createTag(repository.repoId, {
        name: args.name,
        targetOid: args.targetOid,
        message: args.message,
      });
      if (args.pushRemote) {
        await sync.runPushTags({ remote: args.pushRemote, tagName: args.name });
      }
    },
    onSuccess: () => {
      setTagAtOid(null);
      invalidateRepositoryScopesFor(queryClient, repository.repoId, ['refs']);
    },
  });

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (
        !onOpenShortcuts &&
        event.key === '?' &&
        !typing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setShortcutsOpen(true);
      } else if (
        event.code === 'Space' &&
        !typing &&
        !globalDialogOpen &&
        !fileInspector &&
        !rebaseBaseOid &&
        !compareTarget &&
        !quickSquashDialog &&
        !addWorktreeOpen &&
        !repoSettingsOpen &&
        !paletteOpen &&
        !reflogOpen &&
        !shortcutsOpen &&
        !branchAtOid &&
        !tagAtOid &&
        !resetAtOid &&
        !isChangesMode &&
        selectedCommitOid
      ) {
        event.preventDefault();
        setPeekOid((current) => (current ? null : selectedCommitOid));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    addWorktreeOpen,
    branchAtOid,
    compareTarget,
    fileInspector,
    globalDialogOpen,
    isChangesMode,
    onOpenShortcuts,
    paletteOpen,
    quickSquashDialog,
    rebaseBaseOid,
    reflogOpen,
    repoSettingsOpen,
    resetAtOid,
    selectedCommitOid,
    shortcutsOpen,
    tagAtOid,
  ]);

  const focusCommit = (oid: string) => {
    setSelection({ kind: 'commit', oid });
    setScrollRequest((current) => ({ oid, seq: (current?.seq ?? 0) + 1 }));
  };

  const handleSidebarResize = (deltaPx: number) => {
    const base = latestSidebarWidthRef.current ?? sidebarWidth;
    const next = Math.max(176, Math.min(380, base + deltaPx));
    latestSidebarWidthRef.current = next;
    setDragSidebarWidth(next);
  };

  const handleSidebarResizeEnd = () => {
    const value = latestSidebarWidthRef.current;
    latestSidebarWidthRef.current = null;
    setDragSidebarWidth(null);
    if (value !== null) {
      preferences.setSidebarWidth(Math.round(value));
    }
  };

  const handleInspectorResize = (deltaPx: number) => {
    const container = commitsAreaRef.current;
    if (!container) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const total = layout === 'right' ? rect.width : rect.height;
    if (total <= 0) {
      return;
    }
    const base = latestGraphPctRef.current ?? graphPct;
    const next = Math.max(24, Math.min(78, base + (deltaPx / total) * 100));
    latestGraphPctRef.current = next;
    setDragGraphPct(next);
  };

  const handleInspectorResizeEnd = () => {
    const value = latestGraphPctRef.current;
    latestGraphPctRef.current = null;
    setDragGraphPct(null);
    if (value !== null) {
      preferences.setGraphSplitPct(Math.round(value));
    }
  };

  const handleFixupIntoParent = (target: QuickSquashTarget) => {
    history.clearError();
    void fetchInteractiveRebasePlan(repository.repoId, target.baseOid)
      .then((plan) => {
        const request = buildQuickSquashRequest(
          plan,
          target.targetOid,
          target.squashOids,
          'fixup',
          null,
        );
        if (!request) {
          return;
        }
        const shortOid = target.squashOids[0]?.slice(0, 7) ?? '';
        return history
          .runInteractiveRebase(request, t('quickSquash.fixupUndoLabel', { oid: shortOid }))
          .then((result) => {
            if (result.headOid && result.outcome !== 'conflicted' && result.outcome !== 'paused') {
              focusCommit(result.headOid);
            }
          });
      })
      .catch(() => {
        /* error surfaced via history.errorKey in OperationBanner */
      });
  };

  const branchErrorKey = commandErrorMessageKey(createBranchMutation.error);
  const tagErrorKey = commandErrorMessageKey(createTagMutation.error);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <RepositoryHeader
        repository={repository}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenReflog={() => setReflogOpen(true)}
        onOpenRepoSettings={() => setRepoSettingsOpen(true)}
        isLinkedWorktree={isLinkedWorktree}
        webRemote={primaryWebRemote}
        sync={sync}
      />
      <OperationBanner
        operation={operation}
        conflictedCount={conflictedCount}
        history={history}
        onViewConflicts={() => setSelection({ kind: 'changes' })}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="flex min-h-0 shrink-0 flex-col overflow-hidden"
          style={{ width: sidebarWidth }}
        >
          <ErrorBoundary>
            <RefsSidebar
              repoId={repository.repoId}
              selectedCommitOid={selectedCommitOid}
              selectedStashIndex={selectedStash?.index ?? null}
              activeView={isChangesMode ? 'changes' : 'commits'}
              onSelectChanges={() => setSelection({ kind: 'changes' })}
              onSelectCommits={() =>
                setSelection(firstCommitOid ? { kind: 'commit', oid: firstCommitOid } : null)
              }
              onSelectCommit={focusCommit}
              onSelectStash={(entry) =>
                setSelection({
                  kind: 'stash',
                  index: entry.index,
                  oid: entry.oid,
                  message: entry.message,
                })
              }
              onFetchRemote={(remoteName) =>
                void sync.runFetch({ remote: remoteName, prune: false, tags: false })
              }
              onPushTags={sync.runPushTags}
              onDeleteRemoteRef={sync.runDeleteRemoteRef}
              onRemotesChanged={sync.clearFeedback}
              onMergeRef={(target, strategy, message) =>
                history.runMerge({ target, strategy, message })
              }
              onRebaseOnto={(onto) => history.runRebase({ onto })}
              onCompareWithHead={
                headOid
                  ? (ref) =>
                      setCompareTarget(
                        ref.kind === 'tag'
                          ? {
                              baseRef: ref.fullName,
                              baseLabel: ref.name,
                              headRef: 'HEAD',
                              headLabel: headBranch ?? 'HEAD',
                            }
                          : {
                              baseRef: 'HEAD',
                              baseLabel: headBranch ?? 'HEAD',
                              headRef: ref.fullName,
                              headLabel: ref.name,
                            },
                      )
                  : undefined
              }
              repoRootPath={repository.root.display}
              onOpenPathInTab={onOpenPathInTab}
              addWorktreeOpen={addWorktreeOpen}
              onAddWorktreeOpenChange={setAddWorktreeOpen}
            />
          </ErrorBoundary>
        </div>

        <SplitHandle
          orientation="vertical"
          label={t('workspace.resizeSidebar')}
          onDelta={handleSidebarResize}
          onDragEnd={handleSidebarResizeEnd}
        />

        {isChangesMode ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface">
            <ErrorBoundary>
              <Suspense
                fallback={
                  <p
                    role="status"
                    className="p-[var(--panel-padding)] text-sm text-muted-foreground"
                  >
                    {t('changes.loading')}
                  </p>
                }
              >
                <WorkingTreeChanges
                  repoId={repository.repoId}
                  repoRootDisplay={repository.root.display}
                  onInspectFile={setFileInspector}
                  onOpenRepoSettings={() => setRepoSettingsOpen(true)}
                  webRemote={primaryWebRemote}
                  headOid={headOid}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : (
          <div
            ref={commitsAreaRef}
            className={
              layout === 'right'
                ? 'flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden'
                : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
            }
          >
            <div
              className="flex min-h-0 min-w-0 flex-col overflow-hidden"
              style={
                layout === 'right'
                  ? { width: `${String(graphPct)}%` }
                  : { height: `${String(graphPct)}%` }
              }
            >
              <ErrorBoundary>
                <Suspense
                  fallback={
                    <p
                      role="status"
                      className="p-[var(--panel-padding)] text-sm text-muted-foreground"
                    >
                      {t('graph.loading')}
                    </p>
                  }
                >
                  <CommitGraph
                    repoId={repository.repoId}
                    selection={effectiveSelection}
                    scrollRequest={scrollRequest}
                    onSelectCommit={(oid) => setSelection({ kind: 'commit', oid })}
                    layout={layout}
                    onLayoutChange={(next) => preferences.setInspectorLayout(next)}
                    onPeekCommit={(oid) => setPeekOid(oid)}
                    onCreateBranch={(oid) => {
                      createBranchMutation.reset();
                      setBranchAtOid({ oid, name: '', checkout: true });
                    }}
                    onCreateTag={(oid) => {
                      createTagMutation.reset();
                      setTagAtOid({
                        oid,
                        name: '',
                        message: '',
                        pushAfterCreate: false,
                        pushRemote: defaultPushRemote,
                      });
                    }}
                    onCherryPick={(oid) =>
                      void history.runCherryPick({
                        commitOid: oid,
                        noCommit: false,
                        mainline: null,
                      })
                    }
                    onRevert={(oid) =>
                      void history.runRevert({ commitOid: oid, noCommit: false, mainline: null })
                    }
                    onResetCommit={(oid) => {
                      history.clearError();
                      setResetAtOid({ oid, mode: 'mixed' });
                    }}
                    onInteractiveRebase={
                      operation === null
                        ? (oid) => {
                            history.clearError();
                            setRebaseBaseOid(oid);
                          }
                        : undefined
                    }
                    onCompareCommits={(base, head) =>
                      setCompareTarget({
                        baseRef: base.oid,
                        baseLabel: base.shortOid,
                        headRef: head.oid,
                        headLabel: head.shortOid,
                      })
                    }
                    onQuickSquash={
                      operation === null
                        ? (target, reordersIntermediate) => {
                            history.clearError();
                            setQuickSquashDialog({ target, reordersIntermediate });
                          }
                        : undefined
                    }
                    onFixupIntoParent={operation === null ? handleFixupIntoParent : undefined}
                    webRemote={primaryWebRemote}
                  />
                </Suspense>
              </ErrorBoundary>
            </div>

            <SplitHandle
              orientation={layout === 'right' ? 'vertical' : 'horizontal'}
              label={t('workspace.resizeInspector')}
              onDelta={handleInspectorResize}
              onDragEnd={handleInspectorResizeEnd}
            />

            <aside
              aria-label={t('detail.title')}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface"
            >
              <ErrorBoundary>
                {selectedStash ? (
                  <StashDetail
                    repoId={repository.repoId}
                    stash={selectedStash}
                    repoRootDisplay={repository.root.display}
                    inspectorLayout={layout}
                    onSelectChanges={() => setSelection({ kind: 'changes' })}
                    onStashMutated={() => setSelection(null)}
                    onInspectFile={setFileInspector}
                  />
                ) : selectedCommitOid ? (
                  <CommitDetail
                    repoId={repository.repoId}
                    oid={selectedCommitOid}
                    repoRootDisplay={repository.root.display}
                    inspectorLayout={layout}
                    onSelectCommit={focusCommit}
                    history={history}
                    onInspectFile={setFileInspector}
                    isHeadCommit={selectedCommitOid === headOid}
                    onInteractiveRebase={
                      operation === null
                        ? (oid) => {
                            history.clearError();
                            setRebaseBaseOid(oid);
                          }
                        : undefined
                    }
                    webRemote={primaryWebRemote}
                  />
                ) : (
                  <p className="p-[var(--panel-padding)] text-sm text-muted-foreground">
                    {t('detail.selectPrompt')}
                  </p>
                )}
              </ErrorBoundary>
            </aside>
          </div>
        )}
      </div>

      <CommandPalette
        repoId={repository.repoId}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        onSelectChanges={() => setSelection({ kind: 'changes' })}
        onSelectCommit={focusCommit}
        onOpenRepository={() => onOpenRepository?.()}
        onCloneRepository={onCloneRepository}
        onInitRepository={onInitRepository}
        onShowShortcuts={() => setShortcutsOpen(true)}
        onOpenReflog={() => setReflogOpen(true)}
        onOpenRepoSettings={() => setRepoSettingsOpen(true)}
        onAddWorktree={() => setAddWorktreeOpen(true)}
        onUpdateSubmodules={hasSubmodules ? () => updateAllSubmodulesMutation.mutate() : undefined}
        onOpenInTerminal={() => void openInTerminal(repository.repoId).catch(() => undefined)}
        onOpenInEditor={() => void openInEditor(repository.repoId).catch(() => undefined)}
        onRevealInFileManager={() =>
          void revealInFileManager(repository.repoId).catch(() => undefined)
        }
        onCopyRepoPath={() => void navigator.clipboard?.writeText(repository.root.display)}
        webRemote={primaryWebRemote}
        onOpenRepoOnWeb={
          primaryWebRemote
            ? () =>
                void openExternalUrl(buildWebUrl(primaryWebRemote, { kind: 'repository' })).catch(
                  () => undefined,
                )
            : undefined
        }
        onCopyRepoWebLink={
          primaryWebRemote
            ? () => void navigator.clipboard?.writeText(primaryWebRemote.baseUrl)
            : undefined
        }
        onOpenCommitOnWeb={
          primaryWebRemote && selectedCommitOid
            ? () =>
                void openExternalUrl(
                  buildWebUrl(primaryWebRemote, { kind: 'commit', oid: selectedCommitOid }),
                ).catch(() => undefined)
            : undefined
        }
        onCreatePrOnWeb={
          primaryWebRemote && headBranch
            ? () =>
                void openExternalUrl(
                  buildWebUrl(primaryWebRemote, { kind: 'createPr', headBranch }),
                ).catch(() => undefined)
            : undefined
        }
        onContinueOperation={
          operation && operation !== 'bisect' ? () => void history.runContinue() : undefined
        }
        onSkipOperation={
          operation === 'rebase' || operation === 'cherryPick' || operation === 'revert'
            ? () => void history.runSkip()
            : undefined
        }
        onAbortOperation={
          operation && operation !== 'bisect' ? () => void history.runAbort() : undefined
        }
        onFetch={() => void sync.runFetch({ remote: null, prune: false, tags: false })}
        onPull={() =>
          void sync.runPull({ remote: null, branch: null, strategy: 'fastForwardOnly' })
        }
        onPush={() =>
          void sync.runPush({
            remote: null,
            branch: null,
            setUpstream: false,
            forceWithLease: false,
            tags: false,
          })
        }
      />

      <Dialog
        open={peekOid !== null}
        onOpenChange={(open) => {
          if (!open) {
            setPeekOid(null);
          }
        }}
        title={t('workspace.diffPeek')}
        className="h-[min(46rem,calc(100vh-2rem))] max-h-[calc(100vh-2rem)] w-[min(64rem,calc(100vw-2rem))]"
        bodyClassName="mx-0 flex flex-col overflow-hidden px-0 py-0"
      >
        {peekOid ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
            <CommitDetail
              repoId={repository.repoId}
              oid={peekOid}
              repoRootDisplay={repository.root.display}
              onSelectCommit={(oid) => {
                setPeekOid(null);
                focusCommit(oid);
              }}
            />
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={branchAtOid !== null}
        onOpenChange={(open) => {
          if (!open && !createBranchMutation.isPending) {
            setBranchAtOid(null);
            createBranchMutation.reset();
          }
        }}
        title={t('refs.createBranchTitle')}
        description={
          branchAtOid ? t('refs.targetSelected', { oid: branchAtOid.oid.slice(0, 7) }) : ''
        }
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={createBranchMutation.isPending}
              onClick={() => setBranchAtOid(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={createBranchMutation.isPending || !branchAtOid?.name.trim()}
              onClick={() => {
                if (branchAtOid) {
                  createBranchMutation.mutate({
                    name: branchAtOid.name.trim(),
                    targetOid: branchAtOid.oid,
                    checkout: branchAtOid.checkout,
                  });
                }
              }}
            >
              {createBranchMutation.isPending ? t('dialog.working') : t('refs.createBranchAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('refs.branchNameLabel')}</span>
            <Input
              autoFocus
              value={branchAtOid?.name ?? ''}
              placeholder={t('refs.branchNamePlaceholder')}
              onChange={(event) => {
                if (branchAtOid) {
                  setBranchAtOid({ ...branchAtOid, name: event.target.value });
                }
              }}
            />
          </label>
          {branchAtOid ? (
            <label className="inline-flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={branchAtOid.checkout}
                onChange={(event) =>
                  setBranchAtOid({ ...branchAtOid, checkout: event.target.checked })
                }
              />
              {t('refs.checkoutAfterCreate')}
            </label>
          ) : null}
        </div>
        {createBranchMutation.isError ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {t(branchErrorKey ?? 'refs.actionError')}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={tagAtOid !== null}
        onOpenChange={(open) => {
          if (!open && !createTagMutation.isPending) {
            setTagAtOid(null);
            createTagMutation.reset();
          }
        }}
        title={t('refs.createTagTitle')}
        description={tagAtOid ? t('refs.targetSelected', { oid: tagAtOid.oid.slice(0, 7) }) : ''}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={createTagMutation.isPending}
              onClick={() => setTagAtOid(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={createTagMutation.isPending || !tagAtOid?.name.trim()}
              onClick={() => {
                if (tagAtOid) {
                  createTagMutation.mutate({
                    name: tagAtOid.name.trim(),
                    targetOid: tagAtOid.oid,
                    message: tagAtOid.message.trim() ? tagAtOid.message.trim() : null,
                    pushRemote:
                      tagAtOid.pushAfterCreate && tagAtOid.pushRemote ? tagAtOid.pushRemote : null,
                  });
                }
              }}
            >
              {createTagMutation.isPending ? t('dialog.working') : t('refs.createTagAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('refs.tagNameLabel')}</span>
            <Input
              autoFocus
              value={tagAtOid?.name ?? ''}
              placeholder={t('refs.tagNamePlaceholder')}
              onChange={(event) => {
                if (tagAtOid) {
                  setTagAtOid({ ...tagAtOid, name: event.target.value });
                }
              }}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('refs.tagMessageLabel')}</span>
            <Textarea
              value={tagAtOid?.message ?? ''}
              placeholder={t('refs.tagMessagePlaceholder')}
              onChange={(event) => {
                if (tagAtOid) {
                  setTagAtOid({ ...tagAtOid, message: event.target.value });
                }
              }}
            />
          </label>
          {remoteNames.length > 0 && tagAtOid ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={tagAtOid.pushAfterCreate}
                  onChange={(event) =>
                    setTagAtOid({ ...tagAtOid, pushAfterCreate: event.target.checked })
                  }
                />
                {t('refs.pushAfterCreate', { remote: tagAtOid.pushRemote || defaultPushRemote })}
              </label>
              {remoteNames.length > 1 && tagAtOid.pushAfterCreate ? (
                <Select
                  aria-label={t('refs.pushRemoteLabel')}
                  value={tagAtOid.pushRemote || defaultPushRemote}
                  onChange={(event) => setTagAtOid({ ...tagAtOid, pushRemote: event.target.value })}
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
        {createTagMutation.isError ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {t(tagErrorKey ?? 'refs.actionError')}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={resetAtOid !== null}
        onOpenChange={(open) => {
          if (!open && !history.busy) {
            setResetAtOid(null);
          }
        }}
        title={t('history.resetTitle')}
        description={t('history.resetDescription', { oid: resetAtOid?.oid.slice(0, 7) ?? '' })}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              disabled={history.busy}
              onClick={() => setResetAtOid(null)}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              variant={resetAtOid?.mode === 'hard' ? 'danger' : 'default'}
              disabled={history.busy || !resetAtOid}
              onClick={() => {
                if (!resetAtOid) {
                  return;
                }
                void history
                  .runReset({ target: resetAtOid.oid, mode: resetAtOid.mode })
                  .then(() => setResetAtOid(null))
                  .catch(() => {
                    /* error displayed via history.errorKey */
                  });
              }}
            >
              {history.busy ? t('dialog.working') : t('history.resetConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span>{t('history.resetModeLabel')}</span>
            <Select
              value={resetAtOid?.mode ?? 'mixed'}
              onChange={(event) => {
                if (resetAtOid) {
                  setResetAtOid({ ...resetAtOid, mode: event.target.value as ResetModeDto });
                }
              }}
            >
              <option value="soft">{t('history.resetSoft')}</option>
              <option value="mixed">{t('history.resetMixed')}</option>
              <option value="hard">{t('history.resetHard')}</option>
            </Select>
          </label>
          {resetAtOid?.mode === 'hard' ? (
            <p
              role="alert"
              className="rounded-md bg-diff-deletion-bg px-2.5 py-1.5 text-xs text-diff-deletion-foreground"
            >
              {t('history.resetHardWarning')}
            </p>
          ) : null}
          {history.errorKey ? (
            <p role="alert" className="text-xs text-danger">
              {t(history.errorKey)}
            </p>
          ) : null}
        </div>
      </Dialog>

      <ReflogDialog
        repoId={repository.repoId}
        open={reflogOpen}
        onOpenChange={setReflogOpen}
        onSelectCommit={focusCommit}
        history={history}
      />

      <FileInspectorDialog
        repoId={repository.repoId}
        target={fileInspector}
        onClose={() => setFileInspector(null)}
        onJumpToCommit={(oid) => {
          setFileInspector(null);
          focusCommit(oid);
        }}
      />

      <InteractiveRebaseDialog
        repoId={repository.repoId}
        baseOid={rebaseBaseOid}
        branchName={stateQuery.data?.head.branch ?? null}
        history={history}
        onClose={() => setRebaseBaseOid(null)}
      />

      <CompareDialog
        repoId={repository.repoId}
        target={compareTarget}
        onClose={() => setCompareTarget(null)}
      />

      <QuickSquashDialog
        repoId={repository.repoId}
        target={quickSquashDialog?.target ?? null}
        reordersIntermediate={quickSquashDialog?.reordersIntermediate ?? false}
        history={history}
        onCompleted={(newHeadOid) => {
          if (newHeadOid) {
            focusCommit(newHeadOid);
          }
        }}
        onClose={() => setQuickSquashDialog(null)}
      />

      <RepositorySettingsDialog
        repoId={repository.repoId}
        repoName={repository.name}
        repoPath={repository.root.display}
        open={repoSettingsOpen}
        onOpenChange={setRepoSettingsOpen}
      />

      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
