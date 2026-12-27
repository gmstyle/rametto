import { useEffect } from 'react';

import { focusRepository } from './api';

/** Minimum interval between window-focus refresh requests. */
export const FOCUS_REFRESH_THROTTLE_MS = 2_000;

/** Requests a full repository refresh when the window regains focus. */
export function useFocusRefresh(repoId: string | null) {
  useEffect(() => {
    if (!repoId) {
      return;
    }
    let lastRequest = 0;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastRequest < FOCUS_REFRESH_THROTTLE_MS) {
        return;
      }
      lastRequest = now;
      void focusRepository(repoId).catch(() => undefined);
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [repoId]);
}
