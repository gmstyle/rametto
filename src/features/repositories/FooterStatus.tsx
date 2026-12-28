import { useTranslation } from 'react-i18next';

import type { RepositoryDto } from '@/lib/bindings';

import { useRepositoryState } from './queries';

interface FooterStatusProps {
  /** Active repository, when one is open. */
  repository: RepositoryDto | null;
}

/** Status bar summary of the active repository path and branch/operation. */
export function FooterStatus({ repository }: FooterStatusProps) {
  const { t } = useTranslation();
  const stateQuery = useRepositoryState(repository?.repoId ?? null);

  if (!repository) {
    return <div className="min-w-0 flex-1" />;
  }

  const state = stateQuery.data;
  const branch = state
    ? state.head.detached
      ? t('repository.detached')
      : (state.head.branch ?? '')
    : null;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
      <span className="truncate font-mono" title={repository.root.display}>
        {repository.root.display}
      </span>
      {branch ? (
        <>
          <span aria-hidden>·</span>
          <span className="truncate font-medium text-foreground">{branch}</span>
        </>
      ) : null}
      {state?.tracking && (state.tracking.ahead > 0 || state.tracking.behind > 0) ? (
        <span
          aria-label={t('repository.trackingLabel', {
            upstream: state.tracking.upstream,
            ahead: state.tracking.ahead,
            behind: state.tracking.behind,
          })}
          className="inline-flex shrink-0 items-center gap-1 tabular-nums"
        >
          {state.tracking.ahead > 0 ? <span>↑{state.tracking.ahead}</span> : null}
          {state.tracking.behind > 0 ? <span>↓{state.tracking.behind}</span> : null}
        </span>
      ) : null}
      {state?.operation ? (
        <>
          <span aria-hidden>·</span>
          <span className="truncate text-warning">
            {t(`repository.operations.${state.operation}`)}
          </span>
        </>
      ) : null}
    </div>
  );
}
