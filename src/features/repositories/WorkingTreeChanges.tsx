import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import type { ChangeKindDto, StatusEntryDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { useRepositoryStatus, useWorktreeDiff } from './queries';
import { StatusSummary } from './StatusSummary';

const DiffViewer = lazy(() => import('./DiffViewer'));

interface WorkingTreeChangesProps {
  /** Repository identifier. */
  repoId: string;
}

type WorktreeGroup = 'staged' | 'unstaged' | 'conflicted';
type WorktreeKind = ChangeKindDto | 'untracked' | 'conflict';

interface WorktreeItem {
  key: string;
  group: WorktreeGroup;
  kind: WorktreeKind;
  pathDisplay: string;
  pathBase64: string;
  originalPathDisplay: string | null;
  entry: StatusEntryDto_Serialize;
}

const changeLabelKeys = {
  added: 'fileStatus.added',
  modified: 'fileStatus.modified',
  deleted: 'fileStatus.deleted',
  renamed: 'fileStatus.renamed',
  copied: 'fileStatus.copied',
  typeChange: 'fileStatus.typeChange',
  other: 'fileStatus.other',
  untracked: 'changes.untracked',
  conflict: 'changes.conflicted',
} as const satisfies Record<WorktreeKind, string>;

function buildItems(entries: StatusEntryDto_Serialize[]): WorktreeItem[] {
  const items: WorktreeItem[] = [];
  for (const entry of entries) {
    const pathDisplay = entry.path.display;
    const pathBase64 = entry.path.bytesBase64;
    const originalPathDisplay = entry.originalPath?.display ?? null;
    if (entry.conflicted) {
      items.push({
        key: `conflicted:${pathBase64}`,
        group: 'conflicted',
        kind: 'conflict',
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
      continue;
    }
    if (entry.staged) {
      items.push({
        key: `staged:${pathBase64}`,
        group: 'staged',
        kind: entry.staged,
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
    }
    if (entry.unstaged || entry.untracked) {
      items.push({
        key: `unstaged:${pathBase64}`,
        group: 'unstaged',
        kind: entry.untracked ? 'untracked' : (entry.unstaged ?? 'other'),
        pathDisplay,
        pathBase64,
        originalPathDisplay,
        entry,
      });
    }
  }
  return items;
}

const groupOrder: readonly WorktreeGroup[] = ['staged', 'unstaged', 'conflicted'];
const groupLabelKeys = {
  staged: 'changes.groupStaged',
  unstaged: 'changes.groupUnstaged',
  conflicted: 'changes.groupConflicted',
} as const satisfies Record<WorktreeGroup, string>;

function kindClass(kind: WorktreeKind): string {
  switch (kind) {
    case 'added':
    case 'untracked':
      return 'bg-diff-addition-bg text-diff-addition-foreground';
    case 'deleted':
    case 'conflict':
      return 'bg-diff-deletion-bg text-diff-deletion-foreground';
    case 'modified':
    case 'renamed':
    case 'copied':
      return 'bg-diff-notice-bg text-diff-notice-foreground';
    default:
      return 'bg-surface-muted text-muted-foreground';
  }
}

/** Grouped working-tree status with per-file diff preview. */
export function WorkingTreeChanges({ repoId }: WorkingTreeChangesProps) {
  const { t } = useTranslation();
  const statusQuery = useRepositoryStatus(repoId);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const items = useMemo(() => buildItems(statusQuery.data?.entries ?? []), [statusQuery.data]);
  const selectedItem = items.find((item) => item.key === selectedKey) ?? items[0];
  const side =
    selectedItem?.group === 'staged'
      ? 'staged'
      : selectedItem?.group === 'unstaged'
        ? 'unstaged'
        : null;
  const diffQuery = useWorktreeDiff(repoId, side);
  const statusErrorKey = commandErrorMessageKey(statusQuery.error);
  const diffErrorKey = commandErrorMessageKey(diffQuery.error);
  const selectedFile = useMemo(() => {
    if (!selectedItem || !diffQuery.data) {
      return undefined;
    }
    return diffQuery.data.files.find((file) => file.path.bytesBase64 === selectedItem.pathBase64);
  }, [diffQuery.data, selectedItem]);

  const grouped = useMemo(() => {
    const map = new Map<WorktreeGroup, WorktreeItem[]>();
    for (const group of groupOrder) {
      map.set(group, []);
    }
    for (const item of items) {
      map.get(item.group)?.push(item);
    }
    return map;
  }, [items]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-[var(--panel-padding)]">
      <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {t('changes.title')}
      </p>
      <StatusSummary repoId={repoId} />

      {statusQuery.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t('changes.loading')}
        </p>
      ) : null}

      {statusQuery.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t(statusErrorKey ?? 'changes.error')}
        </p>
      ) : null}

      {statusQuery.isSuccess && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('changes.clean')}</p>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="flex flex-col gap-3">
            {groupOrder.map((group) => {
              const groupItems = grouped.get(group) ?? [];
              if (groupItems.length === 0) {
                return null;
              }
              const headingId = `worktree-group-${group}`;
              return (
                <section key={group} aria-labelledby={headingId}>
                  <h3
                    id={headingId}
                    className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span>{t(groupLabelKeys[group])}</span>
                    <span className="tabular-nums">{groupItems.length}</span>
                  </h3>
                  <ul className="mt-1.5 space-y-0.5">
                    {groupItems.map((item) => {
                      const selected = selectedItem?.key === item.key;
                      return (
                        <li key={item.key}>
                          <button
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setSelectedKey(item.key)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent',
                              selected && 'bg-accent',
                            )}
                          >
                            <Badge className={kindClass(item.kind)}>
                              {t(changeLabelKeys[item.kind])}
                            </Badge>
                            <span className="min-w-0 truncate font-mono">{item.pathDisplay}</span>
                            {item.originalPathDisplay &&
                            item.originalPathDisplay !== item.pathDisplay ? (
                              <span className="min-w-0 truncate font-mono text-muted-foreground">
                                ← {item.originalPathDisplay}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>

          {selectedItem ? (
            <div className="min-h-0 border-t border-border pt-3">
              {selectedItem.group === 'conflicted' ? (
                <p
                  role="note"
                  className="rounded-md bg-diff-notice-bg px-3 py-2 text-xs text-diff-notice-foreground"
                >
                  {t('changes.conflictNotice')}
                </p>
              ) : (
                <>
                  {diffQuery.isPending ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      {t('changes.diffLoading')}
                    </p>
                  ) : null}
                  {diffQuery.isError ? (
                    <p role="alert" className="text-sm text-danger">
                      {t(diffErrorKey ?? 'changes.diffError')}
                    </p>
                  ) : null}
                  {diffQuery.isSuccess && selectedFile ? (
                    <Suspense
                      fallback={
                        <p role="status" className="text-sm text-muted-foreground">
                          {t('diff.loading')}
                        </p>
                      }
                    >
                      <DiffViewer file={selectedFile} />
                    </Suspense>
                  ) : null}
                  {diffQuery.isSuccess && !selectedFile ? (
                    <p className="text-sm text-muted-foreground">{t('changes.fileNotFound')}</p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
