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
  /** Opens the HEAD reflog dialog. */
  onOpenReflog?: () => void;
}

/** Repository name, path, HEAD/tracking state, sync toolbar and close action. */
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
    <header className="flex shrink-0 flex-col gap-3 border-b border-border bg-surface px-5 py-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold tracking-tight">{repository.name}</h1>
          <p
            aria-label={t('repository.pathLabel')}
            className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
          >
            {repository.root.display}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {onOpenReflog ? (
            <Button type="button" variant="outline" size="sm" onClick={onOpenReflog}>
              <History aria-hidden className="size-4" />
              {t('reflog.button')}
            </Button>
          ) : null}
          {onOpenPalette ? (
            <Button type="button" variant="outline" size="sm" onClick={onOpenPalette}>
              <Search aria-hidden className="size-4" />
              {t('palette.open')}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            <X aria-hidden className="size-4" />
            {t('repository.close')}
          </Button>
        </div>
      </div>

      <div
        aria-label={t('repository.headLabel')}
        className="flex flex-wrap items-center gap-2 text-sm"
      >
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
            <span className="inline-flex items-center rounded-md bg-accent px-2 py-0.5 font-medium text-accent-foreground">
              {data.head.detached ? t('repository.detached') : data.head.branch}
            </span>
            {data.head.unborn && !data.head.detached ? (
              <span className="rounded-md bg-surface-muted px-2 py-0.5 text-xs text-muted-foreground">
                {t('repository.unborn')}
              </span>
            ) : null}
            {data.head.shortOid ? (
              <code className="rounded-md bg-surface-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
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
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-muted px-2 py-0.5 text-xs text-muted-foreground"
              >
                <span className="font-mono">{data.tracking.upstream}</span>
                {data.tracking.ahead > 0 ? (
                  <span className="font-medium text-success tabular-nums">
                    ↑{data.tracking.ahead}
                  </span>
                ) : null}
                {data.tracking.behind > 0 ? (
                  <span className="font-medium text-warning tabular-nums">
                    ↓{data.tracking.behind}
                  </span>
                ) : null}
              </span>
            ) : null}
            {data.operation ? (
              <span
                role="status"
                className="rounded-md bg-surface-muted px-2 py-0.5 text-xs font-medium text-warning"
              >
                {t(`repository.operations.${data.operation}`)}
              </span>
            ) : null}
          </>
        ) : null}
      </div>

      {sync ? <SyncToolbar repoId={repository.repoId} state={data} sync={sync} /> : null}
    </header>
  );
}
