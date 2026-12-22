import { useState } from 'react';
import { Image } from 'lucide-react';
import { type Address, maxUint256, zeroAddress, erc1155Abi, erc721Abi, getAddress, isAddress, isAddressEqual } from 'viem';
import { useConnection, useReadContracts } from 'wagmi';
import { vaultAbiV2 } from '../abi';
import type { ChainId } from '../config';
import { useI18n } from '../i18n';
import { shortAddr } from '../lib/format';
import { useTx, useWrite } from '../lib/tx';
import type { VaultData } from '../lib/vault';
import { ErrorText, Panel, TxStatus } from './ui';

const PAGE = 25;
const ERC721 = 0;
const ERC1155 = 1;
const same = (a?: string, b?: string) => !!a && !!b && isAddressEqual(a as Address, b as Address);

type Item = { token: Address; id: bigint; kind: number };
type Vault = VaultData;

/**
 * NFTs held by a v2 vault. Each item goes whole to one heir: the one the owner assigned (if still an heir),
 * otherwise the first heir. Anyone can send NFTs to a vault, so the index can hold spam: it is paged.
 */
export function NftPanel(props: { chainId: ChainId; address: Address; vault: Vault; isOwner: boolean; alive: boolean }) {
  const { chainId, address, vault, isOwner, alive } = props;
  const { t } = useI18n();
  const me = useConnection().address;
  const write = useWrite();
  const tx = useTx(chainId);
  const [shown, setShown] = useState(PAGE);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const v = { address, abi: vaultAbiV2, chainId } as const;
  const count = vault.nftCount;

  const list = useReadContracts({
    allowFailure: false,
    contracts: [{ ...v, functionName: 'nfts', args: [0n, BigInt(Math.min(shown, count))] }],
    query: { enabled: count > 0 },
  });
  const items: Item[] = (list.data?.[0] ?? []).map((n) => ({ token: n.token, id: n.id, kind: Number(n.kind) }));

  // Per item: is it still held (owner / balance), the owner's choice, the effective heir, a symbol to show.
  const details = useReadContracts({
    contracts: items.flatMap((n) => [
      n.kind === ERC721
        ? ({ address: n.token, abi: erc721Abi, functionName: 'ownerOf', args: [n.id], chainId } as const)
        : ({ address: n.token, abi: erc1155Abi, functionName: 'balanceOf', args: [address, n.id], chainId } as const),
      { ...v, functionName: 'nftHeirAssigned', args: [n.token, n.id] } as const,
      { ...v, functionName: 'nftHeir', args: [n.token, n.id] } as const,
      { address: n.token, abi: erc721Abi, functionName: 'symbol', chainId } as const,
    ]),
    query: { enabled: items.length > 0, refetchInterval: 30_000 },
  });
  const rows = items.map((n, i) => {
    const d = details.data;
    const holding = d?.[4 * i];
    const assigned = d?.[4 * i + 1];
    const heir = d?.[4 * i + 2];
    const symbol = d?.[4 * i + 3];
    const amount =
      holding?.status !== 'success'
        ? undefined
        : n.kind === ERC721
          ? same(holding.result as Address, address)
            ? 1n
            : 0n
          : (holding.result as bigint);
    return {
      ...n,
      key: `${n.token.toLowerCase()}:${n.id}`,
      amount,
      assigned: assigned?.status === 'success' ? (assigned.result as Address) : undefined,
      heir: heir?.status === 'success' ? (heir.result as Address) : undefined,
      symbol: symbol?.status === 'success' && typeof symbol.result === 'string' ? symbol.result.slice(0, 12) : undefined,
    };
  });
  const held = rows.filter((r) => r.amount === undefined || r.amount > 0n);
  const changes = rows.filter((r) => draft[r.key] !== undefined && draft[r.key] !== (r.assigned ?? '')).slice(0, 100);

  const heirLabel = (a?: Address) => {
    if (!a) return '—';
    const i = vault.heirs.findIndex((h) => same(h, a));
    return `${i >= 0 ? `${t('heir')} ${i + 1} · ` : ''}${shortAddr(a)}${same(a, me) ? ` (${t('you')})` : ''}`;
  };

  const saveAssignments = () =>
    tx.run(
      () =>
        write.mutateAsync({
          ...v,
          functionName: 'setNftHeirs',
          args: [changes.map((r) => r.token), changes.map((r) => r.id), changes.map((r) => (draft[r.key] || '0x0000000000000000000000000000000000000000') as Address)],
        }),
      { address, abi: vaultAbiV2, eventName: 'NftHeirSet' },
    );

  const withdraw = (r: (typeof rows)[number]) =>
    me &&
    tx.run(
      () =>
        r.kind === ERC721
          ? write.mutateAsync({ ...v, functionName: 'withdrawERC721', args: [r.token, r.id, me] })
          : write.mutateAsync({ ...v, functionName: 'withdrawERC1155', args: [r.token, r.id, r.amount ?? 0n, me] }),
      { address, abi: vaultAbiV2, eventName: 'NftWithdrawn', match: (a) => same(a.token as string, r.token) && a.id === r.id },
    );

  const claim = (r: (typeof rows)[number]) =>
    tx.run(
      () =>
        r.kind === ERC721
          ? write.mutateAsync({ ...v, functionName: 'claimERC721', args: [r.token, r.id] })
          : write.mutateAsync({ ...v, functionName: 'claimERC1155', args: [r.token, r.id] }),
      { address, abi: vaultAbiV2, eventName: 'NftClaimed', match: (a) => same(a.token as string, r.token) && a.id === r.id },
    );

  if (count === 0 && !(isOwner && alive)) return null;

  return (
    <Panel title={t('nfts')} icon={<Image size={20} />}>
      {count === 0 || (list.isSuccess && held.length === 0) ? (
        <p className="muted">{t('nft_empty')}</p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="asset-table nft-table">
            <tbody>
              {held.map((r) => (
                <tr key={r.key}>
                  <td>
                    <span className="token">
                      <span className="token-icon">{(r.symbol ?? 'NFT').slice(0, 4)}</span>
                      <span>
                        {r.symbol ?? shortAddr(r.token)}{' '}
                        <span className="mono" dir="ltr">
                          #{r.id.toString().length > 12 ? `${r.id.toString().slice(0, 6)}…${r.id.toString().slice(-4)}` : r.id.toString()}
                        </span>
                        {r.kind === ERC1155 && r.amount !== undefined && (
                          <span className="muted" dir="ltr">
                            {' '}
                            ×{r.amount.toString()}
                          </span>
                        )}
                      </span>
                    </span>
                    <div className="hint mono" dir="ltr" title={r.token}>
                      {shortAddr(r.token)}
                    </div>
                  </td>
                  <td>
                    <small className="muted">{t('nft_heir')}</small>
                    {isOwner && alive ? (
                      <select
                        className="select"
                        aria-label={`${t('nft_heir')} ${r.symbol ?? ''} #${r.id}`}
                        value={draft[r.key] ?? r.assigned ?? ''}
                        onChange={(e) => setDraft({ ...draft, [r.key]: e.target.value })}
                      >
                        <option value="">{t('nft_default_heir')}</option>
                        {vault.heirs.map((h, i) => (
                          <option key={h} value={h}>
                            {t('heir')} {i + 1} · {shortAddr(h)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div>{heirLabel(r.heir)}</div>
                    )}
                  </td>
                  <td className="amount">
                    {isOwner && alive && (
                      <button type="button" className="btn btn-sm" disabled={tx.busy || !r.amount} onClick={() => withdraw(r)}>
                        {t('withdraw')}
                      </button>
                    )}
                    {!alive && (
                      <button type="button" className="btn btn-primary btn-sm" disabled={tx.busy || !r.amount} onClick={() => claim(r)}>
                        {t('nft_claim')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {count > shown && (
        <button type="button" className="btn btn-link" onClick={() => setShown(shown + PAGE)}>
          {t('nft_more', { n: count - shown })}
        </button>
      )}
      {isOwner && alive && changes.length > 0 && (
        <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} disabled={tx.busy} onClick={saveAssignments}>
          {t('nft_assign', { n: changes.length })}
        </button>
      )}
      <TxStatus state={tx.state} chainId={chainId} />
      {alive && (
        <p className="hint" style={{ marginTop: 10 }}>
          {t('nft_hint')}
        </p>
      )}
      {alive && <TrackForm chainId={chainId} address={address} known={items} />}
    </Panel>
  );
}

/** For NFTs sent with a plain transferFrom, which gives the vault no notification. */
function TrackForm({ chainId, address, known }: { chainId: ChainId; address: Address; known: Item[] }) {
  const { t } = useI18n();
  const write = useWrite();
  const tx = useTx(chainId);
  const [token, setToken] = useState('');
  const [id, setId] = useState('');
  const [kind, setKind] = useState(ERC721);
  const [error, setError] = useState('');

  return (
    <details className="setting" style={{ marginTop: 12 }} open={tx.state.status !== 'idle' || undefined}>
      <summary>{t('nft_track')}</summary>
      <form
        className="stack"
        style={{ gap: 10 }}
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          const tk = token.trim();
          if (!isAddress(tk) || tk === zeroAddress) return setError(t('err_addr'));
          if (!/^\d{1,78}$/.test(id.trim())) return setError(t('err_nft_id'));
          const tokenId = BigInt(id.trim());
          if (tokenId > maxUint256) return setError(t('err_nft_id'));
          if (known.some((n) => same(n.token, tk) && n.id === tokenId)) return setError(t('nft_known'));
          await tx.run(
            () => write.mutateAsync({ address, abi: vaultAbiV2, functionName: 'trackNft', args: [getAddress(tk), tokenId, kind], chainId }),
            { address, abi: vaultAbiV2, eventName: 'NftTracked', match: (a) => same(a.token as string, tk) && a.id === tokenId },
          );
        }}
      >
        <p className="hint">{t('nft_track_hint')}</p>
        <label className="field">
          {t('nft_contract')}
          <input dir="ltr" className="input mono" placeholder="0x…" value={token} onChange={(e) => setToken(e.target.value)} spellCheck={false} />
        </label>
        <div className="grid-2">
          <label className="field">
            {t('nft_id')}
            <input dir="ltr" className="input mono" inputMode="numeric" value={id} onChange={(e) => setId(e.target.value)} />
          </label>
          <label className="field">
            {t('nft_standard')}
            <select className="select" value={kind} onChange={(e) => setKind(Number(e.target.value))}>
              <option value={ERC721}>{t('nft_kind_721')}</option>
              <option value={ERC1155}>{t('nft_kind_1155')}</option>
            </select>
          </label>
        </div>
        <ErrorText>{error}</ErrorText>
        <TxStatus state={tx.state} chainId={chainId} />
        <button type="submit" className="btn" style={{ alignSelf: 'flex-start' }} disabled={tx.busy}>
          {t('add')}
        </button>
      </form>
    </details>
  );
}
