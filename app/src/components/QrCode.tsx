import { encode } from 'uqr';

/**
 * A QR code for a printed letter, drawn as one SVG path (dark modules on white). It repeats the
 * link printed next to it, so screen readers skip it.
 */
export function QrCode({ value, size = 112 }: { value: string; size?: number }) {
  const { data } = encode(value, { ecc: 'M', border: 2 });
  const n = data.length;
  let d = '';
  data.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) d += `M${x} ${y}h1v1h-1z`;
    }),
  );
  return (
    <svg className="qr" aria-hidden="true" viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
