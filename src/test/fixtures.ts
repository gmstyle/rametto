import type {
  CommitSummaryDto,
  DiffHunkDto_Serialize,
  DiffLineDto_Serialize,
  FileChangeKindDto,
  FileDiffDto_Serialize,
  GraphGeometryDto,
  LogRowDto,
  RawPathDto,
  RefKindDto,
  RepositoryDto,
  RepositoryRefDto_Serialize,
  StatusEntryDto_Serialize,
  StatusSummaryDto,
} from '@/lib/bindings';

/** Creates a raw path DTO for tests using the display string as both fields. */
export function rawPath(display: string): RawPathDto {
  return { display, bytesBase64: `b64:${display}` };
}

/** Creates a repository identity DTO. */
export function makeRepository(repoId: string, name: string, path = `/tmp/${name}`): RepositoryDto {
  return { repoId, name, root: rawPath(path) };
}

/** Creates commit metadata with sensible defaults. */
export function makeCommit(
  oid: string,
  overrides: Partial<CommitSummaryDto> = {},
): CommitSummaryDto {
  return {
    oid,
    shortOid: oid.slice(0, 7),
    parentOids: [],
    summary: `Commit ${oid}`,
    message: `Commit ${oid}`,
    authorName: 'Ada Lovelace',
    authorEmail: 'ada@example.test',
    authoredAt: 1_760_000_000,
    committedAt: 1_760_000_100,
    ...overrides,
  };
}

/** Creates graph geometry with a straight single-parent lane by default. */
export function makeGraph(lane = 0, overrides: Partial<GraphGeometryDto> = {}): GraphGeometryDto {
  const lanesBefore = overrides.lanesBefore ?? [lane];
  const lanesAfter = overrides.lanesAfter ?? lanesBefore;
  const parentLanes = overrides.parentLanes ?? lanesAfter;
  return {
    lane,
    laneCount: Math.max(lane + 1, ...lanesBefore, ...lanesAfter, ...parentLanes),
    lanesBefore,
    lanesAfter,
    parentLanes,
    ...overrides,
  };
}

/** Creates a log row with matching geometry and optional graph overrides. */
export function makeLogRow(
  commit: CommitSummaryDto,
  lane = 0,
  graphOverrides: Partial<GraphGeometryDto> = {},
): LogRowDto {
  return {
    commit,
    lane,
    graph: makeGraph(lane, {
      lanesBefore: [lane],
      lanesAfter: commit.parentOids.length > 0 ? [lane] : [],
      parentLanes: commit.parentOids.map(() => lane),
      ...graphOverrides,
    }),
  };
}

/** Creates a repository reference DTO. */
export function makeRef(
  name: string,
  overrides: Partial<RepositoryRefDto_Serialize> & { kind?: RefKindDto } = {},
): RepositoryRefDto_Serialize {
  const kind = overrides.kind ?? 'localBranch';
  const prefix =
    kind === 'localBranch'
      ? 'refs/heads/'
      : kind === 'remoteBranch'
        ? 'refs/remotes/'
        : kind === 'tag'
          ? 'refs/tags/'
          : '';
  const fullName = overrides.fullName ?? `${prefix}${name}`;
  const commitOid = overrides.commitOid === undefined ? 'oid-1' : overrides.commitOid;
  return {
    name,
    fullName,
    kind,
    targetOid: overrides.targetOid === undefined ? commitOid : overrides.targetOid,
    commitOid,
    isHead: false,
    isAnnotated: false,
    tagMessage: null,
    taggerDate: null,
    ...overrides,
  };
}

/** Creates a working-tree status entry. */
export function makeStatusEntry(
  display: string,
  overrides: Partial<StatusEntryDto_Serialize> = {},
): StatusEntryDto_Serialize {
  return {
    path: rawPath(display),
    originalPath: null,
    staged: null,
    unstaged: null,
    untracked: false,
    conflicted: false,
    ...overrides,
  };
}

/** Creates empty working-tree counts. */
export function makeStatusSummary(overrides: Partial<StatusSummaryDto> = {}): StatusSummaryDto {
  return { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, ...overrides };
}

/** Creates one diff line. */
export function makeDiffLine(
  id: string,
  kind: DiffLineDto_Serialize['kind'],
  content: string,
  overrides: Partial<DiffLineDto_Serialize> = {},
): DiffLineDto_Serialize {
  return {
    id,
    kind,
    oldLine: kind === 'addition' ? null : 1,
    newLine: kind === 'deletion' ? null : 1,
    content,
    encodingLossy: false,
    noNewlineAtEof: false,
    ...overrides,
  };
}

/** Creates one diff hunk. */
export function makeHunk(
  lines: DiffLineDto_Serialize[],
  overrides: Partial<DiffHunkDto_Serialize> = {},
): DiffHunkDto_Serialize {
  return {
    id: overrides.id ?? 'hunk-1',
    header: overrides.header ?? '@@ -1,1 +1,1 @@',
    oldStart: overrides.oldStart ?? 1,
    oldLines: overrides.oldLines ?? 1,
    newStart: overrides.newStart ?? 1,
    newLines: overrides.newLines ?? 1,
    lines,
    ...overrides,
  };
}

/** Creates a file diff with one small hunk by default. */
export function makeFileDiff(
  display: string,
  overrides: Partial<FileDiffDto_Serialize> = {},
): FileDiffDto_Serialize {
  const status: FileChangeKindDto = overrides.status ?? 'modified';
  return {
    path: rawPath(display),
    oldPath: null,
    status,
    side: 'commit',
    baseOid: null,
    stateToken: 'state:1',
    isBinary: false,
    encodingLossy: false,
    truncated: false,
    totalLines: null,
    hunks: [
      makeHunk([
        makeDiffLine('line-1', 'context', 'const value = 1;', { oldLine: 1, newLine: 1 }),
        makeDiffLine('line-2', 'deletion', 'const old = true;', { oldLine: 2, newLine: null }),
        makeDiffLine('line-3', 'addition', 'const next = true;', { oldLine: null, newLine: 2 }),
      ]),
    ],
    ...overrides,
  };
}
