import { useTranslation } from 'react-i18next';

import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryStatus } from './queries';

interface StatusSummaryProps {
  /** Repository identifier. */
  repoId: string;
  /** Renders a slim single-row counter strip instead of the full card grid. */
  compact?: boolean;
}

/** Working-tree staged, unstaged, untracked and conflicted counts. */
export function StatusSummary({ repoId, compact = false }: StatusSummaryProps) {
  const { t } = useTranslation();
  const { data, error, isPending } = useRepositoryStatus(repoId);
  const errorKey = commandErrorMessageKey(error);
  const summary = data?.summary;
  const clean =
    summary !== undefined &&
    summary.staged === 0 &&
    summary.unstaged === 0 &&
    summary.untracked === 0 &&
    summary.conflicted === 0;

  if (compact) {
    return (
      <section aria-label={t('status.title')} className="text-xs">
        {isPending ? (
          <p role="status" className="text-muted-foreground">
            {t('status.loading')}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-danger">
            {t(errorKey ?? 'status.error')}
          </p>
        ) : null}

        {clean ? (
          <p className="inline-flex items-center gap-1.5 rounded-md bg-diff-addition-bg px-2 py-0.5 font-medium text-diff-addition-foreground">
            {t('status.clean')}
          </p>
        ) : summary ? (
          <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
            <span className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-muted-foreground">
              <span>{t('status.staged')}</span>
              <span className="font-mono font-semibold text-foreground">{summary.staged}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-muted-foreground">
              <span>{t('status.unstaged')}</span>
              <span className="font-mono font-semibold text-foreground">{summary.unstaged}</span>
            </span>
            <span className="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-muted-foreground">
              <span>{t('status.untracked')}</span>
              <span className="font-mono font-semibold text-foreground">{summary.untracked}</span>
            </span>
            {summary.conflicted > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-diff-deletion-bg px-1.5 py-0.5 font-medium text-diff-deletion-foreground">
                <span>{t('status.conflicted')}</span>
                <span className="font-mono font-semibold">{summary.conflicted}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }

  return (
    <section
      aria-labelledby="status-summary-title"
      className="h-fit rounded-lg border border-border bg-surface p-4"
    >
      <h2 id="status-summary-title" className="text-sm font-semibold tracking-tight">
        {t('status.title')}
      </h2>

      {isPending ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {t('status.loading')}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {t(errorKey ?? 'status.error')}
        </p>
      ) : null}

      {summary ? (
        <dl className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-md bg-surface-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('status.staged')}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{summary.staged}</dd>
          </div>
          <div className="rounded-md bg-surface-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('status.unstaged')}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{summary.unstaged}</dd>
          </div>
          <div className="rounded-md bg-surface-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('status.untracked')}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{summary.untracked}</dd>
          </div>
          <div className="rounded-md bg-surface-muted px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('status.conflicted')}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{summary.conflicted}</dd>
          </div>
        </dl>
      ) : null}

      {clean ? <p className="mt-3 text-sm text-success">{t('status.clean')}</p> : null}
    </section>
  );
}
