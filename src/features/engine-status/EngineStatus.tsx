import { AlertCircle, CheckCircle2, CircleDashed } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { BackendDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { useEngineStatus } from './queries';

const backendLabelKeys: Record<
  BackendDto,
  'engineStatus.backends.libgit2' | 'engineStatus.backends.gitCli'
> = {
  git2: 'engineStatus.backends.libgit2',
  gitCli: 'engineStatus.backends.gitCli',
};

/** Status bar summary of the available Git backends. */
export function EngineStatus() {
  const { t } = useTranslation();
  const { data, error, isPending } = useEngineStatus();
  const errorKey = commandErrorMessageKey(error);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('engineStatus.label')}
      className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground"
    >
      <span className="font-medium text-foreground">{t('engineStatus.label')}</span>

      {isPending ? (
        <span className="inline-flex items-center gap-1.5">
          <CircleDashed aria-hidden className="size-3.5 animate-spin" />
          {t('engineStatus.checking')}
        </span>
      ) : null}

      {error ? (
        <span className="inline-flex items-center gap-1.5 text-danger">
          <AlertCircle aria-hidden className="size-3.5" />
          {t(errorKey ?? 'engineStatus.error')}
        </span>
      ) : null}

      {data?.engines.map((engine) => (
        <span key={engine.backend} className="inline-flex items-center gap-1.5">
          {engine.available ? (
            <CheckCircle2 aria-hidden className={cn('size-3.5 text-success')} />
          ) : (
            <AlertCircle aria-hidden className="size-3.5 text-danger" />
          )}
          <span className="text-foreground">{t(backendLabelKeys[engine.backend])}</span>
          {engine.version ? <span className="font-mono">{engine.version}</span> : null}
          <span>
            {engine.available ? t('engineStatus.available') : t('engineStatus.unavailable')}
          </span>
        </span>
      ))}
    </div>
  );
}
