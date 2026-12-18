import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { BRAND } from '../brand';
import en, { type Dict, type Key } from './en';

export type { Key };

/**
 * Languages of the countries with the most crypto users (Chainalysis adoption index),
 * plus Arabic and French. English is the default; the others load on demand.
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
const RTL: readonly Lang[] = ['ar', 'ur'];

const loaders: Record<Exclude<Lang, 'en'>, () => Promise<{ default: Dict }>> = {
  ar: () => import('./ar'),
  zh: () => import('./zh'),
  fr: () => import('./fr'),
  hi: () => import('./hi'),
  id: () => import('./id'),
  ko: () => import('./ko'),
  pt: () => import('./pt'),
  ru: () => import('./ru'),
  es: () => import('./es'),
  th: () => import('./th'),
  tr: () => import('./tr'),
  uk: () => import('./uk'),
  ur: () => import('./ur'),
  vi: () => import('./vi'),
};

const STORAGE_KEY = 'eredo:lang';
const isLang = (v: unknown): v is Lang => LANGS.some((l) => l.id === v);

/** `?lang=xx` in the URL wins (inside the hash for our routes, or before it), then the saved choice, browser preference and English. */
function initialLang(): Lang {
  const fromUrl = [window.location.hash.split('?')[1], window.location.search]
    .map((query) => new URLSearchParams(query ?? '').get('lang'))
    .find(isLang);
  if (fromUrl) return fromUrl;
  // Storage can be blocked (privacy settings, some in-app browsers): the page must still load.
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLang(saved)) return saved;
  } catch {
    // Use the browser language without persistent storage.
  }
  return (navigator.languages ?? [navigator.language]).map((l) => l.split('-')[0]).find(isLang) ?? 'en';
}

type Vars = Record<string, string | number>;
type I18n = {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: Key, vars?: Vars) => string;
  locale: string;
  dir: 'rtl' | 'ltr';
};

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [wanted, setWanted] = useState<Lang>(initialLang);
  const [loaded, setLoaded] = useState<{ lang: Lang; dict: Dict }>({ lang: 'en', dict: en });

  useEffect(() => {
    let current = true;
    try {
      localStorage.setItem(STORAGE_KEY, wanted);
    } catch {
      // Keep the choice in memory only.
    }
    if (wanted === 'en') setLoaded({ lang: 'en', dict: en });
    else
      loaders[wanted]()
        .then((m) => current && setLoaded({ lang: wanted, dict: m.default }))
        .catch(() => current && setLoaded({ lang: 'en', dict: en }));
    return () => {
      current = false;
    };
  }, [wanted]);

  // Switch direction only once the new texts are there, so the page never flips half-translated.
  const lang = loaded.lang;
  const dir = RTL.includes(lang) ? 'rtl' : 'ltr';
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
    document.title = `${BRAND} | ${loaded.dict.brand_tagline}`;
  }, [lang, dir, loaded]);

  const value = useMemo<I18n>(
    () => ({
      lang,
      dir,
      setLang: setWanted,
      locale: LANGS.find((l) => l.id === lang)?.locale ?? 'en-US',
      t: (key, vars) => {
        let s = loaded.dict[key] ?? en[key];
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
        return s;
      },
    }),
    [lang, dir, loaded],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside provider');
  return v;
}
