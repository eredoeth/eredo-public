// Security-printing ornaments, as engraved on bonds, deeds and banknotes.
// Paths are computed once at import time. The pages written by the build leave them out: these lines would
// make up nine tenths of the home page. The frames keep their size, so nothing moves when the app draws them.
const drawn = !import.meta.env.SSR;

const f = (n: number) => n.toFixed(1);

/** A woven rope of phase-shifted sine waves. `slice` keeps the wavelength constant at any width. */
const BAND_W = 2400;
const BAND_H = 22;
const BAND = Array.from({ length: drawn ? 6 : 0 }, (_, i) => {
  const phase = (i / 6) * Math.PI * 2;
  let d = '';
  for (let x = 0; x <= BAND_W; x += 3) {
    const y = BAND_H / 2 + (BAND_H / 2 - 1.5) * Math.sin((x / 26) * Math.PI + phase);
    d += `${x ? 'L' : 'M'}${x} ${f(y)}`;
  }
  return d;
});

export function GuillocheBand() {
  return (
    <svg className="guilloche" viewBox={`0 0 ${BAND_W} ${BAND_H}`} preserveAspectRatio="xMinYMid slice" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="0.7" opacity="0.55">
        {BAND.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Interlaced rings around the seal, like the rosette of a notarial stamp. */
const RINGS = Array.from({ length: drawn ? 10 : 0 }, (_, i) => {
  let d = '';
  for (let s = 0; s <= 240; s++) {
    const th = (s / 240) * Math.PI * 2;
    const r = 36.5 + i * 0.55 + 5.5 * Math.sin(12 * th + (i / 10) * Math.PI * 2);
    d += `${s ? 'L' : 'M'}${f(50 + r * Math.sin(th))} ${f(50 - r * Math.cos(th))}`;
  }
  return `${d}Z`;
});

export function Rosette() {
  return (
    <svg className="rosette" viewBox="0 0 100 100" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="0.35" opacity="0.6">
        {RINGS.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      <circle cx="50" cy="50" r="47.5" fill="none" stroke="currentColor" strokeWidth="0.5" opacity="0.5" />
    </svg>
  );
}
