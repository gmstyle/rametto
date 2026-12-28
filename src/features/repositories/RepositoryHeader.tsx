import { History, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import type { RepositoryDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryState } from './queries';
import { SyncToolbar } from './SyncToolbar';
import type { SyncOperationsController } from './use-sync-operations';

interface RepositoryHeaderProps {
  /** Opened repository identity. */
  repository: RepositoryDto;
  /** Closes the current repository view. */
  onClose: () => void;
  /** Opens the workspace command palette. */
  onOpenPalette?: () => void;
  /** Optional sync job controller for Fetch/Pull/Push toolbar. */
  sync?: SyncOperationsController;
  /** Opens the HEAD reflog drawer. */
  onOpenReflog?: () => void;
}

/** Single-row Fork-style repository action bar. */
export function RepositoryHeader({
  repository,
  onClose,
  onOpenPalette,
  sync,
  onOpenReflog,
}: RepositoryHeaderProps) {
  const { t } = useTranslation();
  const { data, error, isPending } = useRepositoryState(repository.repoId);
  const errorKey = commandErrorMessageKey(error);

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
                ⌘K
              </kbd>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={t('repository.close')}
            onClick={onClose}
          >
            <X aria-hidden className="size-3.5" />
          </Button>
        </div>
      </div>

      {sync ? (
        <SyncToolbar repoId={repository.repoId} state={data} sync={sync} feedbackOnly />
      ) : null}
    </header>
  );
}
