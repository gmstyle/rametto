import { useTranslation } from 'react-i18next';

import { RamettoLogo } from '@/components/RamettoLogo';

interface StartupSplashProps {
  /** Which initialization phase is still running. */
  stage: 'preferences' | 'session';
}

/** Calm startup splash screen displayed while preferences and tabs load. */
export function StartupSplash({ stage }: StartupSplashProps) {
  const { t } = useTranslation();
  const message =
    stage === 'preferences' ? t('startup.loadingPreferences') : t('startup.restoringSession');

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('startup.loading')}
      className="flex h-screen w-screen flex-col items-center justify-center bg-background text-foreground select-none"
    >
      <div className="flex flex-col items-center gap-4 px-6">
        <RamettoLogo className="size-14 drop-shadow-sm" />
        <div className="flex flex-col items-center gap-1 text-center">
          <span className="text-lg font-semibold tracking-tight">{t('app.name')}</span>
          <p className="text-xs text-muted-foreground">{message}</p>
        </div>
        <div aria-hidden className="mt-1 h-0.5 w-40 overflow-hidden rounded-full bg-surface-muted">
          <div className="r-splash-bar h-full w-1/3 rounded-full bg-primary" />
        </div>
      </div>
    </div>
  );
}
