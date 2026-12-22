// Runs in Node during the build (scripts/static-pages.mjs), never in the browser.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { WagmiProvider } from 'wagmi';
import { App, pageTitle } from './App';
import { config } from './config';
import { I18nProvider, LANGS, loadDict } from './i18n';
import { dirOf } from './i18n/langs';
import { Create } from './pages/Create';
import { Home } from './pages/Home';
import { Vaults } from './pages/Vaults';
import { links } from './router';

const PAGES = [
  { name: 'home', page: <Home /> },
  { name: 'create', page: <Create /> },
  { name: 'vaults', page: <Vaults /> },
] as const;

/** Every page that search engines may list, in every language, without a wallet or any network data. */
export async function renderPages() {
  const pages = [];
  for (const { id: lang } of LANGS) {
    const dict = await loadDict(lang);
    for (const { name, page } of PAGES) {
      const path = links('', lang).to({ name });
      const root = '../'.repeat(path.split('/').length - 1) || './';
      const html = renderToString(
        <WagmiProvider config={config} reconnectOnMount={false}>
          <QueryClientProvider client={new QueryClient()}>
            <I18nProvider lang={lang} dict={dict} root={root} setLang={() => {}}>
              <App route={{ name }}>{page}</App>
            </I18nProvider>
          </QueryClientProvider>
        </WagmiProvider>,
      );
      pages.push({
        name,
        lang,
        path,
        root,
        html,
        dir: dirOf(lang),
        title: pageTitle(dict, { name }),
        description: dict[`meta_${name}_desc`],
        needsJs: dict.needs_js,
      });
    }
  }
  return pages;
}
