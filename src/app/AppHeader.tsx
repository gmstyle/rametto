import {
  Activity,
  ChevronDown,
  Download,
  FolderOpen,
  FolderPlus,
  Info,
  Keyboard,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { RamettoLogo } from '@/components/RamettoLogo';
import { Button } from '@/components/ui/button';
import { ActionMenu, type MenuEntry } from '@/components/ui/menu';
import type { RepositoryDto } from '@/lib/bindings';

interface AppHeaderProps {
  /** Currently open repository tabs. */
  tabs: readonly RepositoryDto[];
  /** Identifier of the active tab, if any. */
  activeRepoId: string | null;
  /** Whether a repository open action is currently pending. */
  isOpening: boolean;
  /** Activates a tab by repository id. */
  onActivateTab: (repoId: string) => void;
  /** Closes a tab by repository id. */
  onCloseTab: (repoId: string) => void;
  /** Opens the repository folder picker. */
  onOpenRepository: () => void;
  /** Opens the clone repository dialog. */
  onCloneRepository: () => void;
  /** Opens the initialize repository dialog. */
  onInitRepository: () => void;
  /** Opens the command palette for the active repository. */
  onOpenPalette: () => void;
  /** Opens repository settings for the active repository. */
  onOpenRepoSettings: () => void;
  /** Opens the settings dialog. */
  onOpenSettings: () => void;
  /** Opens the keyboard shortcuts dialog. */
  onOpenShortcuts: () => void;
  /** Opens the diagnostics and updates dialog. */
  onOpenDiagnostics: () => void;
  /** Opens diagnostics and runs an immediate update check. */
  onCheckForUpdates: () => void;
  /** Opens the about dialog. */
  onOpenAbout: () => void;
  /** Quits the desktop application. */
  onQuit: () => void;
}

/** Top application header with logo menu, scrollable repository tabs and `+` action menu. */
export function AppHeader({
  tabs,
  activeRepoId,
  isOpening,
  onActivateTab,
  onCloseTab,
  onOpenRepository,
  onCloneRepository,
  onInitRepository,
  onOpenPalette,
  onOpenRepoSettings,
  onOpenSettings,
  onOpenShortcuts,
  onOpenDiagnostics,
  onCheckForUpdates,
  onOpenAbout,
  onQuit,
}: AppHeaderProps) {
  const { t } = useTranslation();

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (tabs.length === 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const nextTab = tabs[nextIndex];
    if (nextTab) {
      onActivateTab(nextTab.repoId);
      document.getElementById(`repo-tab-${nextTab.repoId}`)?.focus();
    }
  };

  const hasActiveRepo = activeRepoId !== null;
  const appMenuItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'open-repo',
      label: t('menu.openRepository'),
      icon: <FolderOpen aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+O',
      onSelect: onOpenRepository,
    },
    {
      kind: 'item',
      key: 'clone-repo',
      label: t('menu.cloneRepository'),
      icon: <Download aria-hidden className="size-3.5" />,
      onSelect: onCloneRepository,
    },
    {
      kind: 'item',
      key: 'init-repo',
      label: t('menu.initRepository'),
      icon: <FolderPlus aria-hidden className="size-3.5" />,
      onSelect: onInitRepository,
    },
    {
      kind: 'item',
      key: 'close-tab',
      label: t('menu.closeTab'),
      icon: <X aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+W',
      disabled: !hasActiveRepo,
      onSelect: () => {
        if (activeRepoId) {
          onCloseTab(activeRepoId);
        }
      },
    },
    { kind: 'separator', key: 'sep-nav' },
    {
      kind: 'item',
      key: 'command-palette',
      label: t('menu.commandPalette'),
      icon: <Search aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+K',
      disabled: !hasActiveRepo,
      onSelect: onOpenPalette,
    },
    { kind: 'separator', key: 'sep-app' },
    {
      kind: 'item',
      key: 'repo-settings',
      label: t('repoSettings.menuItem'),
      icon: <SlidersHorizontal aria-hidden className="size-3.5" />,
      disabled: !hasActiveRepo,
      onSelect: onOpenRepoSettings,
    },
    {
      kind: 'item',
      key: 'settings',
      label: t('menu.settings'),
      icon: <Settings aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+,',
      onSelect: onOpenSettings,
    },
    {
      kind: 'item',
      key: 'shortcuts',
      label: t('menu.shortcuts'),
      icon: <Keyboard aria-hidden className="size-3.5" />,
      shortcut: '?',
      onSelect: onOpenShortcuts,
    },
    {
      kind: 'item',
      key: 'check-for-updates',
      label: t('menu.checkForUpdates'),
      icon: <RefreshCw aria-hidden className="size-3.5" />,
      onSelect: onCheckForUpdates,
    },
    {
      kind: 'item',
      key: 'diagnostics',
      label: t('menu.diagnostics'),
      icon: <Activity aria-hidden className="size-3.5" />,
      onSelect: onOpenDiagnostics,
    },
    {
      kind: 'item',
      key: 'about',
      label: t('menu.about'),
      icon: <Info aria-hidden className="size-3.5" />,
      onSelect: onOpenAbout,
    },
    { kind: 'separator', key: 'sep-quit' },
    {
      kind: 'item',
      key: 'quit',
      label: t('menu.quit'),
      icon: <LogOut aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+Q',
      onSelect: onQuit,
    },
  ];

  const newTabMenuItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'tab-open',
      label: t('menu.openRepository'),
      icon: <FolderOpen aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+O',
      onSelect: onOpenRepository,
    },
    {
      kind: 'item',
      key: 'tab-clone',
      label: t('menu.cloneRepository'),
      icon: <Download aria-hidden className="size-3.5" />,
      onSelect: onCloneRepository,
    },
    {
      kind: 'item',
      key: 'tab-init',
      label: t('menu.initRepository'),
      icon: <FolderPlus aria-hidden className="size-3.5" />,
      onSelect: onInitRepository,
    },
  ];

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-2.5">
      <ActionMenu
        align="start"
        contentClassName="w-60"
        onCloseAutoFocus={(event) => event.preventDefault()}
        items={appMenuItems}
        trigger={
          <button
            type="button"
            aria-label={t('menu.open')}
            title={t('menu.open')}
            className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-foreground transition-colors hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none data-[state=open]:bg-surface-muted"
          >
            <RamettoLogo className="size-5" />
            <span className="text-sm font-semibold tracking-tight">{t('app.name')}</span>
            <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
          </button>
        }
      />

      {tabs.length > 0 ? (
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <div
            role="tablist"
            aria-label={t('tabs.label')}
            className="r-scroll flex min-w-0 items-center gap-1 overflow-x-auto"
          >
            {tabs.map((tab, index) => {
              const active = tab.repoId === activeRepoId;
              return (
                <div
                  key={tab.repoId}
                  role="presentation"
                  className={`flex h-7 shrink-0 items-center rounded-md border transition-colors ${
                    active
                      ? 'border-border-strong bg-accent text-accent-foreground'
                      : 'border-transparent text-muted-foreground hover:bg-surface-muted hover:text-foreground'
                  }`}
                >
                  <button
                    type="button"
                    role="tab"
                    id={`repo-tab-${tab.repoId}`}
                    tabIndex={active ? 0 : -1}
                    aria-selected={active}
                    title={tab.root.display}
                    onClick={() => onActivateTab(tab.repoId)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                    className="flex max-w-44 items-center gap-1.5 truncate px-2.5 py-1 text-xs font-medium focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <span
                      aria-hidden
                      className={`size-1.5 shrink-0 rounded-full ${
                        active ? 'bg-primary' : 'bg-muted-foreground/50'
                      }`}
                    />
                    <span className="truncate">{tab.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={t('tabs.closeTab', { name: tab.name })}
                    onClick={() => onCloseTab(tab.repoId)}
                    className="mr-1 grid size-4 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
          <ActionMenu
            align="start"
            contentClassName="w-52"
            onCloseAutoFocus={(event) => event.preventDefault()}
            items={newTabMenuItems}
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 shrink-0 focus-visible:ring-inset data-[state=open]:bg-surface-muted"
                aria-label={t('picker.openButton')}
                title={t('picker.openButton')}
                disabled={isOpening}
              >
                <Plus aria-hidden className="size-4" />
              </Button>
            }
          />
        </div>
      ) : (
        <div className="min-w-0 flex-1" />
      )}
    </header>
  );
}
