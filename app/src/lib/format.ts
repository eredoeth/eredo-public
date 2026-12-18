import { BaseError, formatUnits } from 'viem';

export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function fmtAmount(value: bigint, decimals: number, maxFraction = 6): string {
  const [int = '0', frac = ''] = formatUnits(value, decimals).split('.');
  const f = frac.slice(0, maxFraction).replace(/0+$/, '');
  if (!f && value > 0n && int === '0') return `<0.${'0'.repeat(maxFraction - 1)}1`;
  return f ? `${int}.${f}` : int;
}

/** Basis points -> percent string without trailing zeros (2500 -> "25", 3333 -> "33.33"). */
export const bpsToPct = (bps: number | bigint) => (Number(bps) / 100).toFixed(2).replace(/\.?0+$/, '');

/** A share or fee as a percentage written the reader's way: "0.3%", "0,3 %", "%0,3". */
export const fmtPct = (bps: number | bigint, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(Number(bps) / 10_000);

export function fmtDate(ts: number | bigint, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Number(ts) * 1000));
}

export function fmtDay(ts: number | bigint, locale: string) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(Number(ts) * 1000));
}

/** "180 days", "6 months" with each language's own plural rules (Intl handles Arabic, Russian…). */
export function fmtDuration(n: number, unit: 'day' | 'month', locale: string) {
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n);
}

/** "in 3 days" / "dans 3 jours" / "خلال 3 أيام" */
export function fmtRelative(targetTs: number | bigint, locale: string, nowMs = Date.now()) {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const diff = Number(targetTs) - nowMs / 1000;
  const abs = Math.abs(diff);
  if (abs >= 2 * 86_400) return rtf.format(Math.round(diff / 86_400), 'day');
  if (abs >= 2 * 3_600) return rtf.format(Math.round(diff / 3_600), 'hour');
  return rtf.format(Math.round(diff / 60), 'minute');
}

export function errMsg(e: unknown): string {
  if (e instanceof BaseError) return e.shortMessage || e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
