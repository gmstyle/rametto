import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import type { RemoteDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { addRemote, openExternalUrl, removeRemote, renameRemote, setRemoteUrl } from './api';
import { useRepositoryRemotes } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { redactRemoteUrlForDisplay } from './web-links';

interface RemotesSectionProps {
  /** Repository identifier. */
  repoId: string;
  /** Optional callback to trigger a fetch for a specific remote. */
  onFetchRemote?: (remoteName: string) => void;
  /** Optional callback invoked after a remote is added, renamed, edited, or removed. */
  onRemotesChanged?: () => void;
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

/** Sidebar section listing Git remotes with add, rename, edit URL and remove flows. */
export function RemotesSection({ repoId, onFetchRemote, onRemotesChanged }: RemotesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const remotesQuery = useRepositoryRemotes(repoId);
  const [dialog, setDialog] = useState<RemoteDialogState | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoteDto_Serialize | null>(null);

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

  const remotes = remotesQuery.data ?? [];

  return (
    <section aria-label={t('remotes.title')} className="mt-3 border-t border-border pt-2.5">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
          {t('remotes.title')}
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

      {remotesQuery.isSuccess && remotes.length === 0 ? (
        <p className="mt-1 px-1 text-xs text-muted-foreground">{t('remotes.empty')}</p>
      ) : null}

      {remotesQuery.isSuccess && remotes.length > 0 ? (
        <ul className="mt-1 space-y-0.5">
          {remotes.map((remote) => {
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
                  <div className="group flex items-center gap-1 rounded-md px-1.5 py-1 text-xs hover:bg-surface-muted">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{remote.name}</p>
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
                          {t('remotes.pushUrlPrefix')} {redactRemoteUrlForDisplay(remote.pushUrl)}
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
              </li>
            );
          })}
        </ul>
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
