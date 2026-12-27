import { FolderGit2, FolderOpen, History } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import type { RepositoryDto } from '@/lib/bindings';
import { commandErrorMessageKey, type CommandMessageKey } from '@/lib/errors';

import { useOpenRepository } from './use-open-repository';
import { useRecentRepositories } from './queries';

interface RepositoryPickerProps {
  /** Called with the repository identity after a successful open. */
  onOpened: (repository: RepositoryDto) => void;
}

/** Empty workspace state with folder picker and recent repositories. */
export function RepositoryPicker({ onOpened }: RepositoryPickerProps) {
  const { t } = useTranslation();
  const recentQuery = useRecentRepositories();
  const opener = useOpenRepository({ onOpened });

  const recentErrorKey: CommandMessageKey | null = recentQuery.isError
    ? (commandErrorMessageKey(recentQuery.error) ?? 'picker.recentError')
    : null;
  const openErrorKey: CommandMessageKey | null = opener.dialogError
    ? 'picker.openFailed'
    : (opener.errorKey ?? null);

  return (
    <section
      aria-labelledby="empty-state-title"
      className="mx-auto flex w-full max-w-xl flex-col items-center px-6 py-12 text-center"
    >
      <div
        aria-hidden
        className="mb-5 grid size-14 place-items-center rounded-2xl bg-accent text-accent-foreground"
      >
        <FolderGit2 className="size-7" />
      </div>
      <h1 id="empty-state-title" className="text-2xl font-semibold tracking-tight">
        {t('emptyState.title')}
      </h1>
      <p className="mt-2 text-sm leading-6 text-muted-foreground">{t('emptyState.description')}</p>

      <Button
        type="button"
        className="mt-6"
        disabled={opener.isPending}
        onClick={() => void opener.pickAndOpen(t('picker.dialogTitle'))}
      >
        <FolderOpen aria-hidden className="size-4" />
        {opener.isPending ? t('picker.opening') : t('picker.openButton')}
      </Button>

      {openErrorKey ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {t(openErrorKey)}
        </p>
      ) : null}

      <div className="mt-10 w-full text-left">
        <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          <History aria-hidden className="size-4 text-muted-foreground" />
          {t('picker.recentTitle')}
        </h2>

        {recentQuery.isPending ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {t('picker.loadingRecent')}
          </p>
        ) : null}

        {recentErrorKey ? (
          <p role="alert" className="mt-3 text-sm text-danger">
            {t(recentErrorKey)}
          </p>
        ) : null}

        {recentQuery.isSuccess && recentQuery.data.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">{t('picker.noRecent')}</p>
        ) : null}

        {recentQuery.data && recentQuery.data.length > 0 ? (
          <ul className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface">
            {recentQuery.data.map((recent) => (
              <li key={recent.path.bytesBase64}>
                <button
                  type="button"
                  className="flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50"
                  disabled={opener.isPending}
                  onClick={() => opener.openPath(recent.path)}
                >
                  <span className="text-sm font-medium">{recent.name}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {recent.path.display}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
