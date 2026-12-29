import { createContext, useContext } from 'react';

import type {
  ColorPaletteDto,
  DensityDto,
  InspectorLayoutDto,
  ThemePreferenceDto,
  UiLocaleDto,
} from '@/lib/bindings';

import { defaultPreferences, type Preferences } from './api';
import type { Theme } from '../theme/use-theme';

export interface PreferencesController {
  preferences: Preferences;
  resolvedTheme: Theme;
  loaded: boolean;
  loadError: boolean;
  saveError: boolean;
  toggleTheme: () => void;
  setTheme: (theme: ThemePreferenceDto | null) => void;
  setDensity: (density: DensityDto | null) => void;
  setLocale: (locale: UiLocaleDto | null) => void;
  setPalette: (palette: ColorPaletteDto | null) => void;
  setCheckForUpdates: (enabled: boolean | null) => void;
  setInspectorLayout: (layout: InspectorLayoutDto | null) => void;
  setSidebarWidth: (width: number | null) => void;
  setGraphSplitPct: (pct: number | null) => void;
}

const defaultController: PreferencesController = {
  preferences: defaultPreferences,
  resolvedTheme: 'light',
  loaded: true,
  loadError: false,
  saveError: false,
  toggleTheme: () => undefined,
  setTheme: () => undefined,
  setDensity: () => undefined,
  setLocale: () => undefined,
  setPalette: () => undefined,
  setCheckForUpdates: () => undefined,
  setInspectorLayout: () => undefined,
  setSidebarWidth: () => undefined,
  setGraphSplitPct: () => undefined,
};

export const PreferencesContext = createContext<PreferencesController>(defaultController);

/** Reads the active preferences and update actions. */
export function usePreferencesContext(): PreferencesController {
  return useContext(PreferencesContext);
}
