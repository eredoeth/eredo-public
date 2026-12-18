import { type Address, getAddress, isAddress, isAddressEqual, zeroAddress } from 'viem';
import { normalize, toCoinType } from 'viem/ens';
import { getEnsAddress } from 'wagmi/actions';
import { mainnet } from 'wagmi/chains';
import { BPS, config, MAX_HEIRS } from '../config';
import type { Key } from '../i18n';
import { bpsToPct, fmtPct } from './format';

export type HeirRow = { input: string; pct: string };
export type ParsedHeirs = { chainId: number; inputs: string[]; addresses: Address[]; shares: number[] };
export type FormError = { key: Key; vars?: Record<string, string | number> };

export const emptyRow = (): HeirRow => ({ input: '', pct: '' });

export function pctToBps(pct: string): number {
  const value = pct.trim().replace(',', '.');
  // One basis point is the smallest supported share. Never round a user's choice.
  if (!/^(?:\d{1,3}(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return Number.NaN;
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export function totalBps(rows: HeirRow[]) {
  return rows.reduce((sum, r) => sum + (pctToBps(r.pct) || 0), 0);
}

export function splitEqually(rows: HeirRow[]): HeirRow[] {
  const n = rows.length;
  const each = Math.floor(BPS / n);
  const rest = BPS - each * n;
  return rows.map((r, i) => ({ ...r, pct: bpsToPct(each + (i < rest ? 1 : 0)) }));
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
): Promise<ParsedHeirs | FormError> {
  if (rows.length === 0 || rows.length > MAX_HEIRS) return { key: 'err_count' };

  const addresses: Address[] = [];
  const shares: number[] = [];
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
    const bps = pctToBps(row.pct);
    if (!(bps > 0)) return { key: 'err_share' };
    addresses.push(getAddress(addr));
    shares.push(bps);
  }

  if (new Set(addresses.map((a) => a.toLowerCase())).size !== addresses.length) return { key: 'err_duplicate' };
  const total = shares.reduce((a, b) => a + b, 0);
  if (total !== BPS) return { key: 'err_sum', vars: { total: fmtPct(total, locale) } };
  return { chainId, inputs: rows.map((r) => r.input.trim()), addresses, shares };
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
      rows.some((row, i) => row.input.trim() !== reviewed.inputs[i] || pctToBps(row.pct) !== reviewed.shares[i])) {
    return changed;
  }
  const current = await resolveHeirs(rows, locale, chainId, blocked);
  if (isFormError(current)) return current;
  return current.addresses.some((a, i) => a !== reviewed.addresses[i]) ? changed : null;
}
