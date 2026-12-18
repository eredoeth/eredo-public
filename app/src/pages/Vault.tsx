import { type ReactNode, useState } from 'react';
import { CalendarPlus, ChevronDown, CircleAlert, Coins, FileText, Settings2, TriangleAlert, Wrench } from 'lucide-react';
import { type Address, erc20Abi, getAddress, isAddress, isAddressEqual, parseUnits, zeroAddress } from 'viem';
import { useQueryClient } from '@tanstack/react-query';
import { useConnection, useSendTransaction, useWriteContract } from 'wagmi';
import { readContract } from 'wagmi/actions';
import { vaultAbi } from '../abi';
import {
  type ChainId,
  chainById,
  config,
  DAY,
  isVaultChainId,
  MAX_GRACE_DAYS,
  MAX_INTERVAL_DAYS,
  MIN_GRACE_DAYS,
  MIN_INTERVAL_DAYS,
  PUBLIC_URL,
  VaultStatus,
} from '../config';
import { Deed, type HeirShare } from '../components/Deed';
import { HeirsEditor } from '../components/HeirsEditor';
import { Addr, ErrorText, Panel, TxStatus } from '../components/ui';
import { useI18n } from '../i18n';
import { bpsToPct, fmtAmount, fmtDate, fmtDuration, fmtPct } from '../lib/format';
import { type FormError, type HeirRow, isFormError, type ParsedHeirs, resolveHeirs, verifyReviewedHeirs } from '../lib/heirs';
import { downloadReminder } from '../lib/ics';
import { useTx } from '../lib/tx';
import { type Asset, useAssets, useChainNow, useCustomTokens, useVault, type VaultData } from '../lib/vault';
import { href } from '../router';

const same = (a?: string, b?: string) => !!a && !!b && isAddressEqual(a as Address, b as Address);

/** Public link to a vault, in the given language (used in the heirs' letter and calendar reminder). */
export function vaultUrl(chainId: number, address: string, lang?: string) {
  const root = PUBLIC_URL || `${window.location.origin}${window.location.pathname}`;
  return `${root}${href.vault(chainId, address)}${lang && lang !== 'en' ? `?lang=${lang}` : ''}`;
}

export function VaultPage({ chainId, address }: { chainId: number; address: Address }) {
  const { t } = useI18n();
  if (!isVaultChainId(chainId))
    return (
      <div className="wrap page">
        <Panel>{t('not_a_vault', { chain: chainById(chainId)?.name ?? String(chainId) })}</Panel>
      </div>
    );
  return <VaultView chainId={chainId} address={address} />;
}

function VaultView({ chainId, address }: { chainId: ChainId; address: Address }) {
  const { t, locale } = useI18n();
  const me = useConnection().address;
  const now = useChainNow(chainId);
  const { vault, isVault, isLoading } = useVault(chainId, address);
  const custom = useCustomTokens(chainId, address);
  const { assets } = useAssets(chainId, address, vault?.heirs ?? [], custom.list);
  const write = useWriteContract();
  const claimTx = useTx(chainId);

  if (isLoading)
    return (
      <div className="wrap page">
        <p className="muted">{t('loading')}</p>
      </div>
    );
  if (isVault === false || !vault)
    return (
      <div className="wrap page">
        <Panel>{t('not_a_vault', { chain: chainById(chainId)?.name ?? String(chainId) })}</Panel>
      </div>
    );

  const isOwner = same(me, vault.owner);
  const isPinger = same(me, vault.pinger);
  const alive = vault.status !== VaultStatus.Claimable;
  const claimable = !alive;
  const heirs: HeirShare[] = vault.heirs.map((a, i) => ({ address: a, bps: vault.shares[i] ?? 0 }));
  const shown = assets.filter((a) => a.address === zeroAddress || a.balance > 0n || a.entitled.some((x) => x > 0n));

  const claim = (token: Address, heir: Address) =>
    claimTx.run(() => write.mutateAsync({ address, abi: vaultAbi, functionName: 'claim', args: [token, heir], chainId }), {
      address,
      abi: vaultAbi,
      eventName: 'Claimed',
      match: (a) => same(a.token as string, token) && same(a.heir as string, heir),
    });
  const claimAll = (token: Address) =>
    claimTx.run(() => write.mutateAsync({ address, abi: vaultAbi, functionName: 'claimAll', args: [token], chainId }), {
      address,
      abi: vaultAbi,
      eventName: 'Claimed',
      match: (a) => same(a.token as string, token),
    });
  // Remount the settings forms whenever the on-chain configuration changes, so no form keeps stale values.
  const settingsKey = [vault.heirs.join(), vault.shares.join(), vault.interval, vault.grace, vault.pinger ?? ''].join('|');

  const heirDetail = (_h: HeirShare, i: number) => (
    <div className="amounts" style={{ marginTop: 8 }}>
      <small className="muted">{claimable ? t('can_claim') : t('would_receive')}</small>
      {same(me, vault.heirs[i]) && <span className="pill">{t('you')}</span>}
      {shown.map((a) => {
        const amount = a.entitled[i] ?? 0n;
        return (
          <span key={a.address} className="amount-chip">
            <span dir="ltr">
              {fmtAmount(amount, a.decimals)} {a.symbol}
            </span>
            {claimable && amount > 0n && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={claimTx.busy}
                onClick={() => claim(a.address, vault.heirs[i] as Address)}
              >
                {t('claim')}
              </button>
            )}
          </span>
        );
      })}
    </div>
  );

  return (
    <div className="wrap page stack">
      {chainId === 11155111 && <p className="notice warn">Ethereum Sepolia · {t('testnet')}</p>}
      {alive && (isOwner || isPinger) && <AlivePanel chainId={chainId} address={address} vault={vault} isOwner={isOwner} now={now} />}
      {vault.status === VaultStatus.Grace && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={18} />
          {t('grace_warning', { date: fmtDate(vault.claimableFrom, locale) })}
        </p>
      )}

      <Deed
        chainName={chainById(chainId)?.name ?? String(chainId)}
        address={address}
        status={vault.status}
        lastPing={vault.lastPing}
        interval={vault.interval}
        grace={vault.grace}
        now={now}
        heirs={heirs}
        heirDetail={heirDetail}
      >
        <div className="row between">
          <dl className="facts">
            <dt>{t('owner')}</dt>
            <dd>
              <Addr address={vault.owner} chainId={chainId} /> {isOwner && <span className="pill">{t('you')}</span>}
            </dd>
            <dt>{t('fee')}</dt>
            <dd>{fmtPct(vault.feeBps, locale)}</dd>
          </dl>
          {claimable && (
            <div className="row">
              {shown
                .filter((a) => a.entitled.some((x) => x > 0n))
                .map((a) => (
                  <button key={a.address} type="button" className="btn btn-primary" disabled={claimTx.busy} onClick={() => claimAll(a.address)}>
                    {t('claim_all', { symbol: a.symbol })}
                  </button>
                ))}
            </div>
          )}
        </div>
        {claimable && (
          <p className="hint" style={{ marginTop: 12 }}>
            {t('claim_hint', { fee: fmtPct(vault.feeBps, locale) })}
          </p>
        )}
        <TxStatus state={claimTx.state} chainId={chainId} />
      </Deed>

      {isOwner ? (
        <div className="vault-grid">
          <AssetsPanel chainId={chainId} address={address} assets={assets} canManage={alive} status={vault.status} onAddToken={custom.add} />
          <div className="stack">
            {alive && <SettingsPanel key={settingsKey} chainId={chainId} address={address} vault={vault} />}
            <ToolsPanel chainId={chainId} address={address} vault={vault} />
          </div>
        </div>
      ) : (
        <AssetsPanel chainId={chainId} address={address} assets={assets} canManage={false} status={vault.status} onAddToken={custom.add} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- I'm alive

function AlivePanel(props: { chainId: ChainId; address: Address; vault: VaultData; isOwner: boolean; now: number }) {
  const { chainId, address, vault, isOwner, now } = props;
  const { t, locale } = useI18n();
  const write = useWriteContract();
  const tx = useTx(chainId);
  // The contract refuses the ping key strictly after pingerValidUntil (only the owner's own wallet renews it),
  // and refuses every ping once the vault is claimable. The key's real cutoff is the earlier of the two.
  const keyCutoff = Math.min(vault.pingerValidUntil, vault.claimableFrom);
  const keyExpired = !!vault.pinger && now > keyCutoff;
  const until = fmtDate(keyCutoff, locale);
  return (
    <section className="panel alive-panel">
      <div className="stack" style={{ gap: 6 }}>
        <p className="muted">{t('alive_hint', { date: fmtDate(vault.lastPing, locale) })}</p>
        {vault.pinger &&
          (keyExpired ? (
            <p className="notice warn" role="alert">
              <TriangleAlert size={18} />
              {t('pinger_expired', { date: until })}
            </p>
          ) : (
            <p className="hint">{t('pinger_until', { date: until })}</p>
          ))}
        <TxStatus state={tx.state} chainId={chainId} />
      </div>
      <button
        type="button"
        className="alive-btn"
        disabled={tx.busy || (keyExpired && !isOwner)}
        onClick={() =>
          tx.run(() => write.mutateAsync({ address, abi: vaultAbi, functionName: 'ping', chainId }), {
            address,
            abi: vaultAbi,
            eventName: 'Pinged',
          })
        }
      >
        <span className="pulse" />
        {t('alive_btn')}
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- assets

function AssetsPanel(props: {
  chainId: ChainId;
  address: Address;
  assets: Asset[];
  canManage: boolean;
  status: number;
  onAddToken: (a: Address) => void;
}) {
  const { chainId, address, assets, canManage, status, onAddToken } = props;
  const { t } = useI18n();
  const [newToken, setNewToken] = useState('');
  const shown = assets.filter((a) => a.address === zeroAddress || a.balance > 0n || !a.balanceKnown);

  return (
    <Panel title={t('assets')} icon={<Coins size={20} />}>
      <div style={{ overflowX: 'auto' }}>
        <table className="asset-table">
          <tbody>
            {shown.map((a) => (
              <tr key={a.address}>
                <td>
                  <span className="token">
                    <span className="token-icon">{a.symbol.slice(0, 4)}</span>
                    {a.symbol}
                  </span>
                  {a.freezable && (
                    <div className="warn-text">
                      <CircleAlert size={14} /> {t('freezable', { symbol: a.symbol })}
                    </div>
                  )}
                </td>
                <td className="amount" dir="ltr">
                  {a.balanceKnown ? fmtAmount(a.balance, a.decimals) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <form
        className="row"
        style={{ marginTop: 14, flexWrap: 'nowrap' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (isAddress(newToken.trim())) {
            onAddToken(getAddress(newToken.trim()));
            setNewToken('');
          }
        }}
      >
        <input
          dir="ltr"
          className="input mono"
          placeholder="0x…"
          aria-label={t('add_token')}
          value={newToken}
          onChange={(e) => setNewToken(e.target.value)}
          spellCheck={false}
        />
        <button type="submit" className="btn">
          {t('add')}
        </button>
      </form>
      <p className="hint" style={{ marginTop: 6 }}>
        {t('add_token')}
      </p>

      {canManage && (
        <>
          {status === VaultStatus.Active ? (
            <DepositForm chainId={chainId} address={address} assets={assets} />
          ) : (
            <p className="notice warn" role="alert" style={{ marginTop: 16 }}>
              <TriangleAlert size={18} />
              {t('deposit_paused')}
            </p>
          )}
          <WithdrawForm chainId={chainId} address={address} assets={assets} />
        </>
      )}
    </Panel>
  );
}

function parseAmount(value: string, decimals: number): bigint | null {
  try {
    const v = parseUnits(value.trim().replace(',', '.'), decimals);
    return v > 0n ? v : null;
  } catch {
    return null;
  }
}

/** Selects an asset by its contract address, so a list that changes can never switch the asset under the amount. */
function AssetSelect({ assets, value, onChange }: { assets: Asset[]; value: Address; onChange: (a: Address) => void }) {
  return (
    <select className="select" style={{ width: 'auto' }} value={value} onChange={(e) => onChange(e.target.value as Address)}>
      {!assets.some((a) => a.address === value) && <option value={value}>—</option>}
      {assets.map((a) => (
        <option key={a.address} value={a.address}>
          {a.symbol}
        </option>
      ))}
    </select>
  );
}

function DepositForm({ chainId, address, assets }: { chainId: ChainId; address: Address; assets: Asset[] }) {
  const { t } = useI18n();
  const write = useWriteContract();
  const send = useSendTransaction();
  const tx = useTx(chainId);
  const [token, setToken] = useState<Address>(zeroAddress);
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const asset = assets.find((a) => a.address === token);

  return (
    <form
      className="subform"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        if (!asset) return setError(t('err_amount'));
        const value = parseAmount(amount, asset.decimals);
        if (!value) return setError(t('err_amount'));
        const r = await tx.run(
          () =>
            asset.address === zeroAddress
              ? send.mutateAsync({ to: address, value, chainId })
              : write.mutateAsync({ address: asset.address, abi: erc20Abi, functionName: 'transfer', args: [address, value], chainId }),
          asset.address === zeroAddress
            ? { address, abi: vaultAbi, eventName: 'Received', match: (a) => a.amount === value }
            : { address: asset.address, abi: erc20Abi, eventName: 'Transfer', match: (a) => same(a.to as string, address) },
        );
        if (r) setAmount('');
      }}
    >
      <h3>{t('deposit')}</h3>
      {(chainId === 8453 || chainId === 1) && <p className="notice warn">{t('disclaimer')}</p>}
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <AssetSelect
          assets={assets}
          value={token}
          onChange={(a) => {
            setToken(a);
            setAmount('');
          }}
        />
        <input dir="ltr" className="input" inputMode="decimal" placeholder={t('amount')} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <p className="hint">{t('deposit_hint')}</p>
      {asset?.freezable && (
        <p className="warn-text">
          <CircleAlert size={14} /> {t('freezable', { symbol: asset.symbol })}
        </p>
      )}
      <ErrorText>{error}</ErrorText>
      <TxStatus state={tx.state} chainId={chainId} />
      <button type="submit" className="btn btn-primary" disabled={tx.busy || !asset}>
        {t('deposit')}
      </button>
    </form>
  );
}

function WithdrawForm({ chainId, address, assets }: { chainId: ChainId; address: Address; assets: Asset[] }) {
  const { t } = useI18n();
  const me = useConnection().address;
  const write = useWriteContract();
  const tx = useTx(chainId);
  const [token, setToken] = useState<Address>(zeroAddress);
  const [amount, setAmount] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const asset = assets.find((a) => a.address === token);

  return (
    <form
      className="subform"
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        if (!asset || !asset.balanceKnown) return setError(t('err_read'));
        const value = parseAmount(amount, asset.decimals);
        if (!value || value > asset.balance) return setError(t('err_amount'));
        const dest = to.trim() || me;
        if (!dest || !isAddress(dest) || same(dest, address)) return setError(t('err_addr'));
        const recipient = getAddress(dest);
        const r = await tx.run(
          () => write.mutateAsync({ address, abi: vaultAbi, functionName: 'withdraw', args: [asset.address, value, recipient], chainId }),
          {
            address,
            abi: vaultAbi,
            eventName: 'Withdrawn',
            match: (a) => same(a.token as string, asset.address) && same(a.to as string, recipient) && a.amount === value,
          },
        );
        if (r) setAmount('');
      }}
    >
      <h3>{t('withdraw')}</h3>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <AssetSelect
          assets={assets}
          value={token}
          onChange={(a) => {
            setToken(a);
            setAmount('');
          }}
        />
        <input dir="ltr" className="input" inputMode="decimal" placeholder={t('amount')} value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button
          type="button"
          className="btn btn-link"
          disabled={!asset?.balanceKnown}
          onClick={() => asset && setAmount(fmtAmount(asset.balance, asset.decimals, asset.decimals))}
        >
          {t('max')}
        </button>
      </div>
      <label className="field">
        {t('to')}
        <input dir="ltr" className="input mono" placeholder={me ?? '0x…'} value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />
      </label>
      <ErrorText>{error}</ErrorText>
      <TxStatus state={tx.state} chainId={chainId} />
      <button type="submit" className="btn" disabled={tx.busy || !asset}>
        {t('withdraw')}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------- settings (owner, alive)

function Setting({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="setting">
      <summary>
        {title}
        <ChevronDown size={18} />
      </summary>
      <div>{children}</div>
    </details>
  );
}

function SettingsPanel({ chainId, address, vault }: { chainId: ChainId; address: Address; vault: VaultData }) {
  const { t, locale } = useI18n();
  const write = useWriteContract();
  const queryClient = useQueryClient();
  const heirsTx = useTx(chainId);
  const timingTx = useTx(chainId);
  const pingerTx = useTx(chainId);

  const [rows, setRows] = useState<HeirRow[]>(() => vault.heirs.map((h, i) => ({ input: h, pct: bpsToPct(vault.shares[i] ?? 0) })));
  const [heirsError, setHeirsError] = useState<FormError | null>(null);
  // Two steps, as at creation: resolve and show the full list, then sign exactly that list.
  const [heirsReview, setHeirsReview] = useState<{ rowsKey: string; heirs: ParsedHeirs } | null>(null);
  const rowsKey = JSON.stringify(rows);
  const heirsReviewed = heirsReview?.rowsKey === rowsKey ? heirsReview.heirs : null;
  const [checking, setChecking] = useState(false);

  /**
   * True when the vault's settings on chain differ from the ones this form was opened with
   * (another tab, another device, or a pending transaction): saving would then overwrite them.
   * A failed read also blocks the save.
   */
  async function changedOnChain(): Promise<boolean> {
    try {
      const read = <F extends 'heirs' | 'interval' | 'grace' | 'pinger'>(functionName: F) =>
        readContract(config, { address, abi: vaultAbi, functionName, chainId });
      const [h, interval, grace, pinger] = await Promise.all([read('heirs'), read('interval'), read('grace'), read('pinger')]);
      const changed =
        h[0].join() !== vault.heirs.join() ||
        h[1].map(Number).join() !== vault.shares.join() ||
        Number(interval) !== vault.interval ||
        Number(grace) !== vault.grace ||
        (pinger === zeroAddress ? undefined : pinger) !== vault.pinger;
      if (changed) await queryClient.invalidateQueries();
      return changed;
    } catch {
      return true;
    }
  }
  const [intervalDays, setIntervalDays] = useState(String(vault.interval / DAY));
  const [graceDays, setGraceDays] = useState(String(vault.grace / DAY));
  const [timingError, setTimingError] = useState<FormError | null>(null);
  const [pinger, setPinger] = useState<string>(vault.pinger ?? '');
  const [pingerError, setPingerError] = useState('');

  return (
    <Panel title={t('settings')} icon={<Settings2 size={20} />}>
      <Setting title={t('edit_heirs')}>
        <form
          className="stack"
          style={{ gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setHeirsError(null);
            setChecking(true);
            try {
              if (!heirsReviewed) {
                const parsed = await resolveHeirs(rows, locale, chainId, [address]);
                if (isFormError(parsed)) return setHeirsError(parsed);
                return setHeirsReview({ rowsKey, heirs: parsed });
              }
              const changed = await verifyReviewedHeirs(heirsReviewed, rows, locale, chainId, [address]);
              if (changed || (await changedOnChain())) {
                setHeirsReview(null);
                return setHeirsError(changed ?? { key: 'err_review_changed' });
              }
            } finally {
              setChecking(false);
            }
            const reviewed = heirsReviewed;
            await heirsTx.run(
              () => write.mutateAsync({ address, abi: vaultAbi, functionName: 'setHeirs', args: [reviewed.addresses, reviewed.shares], chainId }),
              { address, abi: vaultAbi, eventName: 'HeirsSet' },
            );
          }}
        >
          <HeirsEditor rows={rows} onChange={setRows} chainId={chainId} />
          {heirsReviewed && (
            <div className="stack" style={{ gap: 8 }}>
              <p className="hint">{t('review_hint')}</p>
              <ol className="stack" style={{ gap: 6, paddingInlineStart: 20, margin: 0 }}>
                {heirsReviewed.addresses.map((a, i) => (
                  <li key={a}>
                    <code className="mono" dir="ltr">
                      {a}
                    </code>{' '}
                    <strong>{fmtPct(heirsReviewed.shares[i] ?? 0, locale)}</strong>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <ErrorText>{heirsError && t(heirsError.key, heirsError.vars)}</ErrorText>
          <TxStatus state={heirsTx.state} chainId={chainId} />
          <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={heirsTx.busy || checking}>
            {heirsReviewed ? t('confirm_sign') : t('save')}
          </button>
        </form>
      </Setting>

      <Setting title={t('timing')}>
        <form
          className="stack"
          style={{ gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setTimingError(null);
            const i = Number(intervalDays);
            const g = Number(graceDays);
            if (!Number.isInteger(i) || i < MIN_INTERVAL_DAYS || i > MAX_INTERVAL_DAYS) return setTimingError({ key: 'err_interval' });
            if (!Number.isInteger(g) || g < MIN_GRACE_DAYS || g > MAX_GRACE_DAYS) return setTimingError({ key: 'err_grace' });
            if (await changedOnChain()) return setTimingError({ key: 'err_review_changed' });
            await timingTx.run(
              () => write.mutateAsync({ address, abi: vaultAbi, functionName: 'setTiming', args: [BigInt(i * DAY), BigInt(g * DAY)], chainId }),
              { address, abi: vaultAbi, eventName: 'TimingSet' },
            );
          }}
        >
          <div className="grid-2">
            <label className="field">
              {t('interval_days')}
              <input dir="ltr" className="input" type="number" value={intervalDays} onChange={(e) => setIntervalDays(e.target.value)} />
            </label>
            <label className="field">
              {t('grace')}
              <input dir="ltr" className="input" type="number" value={graceDays} onChange={(e) => setGraceDays(e.target.value)} />
            </label>
          </div>
          <ErrorText>{timingError && t(timingError.key, timingError.vars)}</ErrorText>
          <TxStatus state={timingTx.state} chainId={chainId} />
          <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={timingTx.busy}>
            {t('save')}
          </button>
        </form>
      </Setting>

      <Setting title={t('ping_key')}>
        <form
          className="stack"
          style={{ gap: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setPingerError('');
            const p = pinger.trim();
            if (p && (!isAddress(p) || same(p, address))) return setPingerError(t('err_addr'));
            if (await changedOnChain()) return setPingerError(t('err_review_changed'));
            await pingerTx.run(
              () => write.mutateAsync({ address, abi: vaultAbi, functionName: 'setPinger', args: [p ? getAddress(p) : zeroAddress], chainId }),
              { address, abi: vaultAbi, eventName: 'PingerSet' },
            );
          }}
        >
          <input dir="ltr" className="input mono" placeholder={t('ping_key_none')} value={pinger} onChange={(e) => setPinger(e.target.value)} spellCheck={false} />
          <p className="hint">{t('pinger_hint')}</p>
          <p className="hint">{t('pinger_rule', { period: fmtDuration((2 * vault.interval) / DAY, 'day', locale) })}</p>
          <ErrorText>{pingerError}</ErrorText>
          <TxStatus state={pingerTx.state} chainId={chainId} />
          <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={pingerTx.busy}>
            {t('save')}
          </button>
        </form>
      </Setting>
    </Panel>
  );
}

// ---------------------------------------------------------------- tools

function ToolsPanel({ chainId, address, vault }: { chainId: ChainId; address: Address; vault: VaultData }) {
  const { t, lang } = useI18n();
  const url = vaultUrl(chainId, address, lang);
  return (
    <Panel title={t('tools')} icon={<Wrench size={20} />}>
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() =>
            downloadReminder({
              title: t('ics_title'),
              description: t('ics_desc', { url }),
              url,
              intervalDays: vault.interval / DAY,
            })
          }
        >
          <CalendarPlus size={18} /> {t('ics')}
        </button>
        <a className="btn" href={href.letter(chainId, address)}>
          <FileText size={18} /> {t('letter')}
        </a>
      </div>
      <p className="hint" style={{ marginTop: 10 }}>
        {t('ics_hint')}
      </p>
    </Panel>
  );
}
