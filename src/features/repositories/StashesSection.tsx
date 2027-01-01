import { ChevronDown, ChevronRight, MoreHorizontal, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import type { StashEntryDto } from '@/lib/bindings';
import { commandErrorMessageKey } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { useRepositoryStashes } from './queries';
import { useSidebarSectionCollapsed } from './use-sidebar-sections';

interface StashesSectionProps {
  /** Repository identifier. */
  repoId: string;
  /** Currently selected stash index, if any. */
  selectedStashIndex: number | null;
  /** Whether a parent ref/stash action is currently running. */
  disabled: boolean;
  /** Selects a stash entry to preview its diff. */
  onSelectStash?: (entry: StashEntryDto) => void;
  /** Opens the push-stash dialog. */
  onOpenPushDialog: () => void;
  /** Applies the stash at `index` without removing it. */
  onApplyStash: (index: number) => void;
  /** Applies and removes the stash at `index`. */
  onPopStash: (index: number) => void;
  /** Requests confirmation to drop the given stash entry. */
  onDropStash: (entry: StashEntryDto) => void;
}

/** Collapsible sidebar section listing Git stashes with per-entry actions. */
export function StashesSection({
  repoId,
  selectedStashIndex,
  disabled,
  onSelectStash,
  onOpenPushDialog,
  onApplyStash,
  onPopStash,
  onDropStash,
}: StashesSectionProps) {
  const { t } = useTranslation();
  const stashesQuery = useRepositoryStashes(repoId);
  const [stashesCollapsed, toggleStashes] = useSidebarSectionCollapsed('stashes', false);
  const stashErrorKey = commandErrorMessageKey(stashesQuery.error);

  return (
    <section aria-label={t('stashes.title')} className="mt-3 border-t border-border pt-2.5">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="flex min-w-0 flex-1 items-center text-[0.6875rem] font-semibold tracking-wide">
          <button
            type="button"
            aria-expanded={!stashesCollapsed}
            onClick={toggleStashes}
            className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left text-muted-foreground uppercase transition-colors hover:bg-surface-muted hover:text-foreground"
          >
            {stashesCollapsed ? (
              <ChevronRight aria-hidden className="size-3 shrink-0" />
            ) : (
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            )}
            <span>{t('stashes.title')}</span>
            {stashesQuery.isSuccess && stashesQuery.data.length > 0 ? (
              <span className="font-mono tabular-nums">{stashesQuery.data.length}</span>
            ) : null}
          </button>
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-[0.6875rem]"
          disabled={disabled}
          aria-label={t('stashes.push')}
          onClick={onOpenPushDialog}
        >
          <Plus aria-hidden className="size-3" />
          {t('stashes.pushShort')}
        </Button>
      </div>
      {!stashesCollapsed ? (
        <>
          {stashesQuery.isPending ? (
            <p role="status" className="mt-1 px-1 text-xs text-muted-foreground">
              {t('stashes.loading')}
            </p>
          ) : null}
          {stashesQuery.isError ? (
            <p role="alert" className="mt-1 px-1 text-xs text-danger">
              {t(stashErrorKey ?? 'stashes.error')}
            </p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length === 0 ? (
            <p className="mt-1 px-1 text-xs text-muted-foreground">{t('stashes.empty')}</p>
          ) : null}
          {stashesQuery.isSuccess && stashesQuery.data.length > 0 ? (
            <ul className="mt-1 space-y-0.5">
              {stashesQuery.data.map((entry) => {
                const label = entry.message || t('stashes.unnamed', { index: entry.index });
                const stashMenu: MenuEntry[] = [
                  {
                    kind: 'item',
                    key: 'apply',
                    label: t('stashes.applyAria', { index: entry.index }),
                    onSelect: () => onApplyStash(entry.index),
                  },
                  {
                    kind: 'item',
                    key: 'pop',
                    label: t('stashes.popAria', { index: entry.index }),
                    onSelect: () => onPopStash(entry.index),
                  },
                  { kind: 'separator', key: 'sep' },
                  {
                    kind: 'item',
                    key: 'drop',
                    label: t('stashes.dropAria', { index: entry.index }),
                    destructive: true,
                    onSelect: () => onDropStash(entry),
                  },
                ];
                const stashSelected = selectedStashIndex === entry.index;
                return (
                  <li key={`${String(entry.index)}:${entry.oid}`}>
                    <RowContextMenu items={stashMenu}>
                      <div
                        className={cn(
                          'group flex items-center gap-0.5 rounded-md transition-colors hover:bg-surface-muted',
                          stashSelected && 'bg-accent text-accent-foreground',
                        )}
                      >
                        <button
                          type="button"
                          aria-pressed={stashSelected}
                          onClick={() => onSelectStash?.(entry)}
                          className="min-w-0 flex-1 truncate px-1.5 py-1 text-left text-xs"
                          title={label}
                        >
                          {label}
                        </button>
                        <ActionMenu
                          trigger={
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="mr-0.5 size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                              aria-label={t('refs.actionsFor', { name: label })}
                            >
                              <MoreHorizontal aria-hidden className="size-3.5" />
                            </Button>
                          }
                          items={stashMenu}
                        />
                      </div>
                    </RowContextMenu>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
