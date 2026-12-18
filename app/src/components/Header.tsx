import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { href, type Route } from '../router';
import { ConnectButton } from './ConnectButton';
import { LangSelect } from './LangSelect';
import { Logo } from './Logo';
import { hasVerifiedContracts } from './Network';

export function Header({ route }: { route: Route }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const section = route.name === 'home' ? route.section : undefined;
  useEffect(() => {
    setOpen(false);
  }, [section, route.name]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('click', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('click', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return (
    <header className="header no-print">
      <div className="wrap header-in">
        <a href={href.home} className="logo-link" onClick={() => window.scrollTo(0, 0)}>
          <Logo tagline={false} />
        </a>
        <nav className={open ? 'nav expanded' : 'nav'} id="navigation">
          {(['how', 'security', 'networks'] as const).map((id) => (
            <a key={id} href={href.section(id)}
              onClick={(e) => {
                if (route.name !== 'home' || e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                document.getElementById(id)?.scrollIntoView();
              }}>
              {t(id === 'how' ? 'how_title' : id === 'networks' && hasVerifiedContracts ? 'contracts' : id)}
            </a>
          ))}
          {route.name !== 'home' && (
            <a href={href.create} aria-current={route.name === 'create' ? 'page' : undefined}>{t('nav_create')}</a>
          )}
          <a href={href.vaults()} aria-current={route.name === 'vaults' ? 'page' : undefined}>{t('nav_vaults')}</a>
        </nav>
        <div className="header-end">
          <LangSelect />
          <ConnectButton />
          <button className="nav-toggle icon-btn" type="button" aria-label={t('menu')} aria-expanded={open}
            aria-controls="navigation" onClick={(e) => { e.stopPropagation(); setOpen(!open); }}>
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
    </header>
  );
}
