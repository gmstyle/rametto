import { describe, expect, it } from 'vitest';

import { detectLocale } from '@/lib/i18n';

import englishCatalog from './en.json';
import spanishCatalog from './es.json';
import frenchCatalog from './fr.json';
import italianCatalog from './it.json';

function flattenCatalog(value: unknown, prefix = ''): Record<string, string> {
  if (typeof value === 'string') {
    return { [prefix]: value };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Unexpected catalog value at ${prefix || '<root>'}`);
  }
  return Object.entries(value).reduce<Record<string, string>>((result, [key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return { ...result, ...flattenCatalog(child, path) };
  }, {});
}

function placeholdersOf(text: string): string[] {
  return [...text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((match) => match[1] ?? '').sort();
}

describe('locale catalogs', () => {
  const english = flattenCatalog(englishCatalog);
  const catalogs = [
    ['it', flattenCatalog(italianCatalog)],
    ['es', flattenCatalog(spanishCatalog)],
    ['fr', flattenCatalog(frenchCatalog)],
  ] as const;

  it('contain the same translation keys across all bundled locales', () => {
    const expectedKeys = Object.keys(english).sort();
    for (const [code, catalog] of catalogs) {
      expect(Object.keys(catalog).sort(), `keys for ${code}`).toEqual(expectedKeys);
    }
  });

  it('preserve interpolation placeholders across all bundled locales', () => {
    for (const [code, catalog] of catalogs) {
      for (const [key, value] of Object.entries(english)) {
        expect(placeholdersOf(catalog[key] ?? ''), `${code}:${key}`).toEqual(placeholdersOf(value));
      }
    }
  });

  it('provide non-empty strings for every key', () => {
    for (const [code, catalog] of [['en', english] as const, ...catalogs]) {
      for (const [key, value] of Object.entries(catalog)) {
        expect(value.trim(), `${code}:${key}`).not.toBe('');
      }
    }
  });

  it('detects supported locales from system language tags', () => {
    expect(detectLocale('it-IT')).toBe('it');
    expect(detectLocale('es-ES')).toBe('es');
    expect(detectLocale('fr-CA')).toBe('fr');
    expect(detectLocale('en-US')).toBe('en');
    expect(detectLocale('de-DE')).toBe('en');
  });
});
