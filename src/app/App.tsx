import { QueryClientProvider } from '@tanstack/react-query';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { CircleHelp, Download, ExternalLink, FolderOpen, RotateCw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { StartupSplash } from '@/components/StartupSplash';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipProvider } from '@/components/ui/tooltip';
import { DiagnosticsDialog } from '@/features/diagnostics/DiagnosticsDialog';
import { useAppUpdates } from '@/features/diagnostics/use-updates';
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
import type { RawPathDto, RepositoryDto } from '@/lib/bindings';
import type { CommandMessageKey } from '@/lib/errors';

import { AppHeader } from './AppHeader';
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
  const [repoSettingsOpen, setRepoSettingsOpen] = useState(false);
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
  const updates = useAppUpdates({
    autoCheckEnabled: preferences.preferences.checkForUpdates === true,
    preferencesLoaded: preferences.loaded,
  });
  const isDraggingOver = useDragDropOpen((path) => opener.openPath(rawPathFromString(path)));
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
    if (repoId === activeRepoId) {
      setRepoSettingsOpen(false);
    }
    void closeRepository(repoId).catch(() => undefined);
  };

  const handleOpenPathInTab = (path: RawPathDto) => {
    const existing = tabs.find((tab) => tab.root.display === path.display);
    if (existing) {
      activateTab(existing.repoId);
      return;
    }
    opener.openPath(path);
  };

  const handleCheckForUpdates = () => {
    setDiagnosticsOpen(true);
    void updates.checkForUpdates();
  };

  const showUpdateBanner =
    updates.status?.status === 'available' && !updates.bannerDismissed && !diagnosticsOpen;
  const updateBannerPercent =
    updates.progress?.totalBytes && updates.progress.totalBytes > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round((updates.progress.downloadedBytes / updates.progress.totalBytes) * 100),
          ),
        )
      : null;

  if (!bootReady) {
    return (
      <PreferencesProvider value={preferences}>
        <StartupSplash stage={!preferences.loaded ? 'preferences' : 'session'} />
      </PreferencesProvider>
    );
  }

  const anyGlobalDialogOpen =
    settingsOpen || shortcutsOpen || aboutOpen || diagnosticsOpen || cloneOpen || initOpen;

  return (
    <PreferencesProvider value={preferences}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <AppHeader
          tabs={tabs}
          activeRepoId={activeRepoId}
          isOpening={opener.isPending}
          onActivateTab={activateTab}
          onCloseTab={handleCloseTab}
          onOpenRepository={() => void opener.pickAndOpen(t('picker.dialogTitle'))}
          onCloneRepository={() => setCloneOpen(true)}
          onInitRepository={() => setInitOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenRepoSettings={() => setRepoSettingsOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
          onCheckForUpdates={handleCheckForUpdates}
          onOpenAbout={() => setAboutOpen(true)}
          onQuit={handleQuit}
        />

        {showUpdateBanner && updates.status ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-primary/25 bg-accent/60 px-4 py-1.5 text-xs text-foreground"
          >
            <span className="font-medium">
              {updates.installed
                ? t('updates.installedReady')
                : updates.installing
                  ? updates.progress?.stage === 'installing'
                    ? t('updates.installing')
                    : updateBannerPercent !== null
                      ? t('updates.downloading', { percent: updateBannerPercent })
                      : t('updates.downloadingBytes', {
                          downloaded: `${((updates.progress?.downloadedBytes ?? 0) / (1024 * 1024)).toFixed(1)} MB`,
                        })
                  : t('updates.available', {
                      latest: updates.status.latestVersion ?? '',
                      current: updates.status.currentVersion,
                    })}
            </span>
            <div className="flex items-center gap-1.5">
              {updates.installed ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => void updates.restartToUpdate()}
                >
                  <RotateCw aria-hidden className="size-3" />
                  {t('updates.restartToUpdate')}
                </Button>
              ) : updates.installing ? null : updates.status.canAutoUpdate ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => void updates.installUpdate()}
                >
                  <Download aria-hidden className="size-3" />
                  {t('updates.downloadAndInstall')}
                </Button>
              ) : updates.status.releaseUrl ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => void updates.openReleasePage()}
                >
                  <ExternalLink aria-hidden className="size-3" />
                  {t('updates.openRelease')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={() => setDiagnosticsOpen(true)}
              >
                {t('updates.details')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 text-muted-foreground hover:text-foreground"
                aria-label={t('updates.dismiss')}
                onClick={updates.dismissBanner}
              >
                <X aria-hidden className="size-3.5" />
              </Button>
            </div>
          </div>
        ) : null}

        <SettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
        />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />
        <DiagnosticsDialog
          open={diagnosticsOpen}
          onOpenChange={setDiagnosticsOpen}
          updates={updates}
        />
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
              onOpenRepository={() => void opener.pickAndOpen(t('picker.dialogTitle'))}
              onCloneRepository={() => setCloneOpen(true)}
              onInitRepository={() => setInitOpen(true)}
              paletteOpen={paletteOpen}
              onPaletteOpenChange={setPaletteOpen}
              repoSettingsOpen={repoSettingsOpen}
              onRepoSettingsOpenChange={setRepoSettingsOpen}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              onCheckForUpdates={handleCheckForUpdates}
              onOpenPathInTab={handleOpenPathInTab}
              globalDialogOpen={anyGlobalDialogOpen}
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

        {activeRepository ? (
          <footer className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border bg-surface px-3 text-[0.6875rem]">
            <FooterStatus repository={activeRepository} />
            <Tooltip content={t('shortcuts.title')} side="top">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
                aria-label={t('shortcuts.title')}
                onClick={() => setShortcutsOpen(true)}
              >
                <CircleHelp aria-hidden className="size-3.5" />
              </Button>
            </Tooltip>
          </footer>
        ) : null}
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
