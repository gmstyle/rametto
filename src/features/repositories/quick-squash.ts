import type {
  CommitSummaryDto,
  InteractiveRebaseItemDto,
  InteractiveRebasePlanDto,
  InteractiveRebaseRequestDto,
  LogRowDto,
} from '@/lib/bindings';

/** Resolved target description for a Fork-style quick squash or fixup. */
export interface QuickSquashTarget {
  mode: 'squashSelected' | 'squashIntoParent';
  baseOid: string;
  targetOid: string;
  squashOids: string[];
}

/** Eligibility analysis for quick squash/fixup actions on the current graph selection. */
export interface QuickSquashCapabilities {
  /** Oldest-first ordered selected OIDs. */
  orderedSelectedOids: string[];
  /** True when >= 2 commits can be squashed into the oldest selected commit. */
  canSquashSelected: boolean;
  squashSelectedTarget: QuickSquashTarget | null;
  /** True when 1 or N commits can be squashed into the parent of the oldest selected commit. */
  canSquashIntoParent: boolean;
  squashIntoParentTarget: QuickSquashTarget | null;
  /** True when 1 commit can be immediately fixup'd into its parent (no merge commits in range). */
  canFixupIntoParent: boolean;
  /** Whether non-contiguous selection requires reordering intermediate commits. */
  reordersIntermediate: boolean;
  /** Whether any merge commit exists between the oldest target and HEAD in the first-parent chain. */
  hasMergeInRange: boolean;
}

/**
 * Analyzes whether the selected commits lie on `HEAD`'s first-parent line and
 * can be squashed or fixup'd via the existing interactive rebase runner.
 */
export function analyzeQuickSquashSelection(
  allCommits: readonly LogRowDto[],
  headOid: string | null,
  selectedOids: readonly string[],
): QuickSquashCapabilities | null {
  if (!headOid || selectedOids.length === 0) {
    return null;
  }

  const uniqueSelected = [...new Set(selectedOids)];
  const byOid = new Map<string, CommitSummaryDto>();
  for (const row of allCommits) {
    byOid.set(row.commit.oid, row.commit);
  }

  // Walk HEAD's first-parent chain with cycle guard.
  const chain: CommitSummaryDto[] = [];
  const chainIndexByOid = new Map<string, number>();
  const visited = new Set<string>();
  let cursor: string | undefined = headOid;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const commit = byOid.get(cursor);
    if (!commit) {
      break;
    }
    chainIndexByOid.set(commit.oid, chain.length);
    chain.push(commit);
    cursor = commit.parentOids[0];
  }

  const selectedEntries: { oid: string; chainIndex: number }[] = [];
  for (const oid of uniqueSelected) {
    const chainIndex = chainIndexByOid.get(oid);
    const commit = byOid.get(oid);
    if (chainIndex === undefined || !commit) {
      return null;
    }
    if (commit.parentOids.length > 1) {
      return null;
    }
    selectedEntries.push({ oid, chainIndex });
  }

  // Sort oldest-first (descending chainIndex from HEAD).
  selectedEntries.sort((a, b) => b.chainIndex - a.chainIndex);
  const orderedSelectedOids = selectedEntries.map((entry) => entry.oid);
  const oldestEntry = selectedEntries[0];
  const newestEntry = selectedEntries[selectedEntries.length - 1];
  if (!oldestEntry || !newestEntry) {
    return null;
  }

  const oldestCommit = byOid.get(oldestEntry.oid);
  if (!oldestCommit || oldestCommit.parentOids.length === 0) {
    return null;
  }

  const reordersIntermediate =
    oldestEntry.chainIndex - newestEntry.chainIndex + 1 !== selectedEntries.length;

  let hasMergeInRange = false;
  for (let i = 0; i <= oldestEntry.chainIndex; i += 1) {
    const entry = chain[i];
    if (entry && entry.parentOids.length > 1) {
      hasMergeInRange = true;
      break;
    }
  }

  const oldestParentOid = oldestCommit.parentOids.length === 1 ? oldestCommit.parentOids[0] : null;
  const oldestParent = oldestParentOid ? byOid.get(oldestParentOid) : undefined;

  const canSquashSelected = orderedSelectedOids.length >= 2 && oldestParentOid !== null;
  const squashSelectedTarget: QuickSquashTarget | null =
    canSquashSelected && oldestParentOid
      ? {
          mode: 'squashSelected',
          baseOid: oldestParentOid,
          targetOid: oldestCommit.oid,
          squashOids: orderedSelectedOids.slice(1),
        }
      : null;

  const parentBaseOid =
    oldestParent && oldestParent.parentOids.length === 1
      ? (oldestParent.parentOids[0] ?? null)
      : null;
  const canSquashIntoParent = Boolean(oldestParent && parentBaseOid !== null);
  const squashIntoParentTarget: QuickSquashTarget | null =
    canSquashIntoParent && oldestParent && parentBaseOid
      ? {
          mode: 'squashIntoParent',
          baseOid: parentBaseOid,
          targetOid: oldestParent.oid,
          squashOids: orderedSelectedOids,
        }
      : null;

  const canFixupIntoParent =
    orderedSelectedOids.length === 1 && canSquashIntoParent && !hasMergeInRange;

  return {
    orderedSelectedOids,
    canSquashSelected,
    squashSelectedTarget,
    canSquashIntoParent,
    squashIntoParentTarget,
    canFixupIntoParent,
    reordersIntermediate,
    hasMergeInRange,
  };
}

/** Joins trimmed full commit messages of target and squashed commits oldest-first. */
export function defaultQuickSquashMessage(
  plan: InteractiveRebasePlanDto,
  targetOid: string,
  squashOids: readonly string[],
): string {
  const included = new Set<string>([targetOid, ...squashOids]);
  const parts: string[] = [];
  for (const commit of plan.commits) {
    if (included.has(commit.oid)) {
      const trimmed = commit.message.trim();
      if (trimmed) {
        parts.push(trimmed);
      }
    }
  }
  return parts.join('\n\n');
}

/**
 * Compiles an `InteractiveRebaseRequestDto` that keeps unrelated commits in
 * place as `pick` and folds `squashOids` immediately after `targetOid`.
 */
export function buildQuickSquashRequest(
  plan: InteractiveRebasePlanDto,
  targetOid: string,
  squashOids: readonly string[],
  mode: 'squash' | 'fixup',
  message: string | null,
): InteractiveRebaseRequestDto | null {
  if (squashOids.length === 0) {
    return null;
  }
  const byOid = new Set(plan.commits.map((commit) => commit.oid));
  if (!byOid.has(targetOid)) {
    return null;
  }
  const squashSet = new Set<string>();
  for (const oid of squashOids) {
    if (oid === targetOid || !byOid.has(oid) || squashSet.has(oid)) {
      return null;
    }
    squashSet.add(oid);
  }

  const orderedSquash = plan.commits
    .filter((commit) => squashSet.has(commit.oid))
    .map((commit) => commit.oid);
  if (orderedSquash.length !== squashSet.size) {
    return null;
  }

  const trimmedMessage = message?.trim() || null;
  if (mode === 'squash' && !trimmedMessage) {
    return null;
  }

  const items: InteractiveRebaseItemDto[] = [];
  for (const commit of plan.commits) {
    if (squashSet.has(commit.oid)) {
      continue;
    }
    items.push({ oid: commit.oid, action: 'pick', message: null });
    if (commit.oid === targetOid) {
      orderedSquash.forEach((squashOid, index) => {
        const isLast = index === orderedSquash.length - 1;
        items.push({
          oid: squashOid,
          action: mode,
          message: mode === 'squash' && isLast ? trimmedMessage : null,
        });
      });
    }
  }

  return {
    baseOid: plan.baseCommit.oid,
    items,
  };
}
