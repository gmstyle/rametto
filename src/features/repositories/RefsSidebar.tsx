import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import type { RefKindDto, RepositoryRefDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { useRepositoryRefs } from './queries';

interface RefsSidebarProps {
  /** Repository identifier. */
  repoId: string;
  /** Currently selected commit, used to highlight matching references. */
  selectedCommitOid: string | null;
  /** Selects the commit a reference resolves to. */
  onSelectCommit: (oid: string) => void;
}

const groupOrder: readonly RefKindDto[] = ['localBranch', 'remoteBranch', 'tag', 'other'];

const groupLabelKeys = {
  localBranch: 'refs.groups.local',
  remoteBranch: 'refs.groups.remote',
  tag: 'refs.groups.tags',
  other: 'refs.groups.other',
} as const satisfies Record<RefKindDto, string>;

function badgeVariantForKind(kind: RefKindDto): 'branch' | 'remote' | 'tag' | 'outline' {
  switch (kind) {
    case 'localBranch':
      return 'branch';
    case 'remoteBranch':
      return 'remote';
    case 'tag':
      return 'tag';
    case 'other':
      return 'outline';
  }
}

/** Searchable references pane grouped by reference kind. */
export function RefsSidebar({ repoId, selectedCommitOid, onSelectCommit }: RefsSidebarProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState('');
  const query = useRepositoryRefs(repoId);
  const errorKey = commandErrorMessageKey(query.error);
  const refs = useMemo(() => query.data ?? [], [query.data]);

  const grouped = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const filtered = needle
      ? refs.filter(
          (ref) =>
            ref.name.toLowerCase().includes(needle) || ref.fullName.toLowerCase().includes(needle),
        )
      : refs;
    const groups = new Map<RefKindDto, RepositoryRefDto_Serialize[]>();
    for (const kind of groupOrder) {
      groups.set(kind, []);
    }
    for (const ref of filtered) {
      const list = groups.get(ref.kind);
      if (list) {
        list.push(ref);
      } else {
        const other = groups.get('other');
        if (other) {
          other.push(ref);
        }
      }
    }
    return groups;
  }, [filter, refs]);

  const hasAny = refs.length > 0;
  const hasMatches = [...grouped.values()].some((entries) => entries.length > 0);

  return (
    <aside
      aria-label={t('refs.title')}
      className="flex min-h-0 flex-col border-r border-border bg-surface p-[var(--panel-padding)]"
    >
      <h2 className="text-sm font-semibold tracking-tight">{t('refs.title')}</h2>

      <div className="relative mt-3">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={t('refs.searchLabel')}
          placeholder={t('refs.searchPlaceholder')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="pl-8"
        />
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-auto">
        {query.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('refs.loading')}
          </p>
        ) : null}

        {query.isError ? (
          <p role="alert" className="text-sm text-danger">
            {t(errorKey ?? 'refs.error')}
          </p>
        ) : null}

        {query.isSuccess && !hasAny ? (
          <p className="text-sm text-muted-foreground">{t('refs.empty')}</p>
        ) : null}

        {query.isSuccess && hasAny && !hasMatches ? (
          <p className="text-sm text-muted-foreground">{t('refs.noMatches')}</p>
        ) : null}

        {query.isSuccess && hasMatches
          ? groupOrder.map((kind) => {
              const entries = grouped.get(kind) ?? [];
              if (entries.length === 0) {
                return null;
              }
              const headingId = `refs-group-${kind}`;
              return (
                <section key={kind} aria-labelledby={headingId} className="mb-4 last:mb-0">
                  <h3
                    id={headingId}
                    className="flex items-center justify-between text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    <span>{t(groupLabelKeys[kind])}</span>
                    <span className="tabular-nums">{entries.length}</span>
                  </h3>
                  <ul className="mt-1.5 space-y-0.5">
                    {entries.map((ref) => {
                      const targetOid = ref.commitOid;
                      const selected = targetOid !== null && targetOid === selectedCommitOid;
                      return (
                        <li key={`${ref.fullName}:${ref.kind}`}>
                          <button
                            type="button"
                            disabled={targetOid === null}
                            aria-pressed={selected}
                            aria-label={t('refs.selectRef', { name: ref.name })}
                            title={targetOid === null ? t('refs.targetUnavailable') : ref.fullName}
                            onClick={() => {
                              if (targetOid !== null) {
                                onSelectCommit(targetOid);
                              }
                            }}
                            className={cn(
                              'flex w-full items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:bg-accent disabled:pointer-events-none disabled:opacity-50',
                              selected && 'bg-accent text-accent-foreground',
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Badge
                                variant={badgeVariantForKind(ref.kind)}
                                className="max-w-full truncate"
                              >
                                {ref.name}
                              </Badge>
                            </span>
                            {ref.isHead ? (
                              <Badge variant="outline" aria-label={t('refs.head')}>
                                {t('refs.head')}
                              </Badge>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })
          : null}
      </div>
    </aside>
  );
}
