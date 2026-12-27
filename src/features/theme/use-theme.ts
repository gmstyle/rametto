import { useSyncExternalStore } from 'react';

/** Supported resolved color themes. */
export type Theme = 'light' | 'dark';

/** Supported density values. */
export type Density = 'comfortable' | 'compact';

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
