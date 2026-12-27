import { createContext, useContext } from 'react';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { RepositoryDto } from '@/lib/bindings';

export interface TabsState {
  tabs: RepositoryDto[];
  activeRepoId: string | null;
  openTab: (repository: RepositoryDto) => void;
  activateTab: (repoId: string) => void;
  closeTab: (repoId: string) => void;
  setTabs: (tabs: RepositoryDto[], activeRepoId: string | null) => void;
  mergeRestoredTabs: (restored: RepositoryDto[], savedActivePath: string | null) => void;
}

export type TabsStore = StoreApi<TabsState>;

/** Creates an isolated repository tab store, one per application window. */
export function createTabsStore(): TabsStore {
  return createStore<TabsState>()((set) => ({
    tabs: [],
    activeRepoId: null,
    openTab: (repository) =>
      set((state) => {
        const existingIndex = state.tabs.findIndex(
          (tab) =>
            tab.repoId === repository.repoId ||
            tab.root.bytesBase64 === repository.root.bytesBase64,
        );
        if (existingIndex >= 0) {
          return {
            tabs: state.tabs.map((tab, index) => (index === existingIndex ? repository : tab)),
            activeRepoId: repository.repoId,
          };
        }
        return {
          tabs: [...state.tabs, repository],
          activeRepoId: repository.repoId,
        };
      }),
    activateTab: (repoId) =>
      set((state) =>
        state.tabs.some((tab) => tab.repoId === repoId) ? { activeRepoId: repoId } : state,
      ),
    closeTab: (repoId) =>
      set((state) => {
        const index = state.tabs.findIndex((tab) => tab.repoId === repoId);
        if (index < 0) {
          return state;
        }
        const tabs = state.tabs.filter((tab) => tab.repoId !== repoId);
        let activeRepoId = state.activeRepoId;
        if (activeRepoId === repoId) {
          const fallbackIndex = Math.min(index, tabs.length - 1);
          activeRepoId = tabs[fallbackIndex]?.repoId ?? null;
        }
        return { tabs, activeRepoId };
      }),
    setTabs: (tabs, activeRepoId) => set({ tabs, activeRepoId }),
    mergeRestoredTabs: (restored, savedActivePath) =>
      set((state) => {
        const merged: RepositoryDto[] = [];
        const addUnique = (tab: RepositoryDto) => {
          const exists = merged.some(
            (existing) =>
              existing.repoId === tab.repoId || existing.root.bytesBase64 === tab.root.bytesBase64,
          );
          if (!exists) {
            merged.push(tab);
          }
        };
        for (const tab of restored) {
          addUnique(tab);
        }
        for (const tab of state.tabs) {
          addUnique(tab);
        }
        const activeRepoId =
          state.activeRepoId ??
          merged.find((tab) => tab.root.display === savedActivePath)?.repoId ??
          merged[0]?.repoId ??
          null;
        return { tabs: merged, activeRepoId };
      }),
  }));
}

export const TabsStoreContext = createContext<TabsStore | null>(null);

/** Selects derived state from the current window's tab store. */
export function useTabsStore<T>(selector: (state: TabsState) => T): T {
  const store = useContext(TabsStoreContext);
  if (!store) {
    throw new Error('useTabsStore must be used inside TabsStoreProvider');
  }
  return useStore(store, selector);
}
