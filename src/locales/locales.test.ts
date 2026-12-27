import { describe, expect, it } from 'vitest';

import englishCatalog from './en.json';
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

describe('locale catalogs', () => {
  const english = flattenCatalog(englishCatalog);
  const italian = flattenCatalog(italianCatalog);

  it('contain the same translation keys', () => {
    expect(Object.keys(italian).sort()).toEqual(Object.keys(english).sort());
  });

  it('provide non-empty strings for every key', () => {
    for (const [key, value] of [...Object.entries(english), ...Object.entries(italian)]) {
      expect(value.trim(), key).not.toBe('');
    }
  });
});
