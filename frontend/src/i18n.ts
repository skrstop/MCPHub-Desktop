import i18n, { type ResourceKey } from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { languageOption } from './languageOption';

const translations = import.meta.glob<ResourceKey>('../../locales/*.json', {
  eager: true,
  import: 'default',
});

const resources = Object.fromEntries(
  Object.entries(translations).map(([path, translation]) => {
    const code = path.slice(path.lastIndexOf('/') + 1, -'.json'.length);
    return [code, { translation }];
  }),
);

export const fallbackLanguage = 'en';
const supportedLanguages = Object.keys(resources).sort();
const codesByLowercase = new Map(supportedLanguages.map((code) => [code.toLowerCase(), code]));

export const languageOptions = supportedLanguages.map(languageOption);

// 检测偏好不匹配时返回 ''，让后续检测器项（navigator/htmlTag）继续生效。
function matchDetectedLanguage(preference: string): string {
  const normalized = preference.trim().toLowerCase();
  const base = normalized.split('-')[0];
  return codesByLowercase.get(normalized) ?? codesByLowercase.get(base) ?? '';
}

i18n
  // Detect user language
  .use(LanguageDetector)
  // Pass the i18n instance to react-i18next
  .use(initReactI18next)
  // Initialize i18next
  .init({
    resources,
    supportedLngs: supportedLanguages,
    fallbackLng: fallbackLanguage,
    debug: import.meta.env.DEV,

    // Common namespace used for all translations
    defaultNS: 'translation',

    interpolation: {
      escapeValue: false, // React already safe from XSS
    },

    detection: {
      // Order of detection; prioritize localStorage to respect user language choice
      // #1404: navigator (browser locale) should win over the static html
      // lang attribute — the served html lang is a build-time default.
      order: ['localStorage', 'cookie', 'navigator', 'htmlTag'],
      // Cache the language in localStorage
      caches: ['localStorage', 'cookie'],
      convertDetectedLanguage: matchDetectedLanguage,
    },
  });

// T11.10（上游 #1802）：语言切换时同步 <html> 的 lang 与 dir，阿拉伯语启用 RTL。
i18n.on('languageChanged', (lng) => {
  const language = lng ?? fallbackLanguage;
  document.documentElement.lang = language;
  document.documentElement.dir = i18n.dir(language);
});

export default i18n;
