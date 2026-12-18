import { type Address, getAddress, isAddress, isAddressEqual, zeroAddress } from 'viem';
import { normalize, toCoinType } from 'viem/ens';
import { getEnsAddress } from 'wagmi/actions';
import { mainnet } from 'wagmi/chains';
import { config, MAX_HEIRS } from '../config';
import type { Key } from '../i18n';
import { fmtPct } from './format';
import { equalShares, type Frac, fracBps, isOne, parseShare, type ShareMode, sumShares, toBps, toWeights } from './shares';

/** `pct`: the share as typed, a percentage ("33.5") or, for v2 vaults, a fraction ("1/3"). */
export type HeirRow = { input: string; pct: string };
/**
 * `weights` are what the contract stores: basis points summing to 10 000 for v1 vaults, the smallest
 * integer weights with the exact ratios for v2. `shares` keeps the reviewed text of each row.
 */
export type ParsedHeirs = {
  chainId: number;
  mode: ShareMode;
  inputs: string[];
  shares: string[];
  addresses: Address[];
  weights: number[];
  totalWeight: number;
};
export type FormError = { key: Key; vars?: Record<string, string | number> };

export const emptyRow = (): HeirRow => ({ input: '', pct: '' });

/** Running total of the rows: exact when every row parses, rounded basis points for display. */
export function rowsTotal(rows: HeirRow[]) {
  const { total, allValid } = sumShares(rows.map((r) => r.pct));
  return { bps: fracBps(total), complete: allValid && isOne(total) };
}

export function splitEqually(rows: HeirRow[], mode: ShareMode = 'bps'): HeirRow[] {
  const shares = equalShares(rows.length, mode);
  return rows.map((r, i) => ({ ...r, pct: shares[i] ?? '' }));
}

/** Read only the requested network's record. A missing record or RPC error must never pick a different chain. */
export async function resolveEnsFor(name: string, chainId: number): Promise<Address | null> {
  return getEnsAddress(config, {
    name: normalize(name),
    chainId: mainnet.id,
    coinType: chainId === mainnet.id ? undefined : toCoinType(chainId),
    strict: true,
  });
}

/** Inputs that the form treats as ENS names rather than hex addresses. */
export const looksLikeEnsName = (input: string) => !isAddress(input) && input.includes('.');

/** Validates rows and resolves ENS names for the vault's chain. Mirrors the contract's checks. */
export async function resolveHeirs(
  rows: HeirRow[],
  locale: string,
  chainId: number,
  blocked: readonly Address[] = [],
  mode: ShareMode = 'bps',
): Promise<ParsedHeirs | FormError> {
  if (rows.length === 0 || rows.length > MAX_HEIRS) return { key: 'err_count' };

  const addresses: Address[] = [];
  const fracs: Frac[] = [];
  for (const [i, row] of rows.entries()) {
    const input = row.input.trim();
    let addr: Address | null = null;
    if (isAddress(input)) addr = getAddress(input);
    else if (looksLikeEnsName(input)) {
      try {
        addr = await resolveEnsFor(input, chainId);
      } catch {
        addr = null;
      }
      if (!addr) return { key: 'err_ens', vars: { name: input } };
    } else return { key: 'err_address', vars: { n: i + 1 } };

    if (!isAddress(addr) || addr === zeroAddress || blocked.some((a) => isAddressEqual(a, addr))) {
      return { key: 'err_address', vars: { n: i + 1 } };
    }
    const share = parseShare(row.pct);
    // v1 vaults store basis points: a share with no exact basis-point value (1/3) is refused, never rounded.
    if (!share || (mode === 'bps' && toBps(share) === null)) return { key: mode === 'bps' ? 'err_share_bps' : 'err_share_v2' };
    addresses.push(getAddress(addr));
    fracs.push(share);
  }

  if (new Set(addresses.map((a) => a.toLowerCase())).size !== addresses.length) return { key: 'err_duplicate' };
  const { total } = sumShares(rows.map((r) => r.pct));
  if (!isOne(total)) return { key: 'err_sum', vars: { total: fmtPct(fracBps(total), locale) } };
  const weights = mode === 'bps' ? fracs.map((f) => toBps(f) as number) : toWeights(fracs);
  if (!weights) return { key: 'err_share_v2' };
  return {
    chainId,
    mode,
    inputs: rows.map((r) => r.input.trim()),
    shares: rows.map((r) => r.pct.trim()),
    addresses,
    weights,
    totalWeight: weights.reduce((a, b) => a + b, 0),
  };
}

export const isFormError = (r: ParsedHeirs | FormError): r is FormError => 'key' in r;

/** Recheck names immediately before signing. Always submit the original, reviewed addresses and shares. */
export async function verifyReviewedHeirs(
  reviewed: ParsedHeirs,
  rows: HeirRow[],
  locale: string,
  chainId: number,
  blocked: readonly Address[] = [],
): Promise<FormError | null> {
  const changed: FormError = { key: 'err_review_changed' };
  if (reviewed.chainId !== chainId || rows.length !== reviewed.addresses.length ||
      rows.some((row, i) => row.input.trim() !== reviewed.inputs[i] || row.pct.trim() !== reviewed.shares[i])) {
    return changed;
  }
  const current = await resolveHeirs(rows, locale, chainId, blocked, reviewed.mode);
  if (isFormError(current)) return current;
  return current.addresses.some((a, i) => a !== reviewed.addresses[i]) || current.weights.some((w, i) => w !== reviewed.weights[i])
    ? changed
    : null;
}
