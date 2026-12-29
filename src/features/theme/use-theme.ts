import { useSyncExternalStore } from 'react';

/** Supported resolved color themes. */
export type Theme = 'light' | 'dark';

/** Supported density values. */
export type Density = 'comfortable' | 'compact';

/** Supported neutral/accent color palettes. */
export type ColorPalette = 'cobalt' | 'teal' | 'ink' | 'copper' | 'forest';

/** Metadata for color palette pickers. */
export const COLOR_PALETTES: readonly { id: ColorPalette; swatch: string }[] = [
  { id: 'cobalt', swatch: '#6e9bff' },
  { id: 'teal', swatch: '#45c4b8' },
  { id: 'ink', swatch: '#9ca3af' },
  { id: 'copper', swatch: '#e09f5a' },
  { id: 'forest', swatch: '#7ad4a7' },
];

const THEME_STORAGE_KEY = 'rametto:theme';
const PALETTE_STORAGE_KEY = 'rametto:palette';
const DENSITY_STORAGE_KEY = 'rametto:density';
const VALID_PALETTES = new Set<string>(COLOR_PALETTES.map((palette) => palette.id));

/** Cached appearance values read synchronously on startup to avoid theme flashes. */
export interface CachedAppearance {
  theme: Theme | null;
  palette: ColorPalette | null;
  density: Density | null;
}

/** Reads the last persisted appearance preferences from localStorage. */
export function readCachedAppearance(): CachedAppearance {
  if (typeof window === 'undefined') {
    return { theme: null, palette: null, density: null };
  }
  try {
    const rawTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
    const rawPalette = window.localStorage.getItem(PALETTE_STORAGE_KEY);
    const rawDensity = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    return {
      theme: rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : null,
      palette: rawPalette && VALID_PALETTES.has(rawPalette) ? (rawPalette as ColorPalette) : null,
      density: rawDensity === 'compact' || rawDensity === 'comfortable' ? rawDensity : null,
    };
  } catch {
    return { theme: null, palette: null, density: null };
  }
}

/** Mirrors appearance preferences to localStorage for instant pre-paint restoration. */
export function writeCachedAppearance(appearance: CachedAppearance): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (appearance.theme) {
      window.localStorage.setItem(THEME_STORAGE_KEY, appearance.theme);
    } else {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    }
    if (appearance.palette) {
      window.localStorage.setItem(PALETTE_STORAGE_KEY, appearance.palette);
    } else {
      window.localStorage.removeItem(PALETTE_STORAGE_KEY);
    }
    if (appearance.density) {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, appearance.density);
    } else {
      window.localStorage.removeItem(DENSITY_STORAGE_KEY);
    }
  } catch {
    // Storage may be unavailable in restricted environments.
  }
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Resolves an explicit theme preference against the current system theme. */
export function resolveTheme(preference: Theme | null, systemDark: boolean): Theme {
  if (preference) {
    return preference;
  }
  return systemDark ? 'dark' : 'light';
}

/** Applies the theme class and native color scheme to the document root. */
export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
}

/** Applies the density attribute consumed by the spacing tokens. */
export function applyDensity(density: Density): void {
  document.documentElement.dataset.density = density;
}

/** Applies the selected color palette token set to the document root. */
export function applyPalette(palette: ColorPalette): void {
  document.documentElement.dataset.palette = palette;
}

function subscribeToSystemDark(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** Tracks the operating system color scheme. */
export function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeToSystemDark, systemPrefersDark, () => false);
}
