import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Boxes, ChevronDown, ChevronRight, MoreHorizontal, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CommandErrorAlert } from '@/components/CommandErrorAlert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ActionMenu, RowContextMenu, type MenuEntry } from '@/components/ui/menu';
import type { RawPathDto, SubmoduleInfoDto_Serialize } from '@/lib/bindings';
import { commandErrorMessageKey, extractCommandErrorDetails } from '@/lib/errors';
import { cn } from '@/lib/utils';

import { openLinkedDirectoryExternal, updateSubmodules } from './api';
import { repositoryKeys, useRepositorySubmodules } from './queries';
import { invalidateRepositoryScopesFor } from './use-repo-changed-events';
import { useSidebarSectionCollapsed } from './use-sidebar-sections';

interface SubmodulesSectionProps {
  /** Repository identifier. */
  repoId: string;
  /** Opens an initialized submodule directory in a new tab. */
  onOpenPathInTab?: (path: RawPathDto) => void;
}

function submoduleBadge(entry: SubmoduleInfoDto_Serialize): {
  variant: 'muted' | 'success' | 'warning' | 'danger';
  labelKey:
    | 'submodules.statusClean'
    | 'submodules.statusUninitialized'
    | 'submodules.statusModified'
    | 'submodules.statusConflicted';
} {
  if (entry.status === 'uninitialized') {
    return { variant: 'muted', labelKey: 'submodules.statusUninitialized' };
  }
  if (entry.status === 'conflicted') {
    return { variant: 'danger', labelKey: 'submodules.statusConflicted' };
  }
  if (entry.status === 'modified' || entry.isDirty) {
    return { variant: 'warning', labelKey: 'submodules.statusModified' };
  }
  return { variant: 'success', labelKey: 'submodules.statusClean' };
}

/** Sidebar section listing Git submodules (hidden when the repository has none). */
export function SubmodulesSection({ repoId, onOpenPathInTab }: SubmodulesSectionProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const submodulesQuery = useRepositorySubmodules(repoId);
  const [actionError, setActionError] = useState<unknown>(null);
  const [collapsed, toggleCollapsed] = useSidebarSectionCollapsed('submodules', false);

  const updateMutation = useMutation({
    mutationFn: (paths: RawPathDto[]) =>
      updateSubmodules(repoId, { paths, init: true, recursive: true }),
    onSuccess: (updated) => {
      setActionError(null);
      queryClient.setQueryData(repositoryKeys.submodules(repoId), updated);
      invalidateRepositoryScopesFor(queryClient, repoId, ['status']);
    },
    onError: (err) => setActionError(err),
  });

  const openExternal = (path: RawPathDto, target: 'terminal' | 'fileManager') => {
    setActionError(null);
    void openLinkedDirectoryExternal(repoId, path, target).catch((err) => {
      setActionError(err);
    });
  };

  const submodules = submodulesQuery.data ?? [];
  if (submodulesQuery.isPending || (!submodulesQuery.isError && submodules.length === 0)) {
    return null;
  }

  return (
    <section aria-label={t('submodules.title')} className="mt-3 border-t border-border pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 px-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h3 className="flex min-w-0 items-center text-[0.6875rem] font-semibold tracking-wide">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={toggleCollapsed}
              className="flex min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left text-muted-foreground uppercase transition-colors hover:bg-surface-muted hover:text-foreground"
            >
              {collapsed ? (
                <ChevronRight aria-hidden className="size-3 shrink-0" />
              ) : (
                <ChevronDown aria-hidden className="size-3 shrink-0" />
              )}
              <span className="truncate">{t('submodules.title')}</span>
              {submodules.length > 0 ? (
                <Badge variant="muted" className="shrink-0 px-1.5 py-0 text-[0.625rem]">
                  {submodules.length}
                </Badge>
              ) : null}
            </button>
          </h3>
        </div>
        {submodules.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto h-6 shrink-0 px-1.5 text-[0.6875rem]"
            disabled={updateMutation.isPending}
            onClick={() => updateMutation.mutate([])}
          >
            <RefreshCw
              aria-hidden
              className={cn('size-3', updateMutation.isPending && 'animate-spin')}
            />
            {updateMutation.isPending ? t('dialog.working') : t('submodules.updateAll')}
          </Button>
        ) : null}
      </div>

      {!collapsed ? (
        submodulesQuery.isError ? (
          <p role="alert" className="mt-1.5 text-xs text-danger">
            {t(commandErrorMessageKey(submodulesQuery.error) ?? 'submodules.error')}
          </p>
        ) : (
          <ul className="mt-1.5 flex flex-col gap-0.5">
            {submodules.map((entry) => {
              const initialized = entry.status !== 'uninitialized';
              const badge = submoduleBadge(entry);
              const menuItems: MenuEntry[] = [
                ...(initialized && onOpenPathInTab
                  ? [
                      {
                        kind: 'item' as const,
                        key: 'open',
                        label: t('submodules.openInTab'),
                        onSelect: () => onOpenPathInTab(entry.absolutePath),
                      },
                    ]
                  : []),
                {
                  kind: 'item',
                  key: 'update',
                  label: initialized ? t('submodules.update') : t('submodules.initialize'),
                  onSelect: () => updateMutation.mutate([entry.path]),
                },
                { kind: 'separator', key: 'sep' },
                ...(initialized
                  ? [
                      {
                        kind: 'item' as const,
                        key: 'terminal',
                        label: t('external.openInTerminal'),
                        onSelect: () => openExternal(entry.absolutePath, 'terminal'),
                      },
                      {
                        kind: 'item' as const,
                        key: 'reveal',
                        label: t('external.revealInFileManager'),
                        onSelect: () => openExternal(entry.absolutePath, 'fileManager'),
                      },
                    ]
                  : []),
                {
                  kind: 'item',
                  key: 'copy',
                  label: t('submodules.copyPath'),
                  onSelect: () => {
                    void navigator.clipboard?.writeText(entry.path.display);
                  },
                },
              ];

              return (
                <li key={entry.path.bytesBase64}>
                  <RowContextMenu items={menuItems}>
                    <div
                      className="group flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors hover:bg-surface-muted"
                      title={entry.absolutePath.display}
                      onDoubleClick={() => {
                        if (initialized && onOpenPathInTab) {
                          onOpenPathInTab(entry.absolutePath);
                        }
                      }}
                    >
                      <Boxes aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-xs font-medium text-foreground">
                            {entry.path.display}
                          </span>
                          <Badge variant={badge.variant} className="px-1 py-0 text-[0.5625rem]">
                            {t(badge.labelKey)}
                          </Badge>
                        </div>
                        <p className="truncate font-mono text-[0.6875rem] text-muted-foreground">
                          {entry.shortOid}
                          {entry.describe ? ` · ${entry.describe}` : ''}
                        </p>
                      </div>
                      <ActionMenu
                        trigger={
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-6 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                            aria-label={t('refs.actionsFor', { name: entry.path.display })}
                          >
                            <MoreHorizontal aria-hidden className="size-3.5" />
                          </Button>
                        }
                        items={menuItems}
                      />
                    </div>
                  </RowContextMenu>
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      {actionError ? (
        <div className="mt-2">
          <CommandErrorAlert
            message={t(commandErrorMessageKey(actionError) ?? 'submodules.error')}
            details={extractCommandErrorDetails(actionError)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1 h-6 px-2 text-xs"
            onClick={() => setActionError(null)}
          >
            {t('history.dismiss')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
