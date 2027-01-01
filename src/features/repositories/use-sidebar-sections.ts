import { useState } from 'react';

import { readStorageItem, writeStorageItem } from '@/lib/storage';

const SIDEBAR_SECTIONS_STORAGE_KEY = 'rametto:sidebar-collapsed-sections';

export type SidebarSectionId =
  'localBranch' | 'other' | 'tag' | 'stashes' | 'remotes' | 'worktrees' | 'submodules';

function readCollapsedMap(): Record<string, boolean> {
  const raw = readStorageItem(SIDEBAR_SECTIONS_STORAGE_KEY);
  if (!raw) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'boolean') {
          result[key] = value;
        }
      }
      return result;
    }
    return {};
  } catch {
    return {};
  }
}

function writeCollapsedMap(map: Record<string, boolean>): void {
  writeStorageItem(SIDEBAR_SECTIONS_STORAGE_KEY, JSON.stringify(map));
}

/** Persists collapse/expand state for a single left-sidebar section in `localStorage`. */
export function useSidebarSectionCollapsed(
  sectionId: SidebarSectionId,
  defaultCollapsed = false,
): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    const stored = readCollapsedMap();
    return stored[sectionId] ?? defaultCollapsed;
  });

  const toggle = () => {
    setCollapsed((current) => {
      const next = !current;
      const stored = readCollapsedMap();
      stored[sectionId] = next;
      writeCollapsedMap(stored);
      return next;
    });
  };

  return [collapsed, toggle];
}
