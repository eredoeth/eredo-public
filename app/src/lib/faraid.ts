/**
 * Islamic inheritance (ʿilm al-farāʾiḍ) for the heirs the calculator asks about.
 *
 * Pure and exact: every share is a fraction of bigints, never a float. The result lists every person
 * entered, the reason for their share, and integer weights for the vault's on-chain split
 * (entitled = total × weight / totalWeight), which reproduce the fractions exactly.
 *
 * Covered: fixed shares (furūḍ), exclusion (ḥajb ḥirmān and nuqṣān), residue (taʿṣīb bi-nafsihi,
 * bi'l-ghayr and maʿa'l-ghayr), the two ʿUmariyya cases, ʿawl, radd to heirs other than the spouse.
 * Where the schools differ it follows `madhhab`: the grandfather with siblings, al-Mushtaraka,
 * radd in the Maliki and Shafiʿi schools, and the paternal grandmother with the father (Hanbali).
 * Anything else sets `needsScholar` with a reason.
 */

export const MADHHABS = ['hanafi', 'maliki', 'shafii', 'hanbali'] as const;
export type Madhhab = (typeof MADHHABS)[number];

/** Situations the calculator does not resolve: each one makes the case `needsScholar`. */
export const SPECIAL_CASES = ['unborn', 'missing', 'intersex', 'killer', 'religion', 'simultaneous'] as const;
export type SpecialCase = (typeof SPECIAL_CASES)[number];

/** Every kind of heir, in the order results are listed. */
export const HEIRS = [
  'husband',
  'wife',
  'father',
  'mother',
  'grandfather',
  'paternalGrandmother',
  'maternalGrandmother',
  'son',
  'daughter',
  'sonsSon',
  'sonsDaughter',
  'fullBrother',
  'fullSister',
  'paternalBrother',
  'paternalSister',
  'maternalSibling',
  'otherAgnate',
] as const;
export type Heir = (typeof HEIRS)[number];

/** Heirs entered as yes/no: their result key has no number. */
const SINGLE: ReadonlySet<Heir> = new Set([
  'husband',
  'father',
  'mother',
  'grandfather',
  'paternalGrandmother',
  'maternalGrandmother',
  'otherAgnate',
]);

export type Reason =
  | 'fard' // fixed share
  | 'fard_tasib' // one sixth plus the residue (father or grandfather with daughters only)
  | 'tasib' // residue by himself
  | 'tasib_ghayr' // residue with a male of the same rank, who takes double
  | 'tasib_maa_ghayr' // sisters taking the residue alongside daughters
  | 'umariyya' // the mother's third of what remains after the spouse
  | 'awl' // fixed share reduced by ʿawl
  | 'radd' // fixed share increased by radd
  | 'muqasama' // shares the residue with the grandfather
  | 'gf_third' // grandfather: one third of the estate
  | 'gf_third_rest' // grandfather: one third of what remains
  | 'mushtaraka' // full siblings sharing the maternal siblings' third
  | 'akdariyya'
  | 'hajb' // excluded (see excludedBy)
  | 'muadda' // counted against the grandfather, then excluded by the full siblings
  | 'nothing_left' // residuary, but the fixed shares took everything
  | 'unresolved';

export type Note =
  | 'awl'
  | 'radd'
  | 'radd_later'
  | 'umariyya'
  | 'mushtaraka_shared'
  | 'mushtaraka_none'
  | 'gf_excludes'
  | 'gf_zayd'
  | 'muadda'
  | 'pgm_father'
  | 'mother_siblings';

export type ScholarReason = SpecialCase | 'spouse_only' | 'no_heirs' | 'akdariyya' | 'malikiyya' | 'other_agnates';

export interface FaraidInput {
  deceased: 'male' | 'female';
  /** Only when the deceased is a woman. */
  husband?: boolean;
  /** 0 to 4, only when the deceased is a man. */
  wives?: number;
  father?: boolean;
  mother?: boolean;
  /** The father's father. */
  grandfather?: boolean;
  /** The father's mother. */
  paternalGrandmother?: boolean;
  /** The mother's mother. */
  maternalGrandmother?: boolean;
  sons?: number;
  daughters?: number;
  sonsSons?: number;
  sonsDaughters?: number;
  fullBrothers?: number;
  fullSisters?: number;
  /** Same father, different mother. */
  paternalBrothers?: number;
  paternalSisters?: number;
  /** Same mother, different father: brothers and sisters alike. */
  maternalSiblings?: number;
  /** Further male relatives through males on the father's side: brothers' sons, paternal uncles, their sons. */
  otherAgnates?: boolean;
  special?: readonly SpecialCase[];
}

export interface FaraidShare {
  /** Stable id: `father`, `daughter-2`… */
  key: string;
  heir: Heir;
  /** 1-based position within its kind, and the number of people of that kind. */
  index: number;
  of: number;
  /** Exact fraction of the estate, reduced. 0/1 for excluded heirs. */
  num: number;
  den: number;
  /** Integer weight after taṣḥīḥ: num / den = weight / totalWeight. 0 when nothing is due. */
  weight: number;
  reason: Reason;
  /** Nominal fixed share of this heir's class before ʿawl or radd, e.g. '2/3' for two daughters together. */
  basis?: string;
  excludedBy?: Heir;
}

export interface FaraidResult {
  madhhab: Madhhab;
  /** Every person entered, excluded ones included, in HEIRS order. */
  shares: FaraidShare[];
  /** The heirs who receive something, with their weights. Empty when `complete` is false. */
  weights: { key: string; weight: number }[];
  /** Common denominator after taṣḥīḥ: the sum of all weights. 0 when `complete` is false. */
  totalWeight: number;
  /** Base of the case (aṣl al-masʾala) from the fixed shares, and what ʿawl raised it to. */
  base: number | null;
  awlTo: number | null;
  /** True when the shares add up to exactly the whole estate. */
  complete: boolean;
  flags: { awl: boolean; radd: boolean; umariyya: boolean; needsScholar: boolean; mushtaraka: boolean; akdariyya: boolean };
  notes: Note[];
  scholar: ScholarReason[];
}

// ------------------------------------------------------------------ exact fractions

type Q = { n: bigint; d: bigint };

const abs = (a: bigint) => (a < 0n ? -a : a);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
const lcm = (a: bigint, b: bigint) => (a / gcd(a, b)) * b;

function q(n: bigint | number, d: bigint | number = 1n): Q {
  let num = BigInt(n);
  let den = BigInt(d);
  if (den === 0n) throw new RangeError('division by zero');
  if (den < 0n) [num, den] = [-num, -den];
  const g = gcd(num, den) || 1n;
  return { n: num / g, d: den / g };
}
const ZERO = q(0);
const ONE = q(1);
const add = (a: Q, b: Q) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Q, b: Q) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q) => q(a.n * b.n, a.d * b.d);
const div = (a: Q, b: Q) => q(a.n * b.d, a.d * b.n);
const cmp = (a: Q, b: Q) => Math.sign(Number(a.n * b.d - b.n * a.d));
const sum = (xs: Q[]) => xs.reduce(add, ZERO);
const show = (a: Q) => `${a.n}/${a.d}`;

function toSafe(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('fraction too large');
  return Number(v);
}

// ------------------------------------------------------------------ input

const MAX_COUNT = 100;

function readCounts(x: FaraidInput): Record<Heir, number> {
  if (x.deceased !== 'male' && x.deceased !== 'female') throw new RangeError('deceased must be "male" or "female"');
  const int = (v: number | undefined, max: number, name: string) => {
    const n = v ?? 0;
    if (!Number.isInteger(n) || n < 0 || n > max) throw new RangeError(`${name} must be an integer from 0 to ${max}`);
    return n;
  };
  const yes = (v: boolean | undefined) => (v ? 1 : 0);
  const male = x.deceased === 'male';
  return {
    husband: male ? 0 : yes(x.husband),
    wife: male ? int(x.wives, 4, 'wives') : 0,
    father: yes(x.father),
    mother: yes(x.mother),
    grandfather: yes(x.grandfather),
    paternalGrandmother: yes(x.paternalGrandmother),
    maternalGrandmother: yes(x.maternalGrandmother),
    son: int(x.sons, MAX_COUNT, 'sons'),
    daughter: int(x.daughters, MAX_COUNT, 'daughters'),
    sonsSon: int(x.sonsSons, MAX_COUNT, 'sonsSons'),
    sonsDaughter: int(x.sonsDaughters, MAX_COUNT, 'sonsDaughters'),
    fullBrother: int(x.fullBrothers, MAX_COUNT, 'fullBrothers'),
    fullSister: int(x.fullSisters, MAX_COUNT, 'fullSisters'),
    paternalBrother: int(x.paternalBrothers, MAX_COUNT, 'paternalBrothers'),
    paternalSister: int(x.paternalSisters, MAX_COUNT, 'paternalSisters'),
    maternalSibling: int(x.maternalSiblings, MAX_COUNT, 'maternalSiblings'),
    otherAgnate: yes(x.otherAgnates),
  };
}

// ------------------------------------------------------------------ calculation

interface Group {
  heir: Heir;
  count: number;
  /** Share of the whole class. */
  share: Q;
  reason: Reason;
  /** Nominal fixed share of the class's pool (shared with other classes for the grandmothers). */
  basis?: Q;
  /** The share is settled before the residue: it takes part in ʿawl and radd. */
  fixed?: boolean;
  excludedBy?: Heir;
}

export function computeFaraid(input: FaraidInput, madhhab: Madhhab): FaraidResult {
  if (!MADHHABS.includes(madhhab)) throw new RangeError(`unknown madhhab: ${String(madhhab)}`);
  const c = readCounts(input);
  const special = [...new Set(input.special ?? [])];
  for (const s of special) if (!SPECIAL_CASES.includes(s)) throw new RangeError(`unknown special case: ${String(s)}`);

  const groups = new Map<Heir, Group>();
  for (const heir of HEIRS) if (c[heir] > 0) groups.set(heir, { heir, count: c[heir], share: ZERO, reason: 'unresolved' });
  const notes: Note[] = [];
  const scholar: ScholarReason[] = [];
  const flags = { awl: false, radd: false, umariyya: false, needsScholar: false, mushtaraka: false, akdariyya: false };
  const result = (complete: boolean, base: Q | null = null, awlTo: Q | null = null) =>
    finish(madhhab, groups, complete, base, awlTo, flags, notes, scholar);

  // A pregnancy, a missing heir, an intersex heir, a killer, a different religion or deaths in one event
  // change who inherits and what must be held back: no share is computed.
  if (special.length) {
    scholar.push(...special);
    return result(false);
  }
  if (groups.size === 0) {
    scholar.push('no_heirs');
    return result(false);
  }

  const g = (h: Heir) => groups.get(h);
  const has = (h: Heir) => !!g(h) && !g(h)!.excludedBy;
  const n = (h: Heir) => (has(h) ? g(h)!.count : 0);
  const exclude = (h: Heir, by: Heir, reason: Reason = 'hajb') => {
    const x = g(h);
    if (x && !x.excludedBy) Object.assign(x, { excludedBy: by, reason, share: ZERO, fixed: false });
  };
  const fix = (h: Heir, share: Q, reason: Reason = 'fard', basis: Q | undefined = share) =>
    Object.assign(g(h)!, { share, reason, basis, fixed: true });

  // --- descendants
  const S = c.son;
  const D = c.daughter;
  if (S) {
    exclude('sonsSon', 'son');
    exclude('sonsDaughter', 'son');
  } else if (D >= 2 && !c.sonsSon) exclude('sonsDaughter', 'daughter'); // the daughters' two thirds leave nothing for her
  const SS = n('sonsSon');
  const SD = n('sonsDaughter');
  const maleDesc = S + SS > 0;
  const femaleDesc = D + SD > 0;
  const anyDesc = maleDesc || femaleDesc;

  // --- ascendants
  if (c.father) exclude('grandfather', 'father');
  if (c.mother) {
    exclude('paternalGrandmother', 'mother');
    exclude('maternalGrandmother', 'mother');
  } else if (c.father && c.paternalGrandmother) {
    // Hanbali: the father's mother inherits with her son (ḥadīth of Ibn Masʿūd). The others: he excludes her.
    if (madhhab === 'hanbali') notes.push('pgm_father');
    else exclude('paternalGrandmother', 'father');
  }
  const gf = has('grandfather');

  // --- siblings
  const allSiblings = c.fullBrother + c.fullSister + c.paternalBrother + c.paternalSister + c.maternalSibling;
  const kin = ['fullBrother', 'fullSister', 'paternalBrother', 'paternalSister'] as const;
  // Siblings who inherit nothing still reduce the mother to a sixth (ḥajb nuqṣān): say so when it shows.
  const done = (r: FaraidResult) => {
    const siblings = r.shares.filter((s) => s.heir === 'maternalSibling' || (kin as readonly Heir[]).includes(s.heir));
    if (c.mother && !anyDesc && allSiblings >= 2 && siblings.every((s) => s.num === 0)) r.notes.push('mother_siblings');
    return r;
  };
  const uterineBy: Heir | undefined = S
    ? 'son'
    : D
      ? 'daughter'
      : SS
        ? 'sonsSon'
        : SD
          ? 'sonsDaughter'
          : c.father
            ? 'father'
            : gf
              ? 'grandfather'
              : undefined;
  if (uterineBy) exclude('maternalSibling', uterineBy);
  const kinBy: Heir | undefined = S
    ? 'son'
    : SS
      ? 'sonsSon'
      : c.father
        ? 'father'
        : gf && madhhab === 'hanafi'
          ? 'grandfather'
          : undefined;
  if (kinBy) {
    if (kinBy === 'grandfather' && kin.some((h) => c[h] > 0)) notes.push('gf_excludes');
    for (const h of kin) exclude(h, kinBy);
  }
  // Maliki, Shafiʿi, Hanbali: the grandfather shares with full and paternal siblings (Zayd ibn Thābit).
  const withGF = gf && kin.some(has);
  const FB = n('fullBrother');
  const FS = n('fullSister');
  const fsWithDaughters = !withGF && FS > 0 && FB === 0 && femaleDesc;
  if (!withGF) {
    if (FB) {
      exclude('paternalBrother', 'fullBrother');
      exclude('paternalSister', 'fullBrother');
    } else if (fsWithDaughters) {
      // A full sister who takes the residue alongside daughters ranks as a full brother.
      exclude('paternalBrother', 'fullSister');
      exclude('paternalSister', 'fullSister');
    } else if (FS >= 2 && !c.paternalBrother) exclude('paternalSister', 'fullSister');
  }
  const PB = n('paternalBrother');
  const PS = n('paternalSister');
  const psWithDaughters = !withGF && PS > 0 && PB === 0 && femaleDesc;
  const MS = n('maternalSibling');

  // --- fixed shares
  const spouse: Heir | undefined = c.husband ? 'husband' : c.wife ? 'wife' : undefined;
  const spouseShare = c.husband ? (anyDesc ? q(1, 4) : q(1, 2)) : c.wife ? (anyDesc ? q(1, 8) : q(1, 4)) : ZERO;
  if (spouse) fix(spouse, spouseShare);

  if (c.mother) {
    if (spouse && c.father && !anyDesc && allSiblings < 2) {
      // al-ʿUmariyyatān: a third of what remains after the spouse, so the father keeps twice the mother.
      fix('mother', mul(q(1, 3), sub(ONE, spouseShare)), 'umariyya');
      flags.umariyya = true;
      notes.push('umariyya');
    } else fix('mother', anyDesc || allSiblings >= 2 ? q(1, 6) : q(1, 3));
  }
  const grandmothers = (['paternalGrandmother', 'maternalGrandmother'] as const).filter(has);
  for (const h of grandmothers) fix(h, q(1, 6 * grandmothers.length), 'fard', q(1, 6));

  const fatherly = (h: 'father' | 'grandfather') => {
    if (maleDesc) fix(h, q(1, 6));
    else if (femaleDesc) fix(h, q(1, 6), 'fard_tasib');
  };
  if (c.father) fatherly('father');
  else if (gf && !withGF) fatherly('grandfather');

  if (D && !S) fix('daughter', D === 1 ? q(1, 2) : q(2, 3));
  if (SD && !SS) fix('sonsDaughter', D === 0 ? (SD === 1 ? q(1, 2) : q(2, 3)) : q(1, 6)); // with one daughter: 1/6 to complete 2/3

  if (!withGF) {
    if (FS && !FB && !fsWithDaughters) fix('fullSister', FS === 1 ? q(1, 2) : q(2, 3));
    if (PS && !PB && !psWithDaughters) fix('paternalSister', FS === 1 ? q(1, 6) : PS === 1 ? q(1, 2) : q(2, 3));
  }
  if (MS) fix('maternalSibling', MS === 1 ? q(1, 6) : q(1, 3));

  // al-Mushtaraka (al-Ḥimāriyya): husband, mother or grandmother, two or more maternal siblings and full
  // brothers. The fixed shares take everything. Maliki and Shafiʿi: the full siblings join the maternal
  // siblings' third as if they were children of the mother only, all equally. Hanafi and Hanbali: nothing.
  const sixthHolder = c.mother || grandmothers.length > 0;
  const mushtaraka = !!c.husband && sixthHolder && MS >= 2 && FB >= 1;
  const mushtarakaShared = mushtaraka && (madhhab === 'maliki' || madhhab === 'shafii');
  if (mushtaraka) {
    flags.mushtaraka = true;
    if (mushtarakaShared) {
      const each = q(1, 3 * (MS + FB + FS));
      fix('maternalSibling', mul(each, q(MS)), 'mushtaraka', q(1, 3));
      fix('fullBrother', mul(each, q(FB)), 'mushtaraka', q(1, 3));
      if (FS) fix('fullSister', mul(each, q(FS)), 'mushtaraka', q(1, 3));
      notes.push('mushtaraka_shared');
    } else notes.push('mushtaraka_none');
  }

  // --- grandfather with siblings (Maliki, Shafiʿi, Hanbali)
  if (withGF) {
    notes.push('gf_zayd');
    const sisters = c.fullSister + c.paternalSister;
    const brothers = c.fullBrother + c.paternalBrother;
    if (c.otherAgnate) exclude('otherAgnate', 'grandfather');

    if (c.husband && c.mother && !anyDesc && brothers === 0 && sisters === 1 && c.maternalSibling === 0) {
      // al-Akdariyya: husband 1/2, mother 1/3, grandfather 1/6, sister 1/2: ʿawl from 6 to 9, then the
      // grandfather and the sister pool their 4 shares and split them 2:1, which needs 27.
      const sister: Heir = c.fullSister ? 'fullSister' : 'paternalSister';
      fix('husband', q(9, 27), 'awl', q(1, 2));
      fix('mother', q(6, 27), 'awl', q(1, 3));
      fix('grandfather', q(8, 27), 'akdariyya', q(1, 6));
      fix(sister, q(4, 27), 'akdariyya', q(1, 2));
      flags.akdariyya = flags.awl = true;
      notes.push('awl');
      scholar.push('akdariyya');
      return result(true, q(6), q(9));
    }

    const fixedSum = sum([...groups.values()].filter((x) => x.fixed).map((x) => x.share));
    if (madhhab === 'maliki' && c.husband && sixthHolder && c.maternalSibling >= 2 && brothers >= 1 && !anyDesc) {
      // al-Mālikiyya (and its twin with full brothers): the grandfather says "without me the maternal
      // siblings would take the third and you nothing", and takes that third alone.
      fix('grandfather', sub(ONE, fixedSum), 'gf_third', q(1, 3));
      for (const h of kin) exclude(h, 'grandfather');
      scholar.push('malikiyya');
    } else {
      // The best of: dividing with the siblings as one of the brothers, a third, or a sixth.
      const R = sub(ONE, fixedSum);
      const fullKin = c.fullBrother + c.fullSister > 0;
      // muʿādda: full siblings count the paternal ones against the grandfather.
      const units = 2 * c.fullBrother + c.fullSister + 2 * c.paternalBrother + c.paternalSister;
      const options: [Q, Reason, Q | undefined][] = [[mul(R, q(2, 2 + units)), 'muqasama', undefined]];
      if (cmp(fixedSum, ZERO) === 0) options.push([q(1, 3), 'gf_third', q(1, 3)]);
      else options.push([div(R, q(3)), 'gf_third_rest', undefined], [q(1, 6), 'fard', q(1, 6)]);
      const [gfShare, gfReason, gfBasis] = options.reduce((best, o) => (cmp(o[0], best[0]) > 0 ? o : best));
      fix('grandfather', gfShare, gfReason, gfBasis);

      const rest = sub(R, gfShare);
      const nothing = (hs: readonly Heir[]) => hs.forEach((h) => g(h) && Object.assign(g(h)!, { reason: 'nothing_left' }));
      if (cmp(rest, ZERO) <= 0) nothing(kin);
      else if (fullKin) {
        if (c.paternalBrother + c.paternalSister) notes.push('muadda');
        let toPaternal = ZERO;
        if (c.fullBrother) split(groups, rest, [['fullBrother', 2], ['fullSister', 1]], 'muqasama');
        else {
          const cap = c.fullSister === 1 ? q(1, 2) : q(2, 3);
          const take = c.paternalBrother + c.paternalSister && cmp(rest, cap) > 0 ? cap : rest;
          fix('fullSister', take, 'muqasama', undefined);
          toPaternal = sub(rest, take);
        }
        if (cmp(toPaternal, ZERO) > 0) split(groups, toPaternal, [['paternalBrother', 2], ['paternalSister', 1]], 'muqasama');
        else {
          const by: Heir = c.fullBrother ? 'fullBrother' : 'fullSister';
          exclude('paternalBrother', by, 'muadda');
          exclude('paternalSister', by, 'muadda');
        }
      } else split(groups, rest, [['paternalBrother', 2], ['paternalSister', 1]], 'muqasama');
    }
  }

  // --- residue: the nearest agnate takes what the fixed shares leave
  let residuaries: [Heir, number][] = [];
  let residueReason: Reason = 'tasib';
  if (withGF || mushtarakaShared) residuaries = [];
  else if (S) residuaries = [['son', 2], ['daughter', 1]];
  else if (SS) residuaries = [['sonsSon', 2], ['sonsDaughter', 1]];
  else if (c.father) residuaries = [['father', 1]];
  else if (gf) residuaries = [['grandfather', 1]];
  else if (FB) residuaries = [['fullBrother', 2], ['fullSister', 1]];
  else if (fsWithDaughters) {
    residuaries = [['fullSister', 1]];
    residueReason = 'tasib_maa_ghayr';
  } else if (PB) residuaries = [['paternalBrother', 2], ['paternalSister', 1]];
  else if (psWithDaughters) {
    residuaries = [['paternalSister', 1]];
    residueReason = 'tasib_maa_ghayr';
  }
  const topResiduary = residuaries[0]?.[0] ?? (mushtarakaShared ? 'fullBrother' : undefined);
  if (topResiduary) exclude('otherAgnate', topResiduary);
  else if (has('otherAgnate')) residuaries = [['otherAgnate', 1]];

  const fixedGroups = [...groups.values()].filter((x) => x.fixed && !x.excludedBy);
  const fixedSum = sum(fixedGroups.map((x) => x.share));
  const base = fixedGroups.some((x) => x.basis)
    ? q(fixedGroups.filter((x) => x.basis).reduce((m, x) => lcm(m, x.basis!.d), 1n))
    : null;

  if (cmp(fixedSum, ONE) > 0) {
    // ʿawl: the fixed shares exceed the estate, so all of them shrink in proportion.
    flags.awl = true;
    notes.push('awl');
    for (const x of fixedGroups) Object.assign(x, { share: div(x.share, fixedSum), reason: 'awl' });
    for (const [h] of residuaries) if (!g(h)?.fixed && g(h)) g(h)!.reason = 'nothing_left';
    return done(result(true, base, base && mul(fixedSum, base)));
  }

  const residue = sub(ONE, fixedSum);
  if (residuaries.length) {
    split(groups, residue, residuaries, residueReason);
    // Brothers' sons, paternal uncles, their sons: which of them is nearest is for the family to establish.
    if (residuaries[0][0] === 'otherAgnate' && cmp(residue, ZERO) > 0) scholar.push('other_agnates');
  } else if (cmp(residue, ZERO) > 0) {
    const raddHeirs = fixedGroups.filter((x) => x.heir !== spouse);
    if (!raddHeirs.length) {
      // Only a spouse: radd to the spouse, distant kindred or the public treasury differ by school and law.
      scholar.push(spouse ? 'spouse_only' : 'no_heirs');
      return done(result(false, base));
    }
    // radd: the remainder returns to the fixed-share heirs other than the spouse, in proportion.
    flags.radd = true;
    notes.push('radd');
    if (madhhab === 'maliki' || madhhab === 'shafii') notes.push('radd_later');
    const raddSum = sum(raddHeirs.map((x) => x.share));
    const pool = sub(ONE, spouseShare);
    for (const x of raddHeirs) Object.assign(x, { share: div(mul(x.share, pool), raddSum), reason: 'radd' });
  }
  return done(result(true, base));
}

/** Divide `amount` among classes by units per person (2 for a male, 1 for a female). Keeps fixed shares. */
function split(groups: Map<Heir, Group>, amount: Q, members: [Heir, number][], reason: Reason) {
  const present = members.filter(([h]) => groups.get(h) && !groups.get(h)!.excludedBy);
  const units = present.reduce((t, [h, u]) => t + groups.get(h)!.count * u, 0);
  const male = present.some(([, u]) => u === 2);
  for (const [h, u] of present) {
    const x = groups.get(h)!;
    const part = mul(amount, q(x.count * u, units));
    const own: Reason =
      cmp(amount, ZERO) === 0 && !x.fixed
        ? 'nothing_left'
        : reason === 'tasib' && male && u === 1
          ? 'tasib_ghayr'
          : reason;
    if (x.fixed && x.reason === 'fard_tasib') x.share = add(x.share, part);
    else Object.assign(x, { share: part, reason: own, fixed: reason === 'muqasama' ? true : x.fixed });
  }
}

function finish(
  madhhab: Madhhab,
  groups: Map<Heir, Group>,
  complete: boolean,
  base: Q | null,
  awlTo: Q | null,
  flags: FaraidResult['flags'],
  notes: Note[],
  scholar: ScholarReason[],
): FaraidResult {
  const shares: FaraidShare[] = [];
  for (const heir of HEIRS) {
    const x = groups.get(heir);
    if (!x) continue;
    const each = div(x.share, q(x.count));
    for (let i = 1; i <= x.count; i++)
      shares.push({
        key: SINGLE.has(heir) ? heir : `${heir}-${i}`,
        heir,
        index: i,
        of: x.count,
        num: toSafe(each.n),
        den: toSafe(each.d),
        weight: 0,
        reason: x.reason,
        ...(x.basis && { basis: show(x.basis) }),
        ...(x.excludedBy && { excludedBy: x.excludedBy }),
      });
  }

  let totalWeight = 0;
  if (complete) {
    const total = sum(shares.map((s) => q(s.num, s.den)));
    if (cmp(total, ONE) !== 0) throw new Error(`fara'id shares add up to ${show(total)}, not 1`);
    const L = shares.reduce((m, s) => (s.num ? lcm(m, BigInt(s.den)) : m), 1n);
    for (const s of shares) s.weight = toSafe((BigInt(s.num) * L) / BigInt(s.den));
    totalWeight = toSafe(L);
  }
  const integer = (v: Q | null) => (v && v.d === 1n ? toSafe(v.n) : null);
  flags.needsScholar = scholar.length > 0;
  return {
    madhhab,
    shares,
    weights: shares.filter((s) => s.weight > 0).map((s) => ({ key: s.key, weight: s.weight })),
    totalWeight,
    base: integer(base),
    awlTo: integer(awlTo),
    complete,
    flags,
    notes,
    scholar,
  };
}
