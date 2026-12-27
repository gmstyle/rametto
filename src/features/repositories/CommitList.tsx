import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { commandErrorMessageKey } from '@/lib/errors';

import { useRepositoryLog } from './queries';

interface CommitListProps {
  /** Repository identifier. */
  repoId: string;
}

/** Paginated commit log starting at HEAD. */
export function CommitList({ repoId }: CommitListProps) {
  const { t, i18n } = useTranslation();
  const query = useRepositoryLog(repoId);
  const errorKey = commandErrorMessageKey(query.error);
  const commits = query.data?.pages.flatMap((page) => page.commits) ?? [];
  const dateFormatter = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <section
      aria-labelledby="commit-list-title"
      className="min-w-0 rounded-lg border border-border bg-surface p-4"
    >
      <h2 id="commit-list-title" className="text-sm font-semibold tracking-tight">
        {t('commits.title')}
      </h2>

      {query.isPending ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">
          {t('commits.loading')}
        </p>
      ) : null}

      {query.isError ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {t(errorKey ?? 'commits.error')}
        </p>
      ) : null}

      {query.isSuccess && commits.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">{t('commits.empty')}</p>
      ) : null}

      {commits.length > 0 ? (
        <ol aria-label={t('commits.title')} className="mt-3 divide-y divide-border">
          {commits.map((row) => {
            const date = new Date(row.commit.committedAt * 1000);
            return (
              <li key={row.commit.oid} className="flex gap-3 py-3 first:pt-1 last:pb-1">
                <span
                  aria-label={t('commits.lane', { lane: row.lane + 1 })}
                  className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-foreground tabular-nums"
                >
                  {row.lane + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <code className="font-mono text-xs text-muted-foreground">
                      {row.commit.shortOid}
                    </code>
                    <span className="text-sm font-medium">{row.commit.summary}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                    <span>{t('commits.byAuthor', { author: row.commit.authorName })}</span>
                    <time dateTime={date.toISOString()}>{dateFormatter.format(date)}</time>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}

      {query.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? t('commits.loadingMore') : t('commits.loadMore')}
        </Button>
      ) : null}
    </section>
  );
}
