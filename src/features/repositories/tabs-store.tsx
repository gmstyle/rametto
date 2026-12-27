import { useState, type ReactNode } from 'react';

import { TabsStoreContext, createTabsStore, type TabsStore } from './tabs-store-context';

/** Provides one tab store to the application shell. */
export function TabsStoreProvider({ children, store }: { children: ReactNode; store?: TabsStore }) {
  const [fallbackStore] = useState(createTabsStore);
  return (
    <TabsStoreContext.Provider value={store ?? fallbackStore}>{children}</TabsStoreContext.Provider>
  );
}
