import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFaraid, MADHHABS, SPECIAL_CASES } from '../src/lib/faraid.ts';

const ALL = MADHHABS;
const ZAYD = ['maliki', 'shafii', 'hanbali'];

/**
 * Classic cases with their textbook answers. `expect` lists every person who receives something,
 * by result key; everyone else entered must receive exactly 0.
 */
const CASES = [
  {
    name: 'wife, son and daughter: 1/8, then the residue 2:1',
    input: { deceased: 'male', wives: 1, sons: 1, daughters: 1 },
    expect: { 'wife-1': '1/8', 'son-1': '7/12', 'daughter-1': '7/24' },
    totalWeight: 24,
  },
  {
    name: "husband, two full sisters and mother: 'awl from 6 to 8",
    input: { deceased: 'female', husband: true, fullSisters: 2, mother: true },
    expect: { husband: '3/8', 'fullSister-1': '1/4', 'fullSister-2': '1/4', mother: '1/8' },
    flags: { awl: true },
    base: 6,
    awlTo: 8,
  },
  {
    name: "al-Mubahala: husband, full sister and mother: 'awl from 6 to 8",
    input: { deceased: 'female', husband: true, fullSisters: 1, mother: true },
    expect: { husband: '3/8', 'fullSister-1': '3/8', mother: '1/4' },
    flags: { awl: true },
    awlTo: 8,
  },
  {
    name: "Umm al-Furukh: husband, mother, two full sisters, two maternal siblings: 'awl from 6 to 10",
    input: { deceased: 'female', husband: true, mother: true, fullSisters: 2, maternalSiblings: 2 },
    expect: {
      husband: '3/10',
      mother: '1/10',
      'fullSister-1': '1/5',
      'fullSister-2': '1/5',
      'maternalSibling-1': '1/10',
      'maternalSibling-2': '1/10',
    },
    base: 6,
    awlTo: 10,
  },
  {
    name: "al-Minbariyya: wife, two daughters, father, mother: 'awl from 24 to 27",
    input: { deceased: 'male', wives: 1, daughters: 2, father: true, mother: true },
    expect: { 'wife-1': '1/9', 'daughter-1': '8/27', 'daughter-2': '8/27', father: '4/27', mother: '4/27' },
    flags: { awl: true },
    base: 24,
    awlTo: 27,
    totalWeight: 27,
  },
  {
    name: "first 'Umariyya: husband, father, mother: the mother takes a third of the remainder",
    input: { deceased: 'female', husband: true, father: true, mother: true },
    expect: { husband: '1/2', mother: '1/6', father: '1/3' },
    flags: { umariyya: true },
    base: 6,
  },
  {
    name: "second 'Umariyya: wife, father, mother",
    input: { deceased: 'male', wives: 1, father: true, mother: true },
    expect: { 'wife-1': '1/4', mother: '1/4', father: '1/2' },
    flags: { umariyya: true },
    base: 4,
  },
  {
    name: "no 'Umariyya with the grandfather: the mother takes a full third",
    input: { deceased: 'female', husband: true, grandfather: true, mother: true },
    expect: { husband: '1/2', mother: '1/3', grandfather: '1/6' },
    flags: { umariyya: false },
  },
  {
    name: 'daughter and mother: radd from 6 to 4',
    input: { deceased: 'male', daughters: 1, mother: true },
    expect: { 'daughter-1': '3/4', mother: '1/4' },
    flags: { radd: true },
  },
  {
    name: 'husband and daughter: the spouse takes no radd',
    input: { deceased: 'female', husband: true, daughters: 1 },
    expect: { husband: '1/4', 'daughter-1': '3/4' },
    flags: { radd: true },
  },
  {
    name: 'wife, daughter and mother: radd with a spouse, corrected to 32',
    input: { deceased: 'male', wives: 1, daughters: 1, mother: true },
    expect: { 'wife-1': '1/8', 'daughter-1': '21/32', mother: '7/32' },
    flags: { radd: true },
    totalWeight: 32,
  },
  {
    name: 'two daughters and a son’s daughter: she is excluded, the daughters take all by radd',
    input: { deceased: 'male', daughters: 2, sonsDaughters: 1 },
    expect: { 'daughter-1': '1/2', 'daughter-2': '1/2' },
    excluded: { 'sonsDaughter-1': 'daughter' },
  },
  {
    name: 'full sister and paternal sister: 1/2 and 1/6, then radd',
    input: { deceased: 'male', fullSisters: 1, paternalSisters: 1 },
    expect: { 'fullSister-1': '3/4', 'paternalSister-1': '1/4' },
    flags: { radd: true },
  },
  {
    name: 'al-Mushtaraka, Hanafi and Hanbali: the full brother gets nothing',
    schools: ['hanafi', 'hanbali'],
    input: { deceased: 'female', husband: true, mother: true, maternalSiblings: 2, fullBrothers: 1 },
    expect: { husband: '1/2', mother: '1/6', 'maternalSibling-1': '1/6', 'maternalSibling-2': '1/6' },
    reasons: { 'fullBrother-1': 'nothing_left' },
    flags: { mushtaraka: true },
  },
  {
    name: 'al-Mushtaraka, Maliki and Shafiʿi: the full brother shares the third equally',
    schools: ['maliki', 'shafii'],
    input: { deceased: 'female', husband: true, mother: true, maternalSiblings: 2, fullBrothers: 1 },
    expect: { husband: '1/2', mother: '1/6', 'maternalSibling-1': '1/9', 'maternalSibling-2': '1/9', 'fullBrother-1': '1/9' },
    reasons: { 'fullBrother-1': 'mushtaraka' },
    flags: { mushtaraka: true },
  },
  {
    name: 'with a wife there is no Mushtaraka: the full brother takes the residue',
    input: { deceased: 'male', wives: 1, mother: true, maternalSiblings: 2, fullBrothers: 1 },
    expect: { 'wife-1': '1/4', mother: '1/6', 'maternalSibling-1': '1/6', 'maternalSibling-2': '1/6', 'fullBrother-1': '1/4' },
    flags: { mushtaraka: false },
  },
  {
    name: 'grandfather and two full brothers, Hanafi: the grandfather excludes them',
    schools: ['hanafi'],
    input: { deceased: 'male', grandfather: true, fullBrothers: 2 },
    expect: { grandfather: '1' },
    excluded: { 'fullBrother-1': 'grandfather', 'fullBrother-2': 'grandfather' },
  },
  {
    name: 'grandfather and two full brothers, Zayd: dividing equals a third',
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullBrothers: 2 },
    expect: { grandfather: '1/3', 'fullBrother-1': '1/3', 'fullBrother-2': '1/3' },
  },
  {
    name: 'grandfather, full brother and full sister, Zayd: dividing (2/5) beats a third',
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullBrothers: 1, fullSisters: 1 },
    expect: { grandfather: '2/5', 'fullBrother-1': '2/5', 'fullSister-1': '1/5' },
  },
  {
    name: 'grandfather and four full brothers, Zayd: a third beats dividing',
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullBrothers: 4 },
    expect: { grandfather: '1/3', 'fullBrother-1': '1/6', 'fullBrother-2': '1/6', 'fullBrother-3': '1/6', 'fullBrother-4': '1/6' },
    reasons: { grandfather: 'gf_third' },
  },
  {
    name: 'husband, grandfather and full brother, Hanafi',
    schools: ['hanafi'],
    input: { deceased: 'female', husband: true, grandfather: true, fullBrothers: 1 },
    expect: { husband: '1/2', grandfather: '1/2' },
  },
  {
    name: 'husband, grandfather and full brother, Zayd: dividing the remainder',
    schools: ZAYD,
    input: { deceased: 'female', husband: true, grandfather: true, fullBrothers: 1 },
    expect: { husband: '1/2', grandfather: '1/4', 'fullBrother-1': '1/4' },
  },
  {
    name: 'al-Kharqaʾ, Hanafi: mother, grandfather, full sister',
    schools: ['hanafi'],
    input: { deceased: 'male', mother: true, grandfather: true, fullSisters: 1 },
    expect: { mother: '1/3', grandfather: '2/3' },
  },
  {
    name: 'al-Kharqaʾ, Zayd: mother 3, grandfather 4, sister 2 out of 9',
    schools: ZAYD,
    input: { deceased: 'male', mother: true, grandfather: true, fullSisters: 1 },
    expect: { mother: '1/3', grandfather: '4/9', 'fullSister-1': '2/9' },
    totalWeight: 9,
  },
  {
    name: 'al-Akdariyya, Zayd: 27 shares, flagged for a scholar',
    schools: ZAYD,
    input: { deceased: 'female', husband: true, mother: true, grandfather: true, fullSisters: 1 },
    expect: { husband: '1/3', mother: '2/9', grandfather: '8/27', 'fullSister-1': '4/27' },
    flags: { awl: true, akdariyya: true, needsScholar: true },
    scholar: ['akdariyya'],
    totalWeight: 27,
  },
  {
    name: 'al-Akdariyya, Hanafi: the grandfather excludes the sister',
    schools: ['hanafi'],
    input: { deceased: 'female', husband: true, mother: true, grandfather: true, fullSisters: 1 },
    expect: { husband: '1/2', mother: '1/3', grandfather: '1/6' },
    flags: { needsScholar: false },
  },
  {
    name: "al-'Ashriyya, Zayd: grandfather, full sister, paternal brother (mu'adda)",
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullSisters: 1, paternalBrothers: 1 },
    expect: { grandfather: '2/5', 'fullSister-1': '1/2', 'paternalBrother-1': '1/10' },
    totalWeight: 10,
  },
  {
    name: "al-'Ishriniyya, Zayd: grandfather, full sister, two paternal sisters",
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullSisters: 1, paternalSisters: 2 },
    expect: { grandfather: '2/5', 'fullSister-1': '1/2', 'paternalSister-1': '1/20', 'paternalSister-2': '1/20' },
    totalWeight: 20,
  },
  {
    name: 'Mukhtasarat Zayd: mother, grandfather, full sister, paternal brother and sister: 54',
    schools: ZAYD,
    input: { deceased: 'male', mother: true, grandfather: true, fullSisters: 1, paternalBrothers: 1, paternalSisters: 1 },
    expect: { mother: '1/6', grandfather: '5/18', 'fullSister-1': '1/2', 'paternalBrother-1': '1/27', 'paternalSister-1': '1/54' },
    totalWeight: 54,
  },
  {
    name: 'Tisʿiniyyat Zayd: mother, grandfather, full sister, two paternal brothers, paternal sister: 90',
    schools: ZAYD,
    input: { deceased: 'male', mother: true, grandfather: true, fullSisters: 1, paternalBrothers: 2, paternalSisters: 1 },
    expect: {
      mother: '1/6',
      grandfather: '5/18',
      'fullSister-1': '1/2',
      'paternalBrother-1': '1/45',
      'paternalBrother-2': '1/45',
      'paternalSister-1': '1/90',
    },
    totalWeight: 90,
  },
  {
    name: "mu'adda: the paternal brother cuts the grandfather from 1/2 to 1/3, then the full brother excludes him",
    schools: ZAYD,
    input: { deceased: 'male', grandfather: true, fullBrothers: 1, paternalBrothers: 1 },
    expect: { grandfather: '1/3', 'fullBrother-1': '2/3' },
    reasons: { 'paternalBrother-1': 'muadda' },
  },
  {
    name: 'daughter, grandfather and full sister, Zayd: the remainder divided 2:1',
    schools: ZAYD,
    input: { deceased: 'male', daughters: 1, grandfather: true, fullSisters: 1 },
    expect: { 'daughter-1': '1/2', grandfather: '1/3', 'fullSister-1': '1/6' },
  },
  {
    name: 'daughter, grandfather and full sister, Hanafi: a sixth and the residue',
    schools: ['hanafi'],
    input: { deceased: 'male', daughters: 1, grandfather: true, fullSisters: 1 },
    expect: { 'daughter-1': '1/2', grandfather: '1/2' },
    reasons: { grandfather: 'fard_tasib' },
  },
  {
    name: "husband, two daughters, grandfather, full brother: 'awl to 13, nothing for the brother",
    input: { deceased: 'female', husband: true, daughters: 2, grandfather: true, fullBrothers: 1 },
    expect: { husband: '3/13', 'daughter-1': '4/13', 'daughter-2': '4/13', grandfather: '2/13' },
    awlTo: 13,
  },
  {
    name: 'al-Malikiyya, Maliki: the grandfather takes the whole third',
    schools: ['maliki'],
    input: { deceased: 'female', husband: true, mother: true, grandfather: true, maternalSiblings: 2, paternalBrothers: 1 },
    expect: { husband: '1/2', mother: '1/6', grandfather: '1/3' },
    flags: { needsScholar: true },
    scholar: ['malikiyya'],
  },
  {
    name: 'al-Malikiyya, Shafiʿi and Hanbali: the grandfather divides with the brother',
    schools: ['shafii', 'hanbali'],
    input: { deceased: 'female', husband: true, mother: true, grandfather: true, maternalSiblings: 2, paternalBrothers: 1 },
    expect: { husband: '1/2', mother: '1/6', grandfather: '1/6', 'paternalBrother-1': '1/6' },
  },
  {
    name: 'a son excludes every brother and sister',
    input: { deceased: 'male', sons: 1, fullBrothers: 2, fullSisters: 1, paternalBrothers: 1, maternalSiblings: 1 },
    expect: { 'son-1': '1' },
    excluded: {
      'fullBrother-1': 'son',
      'fullBrother-2': 'son',
      'fullSister-1': 'son',
      'paternalBrother-1': 'son',
      'maternalSibling-1': 'son',
    },
  },
  {
    name: 'father, mother and two full brothers: excluded brothers still reduce the mother to 1/6',
    input: { deceased: 'male', father: true, mother: true, fullBrothers: 2 },
    expect: { mother: '1/6', father: '5/6' },
    notes: ['mother_siblings'],
  },
  {
    name: 'father and mother alone: a third and the residue',
    input: { deceased: 'male', father: true, mother: true },
    expect: { mother: '1/3', father: '2/3' },
  },
  {
    name: 'father, mother, two daughters: 1/6, 1/6, 2/3',
    input: { deceased: 'male', father: true, mother: true, daughters: 2 },
    expect: { father: '1/6', mother: '1/6', 'daughter-1': '1/3', 'daughter-2': '1/3' },
  },
  {
    name: 'daughter and father: a sixth plus the residue',
    input: { deceased: 'male', daughters: 1, father: true },
    expect: { 'daughter-1': '1/2', father: '1/2' },
    reasons: { father: 'fard_tasib' },
  },
  {
    name: 'daughter, son’s daughter and full sister: 1/2, 1/6 to complete 2/3, the sister takes the residue',
    input: { deceased: 'male', daughters: 1, sonsDaughters: 1, fullSisters: 1 },
    expect: { 'daughter-1': '1/2', 'sonsDaughter-1': '1/6', 'fullSister-1': '1/3' },
    reasons: { 'fullSister-1': 'tasib_maa_ghayr' },
  },
  {
    name: 'daughter, full sister and paternal brother: the sister with the daughter excludes him',
    input: { deceased: 'male', daughters: 1, fullSisters: 1, paternalBrothers: 1 },
    expect: { 'daughter-1': '1/2', 'fullSister-1': '1/2' },
    excluded: { 'paternalBrother-1': 'fullSister' },
  },
  {
    name: 'two daughters, son’s son and son’s daughter: he makes her a residuary',
    input: { deceased: 'male', daughters: 2, sonsSons: 1, sonsDaughters: 1 },
    expect: { 'daughter-1': '1/3', 'daughter-2': '1/3', 'sonsSon-1': '2/9', 'sonsDaughter-1': '1/9' },
  },
  {
    name: 'the unlucky relative: a son’s son leaves his sister with nothing',
    input: { deceased: 'female', husband: true, father: true, mother: true, daughters: 1, sonsDaughters: 1, sonsSons: 1 },
    expect: { husband: '3/13', father: '2/13', mother: '2/13', 'daughter-1': '6/13' },
    reasons: { 'sonsSon-1': 'nothing_left', 'sonsDaughter-1': 'nothing_left' },
    awlTo: 13,
  },
  {
    name: "without him the son’s daughter takes 1/6: 'awl to 15",
    input: { deceased: 'female', husband: true, father: true, mother: true, daughters: 1, sonsDaughters: 1 },
    expect: { husband: '1/5', father: '2/15', mother: '2/15', 'daughter-1': '2/5', 'sonsDaughter-1': '2/15' },
    awlTo: 15,
  },
  {
    name: 'both grandmothers share a sixth',
    input: { deceased: 'male', paternalGrandmother: true, maternalGrandmother: true, sons: 1 },
    expect: { paternalGrandmother: '1/12', maternalGrandmother: '1/12', 'son-1': '5/6' },
    base: 6,
  },
  {
    name: 'father and paternal grandmother, Hanbali: she inherits with her son',
    schools: ['hanbali'],
    input: { deceased: 'male', father: true, paternalGrandmother: true },
    expect: { paternalGrandmother: '1/6', father: '5/6' },
    notes: ['pgm_father'],
  },
  {
    name: 'father and paternal grandmother, the other schools: he excludes her',
    schools: ['hanafi', 'maliki', 'shafii'],
    input: { deceased: 'male', father: true, paternalGrandmother: true },
    expect: { father: '1' },
    excluded: { paternalGrandmother: 'father' },
  },
  {
    name: 'four wives and a son: the wives share 1/8',
    input: { deceased: 'male', wives: 4, sons: 1 },
    expect: { 'wife-1': '1/32', 'wife-2': '1/32', 'wife-3': '1/32', 'wife-4': '1/32', 'son-1': '7/8' },
  },
  {
    name: "wife, full sister, two maternal siblings: 'awl to 13",
    input: { deceased: 'male', wives: 1, fullSisters: 1, maternalSiblings: 2 },
    expect: { 'wife-1': '3/13', 'fullSister-1': '6/13', 'maternalSibling-1': '2/13', 'maternalSibling-2': '2/13' },
    awlTo: 13,
  },
  {
    name: 'daughter and a further agnate: the residue goes to the nearest one, flagged',
    input: { deceased: 'male', daughters: 1, otherAgnates: true },
    expect: { 'daughter-1': '1/2', otherAgnate: '1/2' },
    flags: { radd: false, needsScholar: true },
    scholar: ['other_agnates'],
  },
  {
    name: 'only a husband: radd to the spouse differs by school and law',
    input: { deceased: 'female', husband: true },
    expect: { husband: '1/2' },
    complete: false,
    scholar: ['spouse_only'],
  },
  {
    name: 'nobody listed: distant kindred or the public treasury',
    input: { deceased: 'male' },
    expect: {},
    complete: false,
    scholar: ['no_heirs'],
  },
  {
    name: 'an unborn heir: no share is computed',
    input: { deceased: 'male', wives: 1, sons: 1, special: ['unborn'] },
    expect: {},
    complete: false,
    scholar: ['unborn'],
  },
];

const frac = (s) => (s.num === 0 ? '0' : s.den === 1 ? String(s.num) : `${s.num}/${s.den}`);
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

/** Invariants every result must hold: exact sum, and weights that reproduce each fraction. */
function checkInvariants(r, label) {
  assert.equal(r.flags.needsScholar, r.scholar.length > 0, `${label}: needsScholar matches the reasons`);
  if (!r.complete) {
    assert.ok(r.flags.needsScholar, `${label}: an incomplete result needs a scholar`);
    assert.equal(r.totalWeight, 0);
    assert.deepEqual(r.weights, []);
    return;
  }
  let n = 0n;
  let d = 1n;
  for (const s of r.shares) {
    assert.ok(s.num >= 0 && s.den > 0 && Number.isSafeInteger(s.num) && Number.isSafeInteger(s.den));
    assert.equal(gcd(s.num, s.den), s.num === 0 ? s.den : 1, `${label}: ${s.key} is reduced`);
    n = n * BigInt(s.den) + BigInt(s.num) * d;
    d *= BigInt(s.den);
  }
  assert.equal(n, d, `${label}: the shares add up to exactly 1`);
  const T = BigInt(r.totalWeight);
  assert.ok(r.totalWeight > 0 && r.totalWeight <= 0xffffffff, `${label}: total weight fits a uint32`);
  let w = 0n;
  for (const s of r.shares) {
    assert.ok(Number.isInteger(s.weight) && s.weight >= 0);
    assert.equal(BigInt(s.weight) * BigInt(s.den), BigInt(s.num) * T, `${label}: ${s.key} weight / total = ${frac(s)}`);
    w += BigInt(s.weight);
  }
  assert.equal(w, T, `${label}: weights add up to totalWeight`);
  assert.deepEqual(
    r.weights,
    r.shares.filter((s) => s.weight > 0).map((s) => ({ key: s.key, weight: s.weight })),
  );
  const g = r.shares.reduce((a, s) => (s.weight ? gcd(a, s.weight) : a), 0);
  assert.equal(g, 1, `${label}: weights are the smallest correction (tashih)`);
}

for (const c of CASES) {
  for (const madhhab of c.schools ?? ALL) {
    test(`${c.name} [${madhhab}]`, () => {
      const r = computeFaraid(c.input, madhhab);
      const label = `${c.name} [${madhhab}]`;
      const got = Object.fromEntries(r.shares.map((s) => [s.key, frac(s)]));
      const want = Object.fromEntries(r.shares.map((s) => [s.key, c.expect[s.key] ?? '0']));
      for (const key of Object.keys(c.expect)) assert.ok(key in got, `${label}: ${key} is in the result`);
      assert.deepEqual(got, want);
      assert.equal(r.complete, c.complete ?? true);
      for (const [flag, value] of Object.entries(c.flags ?? {})) assert.equal(r.flags[flag], value, `${label}: flag ${flag}`);
      for (const [key, by] of Object.entries(c.excluded ?? {})) {
        const s = r.shares.find((x) => x.key === key);
        assert.equal(s.reason, 'hajb', `${label}: ${key} is excluded`);
        assert.equal(s.excludedBy, by);
      }
      for (const [key, reason] of Object.entries(c.reasons ?? {}))
        assert.equal(r.shares.find((x) => x.key === key).reason, reason, `${label}: reason of ${key}`);
      for (const note of c.notes ?? []) assert.ok(r.notes.includes(note), `${label}: note ${note}`);
      if (c.scholar) assert.deepEqual(r.scholar, c.scholar);
      if (c.base) assert.equal(r.base, c.base);
      if (c.awlTo) assert.equal(r.awlTo, c.awlTo);
      if (c.totalWeight) assert.equal(r.totalWeight, c.totalWeight);
      checkInvariants(r, label);
    });
  }
}

test('radd notes the later scholars in the Maliki and Shafiʿi schools only', () => {
  const input = { deceased: 'male', daughters: 1, mother: true };
  for (const m of ALL) assert.equal(computeFaraid(input, m).notes.includes('radd_later'), m === 'maliki' || m === 'shafii');
});

test('every special situation makes the case need a scholar', () => {
  for (const special of SPECIAL_CASES) {
    const r = computeFaraid({ deceased: 'female', husband: true, sons: 2, special: [special] }, 'hanafi');
    assert.deepEqual(r.scholar, [special]);
    assert.equal(r.complete, false);
  }
});

test('rejects invalid input', () => {
  assert.throws(() => computeFaraid({ deceased: 'male', wives: 5 }, 'hanafi'), RangeError);
  assert.throws(() => computeFaraid({ deceased: 'male', sons: -1 }, 'hanafi'), RangeError);
  assert.throws(() => computeFaraid({ deceased: 'male', daughters: 1.5 }, 'hanafi'), RangeError);
  assert.throws(() => computeFaraid({ deceased: 'other' }, 'hanafi'), RangeError);
  assert.throws(() => computeFaraid({ deceased: 'male' }, 'jafari'), RangeError);
  assert.throws(() => computeFaraid({ deceased: 'male', special: ['unknown'] }, 'hanafi'), RangeError);
});

test('ignores the spouse field that does not match the deceased', () => {
  const r = computeFaraid({ deceased: 'male', husband: true, wives: 1, sons: 1 }, 'hanafi');
  assert.deepEqual(
    r.shares.map((s) => s.key),
    ['wife-1', 'son-1'],
  );
});

test('random families: exact sums and exact weights in every school', () => {
  let seed = 20261218;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const pick = (n, p) => (rand(p) === 0 ? rand(n) + 1 : 0);
  for (let i = 0; i < 4000; i++) {
    const male = rand(2) === 0;
    const input = {
      deceased: male ? 'male' : 'female',
      husband: !male && rand(2) === 0,
      wives: male ? rand(5) : 0,
      father: rand(3) === 0,
      mother: rand(2) === 0,
      grandfather: rand(2) === 0,
      paternalGrandmother: rand(3) === 0,
      maternalGrandmother: rand(3) === 0,
      sons: pick(3, 4),
      daughters: pick(4, 3),
      sonsSons: pick(3, 4),
      sonsDaughters: pick(3, 3),
      fullBrothers: pick(3, 3),
      fullSisters: pick(3, 3),
      paternalBrothers: pick(3, 3),
      paternalSisters: pick(3, 3),
      maternalSiblings: pick(3, 3),
      otherAgnates: rand(4) === 0,
    };
    for (const m of ALL) {
      const r = computeFaraid(input, m);
      checkInvariants(r, `${JSON.stringify(input)} [${m}]`);
      for (const s of r.shares) if (s.reason === 'hajb') assert.equal(s.num, 0);
    }
  }
});
