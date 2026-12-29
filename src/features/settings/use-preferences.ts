import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type {
  ColorPaletteDto,
  DensityDto,
  InspectorLayoutDto,
  ThemePreferenceDto,
  UiLocaleDto,
} from '@/lib/bindings';
import { detectLocale, i18n } from '@/lib/i18n';

import { defaultPreferences, fetchAppSettings, persistAppSettings, type Preferences } from './api';
import type { PreferencesController } from './preferences-context';
import {
  applyDensity,
  applyPalette,
  applyTheme,
  readCachedAppearance,
  resolveTheme,
  useSystemDark,
  writeCachedAppearance,
} from '../theme/use-theme';

/** Delay used to coalesce preference changes before writing to disk. */
export const PREFERENCES_SAVE_DEBOUNCE_MS = 100;

function initialPreferences(): Preferences {
  const cached = readCachedAppearance();
  return {
    ...defaultPreferences,
    theme: cached.theme,
    palette: cached.palette,
    density: cached.density,
  };
}

/** Loads, applies and persists UI preferences. */
export function usePreferences(): PreferencesController {
  const [preferences, setPreferences] = useState<Preferences>(initialPreferences);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const skipInitialSave = useRef(true);
  const systemDark = useSystemDark();
  const resolvedTheme = resolveTheme(preferences.theme, systemDark);
  const locale = preferences.locale ?? detectLocale();

  useEffect(() => {
    let active = true;
    void fetchAppSettings()
      .then((loadedPreferences) => {
        if (active) {
          setPreferences(loadedPreferences);
          writeCachedAppearance({
            theme: loadedPreferences.theme,
            palette: loadedPreferences.palette,
            density: loadedPreferences.density,
          });
          setLoadError(false);
        }
      })
      .catch(() => {
        if (active) {
          setLoadError(true);
        }
      })
      .finally(() => {
        if (active) {
          setLoaded(true);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useLayoutEffect(() => {
    applyTheme(resolvedTheme);
  }, [resolvedTheme]);

  useLayoutEffect(() => {
    applyDensity(preferences.density ?? 'comfortable');
  }, [preferences.density]);

  useLayoutEffect(() => {
    applyPalette(preferences.palette ?? 'cobalt');
  }, [preferences.palette]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    writeCachedAppearance({
      theme: preferences.theme,
      palette: preferences.palette,
      density: preferences.density,
    });
  }, [loaded, preferences.theme, preferences.palette, preferences.density]);

  useEffect(() => {
    document.documentElement.lang = locale;
    void i18n.changeLanguage(locale);
  }, [locale]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    if (skipInitialSave.current) {
      skipInitialSave.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void persistAppSettings(preferences)
        .then(() => setSaveError(false))
        .catch(() => setSaveError(true));
    }, PREFERENCES_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [loaded, preferences]);

  const update = useCallback((patch: Partial<Preferences>) => {
    setPreferences((current) => ({ ...current, ...patch }));
  }, []);

  const setTheme = useCallback((theme: ThemePreferenceDto | null) => update({ theme }), [update]);
  const setDensity = useCallback((density: DensityDto | null) => update({ density }), [update]);
  const setLocale = useCallback(
    (nextLocale: UiLocaleDto | null) => update({ locale: nextLocale }),
    [update],
  );
  const setPalette = useCallback(
    (palette: ColorPaletteDto | null) => update({ palette }),
    [update],
  );
  const setCheckForUpdates = useCallback(
    (checkForUpdates: boolean | null) => update({ checkForUpdates }),
    [update],
  );
  const setInspectorLayout = useCallback(
    (inspectorLayout: InspectorLayoutDto | null) => update({ inspectorLayout }),
    [update],
  );
  const setSidebarWidth = useCallback(
    (sidebarWidth: number | null) => update({ sidebarWidth }),
    [update],
  );
  const setGraphSplitPct = useCallback(
    (graphSplitPct: number | null) => update({ graphSplitPct }),
    [update],
  );
  const toggleTheme = useCallback(() => {
    setPreferences((current) => {
      const nextTheme: ThemePreferenceDto =
        resolveTheme(current.theme, systemDark) === 'dark' ? 'light' : 'dark';
      return { ...current, theme: nextTheme };
    });
  }, [systemDark]);

  return useMemo(
    () => ({
      preferences,
      resolvedTheme,
      loaded,
      loadError,
      saveError,
      toggleTheme,
      setTheme,
      setDensity,
      setLocale,
      setPalette,
      setCheckForUpdates,
      setInspectorLayout,
      setSidebarWidth,
      setGraphSplitPct,
    }),
    [
      preferences,
      resolvedTheme,
      loaded,
      loadError,
      saveError,
      toggleTheme,
      setTheme,
      setDensity,
      setLocale,
      setPalette,
      setCheckForUpdates,
      setInspectorLayout,
      setSidebarWidth,
      setGraphSplitPct,
    ],
  );
}
