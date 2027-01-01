import { describe, expect, it } from 'vitest';

import type { InteractiveRebasePlanDto } from '@/lib/bindings';
import { makeCommit, makeLogRow } from '@/test/fixtures';

import {
  analyzeQuickSquashSelection,
  analyzeQuickSquashWithIndex,
  buildFirstParentIndex,
  buildQuickSquashRequest,
  defaultQuickSquashMessage,
} from './quick-squash';

const c0 = makeCommit('oid-0000', {
  shortOid: 'oid-000',
  summary: 'Root',
  message: 'Root',
  parentOids: [],
});
const c1 = makeCommit('oid-1111', {
  shortOid: 'oid-111',
  summary: 'First',
  message: 'First\n\ndetail 1',
  parentOids: [c0.oid],
});
const c2 = makeCommit('oid-2222', {
  shortOid: 'oid-222',
  summary: 'Second',
  message: 'Second',
  parentOids: [c1.oid],
});
const c3 = makeCommit('oid-3333', {
  shortOid: 'oid-333',
  summary: 'Third',
  message: 'Third',
  parentOids: [c2.oid],
});
const c4 = makeCommit('oid-4444', {
  shortOid: 'oid-444',
  summary: 'Fourth',
  message: 'Fourth',
  parentOids: [c3.oid],
});
const side = makeCommit('oid-side', {
  shortOid: 'oid-sid',
  summary: 'Side branch',
  parentOids: [c1.oid],
});
const merge = makeCommit('oid-mrg1', {
  shortOid: 'oid-mrg',
  summary: 'Merge side',
  parentOids: [c3.oid, side.oid],
});

const linearRows = [c4, c3, c2, c1, c0].map((commit) => makeLogRow(commit));

describe('analyzeQuickSquashSelection', () => {
  it('enables squash and fixup into parent for a single non-root commit', () => {
    const caps = analyzeQuickSquashSelection(linearRows, c4.oid, [c3.oid]);
    expect(caps).not.toBeNull();
    expect(caps?.canSquashSelected).toBe(false);
    expect(caps?.canSquashIntoParent).toBe(true);
    expect(caps?.canFixupIntoParent).toBe(true);
    expect(caps?.reordersIntermediate).toBe(false);
    expect(caps?.squashIntoParentTarget).toEqual({
      mode: 'squashIntoParent',
      baseOid: c1.oid,
      targetOid: c2.oid,
      squashOids: [c3.oid],
    });
  });

  it('disables parent squash when parent is the root commit', () => {
    const caps = analyzeQuickSquashSelection(linearRows, c4.oid, [c1.oid]);
    expect(caps?.canSquashIntoParent).toBe(false);
    expect(caps?.canFixupIntoParent).toBe(false);
    expect(caps?.squashIntoParentTarget).toBeNull();
  });

  it('returns null for root commit and commits off HEAD first-parent chain', () => {
    expect(analyzeQuickSquashSelection(linearRows, c4.oid, [c0.oid])).toBeNull();
    const withSide = [...linearRows, makeLogRow(side)];
    expect(analyzeQuickSquashSelection(withSide, c4.oid, [side.oid])).toBeNull();
  });

  it('handles contiguous and non-contiguous multi-selection', () => {
    const contiguous = analyzeQuickSquashSelection(linearRows, c4.oid, [c4.oid, c2.oid, c3.oid]);
    expect(contiguous?.orderedSelectedOids).toEqual([c2.oid, c3.oid, c4.oid]);
    expect(contiguous?.reordersIntermediate).toBe(false);
    expect(contiguous?.canSquashSelected).toBe(true);
    expect(contiguous?.squashSelectedTarget).toEqual({
      mode: 'squashSelected',
      baseOid: c1.oid,
      targetOid: c2.oid,
      squashOids: [c3.oid, c4.oid],
    });
    expect(contiguous?.canSquashIntoParent).toBe(true);
    expect(contiguous?.canFixupIntoParent).toBe(false);

    const nonContiguous = analyzeQuickSquashSelection(linearRows, c4.oid, [c4.oid, c2.oid]);
    expect(nonContiguous?.orderedSelectedOids).toEqual([c2.oid, c4.oid]);
    expect(nonContiguous?.reordersIntermediate).toBe(true);
    expect(nonContiguous?.canSquashSelected).toBe(true);
  });

  it('rejects merge commits and disables direct fixup when a merge is between commit and HEAD', () => {
    const rowsWithMerge = [merge, c3, c2, c1, c0, side].map((commit) => makeLogRow(commit));
    expect(analyzeQuickSquashSelection(rowsWithMerge, merge.oid, [merge.oid])).toBeNull();

    const belowMerge = analyzeQuickSquashSelection(rowsWithMerge, merge.oid, [c3.oid]);
    expect(belowMerge?.hasMergeInRange).toBe(true);
    expect(belowMerge?.canSquashIntoParent).toBe(true);
    expect(belowMerge?.canFixupIntoParent).toBe(false);
  });

  it('matches analyzeQuickSquashSelection when reusing a precomputed FirstParentIndex', () => {
    const rowsWithMerge = [merge, c3, c2, c1, c0, side].map((commit) => makeLogRow(commit));
    const index = buildFirstParentIndex(rowsWithMerge, merge.oid);
    for (const selection of [
      [c3.oid],
      [c2.oid, c3.oid],
      [c1.oid],
      [c0.oid],
      [side.oid],
      [merge.oid],
    ]) {
      expect(analyzeQuickSquashWithIndex(index, selection)).toEqual(
        analyzeQuickSquashSelection(rowsWithMerge, merge.oid, selection),
      );
    }
  });
});

describe('buildQuickSquashRequest and defaultQuickSquashMessage', () => {
  const plan: InteractiveRebasePlanDto = {
    baseCommit: c0,
    headOid: c4.oid,
    commits: [c1, c2, c3, c4],
    dirtyWorkingTree: false,
    hasMergeCommits: false,
  };

  it('builds combined default message oldest-first', () => {
    expect(defaultQuickSquashMessage(plan, c1.oid, [c3.oid, c2.oid])).toBe(
      'First\n\ndetail 1\n\nSecond\n\nThird',
    );
  });

  it('moves non-contiguous squashed commits immediately after target and places message on the last squash item', () => {
    const req = buildQuickSquashRequest(plan, c1.oid, [c4.oid, c2.oid], 'squash', 'Combined');
    expect(req).toEqual({
      baseOid: c0.oid,
      items: [
        { oid: c1.oid, action: 'pick', message: null },
        { oid: c2.oid, action: 'squash', message: null },
        { oid: c4.oid, action: 'squash', message: 'Combined' },
        { oid: c3.oid, action: 'pick', message: null },
      ],
    });
  });

  it('builds fixup request and rejects empty squash messages or invalid targets', () => {
    const fixup = buildQuickSquashRequest(plan, c2.oid, [c3.oid], 'fixup', null);
    expect(fixup).toEqual({
      baseOid: c0.oid,
      items: [
        { oid: c1.oid, action: 'pick', message: null },
        { oid: c2.oid, action: 'pick', message: null },
        { oid: c3.oid, action: 'fixup', message: null },
        { oid: c4.oid, action: 'pick', message: null },
      ],
    });
    expect(buildQuickSquashRequest(plan, c2.oid, [c3.oid], 'squash', '   ')).toBeNull();
    expect(buildQuickSquashRequest(plan, 'missing', [c3.oid], 'fixup', null)).toBeNull();
    expect(buildQuickSquashRequest(plan, c2.oid, [c2.oid], 'fixup', null)).toBeNull();
  });
});
