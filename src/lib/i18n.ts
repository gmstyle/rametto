import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import en from '@/locales/en.json';
import es from '@/locales/es.json';
import fr from '@/locales/fr.json';
import it from '@/locales/it.json';

/** Locales bundled with the application. */
export const supportedLocales = ['en', 'it', 'es', 'fr'] as const;

/** A supported UI language tag. */
export type Locale = (typeof supportedLocales)[number];

/** Chooses a supported locale from a system or user language tag. */
export function detectLocale(language?: string): Locale {
  const candidate = (
    language ?? (typeof navigator === 'undefined' ? 'en' : (navigator.language ?? 'en'))
  ).toLowerCase();
  if (candidate.startsWith('it')) {
    return 'it';
  }
  if (candidate.startsWith('es')) {
    return 'es';
  }
  if (candidate.startsWith('fr')) {
    return 'fr';
  }
  return 'en';
}

/** Shared i18next instance used by React and non-React code. */
export const i18n = i18next.createInstance();

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    it: { translation: it },
    es: { translation: es },
    fr: { translation: fr },
  },
  lng: detectLocale(),
  fallbackLng: 'en',
  supportedLngs: [...supportedLocales],
  interpolation: { escapeValue: false },
  returnNull: false,
  initAsync: false,
});

export default i18n;
