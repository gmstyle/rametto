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
