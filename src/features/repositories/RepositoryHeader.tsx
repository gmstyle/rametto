import { ExternalLink, FolderGit2, History, Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ActionMenu, type MenuEntry } from '@/components/ui/menu';
import type { RemoteWebInfoDto, RepositoryDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { openExternalUrl, openInEditor, openInTerminal, revealInFileManager } from './api';
import { useRepositoryState } from './queries';
import { SyncToolbar } from './SyncToolbar';
import type { SyncOperationsController } from './use-sync-operations';
import { buildWebUrl, isMergeRequestProvider } from './web-links';

interface RepositoryHeaderProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Opens the workspace command palette. */
  onOpenPalette?: () => void;
  /** Optional sync job controller for Fetch/Pull/Push toolbar. */
  sync?: SyncOperationsController;
  /** Opens the HEAD reflog drawer. */
  onOpenReflog?: () => void;
  /** Opens repository settings (identity & commit signing). */
  onOpenRepoSettings?: () => void;
  /** Whether the currently active tab is a linked worktree rather than the main worktree. */
  isLinkedWorktree?: boolean;
  /** Primary hosted remote web link metadata, when detected. */
  webRemote?: RemoteWebInfoDto | null;
}

/** Single-row Fork-style repository action bar. */
export function RepositoryHeader({
  repository,
  onOpenPalette,
  sync,
  onOpenReflog,
  onOpenRepoSettings,
  isLinkedWorktree = false,
  webRemote = null,
}: RepositoryHeaderProps) {
  const { t } = useTranslation();
  const { data, error, isPending } = useRepositoryState(repository.repoId);
  const [externalError, setExternalError] = useState<string | null>(null);
  const errorKey = commandErrorMessageKey(error);

  const openMenuItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'terminal',
      label: t('external.openInTerminal'),
      onSelect: () => {
        setExternalError(null);
        void openInTerminal(repository.repoId).catch((err) => {
          setExternalError(t(commandErrorMessageKey(err) ?? 'external.openError'));
        });
      },
    },
    {
      kind: 'item',
      key: 'editor',
      label: t('external.openInEditor'),
      onSelect: () => {
        setExternalError(null);
        void openInEditor(repository.repoId).catch((err) => {
          setExternalError(t(commandErrorMessageKey(err) ?? 'external.openError'));
        });
      },
    },
    {
      kind: 'item',
      key: 'reveal',
      label: t('external.revealInFileManager'),
      onSelect: () => {
        setExternalError(null);
        void revealInFileManager(repository.repoId).catch((err) => {
          setExternalError(t(commandErrorMessageKey(err) ?? 'external.openError'));
        });
      },
    },
    { kind: 'separator', key: 'sep' },
    {
      kind: 'item',
      key: 'copy-path',
      label: t('external.copyRepoPath'),
      onSelect: () => {
        void navigator.clipboard?.writeText(repository.root.display);
      },
    },
    ...(webRemote
      ? [
          { kind: 'separator' as const, key: 'sep-web' },
          {
            kind: 'item' as const,
            key: 'open-web',
            label: t('webLinks.openOnProvider', { provider: webRemote.providerLabel }),
            onSelect: () => {
              setExternalError(null);
              void openExternalUrl(buildWebUrl(webRemote, { kind: 'repository' })).catch((err) => {
                setExternalError(t(commandErrorMessageKey(err) ?? 'external.openError'));
              });
            },
          },
          {
            kind: 'item' as const,
            key: 'copy-web',
            label: t('webLinks.copyLink', { provider: webRemote.providerLabel }),
            onSelect: () => {
              void navigator.clipboard?.writeText(webRemote.baseUrl);
            },
          },
          ...(data && !data.head.detached && !data.head.unborn && data.head.branch
            ? [
                {
                  kind: 'item' as const,
                  key: 'create-pr',
                  label: t(
                    isMergeRequestProvider(webRemote.provider)
                      ? 'webLinks.createMr'
                      : 'webLinks.createPr',
                    { provider: webRemote.providerLabel },
                  ),
                  onSelect: () => {
                    const headBranch = data.head.branch;
                    if (!headBranch) {
                      return;
                    }
                    setExternalError(null);
                    void openExternalUrl(
                      buildWebUrl(webRemote, { kind: 'createPr', headBranch }),
                    ).catch((err) => {
                      setExternalError(t(commandErrorMessageKey(err) ?? 'external.openError'));
                    });
                  },
                },
              ]
            : []),
        ]
      : []),
  ];

  return (
    <header className="flex shrink-0 flex-col border-b border-border bg-surface">
      <div className="flex h-10 items-center justify-between gap-2 px-3">
        <div
          aria-label={t('repository.headLabel')}
          className="flex min-w-0 items-center gap-1.5 text-xs"
        >
          <h1 className="sr-only">{repository.name}</h1>
          <span aria-label={t('repository.pathLabel')} className="sr-only">
            {repository.root.display}
          </span>
          {isPending ? (
            <span role="status" className="text-muted-foreground">
              {t('repository.loadingState')}
            </span>
          ) : null}
          {error ? (
            <span role="alert" className="text-danger">
              {t(errorKey ?? 'repository.stateError')}
            </span>
          ) : null}
          {data ? (
            <>
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-primary/30 bg-accent px-2 py-0.5 font-semibold text-accent-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-primary" />
                {data.head.detached ? t('repository.detached') : data.head.branch}
              </span>
              {isLinkedWorktree ? (
                <Badge variant="muted" className="shrink-0 gap-1 px-1.5 py-0.5">
                  <FolderGit2 aria-hidden className="size-3" />
                  {t('worktrees.linkedBadge')}
                </Badge>
              ) : null}
              {data.head.unborn && !data.head.detached ? (
                <span className="rounded-md bg-surface-muted px-1.5 py-0.5 text-muted-foreground">
                  {t('repository.unborn')}
                </span>
              ) : null}
              {data.head.shortOid ? (
                <code className="hidden rounded-md bg-surface-muted px-1.5 py-0.5 font-mono text-muted-foreground sm:inline">
                  {data.head.shortOid}
                </code>
              ) : null}
              {data.tracking ? (
                <span
                  aria-label={t('repository.trackingLabel', {
                    upstream: data.tracking.upstream,
                    ahead: data.tracking.ahead,
                    behind: data.tracking.behind,
                  })}
                  className="hidden items-center gap-1 rounded-md border border-border bg-surface-muted px-1.5 py-0.5 text-muted-foreground md:inline-flex"
                >
                  <span className="font-mono">{data.tracking.upstream}</span>
                  {data.tracking.ahead > 0 ? (
                    <span className="font-semibold text-success tabular-nums">
                      ↑{data.tracking.ahead}
                    </span>
                  ) : null}
                  {data.tracking.behind > 0 ? (
                    <span className="font-semibold text-warning tabular-nums">
                      ↓{data.tracking.behind}
                    </span>
                  ) : null}
                </span>
              ) : null}
              {data.operation ? (
                <span
                  role="status"
                  className="rounded-md bg-diff-notice-bg px-1.5 py-0.5 font-medium text-diff-notice-foreground"
                >
                  {t(`repository.operations.${data.operation}`)}
                </span>
              ) : null}
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {sync ? <SyncToolbar repoId={repository.repoId} state={data} sync={sync} inline /> : null}
          <ActionMenu
            trigger={
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-7"
                aria-label={t('external.openMenu')}
                title={t('external.openMenu')}
              >
                <ExternalLink aria-hidden className="size-3.5" />
              </Button>
            }
            items={openMenuItems}
          />
          {onOpenReflog ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={onOpenReflog}
            >
              <History aria-hidden className="size-3.5" />
              <span className="hidden sm:inline">{t('reflog.button')}</span>
            </Button>
          ) : null}
          {onOpenRepoSettings ? (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-7"
              aria-label={t('repoSettings.menuItem')}
              title={t('repoSettings.menuItem')}
              onClick={onOpenRepoSettings}
            >
              <SlidersHorizontal aria-hidden className="size-3.5" />
            </Button>
          ) : null}
          {onOpenPalette ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
              aria-label={t('palette.open')}
              onClick={onOpenPalette}
            >
              <Search aria-hidden className="size-3.5" />
              <span className="hidden md:inline">{t('palette.open')}</span>
              <kbd className="hidden rounded border border-border bg-surface-muted px-1 font-mono text-[0.6875rem] lg:inline">
                Ctrl+K
              </kbd>
            </Button>
          ) : null}
        </div>
      </div>

      {externalError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-t border-danger/30 bg-diff-deletion-bg px-3 py-1 text-xs text-diff-deletion-foreground"
        >
          <span>{externalError}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-5 px-1.5 text-xs"
            onClick={() => setExternalError(null)}
          >
            {t('history.dismiss')}
          </Button>
        </div>
      ) : null}

      {sync ? (
        <SyncToolbar repoId={repository.repoId} state={data} sync={sync} feedbackOnly />
      ) : null}
    </header>
  );
}
