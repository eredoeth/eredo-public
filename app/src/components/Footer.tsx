import { supportedChains } from '../config';
import { LANGS, useI18n } from '../i18n';
import { Logo } from './Logo';
import { publicRepo } from '../lib/publication';
import { links, type Route } from '../router';
import { hasVerifiedContracts } from './Network';

export function Footer({ route }: { route: Route }) {
  const { t, href, lang, setLang, file } = useI18n();
  return (
    <footer className="footer no-print">
      <div className="wrap footer-in">
        <div className="footer-about">
          <Logo tone="paper" />
          <p>{t('footer_about')}</p>
          <div className="footer-sources">
            <a href={publicRepo} dir="ltr" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
            <a href={publicRepo + '/blob/main/IPFS.md'} dir="ltr" target="_blank" rel="noopener noreferrer">IPFS · CID ↗</a>
          </div>
        </div>
        <div>
          <h4>{t('networks')}</h4>
          {supportedChains.map((c) => (
            <p key={c.id}>{c.name}</p>
          ))}
          {hasVerifiedContracts && (
            <a className="footer-contracts" href={href.section('networks')}>{t('verified_contracts')}</a>
          )}
        </div>
        <div>
          <h4>{t('beta')}</h4>
          <p>{t('disclaimer')}</p>
        </div>
        {/* Plain links: search engines cannot use the language menu of the header. */}
        <nav className="footer-langs" aria-label={t('language')}>
          {LANGS.map(({ id, name }) => (
            <a key={id} href={links(file(''), id).to(route)} lang={id} hrefLang={id} aria-current={id === lang ? 'true' : undefined}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                setLang(id);
              }}>
              {name}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}
