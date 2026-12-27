import type { ReactNode } from 'react';

import { PreferencesContext, type PreferencesController } from './preferences-context';

/** Provides preference state and actions to the application tree. */
export function PreferencesProvider({
  value,
  children,
}: {
  value: PreferencesController;
  children: ReactNode;
}) {
  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}
