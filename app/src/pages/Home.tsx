import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronDown, CirclePlay, Clock3, KeyRound, ScrollText, Share2, ShieldCheck, UsersRound } from 'lucide-react';
import { DEFAULT_FEE_BPS } from '../brand';
import { DAY, supportedChains, VaultStatus } from '../config';
import { Deed } from '../components/Deed';
import { NetworkIcon, Networks } from '../components/Network';
import { useI18n } from '../i18n';
import { fmtPct } from '../lib/format';
import { href } from '../router';

const SAMPLE_HEIRS = [
  { address: '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', weight: 6000, total: 10_000 },
  { address: '0x90F79bf6EB2c4f870365E785982E1f101E93b906', weight: 4000, total: 10_000 },
];
const pillars = [[1, ShieldCheck], [2, ScrollText], [3, Clock3], [4, UsersRound]] as const;
const liveChains = supportedChains.filter((chain) => chain.id === 1 || chain.id === 8453);
const featuredChains = liveChains.length ? liveChains : supportedChains.slice(0, 1);

function Start() {
  const { t } = useI18n();
  return (
    <a className="btn btn-primary btn-lg" href={href.create}>
      {t('cta_create')} <ArrowRight size={19} className="flip" aria-hidden="true" />
    </a>
  );
}

function ShareSite() {
  const { t, lang } = useI18n();
  const [result, setResult] = useState<'copied' | 'manual'>();
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(undefined), 3000);
    return () => clearTimeout(timer);
  }, [result]);
  // Share only the homepage of this release, including on path-based IPFS gateways.
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('lang', lang);
  async function share() {
    try {
      if (navigator.share) {
        await navigator.share({ title: 'Eredo', text: t('hero_sub'), url: url.href });
        return;
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(url.href);
      setResult('copied');
    } catch {
      setResult('manual');
    }
  }
  return (
    <>
      <button className="btn btn-lg" type="button" onClick={share} aria-live="polite">
        {result === 'copied' ? <Check size={18} /> : <Share2 size={18} />}
        {t(result === 'copied' ? 'copied' : 'share_site')}
      </button>
      {result === 'manual' && <input readOnly className="input" value={url.href} aria-label={t('copy')} onFocus={(e) => e.target.select()} dir="ltr" />}
    </>
  );
}

function Walkthrough() {
  const { t } = useI18n();
  const [step, setStep] = useState(1);
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const elapsed = [0, 41, 186, 213][step - 1];
  return (
    <section className="wrap band walkthrough" id="how">
      <div>
        <h2 className="section-title">{t('how_title')}</h2>
        {([1, 2, 3, 4] as const).map((i) => (
          <div key={i} className="step">
            <h3>
              <button type="button" aria-controls={`step-${i}`} aria-expanded={step === i} aria-disabled={step === i}
                onClick={() => setStep(i)}>
                <span dir="ltr">0{i}</span> {t(`how_${i}_t`)} <ChevronDown size={20} aria-hidden="true" />
              </button>
            </h3>
            <p id={`step-${i}`} hidden={step !== i}>{t(`how_${i}`)}</p>
          </div>
        ))}
      </div>
      <div className="example" aria-live="polite">
        <Deed sample chainName={featuredChains[0]?.name ?? ''}
          address="0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
          status={elapsed >= 212 ? VaultStatus.Claimable : elapsed >= 182 ? VaultStatus.Grace : VaultStatus.Active}
          now={now} heirs={SAMPLE_HEIRS} lastPing={now - elapsed * DAY} interval={182 * DAY} grace={30 * DAY} />
      </div>
    </section>
  );
}

export function Home({ section }: { section?: string }) {
  const { t, locale } = useI18n();
  useEffect(() => {
    if (section && ['how', 'networks', 'security'].includes(section)) {
      document.getElementById(section)?.scrollIntoView();
    }
  }, [section]);
  return (
    <>
      <section className="hero">
        <div className="wrap hero-grid">
          <div className="intro">
            <p className="eyebrow">{t('brand_tagline')}</p>
            <h1 className="hero-title">{t('hero_title')} <em>{t('hero_emphasis')}</em></h1>
            <p className="hero-sub">{t('hero_sub')}</p>
            <div className="hero-actions">
              <Start />
              <button className="btn btn-lg see-how" type="button" onClick={() => document.getElementById('how')?.scrollIntoView()}>
                <CirclePlay size={21} strokeWidth={1.7} aria-hidden="true" />{t('how_title')}
              </button>
            </div>
            {!!featuredChains.length && (
              <button className="network-jump" type="button" onClick={() => document.getElementById('networks')?.scrollIntoView()}>
                {featuredChains.map((c) => <span key={c.id} dir="ltr"><NetworkIcon id={c.id} />{c.id === 11155111 ? 'Ethereum Sepolia' : c.name}</span>)}
                {!liveChains.length && <small>{t('testnet')}</small>}
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            )}
          </div>
          <img className="hero-art" src="./olive-vault.webp" srcSet="./olive-vault-small.webp 840w, ./olive-vault.webp 1536w"
            sizes="(max-width: 800px) 96vw, (max-width: 1440px) 55vw, 820px" width="1536" height="1024" alt="" fetchPriority="high" />
        </div>
      </section>
      <div className="benefits">
        <div className="wrap pillars">
          {pillars.map(([i, Icon]) => (
            <div className="pillar" key={i}>
              <Icon size={35} strokeWidth={1.35} aria-hidden="true" />
              <div><h3>{t(`pillar_${i}`)}</h3><p>{t(`pillar_${i}_sub`)}</p></div>
            </div>
          ))}
        </div>
      </div>
      <Walkthrough />
      <section className="protection" id="security">
        <div className="wrap band protection-grid">
          <div>
            <p className="eyebrow">{t('security')}</p>
            <h2 className="section-title">{t('security_title')}</h2>
            <p className="custody-copy">{t('custody_note')}</p>
            <p className="custody-copy">{t('gas_note')}</p>
            <p className="risk-copy">{t('disclaimer')}</p>
          </div>
          <div>
            {([1, 2, 3] as const).map((i) => (
              <details key={i} open={i === 1}>
                <summary>{t(`sec_${i}_t`)} <ChevronDown size={20} aria-hidden="true" /></summary>
                <p>{t(`sec_${i}`)}</p>
                {i === 1 && <p className="authority-methods" dir="ltr">owner() · transferOwnership() · acceptOwnership()</p>}
              </details>
            ))}
            <p className="fee-note"><KeyRound size={20} aria-hidden="true" />{t('fee_note', { fee: fmtPct(DEFAULT_FEE_BPS, locale) })}</p>
          </div>
        </div>
      </section>
      <Networks />
      <section className="wrap band cta">
        <div><h2 className="section-title">{t('cta_title')}</h2><p>{t('cta_sub')}</p></div>
        <div className="hero-actions"><Start /><ShareSite /></div>
      </section>
    </>
  );
}
