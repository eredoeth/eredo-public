import { type FormEvent, useState } from 'react';
import { Clock, Network, Settings2, Users } from 'lucide-react';
import { type Address, getAddress, isAddress, isAddressEqual, parseEther, toHex, zeroAddress } from 'viem';
import { useConnection, useReadContract, useWriteContract } from 'wagmi';
import { readContract } from 'wagmi/actions';
import { factoryAbi, factoryAbiV2 } from '../abi';
import {
  type ChainId,
  config,
  DAY,
  factoryAddress,
  MAX_GRACE_DAYS,
  MAX_INTERVAL_DAYS,
  MIN_GRACE_DAYS,
  MIN_INTERVAL_DAYS,
  supportedChains,
} from '../config';
import { NetworkIcon } from '../components/Network';
import { HeirsEditor } from '../components/HeirsEditor';
import { ErrorText, Panel, TxStatus } from '../components/ui';
import { useI18n } from '../i18n';
import { fmtDuration, fmtPct } from '../lib/format';
import {
  emptyRow,
  type FormError,
  type HeirRow,
  isFormError,
  type ParsedHeirs,
  resolveHeirs,
  rowsTotal,
  verifyReviewedHeirs,
} from '../lib/heirs';
import { fmtShare } from '../lib/shares';
import { isMissingFunction } from '../lib/vault';
import { useTx } from '../lib/tx';
import { href, navigate } from '../router';

const PRESETS = [3, 6, 12, 24]; // months
const monthsToDays = (m: number) => Math.round((m * 365) / 12);

export function Create() {
  const { t, locale } = useI18n();
  const connection = useConnection();
  const write = useWriteContract();

  const [chainId, setChainId] = useState<ChainId | undefined>(supportedChains[0]?.id);
  const [rows, setRows] = useState<HeirRow[]>([emptyRow()]);
  const [preset, setPreset] = useState<number | 'custom'>(6);
  const [customDays, setCustomDays] = useState('180');
  const [graceDays, setGraceDays] = useState('30');
  const [pinger, setPinger] = useState('');
  const [deposit, setDeposit] = useState('');
  const [error, setError] = useState<FormError | null>(null);
  // Two steps: the first click resolves and shows the exact terms, the second signs them.
  const [review, setReview] = useState<{ formKey: string; heirs: ParsedHeirs; feeBps: number } | null>(null);
  const [checking, setChecking] = useState(false);
  const tx = useTx(chainId ?? supportedChains[0]?.id ?? 8453);
  const factory = chainId ? factoryAddress(chainId) : undefined;
  const fee = useReadContract({ address: factory, abi: factoryAbi, functionName: 'feeBps', chainId, query: { enabled: !!factory } });
  // A v1 factory has no VERSION(): it stays in use on a network until the v2 factory is configured there.
  const ver = useReadContract({
    address: factory,
    abi: factoryAbiV2,
    functionName: 'VERSION',
    chainId,
    query: { enabled: !!factory, retry: (n, e) => !isMissingFunction(e) && n < 3 },
  });
  const factoryVersion = ver.data !== undefined ? Number(ver.data) : ver.error && isMissingFunction(ver.error) ? 1 : undefined;
  const mode = factoryVersion === 2 ? 'weights' : 'bps';

  if (!chainId || !factory)
    return (
      <div className="wrap page">
        <Panel>{t('no_network')}</Panel>
      </div>
    );

  const intervalDays = preset === 'custom' ? Number(customDays) : monthsToDays(preset);
  const total = rowsTotal(rows);
  // Any edit, or a fee that changed since the review, voids the review.
  const formKey = JSON.stringify([chainId, factoryVersion, connection.address, rows, intervalDays, graceDays, pinger.trim(), deposit.trim()]);
  const reviewed = review && review.formKey === formKey && fee.data === review.feeBps ? review : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (tx.busy || checking) return;
    setError(null);
    const account = connection.address;
    if (!account || !chainId || !factory) return setError({ key: 'connect_first' });
    if (factoryVersion !== 1 && factoryVersion !== 2) return setError({ key: 'err_read' });

    if (!Number.isInteger(intervalDays) || intervalDays < MIN_INTERVAL_DAYS || intervalDays > MAX_INTERVAL_DAYS)
      return setError({ key: 'err_interval' });
    const grace = Number(graceDays);
    if (!Number.isInteger(grace) || grace < MIN_GRACE_DAYS || grace > MAX_GRACE_DAYS) return setError({ key: 'err_grace' });
    if (pinger.trim() && !isAddress(pinger.trim())) return setError({ key: 'err_addr' });
    let value = 0n;
    try {
      value = deposit.trim() ? parseEther(deposit.trim().replace(',', '.')) : 0n;
    } catch {
      return setError({ key: 'err_amount' });
    }

    // Step 1: resolve the heirs once and show the full addresses, shares and fee for review.
    if (!reviewed) {
      if (fee.data === undefined) return setError({ key: 'err_fee_unavailable' });
      const feeBps = fee.data;
      setChecking(true);
      try {
        const heirs = await resolveHeirs(rows, locale, chainId, [factory], mode);
        if (isFormError(heirs)) return setError(heirs);
        setReview({ formKey, heirs, feeBps });
      } finally {
        setChecking(false);
      }
      return;
    }

    // Step 2: recheck the names right before signing, and sign exactly what was reviewed.
    setChecking(true);
    let salt: `0x${string}`;
    let vault: Address;
    try {
      const changed = await verifyReviewedHeirs(reviewed.heirs, rows, locale, chainId, [factory]);
      if (changed) {
        setReview(null);
        return setError(changed);
      }
      salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
      vault = await readContract(config, {
        address: factory,
        abi: factoryAbi,
        functionName: 'predictVault',
        args: [account, salt],
        chainId,
      });
    } catch {
      setReview(null);
      return setError({ key: 'err_review_changed' });
    } finally {
      setChecking(false);
    }
    const { heirs, feeBps: maxFeeBps } = reviewed;

    // maxFeeBps is the fee the user reviewed. If the admin raises the fee before inclusion,
    // the call reverts with FeeAboveAccepted instead of charging more.
    const owner = account;
    const args = [
      salt,
      pinger.trim() ? getAddress(pinger.trim()) : zeroAddress,
      heirs.addresses,
      heirs.weights,
      BigInt(intervalDays * DAY),
      BigInt(grace * DAY),
      maxFeeBps,
    ] as const;
    const receipt = await tx.run(
      () =>
        heirs.mode === 'weights'
          ? write.mutateAsync({ account: owner, address: factory as Address, abi: factoryAbiV2, functionName: 'createVault', args, value, chainId })
          : write.mutateAsync({ account: owner, address: factory as Address, abi: factoryAbi, functionName: 'createVault', args, value, chainId }),
      {
        address: factory,
        abi: factoryAbi,
        eventName: 'VaultCreated',
        match: (a) => isAddressEqual(a.vault as Address, vault) && isAddressEqual(a.owner as Address, owner),
      },
    );
    if (receipt) navigate(href.vault(chainId, vault));
  }

  const chainName = supportedChains.find((c) => c.id === chainId)?.name;
  const graceNum = Number(graceDays);
  // The ping key only works for 2 silence periods after the owner's own last signature.
  const pingerReach =
    preset !== 'custom'
      ? fmtDuration(2 * preset, 'month', locale)
      : Number.isFinite(intervalDays) && intervalDays > 0
        ? fmtDuration(2 * intervalDays, 'day', locale)
        : null;

  return (
    <form onSubmit={submit} className="wrap page">
      <div className="page-head">
        <div>
          <h1>{t('create_title')}</h1>
          <p>{t('create_sub')}</p>
        </div>
      </div>

      {(chainId === 8453 || chainId === 1) && <p className="notice warn" role="alert">{t('disclaimer')}</p>}
      <div className="notice deposit-terms">
        <p>{t('custody_note')}</p>
        <p>{t('gas_note')}</p>
      </div>
      <div className="form-layout">
        <div className="stack">
          <Panel title={t('network')} icon={<Network size={20} />}>
            <div className="choice-grid">
              {supportedChains.map((c) => (
                <label key={c.id} className="choice">
                  <input
                    type="radio"
                    name="chain"
                    value={c.id}
                    checked={chainId === c.id}
                    disabled={checking || tx.busy}
                    onChange={() => {
                      setReview(null);
                      setError(null);
                      setChainId(c.id);
                    }}
                  />
                  <strong className="row"><NetworkIcon id={c.id} />{c.name}</strong>
                  {'testnet' in c && c.testnet && <small>{t('testnet')}</small>}
                  {(c.id === 8453 || c.id === 1) && <small dir="ltr">Chain ID {c.id}</small>}
                </label>
              ))}
            </div>
          </Panel>

          <Panel title={t('heirs')} icon={<Users size={20} />}>
            <HeirsEditor rows={rows} onChange={setRows} chainId={chainId} mode={mode} />
            <p className="hint" style={{ marginTop: 14 }}>
              {t('heirs_hint')}
            </p>
          </Panel>

          <Panel title={t('interval')} icon={<Clock size={20} />}>
            <div className="chip-choices">
              {PRESETS.map((m) => (
                <label key={m} className="choice">
                  <input type="radio" name="interval" checked={preset === m} onChange={() => setPreset(m)} />
                  {fmtDuration(m, 'month', locale)}
                </label>
              ))}
              <label className="choice">
                <input type="radio" name="interval" checked={preset === 'custom'} onChange={() => setPreset('custom')} />
                {t('custom')}
              </label>
            </div>
            <div className="grid-2" style={{ marginTop: 16 }}>
              {preset === 'custom' && (
                <label className="field">
                  {t('days_input')}
                  <input
                    dir="ltr"
                    className="input"
                    type="number"
                    min={MIN_INTERVAL_DAYS}
                    max={MAX_INTERVAL_DAYS}
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                  />
                </label>
              )}
              <label className="field">
                {t('grace')}
                <input
                  dir="ltr"
                  className="input"
                  type="number"
                  min={MIN_GRACE_DAYS}
                  max={MAX_GRACE_DAYS}
                  value={graceDays}
                  onChange={(e) => setGraceDays(e.target.value)}
                />
              </label>
            </div>
            <p className="hint" style={{ marginTop: 10 }}>
              {t('grace_hint')}
            </p>
          </Panel>

          <Panel title={t('options')} icon={<Settings2 size={20} />}>
            <div className="stack">
              <label className="field">
                {t('pinger')}
                <input dir="ltr" className="input mono" placeholder="0x…" value={pinger} onChange={(e) => setPinger(e.target.value)} spellCheck={false} />
                <span className="hint">{t('pinger_hint')}</span>
                {pingerReach && <span className="hint">{t('pinger_rule', { period: pingerReach })}</span>}
              </label>
              <label className="field">
                {t('deposit_initial', { symbol: 'ETH' })}
                <input dir="ltr" className="input" inputMode="decimal" placeholder="0.0" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
              </label>
            </div>
          </Panel>
        </div>

        <aside className="panel summary">
          <h2 className="panel-title">{t('summary')}</h2>
          <dl>
            <dt>{t('network')}</dt>
            <dd>{chainName}</dd>
            <dt>{t('heirs')}</dt>
            <dd>{rows.length}</dd>
            <dt>{t('summary_total')}</dt>
            <dd style={{ color: total.complete ? 'var(--ok)' : 'var(--danger)' }}>{fmtPct(total.bps, locale)}</dd>
            <dt>{t('silence')}</dt>
            <dd>{Number.isFinite(intervalDays) && intervalDays > 0 ? fmtDuration(intervalDays, 'day', locale) : '—'}</dd>
            <dt>{t('status_1')}</dt>
            <dd>{Number.isFinite(graceNum) && graceNum > 0 ? fmtDuration(graceNum, 'day', locale) : '—'}</dd>
            <dt>{t('fee')}</dt>
            <dd>{fee.data !== undefined ? fmtPct(fee.data, locale) : '—'}</dd>
          </dl>
          <div className="stack" style={{ gap: 12 }}>
            {reviewed && (
              <div className="stack" style={{ gap: 8 }}>
                <p className="hint">{t('review_hint')}</p>
                <dl>
                  <dt>{t('ping_key')}</dt>
                  <dd>
                    <code className="mono" dir="ltr">
                      {pinger.trim() ? getAddress(pinger.trim()) : '—'}
                    </code>
                  </dd>
                  <dt>{t('deposit_initial', { symbol: 'ETH' })}</dt>
                  <dd dir="ltr">{deposit.trim() ? `${deposit.trim().replace(',', '.')} ETH` : '0 ETH'}</dd>
                </dl>
                <ol className="stack" style={{ gap: 6, paddingInlineStart: 20, margin: 0 }}>
                  {reviewed.heirs.addresses.map((a, i) => (
                    <li key={a}>
                      <code className="mono" dir="ltr">
                        {a}
                      </code>{' '}
                      <strong>{fmtShare(reviewed.heirs.weights[i] ?? 0, reviewed.heirs.totalWeight, locale)}</strong>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <ErrorText>{error && t(error.key, error.vars)}</ErrorText>
            <TxStatus state={tx.state} chainId={chainId} />
            <button type="submit" className="btn btn-primary btn-lg" disabled={tx.busy || checking || fee.data === undefined || factoryVersion === undefined}>
              {reviewed ? t('confirm_sign') : t('create_btn')}
            </button>
            <p className="hint">{t('disclaimer')}</p>
          </div>
        </aside>
      </div>
    </form>
  );
}
