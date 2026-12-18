import { supportedChains } from '../config';
import { useI18n } from '../i18n';
import { Logo } from './Logo';
import { publicRepo } from '../lib/publication';
import { href } from '../router';
import { hasVerifiedContracts } from './Network';

export function Footer() {
  const { t } = useI18n();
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
            <a className="footer-contracts" href={href.section('networks')}
              onClick={() => {
                if (location.hash === href.section('networks')) document.getElementById('networks')?.scrollIntoView();
              }}>
              {t('verified_contracts')}
            </a>
          )}
        </div>
        <div>
          <h4>{t('beta')}</h4>
          <p>{t('disclaimer')}</p>
        </div>
      </div>
    </footer>
  );
}
