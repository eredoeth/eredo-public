import { lazy, StrictMode, Suspense } from 'react';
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
import { config } from './config';
import { I18nProvider, useI18n } from './i18n';
import { href, useRoute } from './router';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { Panel } from './components/ui';
import { Home } from './pages/Home';
import './styles.css';

const Create = lazy(() => import('./pages/Create').then((m) => ({ default: m.Create })));
const Vaults = lazy(() => import('./pages/Vaults').then((m) => ({ default: m.Vaults })));
const VaultPage = lazy(() => import('./pages/Vault').then((m) => ({ default: m.VaultPage })));
const LetterPage = lazy(() => import('./pages/Letter').then((m) => ({ default: m.LetterPage })));

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: 1 } } });

function NotFound() {
  const { t } = useI18n();
  return (
    <div className="wrap page">
      <Panel>
        <p>{t('not_found')}</p>
        <p style={{ marginTop: 12 }}>
          <a href={href.home}>{t('back_home')}</a>
        </p>
      </Panel>
    </div>
  );
}

function App() {
  const route = useRoute();
  const { t } = useI18n();
  let page;
  switch (route.name) {
    case 'home':
      page = <Home section={route.section} />;
      break;
    case 'create':
      page = <Create />;
      break;
    case 'vaults':
      page = <Vaults who={route.who} />;
      break;
    case 'vault':
      page = <VaultPage key={`${route.chainId}-${route.address}`} chainId={route.chainId} address={route.address} />;
      break;
    case 'letter':
      page = <LetterPage key={`${route.chainId}-${route.address}-${route.heir ?? ''}`} chainId={route.chainId} address={route.address} heir={route.heir} />;
      break;
    default:
      page = <NotFound />;
  }
  return (
    <>
      <Header route={route} />
      <main>
        <Suspense fallback={<div className="wrap page" role="status">{t('loading')}</div>}>{page}</Suspense>
      </main>
      <Footer />
    </>
  );
}

/**
 * Anti-clickjacking. A hostile page could load the app in an invisible frame and trick the user into
 * clicking "claim", "withdraw" or "set heirs". frame-ancestors cannot be set from a <meta> tag and IPFS
 * gateways send no headers, so a framed copy shows only a link that opens the app in its own tab.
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

const framed = window.self !== window.top;

createRoot(document.getElementById('root')!).render(
  framed ? (
    <Framed />
  ) : (
    <StrictMode>
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <I18nProvider>
            <App />
          </I18nProvider>
        </QueryClientProvider>
      </WagmiProvider>
    </StrictMode>
  ),
);
