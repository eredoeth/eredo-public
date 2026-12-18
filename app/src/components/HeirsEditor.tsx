import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CornerDownRight, Plus, Scale, X } from 'lucide-react';
import { MAX_HEIRS } from '../config';
import { useI18n } from '../i18n';
import { fmtPct } from '../lib/format';
import { emptyRow, type HeirRow, looksLikeEnsName, resolveEnsFor, rowsTotal, splitEqually } from '../lib/heirs';
import { type ShareMode, shareInput } from '../lib/shares';

// Large (its strings in 15 languages): loaded only when opened.
const FaraidCalculator = lazy(() => import('./FaraidCalculator').then((m) => ({ default: m.FaraidCalculator })));

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/**
 * Shows the address an ENS name points to on the vault's chain, before anything is signed.
 * A typo or a look-alike name would otherwise send a share to a stranger, visible only in the wallet's calldata.
 */
function EnsHint({ input, chainId }: { input: string; chainId: number }) {
  const { t } = useI18n();
  const typed = input.trim();
  const name = useDebounced(typed, 400);
  const enabled = looksLikeEnsName(name);
  const q = useQuery({
    queryKey: ['ens-heir', name.toLowerCase(), chainId],
    queryFn: () => resolveEnsFor(name, chainId),
    enabled,
    staleTime: 60_000,
    retry: false,
  });

  if (!looksLikeEnsName(typed)) return null;
  if (!enabled || name !== typed || q.isPending)
    return (
      <div className="heir-ens" aria-live="polite">
        {t('loading')}
      </div>
    );
  if (!q.data)
    return (
      <div className="heir-ens bad" role="alert">
        {t('err_ens', { name })}
      </div>
    );
  return (
    <div className="heir-ens" aria-live="polite">
      <CornerDownRight size={14} className="flip" aria-hidden="true" />
      <span>{t('ens_check')}</span>
      <code dir="ltr">{q.data}</code>
    </div>
  );
}

/**
 * `mode`: 'weights' (v2 vaults) also accepts exact fractions such as 1/3; 'bps' (v1) only percentages
 * with at most two decimals. `tools` adds buttons next to "Split equally" (the inheritance calculator).
 */
export function HeirsEditor({
  rows,
  onChange,
  chainId,
  mode = 'bps',
  tools,
}: {
  rows: HeirRow[];
  onChange: (rows: HeirRow[]) => void;
  chainId: number;
  mode?: ShareMode;
  tools?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const total = rowsTotal(rows);
  const [faraid, setFaraid] = useState(false);
  const set = (i: number, patch: Partial<HeirRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="heirs-editor">
      {rows.map((row, i) => (
        <div className="heir-row" key={i}>
          <span className="num">{i + 1}</span>
          <input
            dir="ltr"
            className="input mono"
            placeholder="0x… / name.eth"
            aria-label={`${t('heir_address')} ${i + 1}`}
            value={row.input}
            onChange={(e) => set(i, { input: e.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
          <span className="pct-input" dir="ltr">
            <input
              dir="ltr"
              className="input"
              inputMode={mode === 'weights' ? 'text' : 'decimal'}
              placeholder={mode === 'weights' ? '25 · 1/3' : '0'}
              aria-label={`${t('share')} ${i + 1}`}
              title={mode === 'weights' ? t('share_hint_v2') : undefined}
              value={row.pct}
              onChange={(e) => set(i, { pct: e.target.value })}
            />
            <span aria-hidden="true">{/[/%]/.test(row.pct) ? '' : '%'}</span>
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => onChange(rows.filter((_, j) => j !== i))}
            disabled={rows.length === 1}
            aria-label={t('remove')}
            title={t('remove')}
          >
            <X size={18} />
          </button>
          <EnsHint input={row.input} chainId={chainId} />
        </div>
      ))}
      <div className="row">
        <button type="button" className="btn btn-sm" onClick={() => onChange([...rows, emptyRow()])} disabled={rows.length >= MAX_HEIRS}>
          <Plus size={16} /> {t('add_heir')}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => onChange(splitEqually(rows, mode))}>
          <Scale size={16} /> {t('split_equally')}
        </button>
        {mode === 'weights' && (
          <button type="button" className="btn btn-sm" onClick={() => setFaraid(true)}>
            <Scale size={16} /> {t('faraid_open')}
          </button>
        )}
        {tools}
        <span className={`total ${total.complete ? 'ok' : 'bad'}`} dir="auto">
          {t('total', { total: fmtPct(total.bps, locale) })}
        </span>
      </div>
      {faraid && mode === 'weights' && (
        <Suspense fallback={<p className="muted">{t('loading')}</p>}>
          <FaraidCalculator
            onClose={() => setFaraid(false)}
            onApply={(shares) => {
              // Addresses already typed stay in order; the calculator only sets the shares.
              onChange(shares.map((r, i) => ({ input: rows[i]?.input ?? '', pct: shareInput(r.num, r.den) })));
              setFaraid(false);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
