import { type Address, getAddress, isAddress } from 'viem';
import { isLang, type Lang } from './i18n/langs.ts';

/**
 * Two kinds of addresses, both served by any IPFS gateway or ENS (.eth.limo) without server rewrites:
 * - Pages that search engines may list are real folders, one per language: `create/`, `ar/`, `ar/create/`.
 *   The build writes an index.html in each of them (scripts/static-pages.mjs).
 * - Everything about one vault or one wallet stays behind `#`: the browser never sends that part to the gateway.
 *
 * `#/v/<chain>/<vault>` is printed in heirs' letters, calendar reminders and Telegram messages.
 * It must open from the home page for ever, as must the older `#/create`, `#/vaults` and `?lang=xx` links.
 */
const SECTIONS = ['how', 'security', 'networks'] as const;
export type Section = (typeof SECTIONS)[number];

export type Route =
  | { name: 'home'; section?: Section }
  | { name: 'create' }
  | { name: 'vaults'; who?: string }
  | { name: 'vault'; chainId: number; address: Address }
  | { name: 'letter'; chainId: number; address: Address; heir?: Address }
  | { name: 'notfound' };

export const vaultHash = (chainId: number, address: string) => `#/v/${chainId}/${address}`;

/** Links of the site in one language. `root` is the folder of the site, relative or absolute, with its final slash. */
export function links(root: string, lang: Lang) {
  const home = lang === 'en' ? root : `${root}${lang}/`;
  const href = {
    home,
    section: (id: Section) => `${home}#${id}`,
    create: `${home}create/`,
    vaults: (who?: string) => `${home}vaults/${who ? `#who=${encodeURIComponent(who)}` : ''}`,
    vault: (chainId: number, address: string) => home + vaultHash(chainId, address),
    letter: (chainId: number, address: string, heir?: string) =>
      `${home}${vaultHash(chainId, address)}/letter${heir ? `?heir=${heir}` : ''}`,
    to(route: Route): string {
      switch (route.name) {
        case 'home':
          return route.section ? href.section(route.section) : home;
        case 'create':
          return href.create;
        case 'vaults':
          return href.vaults(route.who);
        case 'vault':
          return href.vault(route.chainId, route.address);
        case 'letter':
          return href.letter(route.chainId, route.address, route.heir);
        case 'notfound':
          return home;
      }
    },
  };
  return href;
}
export type Links = ReturnType<typeof links>;

function parse(parts: string[], params: URLSearchParams): Route {
  if (parts.length === 0) {
    const section = params.get('section');
    return { name: 'home', section: SECTIONS.find((id) => id === section) };
  }
  if (parts[0] === 'create' && parts.length === 1) return { name: 'create' };
  if (parts[0] === 'vaults' && parts.length === 1) return { name: 'vaults', who: params.get('who') ?? undefined };
  if (parts[0] === 'v' && parts.length >= 3) {
    const chainId = Number(parts[1]);
    const addr = parts[2] ?? '';
    if (!Number.isInteger(chainId) || !isAddress(addr)) return { name: 'notfound' };
    const address = getAddress(addr);
    if (parts.length === 3) return { name: 'vault', chainId, address };
    if (parts.length === 4 && parts[3] === 'letter') {
      const heir = params.get('heir');
      return { name: 'letter', chainId, address, heir: heir && isAddress(heir) ? getAddress(heir) : undefined };
    }
  }
  return { name: 'notfound' };
}

/** Reads an address of the site. `lang` is set only when the address itself names a language. */
export function readUrl(url: URL, root: URL): { lang?: Lang; route: Route } {
  const parts = url.pathname.slice(root.pathname.length).split('/').filter((p) => p && p !== 'index.html');
  const folder = isLang(parts[0]) ? parts[0] : undefined;
  if (folder) parts.shift();

  const hash = url.hash.slice(1);
  const [path = '', query = ''] = hash.split('?');
  const inHash = hash.startsWith('/');
  const params = new URLSearchParams(inHash ? query : hash);
  const asked = params.get('lang') ?? url.searchParams.get('lang');
  const lang = isLang(asked) ? asked : folder;

  if (inHash) return { lang, route: parse(path.split('/').filter(Boolean), params) };
  if (parts[0] === 'v') return { lang, route: { name: 'notfound' } };
  const route = parse(parts, params);
  return { lang, route: route.name === 'home' ? { name: 'home', section: SECTIONS.find((id) => id === hash) } : route };
}

/** The current address of what `url` shows: turns older links into their page and keeps unrelated parameters. */
export function tidyUrl(url: URL, root: URL, lang: Lang, route: Route): string {
  if (route.name === 'notfound') return url.href;
  const tidy = new URL(links(root.href, lang).to(route));
  for (const [key, value] of url.searchParams) if (key !== 'lang') tidy.searchParams.append(key, value);
  return tidy.href;
}

/** Opens another page of the site without reloading it (main.tsx listens to `popstate`). */
export function navigate(to: string) {
  window.history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
