import { QueryClientProvider } from '@tanstack/react-query';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Activity,
  ChevronDown,
  Download,
  FolderOpen,
  FolderPlus,
  Info,
  Keyboard,
  LogOut,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { RamettoLogo } from '@/components/RamettoLogo';
import { StartupSplash } from '@/components/StartupSplash';
import { Button } from '@/components/ui/button';
import { ActionMenu, type MenuEntry } from '@/components/ui/menu';
import { Tooltip, TooltipProvider } from '@/components/ui/tooltip';
import { DiagnosticsDialog } from '@/features/diagnostics/DiagnosticsDialog';
import { EngineStatus } from '@/features/engine-status/EngineStatus';
import { CloneRepositoryDialog } from '@/features/repositories/CloneRepositoryDialog';
import { FooterStatus } from '@/features/repositories/FooterStatus';
import { InitRepositoryDialog } from '@/features/repositories/InitRepositoryDialog';
import { RepositoryPicker } from '@/features/repositories/RepositoryPicker';
import { RepositoryWorkspace } from '@/features/repositories/RepositoryWorkspace';
import {
  closeRepository,
  loadSession,
  openRepository,
  saveSession,
} from '@/features/repositories/api';
import { rawPathFromString } from '@/features/repositories/paths';
import { TabsStoreProvider } from '@/features/repositories/tabs-store';
import { createTabsStore, useTabsStore } from '@/features/repositories/tabs-store-context';
import { useDragDropOpen } from '@/features/repositories/use-drag-drop-open';
import { useFocusRefresh } from '@/features/repositories/use-focus-refresh';
import { useOpenRepository } from '@/features/repositories/use-open-repository';
import { useRepoChangedEvents } from '@/features/repositories/use-repo-changed-events';
import { AboutDialog } from '@/features/settings/AboutDialog';
import { PreferencesProvider } from '@/features/settings/preferences';
import { SettingsDialog } from '@/features/settings/SettingsDialog';
import { ShortcutsDialog } from '@/features/settings/ShortcutsDialog';
import { usePreferences } from '@/features/settings/use-preferences';
import { COLOR_PALETTES } from '@/features/theme/use-theme';
import type { RepositoryDto } from '@/lib/bindings';
import type { CommandMessageKey } from '@/lib/errors';

import { createQueryClient } from './query-client';

/** Debounce before persisting the open tab session. */
export const SESSION_SAVE_DEBOUNCE_MS = 100;

/** Application shell with tabs, repository workspace and status bar. */
function AppShell() {
  const { t } = useTranslation();
  const preferences = usePreferences();
  const tabs = useTabsStore((state) => state.tabs);
  const activeRepoId = useTabsStore((state) => state.activeRepoId);
  const openTab = useTabsStore((state) => state.openTab);
  const activateTab = useTabsStore((state) => state.activateTab);
  const closeTab = useTabsStore((state) => state.closeTab);
  const mergeRestoredTabs = useTabsStore((state) => state.mergeRestoredTabs);
  const [sessionReady, setSessionReady] = useState(false);
  const [restoreSkipped, setRestoreSkipped] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const skipInitialSessionSave = useRef(true);
  const windowShownRef = useRef(false);
  const bootReady = preferences.loaded && sessionReady;
  const activeRepository = tabs.find((tab) => tab.repoId === activeRepoId) ?? null;
  const opener = useOpenRepository({ onOpened: openTab });
  const isDraggingOver = useDragDropOpen((path) => opener.openPath(rawPathFromString(path)));
  const isDark = preferences.resolvedTheme === 'dark';
  const themeActionLabel = isDark ? t('theme.switchToLight') : t('theme.switchToDark');
  const activePalette = preferences.preferences.palette ?? 'cobalt';
  const pickerOpenErrorKey: CommandMessageKey | null = opener.dialogError
    ? 'picker.openFailed'
    : (opener.errorKey ?? null);

  useRepoChangedEvents();
  useFocusRefresh(activeRepository?.repoId ?? null);

  useEffect(() => {
    if (windowShownRef.current || !('__TAURI_INTERNALS__' in window)) {
      return;
    }
    windowShownRef.current = true;
    const currentWindow = getCurrentWindow();
    void currentWindow
      .show()
      .then(() => currentWindow.setFocus())
      .catch((error: unknown) => {
        console.error('failed to show main window:', error);
      });
  }, []);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, [contenteditable="true"]') !== null
      ) {
        return;
      }
      if ((window.getSelection()?.toString().trim().length ?? 0) > 0) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => window.removeEventListener('contextmenu', onContextMenu);
  }, []);

  const handleQuit = () => {
    if ('__TAURI_INTERNALS__' in window) {
      void getCurrentWindow()
        .close()
        .catch((error: unknown) => {
          console.error('failed to close main window:', error);
        });
    }
  };

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      const isEditable =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isEditable) {
        return;
      }
      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'o') {
        event.preventDefault();
        void opener.pickAndOpen(t('picker.dialogTitle'));
      } else if (key === ',') {
        event.preventDefault();
        setSettingsOpen((open) => !open);
      } else if (key === 'q') {
        event.preventDefault();
        handleQuit();
      } else if (key === 'w' && activeRepoId) {
        event.preventDefault();
        closeTab(activeRepoId);
        void closeRepository(activeRepoId).catch(() => undefined);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRepoId, closeTab, opener, t]);

  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      let opened: RepositoryDto[] = [];
      let skipped = false;
      let savedActivePath: string | null = null;
      try {
        const session = await loadSession();
        if (cancelled) {
          return;
        }
        savedActivePath = session.activePath;
        for (const tab of session.tabs) {
          try {
            const repository = await openRepository(rawPathFromString(tab.path));
            if (cancelled) {
              return;
            }
            opened = [...opened, repository];
          } catch {
            skipped = true;
          }
        }
      } catch {
        skipped = false;
      }
      if (cancelled) {
        return;
      }
      mergeRestoredTabs(opened, savedActivePath);
      setRestoreSkipped(skipped);
      setSessionReady(true);
    };
    void restore();
    return () => {
      cancelled = true;
    };
  }, [mergeRestoredTabs]);

  useEffect(() => {
    if (!sessionReady) {
      return;
    }
    if (skipInitialSessionSave.current) {
      skipInitialSessionSave.current = false;
      return;
    }
    const payload = {
      tabs: tabs.map((tab) => ({ path: tab.root.display, name: tab.name })),
      activePath: activeRepository?.root.display ?? null,
    };
    const timer = window.setTimeout(() => {
      void saveSession(payload).catch(() => undefined);
    }, SESSION_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [sessionReady, tabs, activeRepository]);

  const handleCloseTab = (repoId: string) => {
    closeTab(repoId);
    void closeRepository(repoId).catch(() => undefined);
  };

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
      activateTab(nextTab.repoId);
      document.getElementById(`repo-tab-${nextTab.repoId}`)?.focus();
    }
  };

  if (!bootReady) {
    return (
      <PreferencesProvider value={preferences}>
        <StartupSplash stage={!preferences.loaded ? 'preferences' : 'session'} />
      </PreferencesProvider>
    );
  }

  const appMenuItems: MenuEntry[] = [
    {
      kind: 'item',
      key: 'open-repo',
      label: t('menu.openRepository'),
      icon: <FolderOpen aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+O',
      onSelect: () => void opener.pickAndOpen(t('picker.dialogTitle')),
    },
    {
      kind: 'item',
      key: 'clone-repo',
      label: t('menu.cloneRepository'),
      icon: <Download aria-hidden className="size-3.5" />,
      onSelect: () => setCloneOpen(true),
    },
    {
      kind: 'item',
      key: 'init-repo',
      label: t('menu.initRepository'),
      icon: <FolderPlus aria-hidden className="size-3.5" />,
      onSelect: () => setInitOpen(true),
    },
    {
      kind: 'item',
      key: 'close-tab',
      label: t('menu.closeTab'),
      icon: <X aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+W',
      disabled: !activeRepoId,
      onSelect: () => {
        if (activeRepoId) {
          handleCloseTab(activeRepoId);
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
      disabled: !activeRepository,
      onSelect: () => setPaletteOpen(true),
    },
    { kind: 'separator', key: 'sep-app' },
    {
      kind: 'item',
      key: 'settings',
      label: t('menu.settings'),
      icon: <Settings aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+,',
      onSelect: () => setSettingsOpen(true),
    },
    {
      kind: 'item',
      key: 'shortcuts',
      label: t('menu.shortcuts'),
      icon: <Keyboard aria-hidden className="size-3.5" />,
      shortcut: '?',
      onSelect: () => setShortcutsOpen(true),
    },
    {
      kind: 'item',
      key: 'diagnostics',
      label: t('menu.diagnostics'),
      icon: <Activity aria-hidden className="size-3.5" />,
      onSelect: () => setDiagnosticsOpen(true),
    },
    {
      kind: 'item',
      key: 'about',
      label: t('menu.about'),
      icon: <Info aria-hidden className="size-3.5" />,
      onSelect: () => setAboutOpen(true),
    },
    { kind: 'separator', key: 'sep-quit' },
    {
      kind: 'item',
      key: 'quit',
      label: t('menu.quit'),
      icon: <LogOut aria-hidden className="size-3.5" />,
      shortcut: 'Ctrl+Q',
      onSelect: handleQuit,
    },
  ];

  return (
    <PreferencesProvider value={preferences}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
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
                        onClick={() => activateTab(tab.repoId)}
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
                        onClick={() => handleCloseTab(tab.repoId)}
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
                items={[
                  {
                    kind: 'item',
                    key: 'tab-open',
                    label: t('menu.openRepository'),
                    icon: <FolderOpen aria-hidden className="size-3.5" />,
                    shortcut: 'Ctrl+O',
                    onSelect: () => void opener.pickAndOpen(t('picker.dialogTitle')),
                  },
                  {
                    kind: 'item',
                    key: 'tab-clone',
                    label: t('menu.cloneRepository'),
                    icon: <Download aria-hidden className="size-3.5" />,
                    onSelect: () => setCloneOpen(true),
                  },
                  {
                    kind: 'item',
                    key: 'tab-init',
                    label: t('menu.initRepository'),
                    icon: <FolderPlus aria-hidden className="size-3.5" />,
                    onSelect: () => setInitOpen(true),
                  },
                ]}
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0 focus-visible:ring-inset data-[state=open]:bg-surface-muted"
                    aria-label={t('picker.openButton')}
                    title={t('picker.openButton')}
                    disabled={opener.isPending}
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

        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
        <DiagnosticsDialog open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen} />
        <CloneRepositoryDialog open={cloneOpen} onOpenChange={setCloneOpen} onCloned={openTab} />
        <InitRepositoryDialog open={initOpen} onOpenChange={setInitOpen} onInitialized={openTab} />

        {tabs.length > 0 && pickerOpenErrorKey ? (
          <p
            role="alert"
            className="border-b border-border bg-surface px-4 py-1.5 text-xs text-danger"
          >
            {t(pickerOpenErrorKey)}
          </p>
        ) : null}
        {restoreSkipped ? (
          <p
            role="status"
            className="border-b border-border bg-surface px-4 py-1.5 text-xs text-warning"
          >
            {t('session.restoreSkipped')}
          </p>
        ) : null}
        {preferences.saveError && !settingsOpen ? (
          <p
            role="alert"
            className="border-b border-border bg-surface px-4 py-1.5 text-xs text-danger"
          >
            {t('settings.saveError')}
          </p>
        ) : null}

        <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {activeRepository ? (
            <RepositoryWorkspace
              key={activeRepository.repoId}
              repository={activeRepository}
              onClose={() => handleCloseTab(activeRepository.repoId)}
              onOpenRepository={() => void opener.pickAndOpen(t('picker.dialogTitle'))}
              onCloneRepository={() => setCloneOpen(true)}
              onInitRepository={() => setInitOpen(true)}
              paletteOpen={paletteOpen}
              onPaletteOpenChange={setPaletteOpen}
              onOpenShortcuts={() => setShortcutsOpen(true)}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <RepositoryPicker
                onOpened={openTab}
                onClone={() => setCloneOpen(true)}
                onInit={() => setInitOpen(true)}
              />
            </div>
          )}
          {isDraggingOver ? (
            <div
              role="status"
              className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/80 backdrop-blur-xs"
            >
              <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary bg-surface px-8 py-6 text-sm font-medium text-foreground shadow-lg">
                <FolderOpen aria-hidden className="size-6 text-primary" />
                <span>{t('picker.dropOverlay')}</span>
              </div>
            </div>
          ) : null}
        </main>

        <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-surface px-3 text-xs">
          <FooterStatus repository={activeRepository} />
          <div
            className="hidden items-center gap-1 sm:flex"
            role="group"
            aria-label={t('settings.palette')}
          >
            {COLOR_PALETTES.map((palette) => {
              const selected = activePalette === palette.id;
              return (
                <button
                  key={palette.id}
                  type="button"
                  aria-label={t(`settings.palettes.${palette.id}`)}
                  aria-pressed={selected}
                  title={t(`settings.palettes.${palette.id}`)}
                  onClick={() => preferences.setPalette(palette.id)}
                  className={`grid size-4 place-items-center rounded-full border transition-transform hover:scale-110 ${
                    selected ? 'border-primary ring-1 ring-primary/40' : 'border-border'
                  }`}
                >
                  <span
                    aria-hidden
                    className="size-2.5 rounded-full"
                    style={{ backgroundColor: palette.swatch }}
                  />
                </button>
              );
            })}
          </div>
          <Tooltip content={themeActionLabel}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-5 shrink-0"
              aria-label={themeActionLabel}
              onClick={preferences.toggleTheme}
            >
              {isDark ? (
                <Sun aria-hidden className="size-3.5" />
              ) : (
                <Moon aria-hidden className="size-3.5" />
              )}
            </Button>
          </Tooltip>
          <EngineStatus />
        </footer>
      </div>
    </PreferencesProvider>
  );
}

/** Root component that provides shared query, tab and tooltip context. */
export function App() {
  const [queryClient] = useState(createQueryClient);
  const [tabsStore] = useState(createTabsStore);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TabsStoreProvider store={tabsStore}>
          <AppShell />
        </TabsStoreProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
