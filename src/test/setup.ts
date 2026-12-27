import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

import i18n from '@/lib/i18n';

afterEach(async () => {
  cleanup();
  document.documentElement.classList.remove('dark');
  document.documentElement.style.colorScheme = '';
  delete document.documentElement.dataset.density;
  document.documentElement.lang = '';
  await i18n.changeLanguage('en');
});

if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  });
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {
      // No layout in jsdom.
    }

    unobserve() {
      // No layout in jsdom.
    }

    disconnect() {
      // No layout in jsdom.
    }
  }
  globalThis.ResizeObserver = ResizeObserverStub;
}
