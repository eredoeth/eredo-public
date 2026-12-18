import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CornerDownRight, Plus, Scale, X } from 'lucide-react';
import { BPS, MAX_HEIRS } from '../config';
import { useI18n } from '../i18n';
import { fmtPct } from '../lib/format';
import { emptyRow, type HeirRow, looksLikeEnsName, resolveEnsFor, splitEqually, totalBps } from '../lib/heirs';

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

export function HeirsEditor({ rows, onChange, chainId }: { rows: HeirRow[]; onChange: (rows: HeirRow[]) => void; chainId: number }) {
  const { t, locale } = useI18n();
  const total = totalBps(rows);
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
              inputMode="decimal"
              placeholder="0"
              aria-label={`${t('share')} ${i + 1}`}
              value={row.pct}
              onChange={(e) => set(i, { pct: e.target.value })}
            />
            <span>%</span>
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
        <button type="button" className="btn btn-sm" onClick={() => onChange(splitEqually(rows))}>
          <Scale size={16} /> {t('split_equally')}
        </button>
        <span className={`total ${total === BPS ? 'ok' : 'bad'}`} dir="auto">
          {t('total', { total: fmtPct(total, locale) })}
        </span>
      </div>
    </div>
  );
}
