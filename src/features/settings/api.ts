import {
  commands,
  type AppSettingsDto_Deserialize,
  type AppSettingsDto_Serialize,
  type ColorPaletteDto,
  type DensityDto,
  type InspectorLayoutDto,
  type ThemePreferenceDto,
  type UiLocaleDto,
} from '@/lib/bindings';
import { BackendCommandError } from '@/lib/errors';

/** UI preferences exposed to the React tree. */
export interface Preferences {
  locale: UiLocaleDto | null;
  theme: ThemePreferenceDto | null;
  density: DensityDto | null;
  palette: ColorPaletteDto | null;
  checkForUpdates: boolean | null;
  inspectorLayout: InspectorLayoutDto | null;
  sidebarWidth: number | null;
  graphSplitPct: number | null;
}

/** Defaults used before settings are loaded or when loading fails. */
export const defaultPreferences: Preferences = {
  locale: null,
  theme: null,
  density: null,
  palette: null,
  checkForUpdates: null,
  inspectorLayout: null,
  sidebarWidth: null,
  graphSplitPct: null,
};

/** Loads persisted UI preferences. */
export async function fetchAppSettings(): Promise<Preferences> {
  const result = await commands.loadAppSettings();
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return toPreferences(result.data);
}

/** Persists UI preferences and returns the normalized values. */
export async function persistAppSettings(preferences: Preferences): Promise<Preferences> {
  const payload: AppSettingsDto_Deserialize = {
    locale: preferences.locale,
    theme: preferences.theme,
    density: preferences.density,
    palette: preferences.palette,
    checkForUpdates: preferences.checkForUpdates,
    inspectorLayout: preferences.inspectorLayout,
    sidebarWidth: preferences.sidebarWidth,
    graphSplitPct: preferences.graphSplitPct,
  };
  const result = await commands.saveAppSettings(payload);
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
  return toPreferences(result.data);
}

/** Opens an external `https://` URL in the system default browser. */
export async function openExternalUrl(url: string): Promise<void> {
  const result = await commands.openExternalUrl(url);
  if (result.status === 'error') {
    throw new BackendCommandError(result.error);
  }
}

function toPreferences(settings: AppSettingsDto_Serialize): Preferences {
  return {
    locale: settings.locale,
    theme: settings.theme,
    density: settings.density,
    palette: settings.palette ?? null,
    checkForUpdates: settings.checkForUpdates ?? null,
    inspectorLayout: settings.inspectorLayout ?? null,
    sidebarWidth: settings.sidebarWidth ?? null,
    graphSplitPct: settings.graphSplitPct ?? null,
  };
}
