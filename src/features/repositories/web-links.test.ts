import { describe, expect, it } from 'vitest';

import type { RemoteDto_Serialize, RemoteWebInfoDto } from '@/lib/bindings';

import {
  buildWebUrl,
  encodeQueryComponent,
  findRemoteWebInfo,
  isMergeRequestProvider,
  pickPrimaryWebRemote,
  redactRemoteUrlForDisplay,
} from './web-links';

const github: RemoteWebInfoDto = {
  provider: 'github',
  providerLabel: 'GitHub',
  host: 'github.com',
  repoPath: 'gmstyle/rametto',
  baseUrl: 'https://github.com/gmstyle/rametto',
};

const gitlab: RemoteWebInfoDto = {
  provider: 'gitlab',
  providerLabel: 'GitLab',
  host: 'gitlab.example.org',
  repoPath: 'org/team/app',
  baseUrl: 'https://gitlab.example.org/org/team/app',
};

const bitbucket: RemoteWebInfoDto = {
  provider: 'bitbucket',
  providerLabel: 'Bitbucket',
  host: 'bitbucket.org',
  repoPath: 'ws/repo',
  baseUrl: 'https://bitbucket.org/ws/repo',
};

const codeberg: RemoteWebInfoDto = {
  provider: 'giteaForgejo',
  providerLabel: 'Codeberg',
  host: 'codeberg.org',
  repoPath: 'alice/demo',
  baseUrl: 'https://codeberg.org/alice/demo',
};

describe('web-links', () => {
  it('selects preferred, then origin, then first supported remote', () => {
    const remotes: RemoteDto_Serialize[] = [
      { name: 'local', fetchUrl: '/tmp/repo', pushUrl: null, web: null },
      {
        name: 'upstream',
        fetchUrl: 'git@gitlab.example.org:org/team/app.git',
        pushUrl: null,
        web: gitlab,
      },
      {
        name: 'origin',
        fetchUrl: 'git@github.com:gmstyle/rametto.git',
        pushUrl: null,
        web: github,
      },
    ];

    expect(pickPrimaryWebRemote(remotes, 'upstream')).toBe(gitlab);
    expect(pickPrimaryWebRemote(remotes, 'local')).toBe(github);
    expect(pickPrimaryWebRemote(remotes, null)).toBe(github);
    expect(pickPrimaryWebRemote(remotes.slice(0, 2), null)).toBe(gitlab);
    expect(pickPrimaryWebRemote(remotes.slice(0, 1), null)).toBeNull();
    expect(findRemoteWebInfo(remotes, 'upstream')).toBe(gitlab);
    expect(findRemoteWebInfo(remotes, 'missing')).toBeNull();
  });

  it('encodes RFC 3986 special characters consistently with Rust', () => {
    expect(encodeQueryComponent("a b!'()*")).toBe('a%20b%21%27%28%29%2A');
  });

  it('builds URLs for GitHub, GitLab, Bitbucket, and Codeberg', () => {
    expect(isMergeRequestProvider('gitlab')).toBe(true);
    expect(isMergeRequestProvider('github')).toBe(false);

    expect(buildWebUrl(github, { kind: 'repository' })).toBe('https://github.com/gmstyle/rametto');
    expect(buildWebUrl(github, { kind: 'commit', oid: 'abc123' })).toBe(
      'https://github.com/gmstyle/rametto/commit/abc123',
    );
    expect(buildWebUrl(github, { kind: 'branch', name: 'feat/a b' })).toBe(
      'https://github.com/gmstyle/rametto/tree/feat/a%20b',
    );
    expect(buildWebUrl(github, { kind: 'tag', name: 'v0.2.1' })).toBe(
      'https://github.com/gmstyle/rametto/releases/tag/v0.2.1',
    );
    expect(buildWebUrl(github, { kind: 'file', revision: 'feat/x', path: 'src/a b.ts' })).toBe(
      'https://github.com/gmstyle/rametto/blob/feat/x/src/a%20b.ts',
    );
    expect(buildWebUrl(github, { kind: 'createPr', headBranch: 'feat/new' })).toBe(
      'https://github.com/gmstyle/rametto/compare/feat/new?expand=1',
    );
    expect(
      buildWebUrl(github, { kind: 'createPr', headBranch: 'feat/new', baseBranch: 'main' }),
    ).toBe('https://github.com/gmstyle/rametto/compare/main...feat/new?expand=1');

    expect(buildWebUrl(gitlab, { kind: 'commit', oid: 'abc123' })).toBe(
      'https://gitlab.example.org/org/team/app/-/commit/abc123',
    );
    expect(buildWebUrl(gitlab, { kind: 'branch', name: 'feat/x' })).toBe(
      'https://gitlab.example.org/org/team/app/-/tree/feat/x',
    );
    expect(buildWebUrl(gitlab, { kind: 'tag', name: 'v1.0.0' })).toBe(
      'https://gitlab.example.org/org/team/app/-/tags/v1.0.0',
    );
    expect(buildWebUrl(gitlab, { kind: 'file', revision: 'main', path: 'dir/file.rs' })).toBe(
      'https://gitlab.example.org/org/team/app/-/blob/main/dir/file.rs',
    );
    expect(
      buildWebUrl(gitlab, { kind: 'createPr', headBranch: 'feat/mr', baseBranch: 'main' }),
    ).toBe(
      'https://gitlab.example.org/org/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fmr&merge_request%5Btarget_branch%5D=main',
    );

    expect(buildWebUrl(bitbucket, { kind: 'commit', oid: 'abc123' })).toBe(
      'https://bitbucket.org/ws/repo/commits/abc123',
    );
    expect(buildWebUrl(bitbucket, { kind: 'branch', name: 'dev' })).toBe(
      'https://bitbucket.org/ws/repo/src/dev',
    );
    expect(buildWebUrl(bitbucket, { kind: 'tag', name: 'v1.0' })).toBe(
      'https://bitbucket.org/ws/repo/src/v1.0',
    );
    expect(buildWebUrl(bitbucket, { kind: 'createPr', headBranch: 'feat/pr' })).toBe(
      'https://bitbucket.org/ws/repo/pull-requests/new?source=feat%2Fpr',
    );

    expect(buildWebUrl(codeberg, { kind: 'branch', name: 'dev' })).toBe(
      'https://codeberg.org/alice/demo/src/branch/dev',
    );
    expect(buildWebUrl(codeberg, { kind: 'tag', name: 'v0.1' })).toBe(
      'https://codeberg.org/alice/demo/src/tag/v0.1',
    );
    expect(buildWebUrl(codeberg, { kind: 'file', revision: 'abc123', path: 'README.md' })).toBe(
      'https://codeberg.org/alice/demo/src/commit/abc123/README.md',
    );
    expect(
      buildWebUrl(codeberg, { kind: 'createPr', headBranch: 'feat/x', baseBranch: 'main' }),
    ).toBe('https://codeberg.org/alice/demo/compare/main...feat/x');
  });

  it('masks embedded credentials for display while preserving ssh usernames and local paths', () => {
    expect(redactRemoteUrlForDisplay('https://alice:secret@bitbucket.org/ws/repo.git')).toBe(
      'https://***@bitbucket.org/ws/repo.git',
    );
    expect(redactRemoteUrlForDisplay('https://ghp_token@github.com/gmstyle/rametto.git')).toBe(
      'https://***@github.com/gmstyle/rametto.git',
    );
    expect(redactRemoteUrlForDisplay('ssh://git@github.com:22/gmstyle/rametto.git')).toBe(
      'ssh://git@github.com:22/gmstyle/rametto.git',
    );
    expect(redactRemoteUrlForDisplay('git@github.com:gmstyle/rametto.git')).toBe(
      'git@github.com:gmstyle/rametto.git',
    );
    expect(redactRemoteUrlForDisplay('/tmp/local/repo.git')).toBe('/tmp/local/repo.git');
    expect(redactRemoteUrlForDisplay('https://github.com/gmstyle/rametto.git')).toBe(
      'https://github.com/gmstyle/rametto.git',
    );
  });
});
