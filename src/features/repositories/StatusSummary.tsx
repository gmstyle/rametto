import { useTranslation } from 'react-i18next';

import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryStatus } from './queries';

interface StatusSummaryProps {
  /** Repository identifier. */
  repoId: string;
}

/** Working-tree staged, unstaged, untracked and conflicted counts. */
export function StatusSummary({ repoId }: StatusSummaryProps) {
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
