(() => {
  const THEME_KEY = 'rametto:theme';
  const PALETTE_KEY = 'rametto:palette';
  const DENSITY_KEY = 'rametto:density';
  const VALID_PALETTES = new Set(['cobalt', 'teal', 'ink', 'copper', 'forest']);

  const root = document.documentElement;
  let storedTheme = null;
  let storedPalette = null;
  let storedDensity = null;

  try {
    storedTheme = window.localStorage.getItem(THEME_KEY);
    storedPalette = window.localStorage.getItem(PALETTE_KEY);
    storedDensity = window.localStorage.getItem(DENSITY_KEY);
  } catch {
    // Storage may be unavailable in restricted environments.
  }

  const systemDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme =
    storedTheme === 'dark' || storedTheme === 'light' ? storedTheme : systemDark ? 'dark' : 'light';

  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;

  if (storedPalette && VALID_PALETTES.has(storedPalette)) {
    root.dataset.palette = storedPalette;
  } else {
    root.dataset.palette = 'cobalt';
  }

  if (storedDensity === 'compact' || storedDensity === 'comfortable') {
    root.dataset.density = storedDensity;
  } else {
    root.dataset.density = 'comfortable';
  }
})();
