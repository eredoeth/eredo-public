import { useState } from 'react';
import { Printer } from 'lucide-react';
import { type Address, erc1155Abi, erc721Abi, isAddressEqual, zeroAddress } from 'viem';
import { useConnection, useReadContracts } from 'wagmi';
import { vaultAbiV2 } from '../abi';
import { chainById, DAY, isVaultChainId, type ChainId } from '../config';
import { DeedSeal } from '../components/Deed';
import { recentLetterCode } from '../components/MessagePanel';
import { GuillocheBand } from '../components/Guilloche';
import { Logo } from '../components/Logo';
import { Panel } from '../components/ui';
import { useI18n } from '../i18n';
import { fmtAmount, fmtDay, fmtDuration } from '../lib/format';
import { parseLetterCode } from '../lib/message';
import { fmtShare } from '../lib/shares';
import { useAssets, useCustomTokens, useVault } from '../lib/vault';
import { heirTelegramLink } from '../lib/worker';
import { QrCode } from '../components/QrCode';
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
  const account = useConnection().address;
  const [manual, setManual] = useState<{ hash: string; account?: string; code: string }>();
  const hash = vault?.messageHash;
  const code = manual && manual.hash === hash && manual.account === account ? manual.code : recentLetterCode(hash, account);
  const nfts = useLetterNfts(chainId, address, vault?.version === 2 ? vault.nftCount : 0);

  if (isLoading)
    return (
      <div className="wrap page">
        <p className="muted">{t('loading')}</p>
      </div>
    );
  if (isVault === false || !vault)
    return (
      <div className="wrap page">
        <Panel>{isVault === false ? t('not_a_vault', { chain: chainById(chainId)?.name ?? '' }) : t('err_read')}</Panel>
      </div>
    );

  // The ?heir= link only preselects; the list still switches heirs (it used to stay stuck on the linked one).
  const fromUrl = heir ? vault.heirs.findIndex((h) => h.toLowerCase() === heir.toLowerCase()) : -1;
  const idx = selected ?? (fromUrl >= 0 ? fromUrl : 0);
  const who = vault.heirs[idx];
  const url = vaultUrl(chainId, address, lang);
  const today = Math.floor(Date.now() / 1000);
  const mine = who ? nfts.filter((n) => isAddressEqual(n.heir, who)) : [];
  const codeOk = !!parseLetterCode(code);
  const telegram = heirTelegramLink(chainId, address);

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
        {vault.messageHash && (
          <label className="field" style={{ flexBasis: '100%' }}>
            {t('msg_code')}
            <input
              dir="ltr"
              className="input mono"
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setManual({ hash: hash ?? '', account, code: e.target.value })}
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            />
            <span className="hint">{codeOk ? t('letter_code_ok') : t('letter_code_hint')}</span>
          </label>
        )}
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
          <p style={{ marginTop: 14 }}>{vault.messageHash && codeOk ? t('letter_intro_code') : t('letter_intro')}</p>
          <p className="share-line">{t('letter_share', { share: fmtShare(vault.weights[idx] ?? 0, vault.totalWeight, locale) })}</p>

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
                <div className="qr-link">
                  <code dir="ltr" className="url">
                    {url}
                  </code>
                  <QrCode value={url} />
                </div>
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

          {mine.length > 0 && (
            <section>
              <h2>{t('letter_nfts')}</h2>
              <ul>
                {mine.map((n) => (
                  <li key={`${n.token}:${n.id}`}>
                    <code dir="ltr" style={{ overflowWrap: 'anywhere' }}>
                      {n.token} #{n.id.toString()}
                      {n.amount !== undefined && ` ×${n.amount.toString()}`}
                    </code>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {vault.messageHash && (
            <section>
              <h2>{t('msg_title')}</h2>
              <p>{t('letter_msg')}</p>
              {codeOk ? (
                <p className="letter-code mono" dir="ltr">
                  {code.trim().toUpperCase()}
                </p>
              ) : (
                <p className="letter-code-blank" aria-hidden="true" />
              )}
            </section>
          )}

          {telegram && (
            <section>
              <h2>{t('letter_tg')}</h2>
              <div className="qr-link">
                <code dir="ltr" className="url">
                  {telegram}
                </code>
                <QrCode value={telegram} />
              </div>
            </section>
          )}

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

/** NFTs of a v2 vault with the heir each one goes to (the first 100 indexed items, as on the vault page). */
function useLetterNfts(chainId: ChainId, address: Address, count: number) {
  const v = { address, abi: vaultAbiV2, chainId } as const;
  const list = useReadContracts({
    allowFailure: false,
    contracts: [{ ...v, functionName: 'nfts', args: [0n, BigInt(Math.min(count, 100))] }],
    query: { enabled: count > 0 },
  });
  const items = list.data?.[0] ?? [];
  const details = useReadContracts({
    contracts: items.flatMap((n) => [
      { ...v, functionName: 'nftHeir', args: [n.token, n.id] } as const,
      Number(n.kind) === 0
        ? ({ address: n.token, abi: erc721Abi, functionName: 'ownerOf', args: [n.id], chainId } as const)
        : ({ address: n.token, abi: erc1155Abi, functionName: 'balanceOf', args: [address, n.id], chainId } as const),
    ]),
    query: { enabled: items.length > 0 },
  });
  // Only items the vault still holds: the index keeps those withdrawn since.
  return items.flatMap((n, i) => {
    const h = details.data?.[2 * i];
    const held = details.data?.[2 * i + 1];
    const stillHeld =
      held?.status === 'success' &&
      (typeof held.result === 'bigint' ? held.result > 0n : isAddressEqual(held.result as Address, address));
    const amount = typeof held?.result === 'bigint' ? held.result : undefined;
    return h?.status === 'success' && stillHeld ? [{ token: n.token, id: n.id, heir: h.result as Address, amount }] : [];
  });
}
