import type { RepositoryRefDto_Serialize } from '@/lib/bindings';

/** Sort order for the Tags section in the references sidebar. */
export type TagSortMode = 'version' | 'name';

interface ParsedSemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

const SEMVER_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

function parseSemVer(name: string): ParsedSemVer | null {
  const match = SEMVER_PATTERN.exec(name.trim());
  if (!match) {
    return null;
  }
  const major = Number.parseInt(match[1] ?? '', 10);
  const minor = match[2] !== undefined ? Number.parseInt(match[2], 10) : 0;
  const patch = match[3] !== undefined ? Number.parseInt(match[3], 10) : 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return {
    major,
    minor,
    patch,
    prerelease: match[4] ?? null,
  };
}

function compareSemVerDesc(left: ParsedSemVer, right: ParsedSemVer): number {
  if (left.major !== right.major) {
    return right.major - left.major;
  }
  if (left.minor !== right.minor) {
    return right.minor - left.minor;
  }
  if (left.patch !== right.patch) {
    return right.patch - left.patch;
  }
  if (left.prerelease === right.prerelease) {
    return 0;
  }
  if (left.prerelease === null) {
    return -1;
  }
  if (right.prerelease === null) {
    return 1;
  }
  return right.prerelease.localeCompare(left.prerelease, undefined, { numeric: true });
}

/** Sorts tags by version/recency descending (`'version'`) or natural name ascending (`'name'`). */
export function sortTags(
  tags: readonly RepositoryRefDto_Serialize[],
  mode: TagSortMode,
): RepositoryRefDto_Serialize[] {
  const copy = tags.slice();
  if (mode === 'name') {
    copy.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
    return copy;
  }
  copy.sort((left, right) => {
    const leftVer = parseSemVer(left.name);
    const rightVer = parseSemVer(right.name);
    if (leftVer && rightVer) {
      const cmp = compareSemVerDesc(leftVer, rightVer);
      if (cmp !== 0) {
        return cmp;
      }
    }
    const leftDate = left.taggerDate ?? null;
    const rightDate = right.taggerDate ?? null;
    if (leftDate !== null && rightDate !== null && leftDate !== rightDate) {
      return rightDate - leftDate;
    }
    if (leftDate !== null && rightDate === null) {
      return -1;
    }
    if (leftDate === null && rightDate !== null) {
      return 1;
    }
    return right.name.localeCompare(left.name, undefined, { numeric: true });
  });
  return copy;
}

/** Splits a remote-tracking branch name such as `origin/feature/login` into `{ remote, branch }`. */
export function splitRemoteBranchName(
  fullShortName: string,
  remoteNames: readonly string[],
): { remote: string; branch: string } | null {
  const sortedRemotes = remoteNames.slice().sort((a, b) => b.length - a.length);
  for (const remote of sortedRemotes) {
    const prefix = `${remote}/`;
    if (fullShortName.startsWith(prefix) && fullShortName.length > prefix.length) {
      return {
        remote,
        branch: fullShortName.slice(prefix.length),
      };
    }
  }
  const slash = fullShortName.indexOf('/');
  if (slash > 0 && slash < fullShortName.length - 1) {
    return {
      remote: fullShortName.slice(0, slash),
      branch: fullShortName.slice(slash + 1),
    };
  }
  return null;
}

/** Finds a remote-tracking branch matching `localBranchName`, preferring `origin`. */
export function findMatchingRemoteBranch(
  localBranchName: string,
  refs: readonly RepositoryRefDto_Serialize[],
  remoteNames: readonly string[],
): { remote: string; branch: string } | null {
  const matches: { remote: string; branch: string }[] = [];
  for (const ref of refs) {
    if (ref.kind !== 'remoteBranch') {
      continue;
    }
    const parsed = splitRemoteBranchName(ref.name, remoteNames);
    if (parsed && parsed.branch === localBranchName) {
      matches.push(parsed);
    }
  }
  if (matches.length === 0) {
    return null;
  }
  return matches.find((entry) => entry.remote === 'origin') ?? matches[0] ?? null;
}
