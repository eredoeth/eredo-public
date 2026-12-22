import { BRAND } from '../brand';
import { useI18n } from '../i18n';

// The mark is a notary seal: a scalloped rosette carrying a keyhole.
// The round top of the keyhole stands for the proof of life the owner sends from time to time.
const BUMPS = Array.from({ length: 18 }, (_, i) => {
  const a = (i / 18) * Math.PI * 2;
  return [32 + 27 * Math.sin(a), 32 - 27 * Math.cos(a)] as const;
});

export function SealMark({ size = 32, className = '' }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" className={`seal-mark ${className}`}>
      <g className="seal-fill">
        <circle cx="32" cy="32" r="27.6" />
        {BUMPS.map(([x, y], i) => (
          <circle key={i} cx={x.toFixed(2)} cy={y.toFixed(2)} r="3.2" />
        ))}
      </g>
      <circle cx="32" cy="32" r="22.8" fill="none" stroke="#fff" strokeWidth="1.3" />
      {/* Keyhole: a circle merged into a flared stem, drawn as one path so it reads as a lock, not a letter. */}
      <path className="seal-keyhole" d="M29.40 31.85A6.4 6.4 0 1 1 34.60 31.85L37.60 44.5H26.40Z" fill="#fff" />
    </svg>
  );
}

export function Logo({ tone = 'ink', tagline = true }: { tone?: 'ink' | 'paper'; tagline?: boolean }) {
  const { t, file } = useI18n();
  return (
    <span className={`logo logo-${tone}`}>
      <img src={file('favicon.svg')} width="39" height="43" alt="" />
      <span className="logo-text">
        <span className="logo-word">{BRAND}</span>
        {tagline && <span className="logo-tag">{t('brand_tagline')}</span>}
      </span>
    </span>
  );
}
