import { type ReactNode, StrictMode, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WagmiProvider } from 'wagmi';
// Self-hosted fonts (no third-party requests). Each script downloads only when a page needs it.
import '@fontsource-variable/source-serif-4/opsz.css';
import '@fontsource-variable/source-serif-4/opsz-italic.css';
import '@fontsource-variable/ibm-plex-sans/wght.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import '@fontsource/ibm-plex-sans-devanagari/400.css';
import '@fontsource/ibm-plex-sans-devanagari/600.css';
import '@fontsource/ibm-plex-sans-thai/400.css';
import '@fontsource/ibm-plex-sans-thai/600.css';
import '@fontsource-variable/noto-nastaliq-urdu/wght.css';
import { App, NotFound, pageTitle } from './App';
import { config } from './config';
import { type Dict, I18nProvider, type Lang, loadDict } from './i18n';
import { chooseLang, dirOf, LANG_KEY } from './i18n/langs';
import { links, navigate, readUrl, type Route, tidyUrl } from './router';
import { ROOT } from './site';
import { Panel } from './components/ui';
import { Home } from './pages/Home';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

async function loadPage(route: Route): Promise<ReactNode> {
  switch (route.name) {
    case 'home':
      return <Home section={route.section} />;
    case 'create': {
      const { Create } = await import('./pages/Create');
      return <Create />;
    }
    case 'vaults': {
      const { Vaults } = await import('./pages/Vaults');
      return <Vaults who={route.who} />;
    }
    case 'vault': {
      const { VaultPage } = await import('./pages/Vault');
      return <VaultPage key={`${route.chainId}-${route.address}`} chainId={route.chainId} address={route.address} />;
    }
    case 'letter': {
      const { LetterPage } = await import('./pages/Letter');
      return <LetterPage key={`${route.chainId}-${route.address}-${route.heir ?? ''}`} chainId={route.chainId} address={route.address} heir={route.heir} />;
    }
    case 'notfound':
      return <NotFound />;
  }
}

type View = { lang: Lang; dict: Dict; route: Route; page: ReactNode };

/** Texts and code are loaded before the screen changes, so a page never appears empty or half-translated. */
async function loadView(lang: Lang, route: Route): Promise<View> {
  const [dict, page] = await Promise.all([loadDict(lang), loadPage(route)]);
  return { lang, dict, route, page };
}

function describe({ lang, dict, route }: View) {
  document.documentElement.lang = lang;
  document.documentElement.dir = dirOf(lang);
  document.title = pageTitle(dict, route);
}

function Site({ first }: { first: View }) {
  const [view, setView] = useState(first);
  useLayoutEffect(() => describe(view), [view]);

  const { follow, setLang } = useMemo(() => {
    let latest = 0;
    let chosen: Lang | undefined;
    /** Shows what the address bar says. */
    async function follow(scroll = true) {
      const turn = ++latest;
      const url = new URL(window.location.href);
      const { lang: named = 'en', route } = readUrl(url, ROOT);
      // An older link with ?lang= decides. Otherwise, going back must not undo a language picked in the meantime.
      if (/[?&]lang=/.test(url.href)) chosen = named;
      const lang = chosen ?? named;
      const tidy = tidyUrl(url, ROOT, lang, route);
      if (tidy !== url.href) window.history.replaceState(null, '', tidy);
      try {
        const next = await loadView(lang, route);
        if (turn !== latest) return;
        setView(next);
        if (scroll && !(route.name === 'home' && route.section)) window.scrollTo(0, 0);
      } catch {
        // Usually a file of an older release, no longer served after an update: load the page itself.
        if (turn === latest) window.location.reload();
      }
    }
    function setLang(lang: Lang) {
      chosen = lang;
      try {
        localStorage.setItem(LANG_KEY, lang);
      } catch {
        // Storage can be blocked: the address still carries the language.
      }
      const { route } = readUrl(new URL(window.location.href), ROOT);
      window.history.replaceState(null, '', links(ROOT.href, lang).to(route));
      void follow(false);
    }
    return { follow, setLang };
  }, []);

  useEffect(() => {
    const onMove = () => void follow();
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest('a') : null;
      if (!a?.href || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (a.target || a.hasAttribute('download')) return;
      const to = new URL(a.href);
      if (to.origin !== ROOT.origin || !to.pathname.startsWith(ROOT.pathname)) return;
      // The browser itself moves within a page. Without a "#", it would reload the page instead.
      if (to.pathname === window.location.pathname && to.hash) return;
      if (readUrl(to, ROOT).route.name === 'notfound') return;
      e.preventDefault();
      if (to.href === window.location.href) window.scrollTo(0, 0);
      else navigate(to.href);
    };
    window.addEventListener('popstate', onMove);
    window.addEventListener('hashchange', onMove);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('popstate', onMove);
      window.removeEventListener('hashchange', onMove);
      document.removeEventListener('click', onClick);
    };
  }, [follow]);

  return (
    <I18nProvider lang={view.lang} dict={view.dict} root={ROOT.href} setLang={setLang}>
      <App route={view.route}>{view.page}</App>
    </I18nProvider>
  );
}

/**
 * Anti-clickjacking. A hostile page could load the app in an invisible frame and trick the user into
 * clicking "claim", "withdraw" or "set heirs". frame-ancestors cannot be set from a <meta> tag and IPFS
 * gateways send no headers, so a framed copy shows only a link that opens the app in its own tab.
 * The page written by the build may show first: it is plain text and links, and none of its buttons work.
 */
function Framed() {
  return (
    <main className="wrap page">
      <Panel>
        <a href={window.location.href} target="_blank" rel="noopener noreferrer" dir="ltr">
          Eredo ↗ {window.location.href}
        </a>
      </Panel>
    </main>
  );
}

async function start() {
  // Rendering replaces the page written by the build, which stays visible if the app cannot load.
  const mount = (app: ReactNode) => flushSync(() => createRoot(document.getElementById('root')!).render(app));
  if (window.self !== window.top) return mount(<Framed />);

  let saved: string | null = null;
  try {
    saved = localStorage.getItem(LANG_KEY);
  } catch {
    // Storage can be blocked (privacy settings, some in-app browsers): the page must still load.
  }
  const url = new URL(window.location.href);
  const { lang: asked, route } = readUrl(url, ROOT);
  const wanted = chooseLang(asked, saved, navigator.languages ?? [navigator.language]);
  const first = await loadView(wanted, route).catch(() => loadView('en', route));
  const tidy = tidyUrl(url, ROOT, first.lang, route);
  if (tidy !== url.href) window.history.replaceState(null, '', tidy);
  describe(first);
  const page = document.documentElement.classList;
  if (!page.contains('booting') && document.getElementById('root')!.hasChildNodes()) page.add('shown');
  mount(
    <StrictMode>
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <Site first={first} />
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>,
  );
}

// "booting" hides the static page while another one loads (see BOOT in scripts/static-pages.mjs).
void start().finally(() => document.documentElement.classList.remove('booting'));
