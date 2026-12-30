import { useTranslation } from 'react-i18next';

import { RamettoLogo } from '@/components/RamettoLogo';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';

import { openExternalUrl } from './api';
import packageJson from '../../../package.json';

const REPOSITORY_URL = 'https://github.com/gmstyle/rametto';

interface AboutDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
}

/** About dialog displaying application version, license and repository link. */
export function AboutDialog({ open, onOpenChange }: AboutDialogProps) {
  const { t } = useTranslation();

  const handleOpenRepo = () => {
    if ('__TAURI_INTERNALS__' in window) {
      void openExternalUrl(REPOSITORY_URL).catch(() => undefined);
    } else {
      window.open(REPOSITORY_URL, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('about.title')}
      className="w-[min(26rem,calc(100vw-2rem))]"
      footer={
        <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {t('dialog.close')}
        </Button>
      }
    >
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <RamettoLogo className="size-12" />
        <div>
          <p className="text-base font-semibold tracking-tight">{t('app.name')}</p>
          <p className="mt-0.5 font-mono text-xs text-muted-foreground">
            {t('about.version', { version: packageJson.version })}
          </p>
        </div>
        <p className="max-w-xs text-sm text-muted-foreground">{t('about.description')}</p>
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{t('about.license')}</span>
          <button
            type="button"
            onClick={handleOpenRepo}
            className="cursor-pointer text-primary underline-offset-4 hover:underline"
          >
            github.com/gmstyle/rametto
          </button>
        </div>
      </div>
    </Dialog>
  );
}
