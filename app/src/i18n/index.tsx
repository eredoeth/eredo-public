import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { type Links, links } from '../router';
import en, { type Dict, type Key } from './en';
import { dirOf, type Lang, LANGS } from './langs';

export type { Dict, Key, Lang };
export { LANGS };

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

export async function loadDict(lang: Lang): Promise<Dict> {
  return lang === 'en' ? en : (await loaders[lang]()).default;
}

type Vars = Record<string, string | number>;
type I18n = {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: Key, vars?: Vars) => string;
  locale: string;
  dir: 'rtl' | 'ltr';
  /** Links to the pages of the site, in the current language. */
  href: Links;
  /** Address of a file of the `public` folder. */
  file: (name: string) => string;
};

const Ctx = createContext<I18n | null>(null);

/** `root` is the folder of the site: absolute in the browser, relative in the pages written by the build. */
export function I18nProvider({ lang, dict, root, setLang, children }: {
  lang: Lang;
  dict: Dict;
  root: string;
  setLang: (l: Lang) => void;
  children: ReactNode;
}) {
  const value = useMemo<I18n>(
    () => ({
      lang,
      dir: dirOf(lang),
      setLang,
      locale: LANGS.find((l) => l.id === lang)?.locale ?? 'en-US',
      href: links(root, lang),
      file: (name) => root + name,
      t: (key, vars) => {
        let s = dict[key] ?? en[key];
        if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
        return s;
      },
    }),
    [lang, dict, root, setLang],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside provider');
  return v;
}
