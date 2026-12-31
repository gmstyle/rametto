import type { ForgeProviderDto, RemoteDto_Serialize, RemoteWebInfoDto } from '@/lib/bindings';

/** Target page inside a hosted Git repository. */
export type WebLinkTarget =
  | { kind: 'repository' }
  | { kind: 'commit'; oid: string }
  | { kind: 'branch'; name: string }
  | { kind: 'tag'; name: string }
  | { kind: 'file'; revision: string; path: string }
  | { kind: 'createPr'; headBranch: string; baseBranch?: string | null };

/** Selects the primary remote carrying parsed web hosting metadata. */
export function pickPrimaryWebRemote(
  remotes: readonly RemoteDto_Serialize[],
  preferredRemote?: string | null,
): RemoteWebInfoDto | null {
  if (preferredRemote) {
    const preferred = remotes.find(
      (remote) => remote.name === preferredRemote && remote.web !== null,
    );
    if (preferred?.web) {
      return preferred.web;
    }
  }
  const origin = remotes.find((remote) => remote.name === 'origin' && remote.web !== null);
  if (origin?.web) {
    return origin.web;
  }
  return remotes.find((remote) => remote.web !== null)?.web ?? null;
}

/** Finds parsed web metadata for a specific named remote. */
export function findRemoteWebInfo(
  remotes: readonly RemoteDto_Serialize[],
  remoteName: string,
): RemoteWebInfoDto | null {
  return remotes.find((remote) => remote.name === remoteName)?.web ?? null;
}

/** Returns whether a provider uses "Merge Request" terminology instead of "Pull Request". */
export function isMergeRequestProvider(provider: ForgeProviderDto): boolean {
  return provider === 'gitlab';
}

/** RFC 3986 percent-encoding matching Rust's `encode_query_component`. */
export function encodeQueryComponent(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Encodes each POSIX path segment independently while preserving `/` separators. */
export function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeQueryComponent(segment))
    .join('/');
}

/** Masks embedded credentials in remote URLs for safe sidebar display. */
export function redactRemoteUrlForDisplay(url: string): string {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd === -1) {
    return url;
  }
  const scheme = url.slice(0, schemeEnd).toLowerCase();
  const afterScheme = schemeEnd + 3;
  const rest = url.slice(afterScheme);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const atIndex = authority.lastIndexOf('@');
  if (atIndex === -1) {
    return url;
  }
  const userinfo = authority.slice(0, atIndex);
  if (userinfo.includes(':') || scheme === 'http' || scheme === 'https') {
    const suffix = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
    return `${url.slice(0, afterScheme)}***${authority.slice(atIndex)}${suffix}`;
  }
  return url;
}

/** Builds a normalized `https://` web URL for the requested repository target. */
export function buildWebUrl(remote: RemoteWebInfoDto, target: WebLinkTarget): string {
  const base = remote.baseUrl;
  switch (target.kind) {
    case 'repository':
      return base;
    case 'commit':
      switch (remote.provider) {
        case 'gitlab':
          return `${base}/-/commit/${encodeQueryComponent(target.oid)}`;
        case 'bitbucket':
          return `${base}/commits/${encodeQueryComponent(target.oid)}`;
        case 'github':
        case 'giteaForgejo':
          return `${base}/commit/${encodeQueryComponent(target.oid)}`;
      }
      break;
    case 'branch':
      switch (remote.provider) {
        case 'github':
          return `${base}/tree/${encodePathSegments(target.name)}`;
        case 'gitlab':
          return `${base}/-/tree/${encodePathSegments(target.name)}`;
        case 'bitbucket':
          return `${base}/src/${encodePathSegments(target.name)}`;
        case 'giteaForgejo':
          return `${base}/src/branch/${encodePathSegments(target.name)}`;
      }
      break;
    case 'tag':
      switch (remote.provider) {
        case 'github':
          return `${base}/releases/tag/${encodePathSegments(target.name)}`;
        case 'gitlab':
          return `${base}/-/tags/${encodePathSegments(target.name)}`;
        case 'bitbucket':
          return `${base}/src/${encodePathSegments(target.name)}`;
        case 'giteaForgejo':
          return `${base}/src/tag/${encodePathSegments(target.name)}`;
      }
      break;
    case 'file':
      switch (remote.provider) {
        case 'github':
          return `${base}/blob/${encodePathSegments(target.revision)}/${encodePathSegments(target.path)}`;
        case 'gitlab':
          return `${base}/-/blob/${encodePathSegments(target.revision)}/${encodePathSegments(target.path)}`;
        case 'bitbucket':
          return `${base}/src/${encodePathSegments(target.revision)}/${encodePathSegments(target.path)}`;
        case 'giteaForgejo':
          return `${base}/src/commit/${encodePathSegments(target.revision)}/${encodePathSegments(target.path)}`;
      }
      break;
    case 'createPr':
      switch (remote.provider) {
        case 'github':
          return target.baseBranch
            ? `${base}/compare/${encodePathSegments(target.baseBranch)}...${encodePathSegments(target.headBranch)}?expand=1`
            : `${base}/compare/${encodePathSegments(target.headBranch)}?expand=1`;
        case 'gitlab':
          return target.baseBranch
            ? `${base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeQueryComponent(target.headBranch)}&merge_request%5Btarget_branch%5D=${encodeQueryComponent(target.baseBranch)}`
            : `${base}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeQueryComponent(target.headBranch)}`;
        case 'bitbucket':
          return target.baseBranch
            ? `${base}/pull-requests/new?source=${encodeQueryComponent(target.headBranch)}&dest=${encodeQueryComponent(target.baseBranch)}`
            : `${base}/pull-requests/new?source=${encodeQueryComponent(target.headBranch)}`;
        case 'giteaForgejo':
          return target.baseBranch
            ? `${base}/compare/${encodePathSegments(target.baseBranch)}...${encodePathSegments(target.headBranch)}`
            : `${base}/compare/${encodePathSegments(target.headBranch)}`;
      }
      break;
  }
}
