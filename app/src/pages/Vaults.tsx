import { useEffect, useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { Search, Users, Vault as VaultIcon } from 'lucide-react';
import { type Address, getAddress, isAddress } from 'viem';
import { useConnection, useReadContracts } from 'wagmi';
import { factoryAbi, vaultAbi, vaultAbiV2 } from '../abi';
import { knownFactories, supportedChains } from '../config';
import { Panel, StatusBadge } from '../components/ui';
import { useI18n } from '../i18n';
import { shortAddr } from '../lib/format';
import { fmtShare } from '../lib/shares';
import { navigate } from '../router';

type Found = { chainId: number; vault: Address; role: 'owner' | 'heir' };

export function Vaults({ who }: { who?: string }) {
  const { t, href } = useI18n();
  const me = useConnection().address;
  const target = who && isAddress(who) ? getAddress(who) : me;
  const [input, setInput] = useState(target ?? '');
  useEffect(() => setInput(target ?? ''), [target]);

  return (
    <div className="wrap page">
      <div className="page-head">
        <div>
          <h1>{t('vaults_title')}</h1>
          <p>{t('lookup_hint')}</p>
        </div>
      </div>
      <form
        className="panel row"
        style={{ flexWrap: 'nowrap', marginBottom: 20 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (isAddress(input.trim())) navigate(href.vaults(getAddress(input.trim())));
        }}
      >
        <input
          dir="ltr"
          className="input mono"
          placeholder="0x…"
          aria-label={t('lookup_hint')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          spellCheck={false}
        />
        <button type="submit" className="btn btn-primary">
          <Search size={18} /> {t('search')}
        </button>
      </form>
      {target && <Results key={target} who={target} />}
    </div>
  );
}

/** Entries read per index and per chain, and added by each "Show more". */
const PAGE = 50;

function Results({ who }: { who: Address }) {
  const { t, locale, href } = useI18n();
  const chains = supportedChains;
  // Every registry to read: the current factory of each chain, then its legacy factories.
  const sources = chains.flatMap((c) => knownFactories(c.id).map((factory) => ({ chainId: c.id, factory })));
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [who]);

  // 0) how many entries each factory holds. Anyone can name any address as an heir, so the
  //    heir index may be flooded: it is only ever read page by page, oldest first.
  const counts = useReadContracts({
    contracts: sources.flatMap((s) => [
      { address: s.factory, abi: factoryAbi, functionName: 'vaultsOfCount' as const, args: [who] as const, chainId: s.chainId },
      { address: s.factory, abi: factoryAbi, functionName: 'vaultsAsHeirCount' as const, args: [who] as const, chainId: s.chainId },
    ]),
  });

  // 1) the first `limit` entries of the indexes stored on-chain by each factory
  const page = [who, 0n, BigInt(limit)] as const;
  const index = useReadContracts({
    contracts: sources.flatMap((s) => [
      { address: s.factory, abi: factoryAbi, functionName: 'vaultsOf' as const, args: page, chainId: s.chainId },
      { address: s.factory, abi: factoryAbi, functionName: 'vaultsAsHeir' as const, args: page, chainId: s.chainId },
    ]),
    query: { placeholderData: keepPreviousData },
  });
  const hasMore = (counts.data ?? []).some((x) => x.status === 'success' && Number(x.result) > limit);

  const found: Found[] = sources.flatMap((s, i) => {
    const owned = index.data?.[2 * i];
    const asHeir = index.data?.[2 * i + 1];
    return [
      ...(owned?.status === 'success' ? (owned.result as readonly Address[]) : []).map((vault) => ({ chainId: s.chainId, vault, role: 'owner' as const })),
      ...(asHeir?.status === 'success' ? (asHeir.result as readonly Address[]) : []).map((vault) => ({ chainId: s.chainId, vault, role: 'heir' as const })),
    ];
  });

  // 2) live status, and the current share (the heir index is append-only)
  type Id = (typeof chains)[number]['id'];
  const details = useReadContracts({
    contracts: found.flatMap((f) => [
      { address: f.vault, abi: vaultAbi, functionName: 'status' as const, chainId: f.chainId as Id },
      // v1 vaults answer shareOf (basis points); v2 vaults weightOf and totalWeight.
      { address: f.vault, abi: vaultAbi, functionName: 'shareOf' as const, args: [who] as const, chainId: f.chainId as Id },
      { address: f.vault, abi: vaultAbiV2, functionName: 'weightOf' as const, args: [who] as const, chainId: f.chainId as Id },
      { address: f.vault, abi: vaultAbiV2, functionName: 'totalWeight' as const, chainId: f.chainId as Id },
    ]),
    query: { enabled: found.length > 0 },
  });

  if (index.isLoading) return <p className="muted">{t('loading')}</p>;

  const rows = found.map((f, i) => {
    const status = details.data?.[4 * i];
    const bps = details.data?.[4 * i + 1];
    const weight = details.data?.[4 * i + 2];
    const total = details.data?.[4 * i + 3];
    const share =
      weight?.status === 'success' && total?.status === 'success'
        ? { weight: Number(weight.result), total: Number(total.result) }
        : bps?.status === 'success'
          ? { weight: Number(bps.result), total: 10_000 }
          : undefined;
    return { ...f, status: status?.status === 'success' ? Number(status.result) : undefined, share };
  });
  const owned = rows.filter((r) => r.role === 'owner');
  // The heir index is append-only: only a share read as positive right now counts.
  const inherited = rows.filter((r) => r.role === 'heir' && r.share !== undefined && r.share.weight > 0);
  // One of shareOf / weightOf always fails (each exists in one version only): a row fails when its status or its share is unknown.
  const readFailed =
    [...(counts.data ?? []), ...(index.data ?? [])].some((x) => x.status === 'failure') ||
    (details.isSuccess && rows.some((r) => r.status === undefined || (r.role === 'heir' && r.share === undefined))) ||
    counts.isError ||
    index.isError ||
    details.isError;

  const list = (items: typeof rows) =>
    items.length === 0 ? (
      <p className="empty">{t('none')}</p>
    ) : (
      <ul className="vault-list">
        {items.map((r) => (
          <li key={`${r.chainId}-${r.vault}`}>
            <a href={href.vault(r.chainId, r.vault)}>
              <span className="mono" dir="ltr">
                {shortAddr(r.vault)}
              </span>
              {r.status !== undefined ? <StatusBadge status={r.status} /> : <span />}
              <small>
                {chains.find((c) => c.id === r.chainId)?.name}
                {r.role === 'heir' && r.share !== undefined && <> | {t('your_share', { share: fmtShare(r.share.weight, r.share.total, locale) })}</>}
              </small>
            </a>
          </li>
        ))}
      </ul>
    );

  return (
    <div className="stack">
      {readFailed && (
        <p className="notice warn" role="alert">
          {t('err_read')}
        </p>
      )}
      <div className="grid-2">
        <Panel title={t('owned')} icon={<VaultIcon size={20} />}>
          {list(owned)}
        </Panel>
        <Panel title={t('inherit')} icon={<Users size={20} />}>
          {list(inherited)}
        </Panel>
      </div>
      {hasMore && (
        <button type="button" className="btn" style={{ alignSelf: 'center' }} disabled={index.isFetching} onClick={() => setLimit((n) => n + PAGE)}>
          {t('show_more')}
        </button>
      )}
    </div>
  );
}
