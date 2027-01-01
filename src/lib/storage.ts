/** Safe `localStorage` read that returns `null` when unavailable or blocked. */
export function readStorageItem(key: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Safe `localStorage` write that ignores quota or privacy-mode errors. */
export function writeStorageItem(key: string, value: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore storage quota or privacy-mode failures */
  }
}

/** Safe `localStorage` removal that ignores unavailable storage errors. */
export function removeStorageItem(key: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore storage quota or privacy-mode failures */
  }
}
