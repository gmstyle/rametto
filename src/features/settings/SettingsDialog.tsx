import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { usePreferencesContext } from '@/features/settings/preferences-context';
import { COLOR_PALETTES } from '@/features/theme/use-theme';
import type { DensityDto, ThemePreferenceDto, UiLocaleDto } from '@/lib/bindings';

interface SettingsDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  /** Called when the dialog requests to open or close. */
  onOpenChange: (open: boolean) => void;
  /** Opens the diagnostics and updates dialog. */
  onOpenDiagnostics: () => void;
}

/** Application settings dialog for appearance, language and diagnostics access. */
export function SettingsDialog({ open, onOpenChange, onOpenDiagnostics }: SettingsDialogProps) {
  const { t } = useTranslation();
  const preferences = usePreferencesContext();
  const density = preferences.preferences.density ?? 'comfortable';
  const activePalette = preferences.preferences.palette ?? 'cobalt';

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('settings.button')}
      description={t('settings.title')}
      className="w-[min(28rem,calc(100vw-2rem))]"
      footer={
        <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
          {t('dialog.close')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t('settings.theme')}</span>
          <Select
            aria-label={t('settings.theme')}
            value={preferences.preferences.theme ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              preferences.setTheme(value === '' ? null : (value as ThemePreferenceDto));
            }}
          >
            <option value="">{t('settings.themeSystem')}</option>
            <option value="light">{t('settings.themeLight')}</option>
            <option value="dark">{t('settings.themeDark')}</option>
          </Select>
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t('settings.palette')}</span>
          <div className="flex flex-wrap gap-1.5">
            {COLOR_PALETTES.map((palette) => {
              const selected = activePalette === palette.id;
              return (
                <button
                  key={palette.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => preferences.setPalette(palette.id)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none ${
                    selected
                      ? 'border-primary bg-accent font-medium text-accent-foreground'
                      : 'border-border bg-surface text-foreground hover:bg-surface-muted'
                  }`}
                >
                  <span
                    aria-hidden
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: palette.swatch }}
                  />
                  <span>{t(`settings.palettes.${palette.id}`)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t('settings.density')}</span>
          <Select
            aria-label={t('settings.density')}
            value={density}
            onChange={(event) => preferences.setDensity(event.target.value as DensityDto)}
          >
            <option value="compact">{t('settings.densityCompact')}</option>
            <option value="comfortable">{t('settings.densityComfortable')}</option>
          </Select>
        </label>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">
            {t('settings.language')}
          </span>
          <Select
            aria-label={t('settings.language')}
            value={preferences.preferences.locale ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              preferences.setLocale(value === '' ? null : (value as UiLocaleDto));
            }}
          >
            <option value="">{t('settings.languageSystem')}</option>
            <option value="en">{t('settings.languageEn')}</option>
            <option value="it">{t('settings.languageIt')}</option>
            <option value="es">{t('settings.languageEs')}</option>
            <option value="fr">{t('settings.languageFr')}</option>
          </Select>
        </label>

        {preferences.saveError ? (
          <p role="alert" className="text-xs text-danger">
            {t('settings.saveError')}
          </p>
        ) : null}

        <div className="border-t border-border pt-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full justify-center"
            onClick={() => {
              onOpenChange(false);
              onOpenDiagnostics();
            }}
          >
            {t('settings.diagnosticsButton')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
