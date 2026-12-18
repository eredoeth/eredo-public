import { fmtPct } from './format.ts';

/**
 * Exact shares. v1 vaults store basis points (1/3 is impossible), v2 vaults store free integer
 * weights (heir receives weight / totalWeight), so a share typed as "1/3" or "33.5" is kept as an
 * exact fraction until it is turned into on-chain numbers.
 */
export type Frac = { n: bigint; d: bigint };
export type ShareMode = 'bps' | 'weights';

export const MAX_WEIGHT = 2n ** 32n - 1n;
const ONE: Frac = { n: 1n, d: 1n };

const abs = (a: bigint) => (a < 0n ? -a : a);
export function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
const lcm = (a: bigint, b: bigint) => (a / gcd(a, b)) * b;

export function reduce({ n, d }: Frac): Frac {
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}

export const add = (a: Frac, b: Frac): Frac => reduce({ n: a.n * b.d + b.n * a.d, d: a.d * b.d });
export const isOne = (f: Frac) => f.n === f.d;

/**
 * "33.5", "33,5", "33.5 %" (percent of the estate) or "1/3" (fraction of the estate).
 * Percentages take at most 6 decimals. Returns null for anything else, zero, or more than the whole.
 */
export function parseShare(input: string): Frac | null {
  // A fraction of the estate and a percentage are separate units. Never interpret "1/2%" as 50%.
  const raw = input.trim();
  const frac = /^(\d{1,9})\s*\/\s*(\d{1,9})$/.exec(raw);
  const s = raw.replace(',', '.').replace(/\s*%$/, '');
  let f: Frac | null = null;
  if (frac) {
    f = { n: BigInt(frac[1]!), d: BigInt(frac[2]!) };
    if (f.d === 0n) return null;
  } else if (/^(?:\d{1,3}(?:\.\d{0,6})?|\.\d{1,6})$/.test(s)) {
    const [whole = '', decimals = ''] = s.split('.');
    const scale = 10n ** BigInt(decimals.length);
    f = { n: BigInt(whole || '0') * scale + BigInt(decimals || '0'), d: 100n * scale };
  }
  if (!f || f.n === 0n || f.n > f.d) return null;
  return reduce(f);
}

/** Sum of the rows that parse, and whether every row parsed. */
export function sumShares(inputs: string[]): { total: Frac; allValid: boolean } {
  let total: Frac = { n: 0n, d: 1n };
  let allValid = true;
  for (const s of inputs) {
    const f = parseShare(s);
    if (f) total = add(total, f);
    else allValid = false;
  }
  return { total, allValid };
}

/** Basis points for v1 vaults, only when exact (1/3 has none). */
export function toBps(f: Frac): number | null {
  const scaled = f.n * 10_000n;
  return scaled % f.d === 0n ? Number(scaled / f.d) : null;
}

/** Smallest integer weights with exactly these ratios, or null if one would exceed uint32. */
export function toWeights(fracs: Frac[]): number[] | null {
  if (fracs.length === 0) return null;
  const den = fracs.reduce((acc, f) => lcm(acc, f.d), 1n);
  let w = fracs.map((f) => f.n * (den / f.d));
  const g = w.reduce((acc, x) => gcd(acc, x), 0n) || 1n;
  w = w.map((x) => x / g);
  return w.every((x) => x > 0n && x <= MAX_WEIGHT) ? w.map(Number) : null;
}

/** Approximate basis points of a weight, for bars and rounded labels. */
export const weightBps = (weight: number, total: number) => (total > 0 ? Math.round((weight * 10_000) / total) : 0);

/**
 * "50 %" when the percentage is exact to two decimals, otherwise "≈33.33 % (1/3)": the reader sees both
 * the familiar number and the exact share the contract applies.
 */
export function fmtShare(weight: number, total: number, locale: string): string {
  if (total <= 0) return '—';
  const f = reduce({ n: BigInt(weight), d: BigInt(total) });
  const bps = toBps(f);
  if (bps !== null) return fmtPct(bps, locale);
  return `≈${fmtPct(weightBps(weight, total), locale)} (${f.n}/${f.d})`;
}

/** Text to prefill an edit form with: "25" when exact as a percentage, otherwise "1/3". */
export function shareInput(weight: number, total: number): string {
  const f = reduce({ n: BigInt(weight), d: BigInt(total) });
  const bps = toBps(f);
  if (bps !== null) return (bps / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${f.n}/${f.d}`;
}

/** Equal shares for n heirs: "25" each when exact, "1/3" each otherwise (v1: basis points, rest to the first). */
export function equalShares(n: number, mode: ShareMode): string[] {
  if (n <= 0) return [];
  if (10_000 % n === 0 || mode === 'bps') {
    const each = Math.floor(10_000 / n);
    const rest = 10_000 - each * n;
    return Array.from({ length: n }, (_, i) => ((each + (i < rest ? 1 : 0)) / 100).toFixed(2).replace(/\.?0+$/, ''));
  }
  return Array.from({ length: n }, () => `1/${n}`);
}

/** Rounded percentage of a sum of shares, for the running total under the form. */
export const fracBps = (f: Frac) => Number((f.n * 10_000n + f.d / 2n) / f.d);

export { ONE };
