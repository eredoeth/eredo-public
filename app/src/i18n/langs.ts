/**
 * Languages of the countries with the most crypto users (Chainalysis adoption index),
 * plus Arabic and French. English is the default; the others load on demand.
 * No imports here: the build and the tests read this file too.
 */
export const LANGS = [
  { id: 'en', name: 'English', locale: 'en-US' },
  { id: 'ar', name: 'العربية', locale: 'ar-u-nu-latn' },
  { id: 'zh', name: '简体中文', locale: 'zh-CN' },
  { id: 'fr', name: 'Français', locale: 'fr-FR' },
  { id: 'hi', name: 'हिन्दी', locale: 'hi-IN' },
  { id: 'id', name: 'Bahasa Indonesia', locale: 'id-ID' },
  { id: 'ko', name: '한국어', locale: 'ko-KR' },
  { id: 'pt', name: 'Português', locale: 'pt-BR' },
  { id: 'ru', name: 'Русский', locale: 'ru-RU' },
  { id: 'es', name: 'Español', locale: 'es-419' },
  { id: 'th', name: 'ไทย', locale: 'th-TH-u-ca-gregory' },
  { id: 'tr', name: 'Türkçe', locale: 'tr-TR' },
  { id: 'uk', name: 'Українська', locale: 'uk-UA' },
  { id: 'ur', name: 'اردو', locale: 'ur-PK' },
  { id: 'vi', name: 'Tiếng Việt', locale: 'vi-VN' },
] as const;

export type Lang = (typeof LANGS)[number]['id'];

export const LANG_KEY = 'eredo:lang';
export const isLang = (v: unknown): v is Lang => LANGS.some((l) => l.id === v);
export const dirOf = (lang: Lang) => (lang === 'ar' || lang === 'ur' ? 'rtl' : 'ltr');

/** The language named by the address wins, then the saved choice, the browser's preference and English. */
export function chooseLang(asked: Lang | undefined, saved: string | null, browser: readonly string[]): Lang {
  return asked ?? (isLang(saved) ? saved : browser.map((l) => l.split('-')[0]).find(isLang)) ?? 'en';
}
