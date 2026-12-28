import { describe, expect, it } from 'vitest';

import { applyDensity, applyPalette, applyTheme, resolveTheme } from './use-theme';

describe('theme helpers', () => {
  it('resolves explicit preferences and falls back to the system theme', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme(null, true)).toBe('dark');
    expect(resolveTheme(null, false)).toBe('light');
  });

  it('applies theme class, color scheme and density to the document root', () => {
    applyTheme('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    applyTheme('light');
    expect(document.documentElement).not.toHaveClass('dark');
    expect(document.documentElement.style.colorScheme).toBe('light');

    applyDensity('compact');
    expect(document.documentElement.dataset.density).toBe('compact');
    applyDensity('comfortable');
    expect(document.documentElement.dataset.density).toBe('comfortable');

    applyPalette('teal');
    expect(document.documentElement.dataset.palette).toBe('teal');
    applyPalette('cobalt');
    expect(document.documentElement.dataset.palette).toBe('cobalt');
  });
});
