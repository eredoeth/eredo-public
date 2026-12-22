import { useEffect, useState } from 'react';
import {
  type Address,
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  erc20Abi,
  getAddress,
  isAddress,
  zeroAddress,
} from 'viem';
import { useBalance, useBlock, useReadContracts } from 'wagmi';
import { factoryAbi, vaultAbiV2 } from '../abi';
import { type ChainId, ETH_TOKEN, KNOWN_TOKENS, knownFactories, type TokenInfo } from '../config';

/**
 * Core vault state. `isVault` is checked against OUR factories (current and legacy) so a look-alike
 * contract is never trusted. A failed registry read never counts as "not a vault": it stays unknown.
 */
/** True when a read failed because the contract has no such function (an older version), not because of the RPC. */
export function isMissingFunction(e: unknown): boolean {
  return e instanceof BaseError && !!e.walk((x) => x instanceof ContractFunctionRevertedError || x instanceof ContractFunctionZeroDataError);
}

/**
 * Core vault state for v1 and v2 vaults. The v2 ABI reads both: their shared functions and events are
 * identical, and v1's uint16 shares decode as the same words as v2's uint32 weights. `version` is 1 when
 * the vault has no VERSION() function, and undefined while unknown (never guessed from an RPC failure).
 */
export function useVault(chainId: ChainId, address: Address) {
  const factories = knownFactories(chainId);
  const v = { address, abi: vaultAbiV2, chainId } as const;

  const registry = useReadContracts({
    contracts: factories.map((f) => ({ address: f, abi: factoryAbi, functionName: 'isVault' as const, args: [address] as const, chainId })),
    query: { enabled: factories.length > 0 },
  });
  const results = registry.data ?? [];
  const anyFailed = results.some((r) => r.status === 'failure');
  const isVault = {
    isLoading: registry.isLoading,
    data: results.some((r) => r.status === 'success' && r.result === true)
      ? true
      : results.length === factories.length && factories.length > 0 && !anyFailed
        ? false
        : undefined,
    error: registry.error ?? (anyFailed ? results.find((r) => r.status === 'failure')?.error ?? null : null),
  };

  const data = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...v, functionName: 'owner' },
      { ...v, functionName: 'pinger' },
      { ...v, functionName: 'status' },
      { ...v, functionName: 'lastPing' },
      { ...v, functionName: 'interval' },
      { ...v, functionName: 'grace' },
      { ...v, functionName: 'deadline' },
      { ...v, functionName: 'claimableFrom' },
      { ...v, functionName: 'heirs' },
      { ...v, functionName: 'feeBps' },
      { ...v, functionName: 'pingerValidUntil' },
    ],
    query: { enabled: isVault.data === true, refetchInterval: 30_000 },
  });

  const ver = useReadContracts({
    contracts: [{ ...v, functionName: 'VERSION' }],
    query: { enabled: isVault.data === true, staleTime: Number.POSITIVE_INFINITY },
  });
  const verResult = ver.data?.[0];
  const detected =
    verResult?.status === 'success' ? Number(verResult.result) : verResult && isMissingFunction(verResult.error) ? 1 : undefined;

  const version = detected === 1 || detected === 2 ? detected : undefined;

  const extra = useReadContracts({
    allowFailure: false,
    contracts: [
      { ...v, functionName: 'messageHash' },
      { ...v, functionName: 'messagePointer' },
      { ...v, functionName: 'nftCount' },
    ],
    query: { enabled: version === 2, refetchInterval: 30_000 },
  });
  const x = extra.data;

  const d = data.data;
  const weights = d ? d[8][1].map(Number) : [];
  return {
    isLoading: isVault.isLoading || data.isLoading || ver.isLoading || (version === 2 && extra.isLoading),
    isVault: isVault.data,
    error: isVault.error ?? data.error ?? (version === undefined ? ver.error ?? verResult?.error : extra.error),
    vault: d && version !== undefined && isVault.data === true && (version === 1 || x) ? {
      version,
      owner: d[0],
      pinger: d[1] === zeroAddress ? undefined : d[1],
      status: Number(d[2]),
      lastPing: Number(d[3]),
      interval: Number(d[4]),
      grace: Number(d[5]),
      deadline: Number(d[6]),
      claimableFrom: Number(d[7]),
      heirs: d[8][0],
      /** v1: basis points summing to 10 000. v2: free weights; each heir gets weight / totalWeight. */
      weights,
      totalWeight: weights.reduce((a, b) => a + b, 0),
      feeBps: Number(d[9]),
      /** The ping key is refused after this time, until the owner signs with their own wallet. */
      pingerValidUntil: Number(d[10]),
      /** v2 only. */
      messageHash: x && x[0] !== `0x${'0'.repeat(64)}` ? x[0] : undefined,
      messagePointer: x && x[1] !== zeroAddress ? x[1] : undefined,
      nftCount: x ? Number(x[2]) : 0,
    } : undefined,
  };
}
export type VaultData = NonNullable<ReturnType<typeof useVault>['vault']>;

// ---------------------------------------------------------------- tokens shown for a vault

const storeKey = (chainId: number, vault: string) => `eredo:tokens:${chainId}:${vault.toLowerCase()}`;

/** Custom ERC-20 addresses the user added for this vault (kept in localStorage). */
export function useCustomTokens(chainId: number, vault: Address) {
  const [list, setList] = useState<Address[]>([]);
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(storeKey(chainId, vault)) ?? '[]') as string[];
      setList(raw.filter((a) => isAddress(a)).map((a) => getAddress(a)));
    } catch {
      setList([]);
    }
  }, [chainId, vault]);
  const add = (a: Address) => {
    const next = [...new Set([...list, getAddress(a)])];
    setList(next);
    try {
      localStorage.setItem(storeKey(chainId, vault), JSON.stringify(next));
    } catch {
      // Storage blocked or full: the token stays listed for this visit only.
    }
  };
  return { list, add };
}

export type Asset = TokenInfo & {
  balance: bigint;
  /** False when the balance could not be read: shown as unavailable, never as zero. */
  balanceKnown: boolean;
  /** Per heir (same order as vault.heirs): amount before fee they are entitled to right now. */
  entitled: bigint[];
};

export function useAssets(chainId: ChainId, vault: Address, heirs: readonly Address[], customTokens: Address[]) {
  const known = KNOWN_TOKENS[chainId] ?? [];
  const extra = customTokens.filter((a) => !known.some((k) => k.address === a));

  const meta = useReadContracts({
    contracts: extra.flatMap((a) => [
      { address: a, abi: erc20Abi, functionName: 'symbol', chainId },
      { address: a, abi: erc20Abi, functionName: 'decimals', chainId },
    ]),
  });
  const extraInfo: TokenInfo[] = extra.flatMap((a, i) => {
    const sym = meta.data?.[2 * i];
    const dec = meta.data?.[2 * i + 1];
    return sym?.status === 'success' && dec?.status === 'success'
      ? [{ address: a, symbol: String(sym.result), decimals: Number(dec.result) }]
      : [];
  });

  const tokens = [ETH_TOKEN, ...known, ...extraInfo];
  const erc20s = tokens.slice(1);

  const eth = useBalance({ address: vault, chainId, query: { refetchInterval: 30_000 } });
  const reads = useReadContracts({
    contracts: [
      ...erc20s.map((tk) => ({
        address: tk.address,
        abi: erc20Abi,
        functionName: 'balanceOf' as const,
        args: [vault] as const,
        chainId,
      })),
      ...tokens.flatMap((tk) =>
        heirs.map((h) => ({
          address: vault,
          abi: vaultAbiV2,
          functionName: 'entitlement' as const,
          args: [tk.address, h] as const,
          chainId,
        })),
      ),
    ],
    query: { refetchInterval: 30_000 },
  });

  const r = reads.data ?? [];
  const num = (i: number) => {
    const x = r[i];
    return x?.status === 'success' ? BigInt(x.result as bigint) : undefined;
  };
  const assets: Asset[] = tokens.map((tk, ti) => {
    const balance = ti === 0 ? eth.data?.value : num(ti - 1);
    return {
      ...tk,
      balance: balance ?? 0n,
      balanceKnown: balance !== undefined,
      entitled: heirs.map((_, hi) => num(erc20s.length + ti * heirs.length + hi) ?? 0n),
    };
  });

  return { assets, isLoading: eth.isLoading || reads.isLoading };
}

/** Current time on the vault's chain (block timestamp), so countdowns match what the contract sees. */
export function useChainNow(chainId: ChainId) {
  const block = useBlock({ chainId, query: { refetchInterval: 30_000 } });
  return block.data ? Number(block.data.timestamp) : Math.floor(Date.now() / 1000);
}
