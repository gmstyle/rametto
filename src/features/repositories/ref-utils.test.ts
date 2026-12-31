import { describe, expect, it } from 'vitest';

import { makeRef } from '@/test/fixtures';

import { findMatchingRemoteBranch, sortTags, splitRemoteBranchName } from './ref-utils';

describe('ref-utils', () => {
  it('sorts semver tags newest first with stable before prerelease', () => {
    const tags = [
      makeRef('v0.1.0', { kind: 'tag', taggerDate: 100 }),
      makeRef('v0.10.0', { kind: 'tag', taggerDate: 300 }),
      makeRef('v0.2.0-rc.1', { kind: 'tag', taggerDate: 250 }),
      makeRef('v0.2.0', { kind: 'tag', taggerDate: 200 }),
      makeRef('v0.1.1', { kind: 'tag', taggerDate: 150 }),
    ];

    expect(sortTags(tags, 'version').map((tag) => tag.name)).toEqual([
      'v0.10.0',
      'v0.2.0',
      'v0.2.0-rc.1',
      'v0.1.1',
      'v0.1.0',
    ]);
    expect(sortTags(tags, 'name').map((tag) => tag.name)).toEqual([
      'v0.1.0',
      'v0.1.1',
      'v0.2.0',
      'v0.2.0-rc.1',
      'v0.10.0',
    ]);
  });

  it('falls back to tagger date descending for non-semver tags', () => {
    const tags = [
      makeRef('alpha', { kind: 'tag', taggerDate: 100 }),
      makeRef('beta', { kind: 'tag', taggerDate: 500 }),
      makeRef('legacy', { kind: 'tag', taggerDate: null }),
    ];

    expect(sortTags(tags, 'version').map((tag) => tag.name)).toEqual(['beta', 'alpha', 'legacy']);
  });

  it('splits remote branch names and matches local branches preferring origin', () => {
    expect(splitRemoteBranchName('origin/feature/login', ['origin', 'upstream'])).toEqual({
      remote: 'origin',
      branch: 'feature/login',
    });
    expect(splitRemoteBranchName('upstream/fix', ['origin'])).toEqual({
      remote: 'upstream',
      branch: 'fix',
    });

    const refs = [
      makeRef('upstream/topic', { kind: 'remoteBranch' }),
      makeRef('origin/topic', { kind: 'remoteBranch' }),
      makeRef('mirror/only-mirror', { kind: 'remoteBranch' }),
    ];
    expect(findMatchingRemoteBranch('topic', refs, ['origin', 'upstream', 'mirror'])).toEqual({
      remote: 'origin',
      branch: 'topic',
    });
    expect(findMatchingRemoteBranch('only-mirror', refs, ['origin', 'mirror'])).toEqual({
      remote: 'mirror',
      branch: 'only-mirror',
    });
    expect(findMatchingRemoteBranch('local-only', refs, ['origin'])).toBeNull();
  });
});
