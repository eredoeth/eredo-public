import { useId, useMemo, useState } from 'react';
import { AlertTriangle, Check, Info, Minus, Plus, Scale, X } from 'lucide-react';
import { MAX_HEIRS } from '../config';
import { type FaraidKey, useFaraidI18n } from '../i18n/faraid';
import {
  computeFaraid,
  type FaraidInput,
  type FaraidResult,
  type FaraidShare,
  MADHHABS,
  type Madhhab,
  SPECIAL_CASES,
  type SpecialCase,
} from '../lib/faraid';
import './faraid.css';

/** One heir to put in the vault: `weight / Σ weight` is exactly `num / den`. */
export type FaraidRow = { label: string; num: number; den: number; weight: number };

type CountField = 'wives' | 'sons' | 'daughters' | 'sonsSons' | 'sonsDaughters' | 'fullBrothers' | 'fullSisters' | 'paternalBrothers' | 'paternalSisters' | 'maternalSiblings';
type Ascendant = 'father' | 'mother' | 'grandfather' | 'paternalGrandmother' | 'maternalGrandmother';

const ASCENDANTS: Ascendant[] = ['father', 'mother', 'grandfather', 'paternalGrandmother', 'maternalGrandmother'];
const DESCENDANTS: CountField[] = ['sons', 'daughters', 'sonsSons', 'sonsDaughters'];
const SIBLINGS: CountField[] = ['fullBrothers', 'fullSisters', 'paternalBrothers', 'paternalSisters', 'maternalSiblings'];
const MAX_PER_CLASS = 20;
const UINT32_MAX = 0xffffffff;

const START: FaraidInput = { deceased: 'male', special: [] };

export function FaraidCalculator({ onApply, onClose }: { onApply: (rows: FaraidRow[]) => void; onClose: () => void }) {
  const { t, locale } = useFaraidI18n();
  const titleId = useId();
  const [madhhab, setMadhhab] = useState<Madhhab | null>(null);
  const [input, setInput] = useState<FaraidInput>(START);
  const set = (patch: Partial<FaraidInput>) => setInput((x) => ({ ...x, ...patch }));
  const special = input.special ?? [];
  // Updates read the latest state, so quick repeated clicks all count.
  const step = (f: CountField, delta: number, max: number) =>
    setInput((x) => ({ ...x, [f]: Math.min(max, Math.max(0, (x[f] ?? 0) + delta)) }));
  const toggleSpecial = (s: SpecialCase, on: boolean) =>
    setInput((x) => ({ ...x, special: on ? [...(x.special ?? []), s] : (x.special ?? []).filter((y) => y !== s) }));

  const empty =
    !special.length &&
    !(input.deceased === 'female' ? input.husband : input.wives) &&
    !ASCENDANTS.some((a) => input[a]) &&
    ![...DESCENDANTS, ...SIBLINGS].some((f) => input[f]) &&
    !input.otherAgnates;

  const result = useMemo(() => {
    if (!madhhab || empty) return null;
    try {
      return computeFaraid(input, madhhab);
    } catch {
      return null; // the form never sends invalid input; show nothing rather than a wrong share
    }
  }, [input, madhhab, empty]);

  const heirName = (h: FaraidShare['heir']) => t(`h_${h}` as FaraidKey);
  const label = (s: FaraidShare) => (s.of > 1 ? t('person', { heir: heirName(s.heir), n: s.index }) : heirName(s.heir));

  return (
    <section className="panel faraid" aria-labelledby={titleId}>
      <div className="faraid-head">
        <h2 className="panel-title" id={titleId}>
          <Scale size={20} aria-hidden="true" />
          {t('title')}
        </h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('close')} title={t('close')}>
          <X size={18} />
        </button>
      </div>
      <p className="hint">{t('intro')}</p>
      <p className="notice warn faraid-disclaimer" role="note">
        <AlertTriangle size={18} aria-hidden="true" />
        <span>{t('disclaimer')}</span>
      </p>

      <div className="faraid-grid">
        <div className="faraid-form">
          <fieldset>
            <legend>{t('madhhab')}</legend>
            <div className="chip-choices">
              {MADHHABS.map((m) => (
                <label className="choice" key={m}>
                  <input type="radio" name={`${titleId}-madhhab`} checked={madhhab === m} onChange={() => setMadhhab(m)} />
                  <strong>{t(`m_${m}`)}</strong>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>{t('deceased')}</legend>
            <div className="chip-choices">
              {(['male', 'female'] as const).map((d) => (
                <label className="choice" key={d}>
                  <input type="radio" name={`${titleId}-deceased`} checked={input.deceased === d} onChange={() => set({ deceased: d })} />
                  <strong>{t(`deceased_${d}`)}</strong>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend>{t('sec_spouse')}</legend>
            <div className="faraid-fields">
              {input.deceased === 'female' ? (
                <Check1 label={t('h_husband')} checked={!!input.husband} onChange={(v) => set({ husband: v })} />
              ) : (
                <Counter label={t('n_wives')} value={input.wives ?? 0} max={4} onStep={(d) => step('wives', d, 4)} fewer={t('fewer')} more={t('more')} />
              )}
            </div>
          </fieldset>

          <fieldset>
            <legend>{t('sec_parents')}</legend>
            <div className="faraid-fields">
              {ASCENDANTS.map((a) => (
                <Check1 key={a} label={t(`h_${a}`)} checked={!!input[a]} onChange={(v) => set({ [a]: v } as Partial<FaraidInput>)} />
              ))}
            </div>
          </fieldset>

          {(
            [
              ['sec_children', DESCENDANTS],
              ['sec_siblings', SIBLINGS],
            ] as const
          ).map(([legend, fields]) => (
            <fieldset key={legend}>
              <legend>{t(legend)}</legend>
              <div className="faraid-fields">
                {fields.map((f) => (
                  <Counter
                    key={f}
                    label={t(`n_${f}`)}
                    value={input[f] ?? 0}
                    max={MAX_PER_CLASS}
                    onStep={(d) => step(f, d, MAX_PER_CLASS)}
                    fewer={t('fewer')}
                    more={t('more')}
                  />
                ))}
              </div>
            </fieldset>
          ))}

          <fieldset>
            <legend>{t('sec_other')}</legend>
            <Check1 label={t('other_agnates')} checked={!!input.otherAgnates} onChange={(v) => set({ otherAgnates: v })} />
          </fieldset>

          <details className="faraid-special" open={special.length > 0}>
            <summary>{t('special')}</summary>
            <p className="hint">{t('special_hint')}</p>
            <div className="faraid-fields">
              {SPECIAL_CASES.map((s) => (
                <Check1 key={s} label={t(`sp_${s}`)} checked={special.includes(s)} onChange={(v) => toggleSpecial(s, v)} />
              ))}
            </div>
          </details>
        </div>

        <div className="faraid-result" aria-live="polite">
          <h3>{t('result')}</h3>
          {!madhhab ? (
            <p className="hint">{t('pick_madhhab')}</p>
          ) : empty ? (
            <p className="hint">{t('empty')}</p>
          ) : result ? (
            <Result result={result} label={label} heirName={heirName} locale={locale} onApply={onApply} />
          ) : null}
        </div>
      </div>
    </section>
  );
}

function Result({
  result: r,
  label,
  heirName,
  locale,
  onApply,
}: {
  result: FaraidResult;
  label: (s: FaraidShare) => string;
  heirName: (h: FaraidShare['heir']) => string;
  locale: string;
  onApply: (rows: FaraidRow[]) => void;
}) {
  const { t } = useFaraidI18n();
  const pct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
  const rows: FaraidRow[] = r.shares.filter((s) => s.weight > 0).map((s) => ({ label: label(s), num: s.num, den: s.den, weight: s.weight }));
  const tooMany = rows.length > MAX_HEIRS;
  const canApply = r.complete && rows.length > 0 && !tooMany && r.totalWeight <= UINT32_MAX;
  const badges = (['awl', 'radd', 'umariyya', 'mushtaraka', 'akdariyya'] as const).filter((f) => r.flags[f]);

  // How many people share the nominal fixed share shown in the basis column.
  const pool = (s: FaraidShare) =>
    s.heir.endsWith('Grandmother')
      ? r.shares.filter((x) => x.heir.endsWith('Grandmother') && x.reason !== 'hajb').length
      : s.reason === 'mushtaraka'
        ? r.shares.filter((x) => x.reason === 'mushtaraka').length
        : s.of;
  const reason = (s: FaraidShare) => (s.reason === 'hajb' && s.excludedBy ? t('r_hajb', { by: heirName(s.excludedBy) }) : t(`r_${s.reason}` as FaraidKey));
  const basis = (s: FaraidShare) => {
    if (!s.basis || s.reason === 'hajb') return null;
    const n = pool(s);
    return n > 1 ? t('shared', { f: s.basis, n }) : s.basis;
  };

  return (
    <>
      {badges.length > 0 && (
        <div className="faraid-badges">
          {badges.map((f) => (
            <span className="pill" key={f}>
              {t(`f_${f}`)}
            </span>
          ))}
        </div>
      )}

      {r.shares.length > 0 && (
        <div className="faraid-table-wrap">
          <table className="asset-table faraid-table">
            <thead>
              <tr>
                <th scope="col">{t('col_heir')}</th>
                <th scope="col">{t('col_reason')}</th>
                <th scope="col" className="num">
                  {t('col_share')}
                </th>
                {r.complete && (
                  <th scope="col" className="num">
                    {t('col_weight')}
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {r.shares.map((s) => (
                <tr key={s.key} className={s.num === 0 ? 'is-out' : undefined}>
                  <th scope="row">{label(s)}</th>
                  <td className="faraid-reason">
                    {reason(s)}
                    {basis(s) && (
                      <small>
                        <bdi>{basis(s)}</bdi>
                      </small>
                    )}
                  </td>
                  <td className="num">
                    <bdi dir="ltr">{s.reason === 'unresolved' ? '—' : s.num === 0 ? '0' : s.den === 1 ? s.num : `${s.num}/${s.den}`}</bdi>
                    {s.num > 0 && <small>{pct.format(s.num / s.den)}</small>}
                  </td>
                  {r.complete && <td className="num">{s.weight}</td>}
                </tr>
              ))}
            </tbody>
            {r.complete && (
              <tfoot>
                <tr>
                  <th scope="row" colSpan={2}>
                    {t('total')}
                  </th>
                  <td className="num">
                    <bdi dir="ltr">1</bdi>
                    <small>{pct.format(1)}</small>
                  </td>
                  <td className="num">{r.totalWeight}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}

      {(r.base || r.complete) && (
        <p className="hint">
          {[r.base && t('base', { base: r.base }), r.complete && t('tashih', { total: r.totalWeight })].filter(Boolean).join(' · ')}
        </p>
      )}

      {r.notes.length > 0 && (
        <ul className="faraid-notes">
          {r.notes.map((n) => (
            <li className="notice open" key={n}>
              <Info size={16} aria-hidden="true" />
              <span>{t(`note_${n}`, n === 'awl' ? { base: r.base ?? '', to: r.awlTo ?? '' } : undefined)}</span>
            </li>
          ))}
        </ul>
      )}

      {r.flags.needsScholar && (
        <div className="notice warn faraid-scholar" role="alert">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>{t('scholar_title')}</strong>
            <ul>
              {r.scholar.map((s) => (
                <li key={s}>{(SPECIAL_CASES as readonly string[]).includes(s) ? t(`sp_${s as SpecialCase}`) : t(`s_${s as Exclude<typeof s, SpecialCase>}`)}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {!r.complete && <p className="tx error">{t('incomplete')}</p>}
      {tooMany && (
        <p className="tx error" role="alert">
          {t('too_many', { count: rows.length, max: MAX_HEIRS })}
        </p>
      )}

      <div className="faraid-actions">
        <button type="button" className="btn btn-primary" disabled={!canApply} onClick={() => onApply(rows)}>
          <Check size={18} aria-hidden="true" />
          {t('apply')}
        </button>
        <p className="hint">{t('apply_hint')}</p>
      </div>
    </>
  );
}

function Check1({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="faraid-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function Counter({
  label,
  value,
  max,
  onStep,
  fewer,
  more,
}: {
  label: string;
  value: number;
  max: number;
  onStep: (delta: 1 | -1) => void;
  fewer: string;
  more: string;
}) {
  const id = useId();
  return (
    <div className={`faraid-count${value ? ' is-set' : ''}`} role="group" aria-labelledby={id}>
      <span id={id}>{label}</span>
      <span className="faraid-step">
        <button type="button" className="icon-btn" onClick={() => onStep(-1)} disabled={value <= 0} aria-label={`${fewer}: ${label}`}>
          <Minus size={16} />
        </button>
        <output aria-live="polite">{value}</output>
        <button type="button" className="icon-btn" onClick={() => onStep(1)} disabled={value >= max} aria-label={`${more}: ${label}`}>
          <Plus size={16} />
        </button>
      </span>
    </div>
  );
}
