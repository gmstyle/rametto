import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Cloud, MoreHorizontal, Plus } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import type { RemoteDto_Serialize, RepositoryRefDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { addRemote, openExternalUrl, removeRemote, renameRemote, setRemoteUrl } from './api';
import { useRepositoryRemotes } from './queries';
import { splitRemoteBranchName } from './ref-utils';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { useSidebarSectionCollapsed } from './use-sidebar-sections';
import { redactRemoteUrlForDisplay } from './web-links';

interface RemotesSectionProps {
  /** Repository identifier. */
  repoId: string;
  /** Optional callback to trigger a fetch for a specific remote. */
  onFetchRemote?: (remoteName: string) => void;
  /** Optional callback invoked after a remote is added, renamed, edited, or removed. */
  onRemotesChanged?: () => void;
  /** Remote-tracking branch refs (already filtered by sidebar search) nested under each remote. */
  remoteBranches?: readonly RepositoryRefDto_Serialize[];
  /** Renderer reused from `RefsSidebar` for each nested remote-tracking branch row. */
  renderRemoteBranch?: (
    ref: RepositoryRefDto_Serialize,
    displayLabel: string,
    indented: boolean,
  ) => ReactNode;
  /** Current sidebar search text used for auto-expanding matching remotes. */
  filter?: string;
}

type RemoteDialogState =
  | { mode: 'add'; name: string; url: string }
  | { mode: 'rename'; oldName: string; name: string }
  | { mode: 'url'; name: string; url: string; push: boolean };

type RemoteAction =
  | { kind: 'add'; name: string; url: string }
  | { kind: 'rename'; oldName: string; newName: string }
  | { kind: 'url'; name: string; url: string; push: boolean }
  | { kind: 'remove'; name: string };

function executeRemoteAction(repoId: string, action: RemoteAction): Promise<unknown> {
  switch (action.kind) {
    case 'add':
      return addRemote(repoId, { name: action.name, url: action.url });
    case 'rename':
      return renameRemote(repoId, { oldName: action.oldName, newName: action.newName });
    case 'url':
      return setRemoteUrl(repoId, { name: action.name, url: action.url, push: action.push });
    case 'remove':
      return removeRemote(repoId, action.name);
  }
}

/** Unified sidebar section listing configured Git remotes and their nested tracking branches. */
export function RemotesSection({
  repoId,
  onFetchRemote,
  onRemotesChanged,
  remoteBranches = [],
  renderRemoteBranch,
  filter = '',
}: RemotesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const remotesQuery = useRepositoryRemotes(repoId);
  const [dialog, setDialog] = useState<RemoteDialogState | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoteDto_Serialize | null>(null);
  const [collapsedRemotes, setCollapsedRemotes] = useState<Record<string, boolean>>({});

  const mutation = useMutation({
    mutationFn: (action: RemoteAction) => executeRemoteAction(repoId, action),
    onSuccess: () => {
      setDialog(null);
      setRemoveTarget(null);
      invalidateRepositoryScopesFor(queryClient, repoId, ['config', 'refs', 'head']);
      onRemotesChanged?.();
    },
  });

  const listErrorKey = commandErrorMessageKey(remotesQuery.error);
  const actionErrorKey = commandErrorMessageKey(mutation.error);
  const actionErrorText = mutation.isError ? t(actionErrorKey ?? 'remotes.error') : null;

  const closeDialogs = () => {
    if (mutation.isPending) {
      return;
    }
    setDialog(null);
    setRemoveTarget(null);
    mutation.reset();
  };

  const remotes = useMemo(() => remotesQuery.data ?? [], [remotesQuery.data]);
  const [collapsed, toggleCollapsed] = useSidebarSectionCollapsed('remotes', false);
  const needle = filter.trim().toLowerCase();
  const hasFilter = needle.length > 0;
  const effectiveCollapsed = hasFilter ? false : collapsed;

  const { branchesByRemote, orphanRemotes } = useMemo(() => {
    const knownNames = remotes.map((remote) => remote.name);
    const knownSet = new Set(knownNames);
    const map = new Map<string, { ref: RepositoryRefDto_Serialize; label: string }[]>();
    const orphans = new Map<string, { ref: RepositoryRefDto_Serialize; label: string }[]>();
    for (const ref of remoteBranches) {
      const parsed = splitRemoteBranchName(ref.name, knownNames);
      if (parsed && knownSet.has(parsed.remote)) {
        const list = map.get(parsed.remote) ?? [];
        list.push({ ref, label: parsed.branch });
        map.set(parsed.remote, list);
      } else {
        const slash = ref.name.indexOf('/');
        const orphanRemote = slash > 0 ? ref.name.slice(0, slash) : ref.name;
        const label = slash > 0 ? ref.name.slice(slash + 1) : ref.name;
        const list = orphans.get(orphanRemote) ?? [];
        list.push({ ref, label });
        orphans.set(orphanRemote, list);
      }
    }
    return { branchesByRemote: map, orphanRemotes: [...orphans.entries()] };
  }, [remoteBranches, remotes]);

  const visibleRemotes = useMemo(() => {
    if (!hasFilter) {
      return remotes;
    }
    return remotes.filter((remote) => {
      const branches = branchesByRemote.get(remote.name) ?? [];
      if (branches.length > 0) {
        return true;
      }
      return (
        remote.name.toLowerCase().includes(needle) ||
        redactRemoteUrlForDisplay(remote.fetchUrl).toLowerCase().includes(needle)
      );
    });
  }, [branchesByRemote, hasFilter, needle, remotes]);

  if (hasFilter && visibleRemotes.length === 0 && orphanRemotes.length === 0) {
    return null;
  }

  const toggleRemote = (name: string) => {
    setCollapsedRemotes((current) => ({ ...current, [name]: !current[name] }));
  };

  const headerCount = remotes.length > 0 ? remotes.length : remoteBranches.length;

  return (
    <section aria-label={t('remotes.title')} className="mt-3 border-t border-border pt-2.5">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="flex min-w-0 flex-1 items-center text-[0.6875rem] font-semibold tracking-wide">
          <button
            type="button"
            aria-expanded={!effectiveCollapsed}
            onClick={toggleCollapsed}
            className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left text-muted-foreground uppercase transition-colors hover:bg-surface-muted hover:text-foreground"
          >
            {effectiveCollapsed ? (
              <ChevronRight aria-hidden className="size-3 shrink-0" />
            ) : (
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            )}
            <span>{t('remotes.title')}</span>
            {headerCount > 0 ? <span className="font-mono tabular-nums">{headerCount}</span> : null}
          </button>
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-[0.6875rem]"
          disabled={mutation.isPending}
          aria-label={t('remotes.add')}
          onClick={() => {
            mutation.reset();
            setDialog({ mode: 'add', name: '', url: '' });
          }}
        >
          <Plus aria-hidden className="size-3" />
          {t('remotes.addShort')}
        </Button>
      </div>

      {!effectiveCollapsed ? (
        <>
          {remotesQuery.isPending ? (
            <p role="status" className="mt-1 px-1 text-xs text-muted-foreground">
              {t('remotes.loading')}
            </p>
          ) : null}

          {remotesQuery.isError ? (
            <p role="alert" className="mt-1 px-1 text-xs text-danger">
              {t(listErrorKey ?? 'remotes.error')}
            </p>
          ) : null}

          {remotesQuery.isSuccess && visibleRemotes.length === 0 && orphanRemotes.length === 0 ? (
            <p className="mt-1 px-1 text-xs text-muted-foreground">{t('remotes.empty')}</p>
          ) : null}

          {visibleRemotes.length > 0 || orphanRemotes.length > 0 ? (
            <ul className="mt-1 space-y-1">
              {visibleRemotes.map((remote) => {
                const branches = branchesByRemote.get(remote.name) ?? [];
                const remoteCollapsed = hasFilter ? false : Boolean(collapsedRemotes[remote.name]);
                const hasBranches = branches.length > 0 && Boolean(renderRemoteBranch);
                const remoteMenu: MenuEntry[] = [
                  ...(onFetchRemote
                    ? [
                        {
                          kind: 'item' as const,
                          key: 'fetch',
                          label: t('remotes.fetchRemote', { name: remote.name }),
                          onSelect: () => onFetchRemote(remote.name),
                        },
                      ]
                    : []),
                  ...(remote.web
                    ? [
                        {
                          kind: 'item' as const,
                          key: 'open-web',
                          label: t('webLinks.openOnProvider', {
                            provider: remote.web.providerLabel,
                          }),
                          onSelect: () => {
                            if (remote.web) {
                              void openExternalUrl(remote.web.baseUrl).catch(() => undefined);
                            }
                          },
                        },
                        {
                          kind: 'item' as const,
                          key: 'copy-web',
                          label: t('webLinks.copyLink', { provider: remote.web.providerLabel }),
                          onSelect: () => {
                            if (remote.web) {
                              void navigator.clipboard?.writeText(remote.web.baseUrl);
                            }
                          },
                        },
                      ]
                    : []),
                  {
                    kind: 'item',
                    key: 'url',
                    label: t('remotes.editUrl', { name: remote.name }),
                    onSelect: () => {
                      mutation.reset();
                      setDialog({
                        mode: 'url',
                        name: remote.name,
                        url: remote.fetchUrl,
                        push: false,
                      });
                    },
                  },
                  {
                    kind: 'item',
                    key: 'rename',
                    label: t('remotes.renameRemote', { name: remote.name }),
                    onSelect: () => {
                      mutation.reset();
                      setDialog({ mode: 'rename', oldName: remote.name, name: remote.name });
                    },
                  },
                  { kind: 'separator', key: 'sep' },
                  {
                    kind: 'item',
                    key: 'remove',
                    label: t('remotes.removeRemote', { name: remote.name }),
                    destructive: true,
                    onSelect: () => {
                      mutation.reset();
                      setRemoveTarget(remote);
                    },
                  },
                ];
                return (
                  <li key={remote.name}>
                    <RowContextMenu items={remoteMenu}>
                      <div className="group flex items-start gap-0.5 rounded-md px-1 py-1 text-xs hover:bg-surface-muted">
                        {hasBranches ? (
                          <button
                            type="button"
                            aria-expanded={!remoteCollapsed}
                            aria-label={remote.name}
                            onClick={() => toggleRemote(remote.name)}
                            className="mt-0.5 grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground"
                          >
                            {remoteCollapsed ? (
                              <ChevronRight aria-hidden className="size-3" />
                            ) : (
                              <ChevronDown aria-hidden className="size-3" />
                            )}
                          </button>
                        ) : (
                          <Cloud
                            aria-hidden
                            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <div className="min-w-0 flex-1 pl-0.5">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate font-medium">{remote.name}</p>
                            {branches.length > 0 ? (
                              <span className="font-mono text-[0.625rem] text-muted-foreground tabular-nums">
                                {branches.length}
                              </span>
                            ) : null}
                          </div>
                          <p
                            className="truncate font-mono text-[0.6875rem] text-muted-foreground"
                            title={redactRemoteUrlForDisplay(remote.fetchUrl)}
                          >
                            {redactRemoteUrlForDisplay(remote.fetchUrl)}
                          </p>
                          {remote.pushUrl ? (
                            <p
                              className="truncate font-mono text-[0.6875rem] text-muted-foreground"
                              title={redactRemoteUrlForDisplay(remote.pushUrl)}
                            >
                              {t('remotes.pushUrlPrefix')}{' '}
                              {redactRemoteUrlForDisplay(remote.pushUrl)}
                            </p>
                          ) : null}
                        </div>
                        <ActionMenu
                          trigger={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              aria-label={t('refs.actionsFor', { name: remote.name })}
                              title={t('refs.actionsFor', { name: remote.name })}
                            >
                              <MoreHorizontal aria-hidden className="size-3.5" />
                            </Button>
                          }
                          items={remoteMenu}
                        />
                      </div>
                    </RowContextMenu>
                    {hasBranches && !remoteCollapsed && renderRemoteBranch ? (
                      <ul className="mt-0.5 space-y-0.5 pl-2">
                        {branches.map(({ ref, label }) => renderRemoteBranch(ref, label, true))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}

              {orphanRemotes.map(([remoteName, branches]) => {
                const remoteCollapsed = hasFilter ? false : Boolean(collapsedRemotes[remoteName]);
                return (
                  <li key={`orphan:${remoteName}`}>
                    <button
                      type="button"
                      aria-expanded={!remoteCollapsed}
                      onClick={() => toggleRemote(remoteName)}
                      className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-xs text-muted-foreground hover:bg-surface-muted hover:text-foreground"
                    >
                      {remoteCollapsed ? (
                        <ChevronRight aria-hidden className="size-3 shrink-0" />
                      ) : (
                        <ChevronDown aria-hidden className="size-3 shrink-0" />
                      )}
                      <span className="truncate font-medium">{remoteName}</span>
                      <span className="ml-auto font-mono text-[0.6875rem] tabular-nums">
                        {branches.length}
                      </span>
                    </button>
                    {!remoteCollapsed && renderRemoteBranch ? (
                      <ul className="mt-0.5 space-y-0.5 pl-2">
                        {branches.map(({ ref, label }) => renderRemoteBranch(ref, label, true))}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}

      <Dialog
        open={dialog?.mode === 'add'}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={t('remotes.addTitle')}
        description={t('remotes.addDescription')}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={mutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={
                mutation.isPending ||
                dialog?.mode !== 'add' ||
                !dialog.name.trim() ||
                !dialog.url.trim()
              }
              onClick={() => {
                if (dialog?.mode === 'add') {
                  mutation.mutate({
                    kind: 'add',
                    name: dialog.name.trim(),
                    url: dialog.url.trim(),
                  });
                }
              }}
            >
              {mutation.isPending ? t('dialog.working') : t('remotes.addAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('remotes.nameLabel')}</span>
            <Input
              autoFocus
              value={dialog?.mode === 'add' ? dialog.name : ''}
              placeholder={t('remotes.namePlaceholder')}
              onChange={(event) => {
                if (dialog?.mode === 'add') {
                  setDialog({ ...dialog, name: event.target.value });
                }
              }}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('remotes.urlLabel')}</span>
            <Input
              value={dialog?.mode === 'add' ? dialog.url : ''}
              placeholder={t('remotes.urlPlaceholder')}
              onChange={(event) => {
                if (dialog?.mode === 'add') {
                  setDialog({ ...dialog, url: event.target.value });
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
        open={dialog?.mode === 'rename'}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={t('remotes.renameTitle')}
        description={dialog?.mode === 'rename' ? dialog.oldName : undefined}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={mutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={mutation.isPending || dialog?.mode !== 'rename' || !dialog.name.trim()}
              onClick={() => {
                if (dialog?.mode === 'rename') {
                  mutation.mutate({
                    kind: 'rename',
                    oldName: dialog.oldName,
                    newName: dialog.name.trim(),
                  });
                }
              }}
            >
              {mutation.isPending ? t('dialog.working') : t('remotes.renameAction')}
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1.5 text-sm">
          <span>{t('remotes.nameLabel')}</span>
          <Input
            autoFocus
            value={dialog?.mode === 'rename' ? dialog.name : ''}
            onChange={(event) => {
              if (dialog?.mode === 'rename') {
                setDialog({ ...dialog, name: event.target.value });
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
        open={dialog?.mode === 'url'}
        onOpenChange={(open) => {
          if (!open) {
            closeDialogs();
          }
        }}
        title={t('remotes.editUrlTitle')}
        description={dialog?.mode === 'url' ? dialog.name : undefined}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={closeDialogs}
              disabled={mutation.isPending}
            >
              {t('dialog.cancel')}
            </Button>
            <Button
              type="button"
              disabled={mutation.isPending || dialog?.mode !== 'url' || !dialog.url.trim()}
              onClick={() => {
                if (dialog?.mode === 'url') {
                  mutation.mutate({
                    kind: 'url',
                    name: dialog.name,
                    url: dialog.url.trim(),
                    push: dialog.push,
                  });
                }
              }}
            >
              {mutation.isPending ? t('dialog.working') : t('remotes.saveUrlAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5 text-sm">
            <span>{t('remotes.urlLabel')}</span>
            <Input
              autoFocus
              value={dialog?.mode === 'url' ? dialog.url : ''}
              onChange={(event) => {
                if (dialog?.mode === 'url') {
                  setDialog({ ...dialog, url: event.target.value });
                }
              }}
            />
          </label>
          <label className="inline-flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={dialog?.mode === 'url' ? dialog.push : false}
              onChange={(event) => {
                if (dialog?.mode === 'url') {
                  setDialog({ ...dialog, push: event.target.checked });
                }
              }}
            />
            {t('remotes.updatePushUrlOnly')}
          </label>
        </div>
        {actionErrorText ? (
          <p role="alert" className="mt-2 text-sm text-danger">
            {actionErrorText}
          </p>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={removeTarget !== null}
        title={t('remotes.removeTitle')}
        description={t('remotes.removeDescription', { name: removeTarget?.name ?? '' })}
        confirmLabel={t('remotes.removeAction')}
        destructive
        pending={mutation.isPending}
        error={actionErrorText ? <span>{actionErrorText}</span> : undefined}
        onCancel={closeDialogs}
        onConfirm={() => {
          if (removeTarget) {
            mutation.mutate({ kind: 'remove', name: removeTarget.name });
          }
        }}
      />
    </section>
  );
}
