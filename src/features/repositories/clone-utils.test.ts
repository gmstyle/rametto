import { describe, expect, it } from 'vitest';

import { deriveRepoNameFromUrl, joinRepositoryPath } from './clone-utils';

describe('clone-utils', () => {
  it('derives folder names from HTTPS, SSH and local URLs', () => {
    expect(deriveRepoNameFromUrl('https://github.com/gmstyle/rametto.git')).toBe('rametto');
    expect(deriveRepoNameFromUrl('https://github.com/gmstyle/rametto/')).toBe('rametto');
    expect(deriveRepoNameFromUrl('git@github.com:gmstyle/rametto.git')).toBe('rametto');
    expect(deriveRepoNameFromUrl('file:///tmp/my-repo')).toBe('my-repo');
    expect(deriveRepoNameFromUrl('   ')).toBe('');
  });

  it('joins parent directory and folder name cleanly', () => {
    expect(joinRepositoryPath('/home/dev/projects/', 'rametto')).toBe('/home/dev/projects/rametto');
    expect(joinRepositoryPath('/home/dev/projects', '/rametto')).toBe('/home/dev/projects/rametto');
    expect(joinRepositoryPath('', 'rametto')).toBe('rametto');
  });
});
