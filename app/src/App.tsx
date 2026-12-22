import type { ReactNode } from 'react';
import { BRAND } from './brand';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { Panel } from './components/ui';
import { type Dict, useI18n } from './i18n';
import type { Route } from './router';

export function pageTitle(dict: Dict, route: Route): string {
  switch (route.name) {
    case 'home':
      return dict.meta_home_title;
    case 'create':
      return dict.meta_create_title;
    case 'vaults':
      return dict.meta_vaults_title;
    default:
      return `${BRAND} | ${dict.brand_tagline}`;
  }
}

export function NotFound() {
  const { t, href } = useI18n();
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

/** Shared by the browser (main.tsx) and the pages written by the build (prerender.tsx). */
export function App({ route, children }: { route: Route; children: ReactNode }) {
  return (
    <>
      <Header route={route} />
      <main>{children}</main>
      <Footer route={route} />
    </>
  );
}
