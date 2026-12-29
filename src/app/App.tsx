import { QueryClientProvider } from '@tanstack/react-query';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { FolderOpen, Moon, Plus, Settings, Sun, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { RamettoLogo } from '@/components/RamettoLogo';
import { StartupSplash } from '@/components/StartupSplash';
import { Button } from '@/components/ui/button';
import { Popover } from '@/components/ui/popover';
import { Select } from '@/components/ui/select';
import { Tooltip, TooltipProvider } from '@/components/ui/tooltip';
import { DiagnosticsDialog } from '@/features/diagnostics/DiagnosticsDialog';
import { EngineStatus } from '@/features/engine-status/EngineStatus';
import { FooterStatus } from '@/features/repositories/FooterStatus';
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
import { PreferencesProvider } from '@/features/settings/preferences';
import { usePreferences } from '@/features/settings/use-preferences';
import { COLOR_PALETTES } from '@/features/theme/use-theme';
import type { DensityDto, RepositoryDto, ThemePreferenceDto, UiLocaleDto } from '@/lib/bindings';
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
  const skipInitialSessionSave = useRef(true);
  const windowShownRef = useRef(false);
  const bootReady = preferences.loaded && sessionReady;
  const activeRepository = tabs.find((tab) => tab.repoId === activeRepoId) ?? null;
  const opener = useOpenRepository({ onOpened: openTab });
  const isDraggingOver = useDragDropOpen((path) => opener.openPath(rawPathFromString(path)));
  const isDark = preferences.resolvedTheme === 'dark';
  const themeActionLabel = isDark ? t('theme.switchToLight') : t('theme.switchToDark');
  const density = preferences.preferences.density ?? 'comfortable';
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

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) {
        return;
      }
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
      const key = event.key.toLowerCase();
      if (key === 'o') {
        event.preventDefault();
        void opener.pickAndOpen(t('picker.dialogTitle'));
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

  return (
    <PreferencesProvider value={preferences}>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
          <div className="flex shrink-0 items-center gap-2">
            <RamettoLogo className="size-6" />
            <span className="text-sm font-semibold tracking-tight">{t('app.name')}</span>
          </div>

          {tabs.length > 0 ? (
            <div
              role="tablist"
              aria-label={t('tabs.label')}
              className="r-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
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
              <Tooltip content={t('picker.openButton')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  aria-label={t('picker.openButton')}
                  disabled={opener.isPending}
                  onClick={() => void opener.pickAndOpen(t('picker.dialogTitle'))}
                >
                  <Plus aria-hidden className="size-4" />
                </Button>
              </Tooltip>
            </div>
          ) : (
            <div className="min-w-0 flex-1" />
          )}

          <div className="flex shrink-0 items-center gap-1">
            <Popover
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={t('settings.button')}
                  title={t('settings.button')}
                >
                  <Settings aria-hidden className="size-4" />
                </Button>
              }
              className="w-68"
            >
              <div className="flex flex-col gap-3 text-xs">
                <p className="font-semibold text-muted-foreground">{t('settings.title')}</p>
                <label className="flex flex-col gap-1">
                  <span>{t('settings.theme')}</span>
                  <Select
                    aria-label={t('settings.theme')}
                    value={preferences.preferences.theme ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      preferences.setTheme(value === '' ? null : (value as ThemePreferenceDto));
                    }}
                  >
                    <option value="">{t('settings.themeSystem')}</option>
                    <option value="light">{t('settings.themeLight')}</option>
                    <option value="dark">{t('settings.themeDark')}</option>
                  </Select>
                </label>

                <div className="flex flex-col gap-1.5">
                  <span>{t('settings.palette')}</span>
                  <div className="flex flex-wrap gap-1">
                    {COLOR_PALETTES.map((palette) => {
                      const selected = activePalette === palette.id;
                      return (
                        <button
                          key={palette.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => preferences.setPalette(palette.id)}
                          className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors ${
                            selected
                              ? 'border-primary bg-accent font-medium text-accent-foreground'
                              : 'border-border bg-surface text-foreground hover:bg-surface-muted'
                          }`}
                        >
                          <span
                            aria-hidden
                            className="size-2.5 rounded-full"
                            style={{ backgroundColor: palette.swatch }}
                          />
                          <span>{t(`settings.palettes.${palette.id}`)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="flex flex-col gap-1">
                  <span>{t('settings.density')}</span>
                  <Select
                    aria-label={t('settings.density')}
                    value={density}
                    onChange={(event) => preferences.setDensity(event.target.value as DensityDto)}
                  >
                    <option value="compact">{t('settings.densityCompact')}</option>
                    <option value="comfortable">{t('settings.densityComfortable')}</option>
                  </Select>
                </label>

                <label className="flex flex-col gap-1">
                  <span>{t('settings.language')}</span>
                  <Select
                    aria-label={t('settings.language')}
                    value={preferences.preferences.locale ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      preferences.setLocale(value === '' ? null : (value as UiLocaleDto));
                    }}
                  >
                    <option value="">{t('settings.languageSystem')}</option>
                    <option value="en">{t('settings.languageEn')}</option>
                    <option value="it">{t('settings.languageIt')}</option>
                    <option value="es">{t('settings.languageEs')}</option>
                    <option value="fr">{t('settings.languageFr')}</option>
                  </Select>
                </label>

                <div className="border-t border-border pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 w-full justify-center text-xs"
                    onClick={() => setDiagnosticsOpen(true)}
                  >
                    {t('settings.diagnosticsButton')}
                  </Button>
                </div>
              </div>
            </Popover>
          </div>
        </header>

        <DiagnosticsDialog open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen} />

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
        {preferences.saveError ? (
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
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <RepositoryPicker onOpened={openTab} />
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
