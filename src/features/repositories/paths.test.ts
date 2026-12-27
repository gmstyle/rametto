import { describe, expect, it } from 'vitest';

import { rawPathFromString } from './paths';

describe('rawPathFromString', () => {
  it('encodes UTF-8 paths as standard padded base64', () => {
    const raw = rawPathFromString('/tmp/caffè');
    expect(raw.display).toBe('/tmp/caffè');
    const binary = atob(raw.bytesBase64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe('/tmp/caffè');
  });
});
