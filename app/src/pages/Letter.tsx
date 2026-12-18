import { useState } from 'react';
import { Printer } from 'lucide-react';
import { type Address, zeroAddress } from 'viem';
import { chainById, DAY, isVaultChainId, type ChainId } from '../config';
import { DeedSeal } from '../components/Deed';
import { GuillocheBand } from '../components/Guilloche';
import { Logo } from '../components/Logo';
import { Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { fmtAmount, fmtDay, fmtDuration, fmtPct } from '../lib/format';
import { useAssets, useCustomTokens, useVault } from '../lib/vault';
import { vaultUrl } from './Vault';

export function LetterPage({ chainId, address, heir }: { chainId: number; address: Address; heir?: Address }) {
  const { t } = useI18n();
  if (!isVaultChainId(chainId))
    return (
      <div className="wrap page">
        <Panel>{t('not_a_vault', { chain: String(chainId) })}</Panel>
      </div>
    );
  return <Letter chainId={chainId} address={address} heir={heir} />;
}

function Letter({ chainId, address, heir }: { chainId: ChainId; address: Address; heir?: Address }) {
  const { t, locale, lang } = useI18n();
  const { vault, isVault, isLoading } = useVault(chainId, address);
  const custom = useCustomTokens(chainId, address);
  const { assets } = useAssets(chainId, address, vault?.heirs ?? [], custom.list);
  const [selected, setSelected] = useState<number>();

  if (isLoading)
    return (
      <div className="wrap page">
        <p className="muted">{t('loading')}</p>
      </div>
    );
  if (isVault === false || !vault)
    return (
      <div className="wrap page">
        <Panel>{t('not_a_vault', { chain: chainById(chainId)?.name ?? '' })}</Panel>
      </div>
    );

  // The ?heir= link only preselects; the list still switches heirs (it used to stay stuck on the linked one).
  const fromUrl = heir ? vault.heirs.findIndex((h) => h.toLowerCase() === heir.toLowerCase()) : -1;
  const idx = selected ?? (fromUrl >= 0 ? fromUrl : 0);
  const who = vault.heirs[idx];
  const url = vaultUrl(chainId, address, lang);
  const today = Math.floor(Date.now() / 1000);

  return (
    <div className="wrap page">
      <div className="letter-tools no-print">
        <select className="select mono" style={{ width: 'auto', maxWidth: '100%' }} value={idx} onChange={(e) => setSelected(Number(e.target.value))}>
          {vault.heirs.map((h, i) => (
            <option key={h} value={i}>
              {h}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>
          <Printer size={18} /> {t('print')}
        </button>
      </div>

      <article className="deed letter">
        <GuillocheBand />
        <div className="deed-inner">
          <div className="letter-head">
            <Logo />
            <span className="muted">{t('letter_issued', { date: fmtDay(today, locale) })}</span>
          </div>

          <h1>{t('letter_title')}</h1>
          <p>
            <strong>{t('letter_for')}</strong>{' '}
            <code dir="ltr">{who}</code>
          </p>
          <p style={{ marginTop: 14 }}>{t('letter_intro')}</p>
          <p className="share-line">{t('letter_share', { share: fmtPct(vault.shares[idx] ?? 0, locale) })}</p>

          <section>
            <h2>{t('letter_steps')}</h2>
            <ol>
              <li>{t('letter_step1')}</li>
              <li>
                {t('letter_step2', {
                  period: fmtDuration(Math.round(vault.interval / DAY), 'day', locale),
                  grace: fmtDuration(Math.round(vault.grace / DAY), 'day', locale),
                })}
              </li>
              <li>
                {t('letter_step3')}
                <code dir="ltr" className="url">
                  {url}
                </code>
              </li>
              <li>{t('letter_step4')}</li>
            </ol>
          </section>

          <section>
            <h2>{t('letter_details')}</h2>
            <dl className="facts">
              <dt>{t('letter_network')}</dt>
              <dd>{chainById(chainId)?.name}</dd>
              <dt>{t('letter_vault')}</dt>
              <dd>
                <code dir="ltr">{address}</code>
              </dd>
            </dl>
          </section>

          <section>
            <h2>{t('letter_assets')}</h2>
            <p className="hint">{t('letter_assets_hint')}</p>
            <dl className="facts">
              {assets
                .filter((a) => a.address === zeroAddress || a.balance > 0n || !a.balanceKnown)
                .map((a) => (
                  <div key={a.address} style={{ display: 'contents' }}>
                    <dt>
                      {a.symbol}{' '}
                      <span dir="ltr">({a.balanceKnown ? fmtAmount(a.balance, a.decimals) : '—'})</span>
                    </dt>
                    <dd>
                      <code dir="ltr">{a.address === zeroAddress ? '—' : a.address}</code>
                    </dd>
                  </div>
                ))}
            </dl>
          </section>

          <div className="letter-foot">
            <p className="hint">{t('disclaimer')}</p>
            <DeedSeal />
          </div>
        </div>
        <GuillocheBand />
      </article>
    </div>
  );
}
