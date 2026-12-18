import type { ReactNode } from 'react';
import { VaultStatus } from '../config';
import { useI18n } from '../i18n';
import { fmtDate, fmtDay, fmtDuration, fmtRelative, shortAddr } from '../lib/format';
import { fmtShare, weightBps } from '../lib/shares';
import { GuillocheBand, Rosette } from './Guilloche';
import { SealMark } from './Logo';
import { StatusBadge } from './ui';

export function DeedSeal() {
  return (
    <div className="deed-seal">
      <Rosette />
      <SealMark />
    </div>
  );
}

type TimelineProps = { lastPing: number; interval: number; grace: number; now: number; compact?: boolean };

/** Silence period, then grace period, then the vault opens. The filled part is time already elapsed. */
export function Timeline({ lastPing, interval, grace, now, compact = false }: TimelineProps) {
  const { t, locale } = useI18n();
  const total = interval + grace;
  const elapsed = Math.min(1, Math.max(0, (now - lastPing) / total));
  const silencePct = (interval / total) * 100;
  return (
    <div className="timeline">
      <div className="tl-track" role="img" aria-label={`${Math.round(elapsed * 100)}%`}>
        <span className="tl-silence" style={{ width: `${silencePct}%` }} />
        <span className="tl-grace" style={{ width: `${100 - silencePct}%` }} />
        <span className="tl-elapsed" style={{ width: `${elapsed * 100}%` }} />
      </div>
      {!compact && (
        <div className="tl-ends">
          <span>
            <strong>{t('last_signal')}</strong>
            {fmtDay(lastPing, locale)}
          </span>
          <span>
            <strong>{t('status_2')}</strong>
            {fmtDay(lastPing + total, locale)}
          </span>
        </div>
      )}
      <div className="tl-legend">
        <span>
          <i className="k-silence" />
          {t('legend_silence', { days: fmtDuration(Math.round(interval / 86_400), 'day', locale) })}
        </span>
        <span>
          <i className="k-grace" />
          {t('legend_grace', { days: fmtDuration(Math.round(grace / 86_400), 'day', locale) })}
        </span>
      </div>
    </div>
  );
}

/** `weight / total` of the estate: basis points out of 10 000 for v1 vaults, free weights for v2. */
export type HeirShare = { address: string; weight: number; total: number };

/** One row per heir: address, a bar drawn to the share, the percentage; optional detail beneath. */
export function ShareBars({ heirs, detail }: { heirs: HeirShare[]; detail?: (h: HeirShare, i: number) => ReactNode }) {
  const { locale } = useI18n();
  return (
    <div className="shares">
      {heirs.map((h, i) => (
        <div key={h.address}>
          <div className="share-row">
            <span className="mono" dir="ltr" title={h.address}>
              {shortAddr(h.address)}
            </span>
            <span className="share-bar">
              <span className="share-fill" style={{ width: `${weightBps(h.weight, h.total) / 100}%`, display: 'block' }} />
            </span>
            <span className="share-val">{fmtShare(h.weight, h.total, locale)}</span>
          </div>
          {detail?.(h, i)}
        </div>
      ))}
    </div>
  );
}

type DeedProps = {
  chainName: string;
  address: string;
  status: number;
  lastPing: number;
  interval: number;
  grace: number;
  now: number;
  heirs: HeirShare[];
  sample?: boolean;
  heirDetail?: (h: HeirShare, i: number) => ReactNode;
  children?: ReactNode;
};

/** The vault drawn as a notarised deed. Used live on the vault page and as the example on the home page. */
export function Deed(p: DeedProps) {
  const { t, locale } = useI18n();
  const opensAt = p.lastPing + p.interval + p.grace;
  return (
    <article className="deed">
      <GuillocheBand />
      <div className="deed-inner">
        <header className="deed-head">
          <div className="deed-kicker">
            <StatusBadge status={p.status} />
            <span>{p.chainName}</span>
            {p.sample && <span className="badge is-sample">{t('example')}</span>}
          </div>
          <h2 className="deed-title">{t('vault')}</h2>
          <div className="deed-no mono" dir="ltr">
            {p.address}
          </div>
          <p className="deed-countdown">
            {p.status === VaultStatus.Claimable
              ? t('opened_at', { date: fmtDate(opensAt, locale) })
              : t('opens_in', { when: fmtRelative(opensAt, locale, p.now * 1000) })}
          </p>
        </header>
        <DeedSeal />
        <div className="deed-time">
          <Timeline lastPing={p.lastPing} interval={p.interval} grace={p.grace} now={p.now} />
        </div>
        <div className="deed-heirs">
          <div className="deed-label">{t('heirs')}</div>
          <ShareBars heirs={p.heirs} detail={p.heirDetail} />
        </div>
        {p.children && <div className="deed-extra">{p.children}</div>}
      </div>
      <GuillocheBand />
    </article>
  );
}
