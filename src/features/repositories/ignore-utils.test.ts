import { describe, expect, it } from 'vitest';

import { buildFolderIgnorePattern, buildIgnoreSuggestions } from './ignore-utils';

describe('ignore-utils', () => {
  it('builds file, extension, and folder suggestions for nested files', () => {
    expect(buildIgnoreSuggestions('src/logs/debug.log')).toEqual({
      filePattern: '/src/logs/debug.log',
      fileName: 'debug.log',
      extension: 'log',
      extensionPattern: '*.log',
      folderDisplay: 'src/logs',
      folderPattern: '/src/logs/',
    });
  });

  it('omits folder for root files and extension for dotfiles or extensionless names', () => {
    expect(buildIgnoreSuggestions('.env')).toEqual({
      filePattern: '/.env',
      fileName: '.env',
      extension: null,
      extensionPattern: null,
      folderDisplay: null,
      folderPattern: null,
    });
    expect(buildIgnoreSuggestions('Makefile')).toEqual({
      filePattern: '/Makefile',
      fileName: 'Makefile',
      extension: null,
      extensionPattern: null,
      folderDisplay: null,
      folderPattern: null,
    });
    expect(buildIgnoreSuggestions('dist/archive.tar.gz')).toEqual({
      filePattern: '/dist/archive.tar.gz',
      fileName: 'archive.tar.gz',
      extension: 'gz',
      extensionPattern: '*.gz',
      folderDisplay: 'dist',
      folderPattern: '/dist/',
    });
  });

  it('normalizes folder patterns', () => {
    expect(buildFolderIgnorePattern('/node_modules/cache/')).toBe('/node_modules/cache/');
    expect(buildFolderIgnorePattern('tmp')).toBe('/tmp/');
  });
});
