import { test } from 'node:test';
import assert from 'node:assert/strict';
import { equalShares, isOne, parseShare, shareInput, sumShares, toBps, toWeights } from '../src/lib/shares.ts';

test('fractions and percentages cannot be mixed or have digits silently joined', () => {
  for (const s of ['1/2%', '1 / 2 %', '1 0', '1 0/20', '1/0', '1.2.3', '100.01%', '0', '10%%']) {
    assert.equal(parseShare(s), null, s);
  }
  assert.deepEqual(parseShare(' 1 / 2 '), parseShare('50 %'));
  assert.equal(toBps(parseShare('0,5 %')), 50);
  assert.equal(toBps(parseShare('1/2')), 5000);
});

test('a missing or invalid row prevents the complete allocation indicator', () => {
  for (const row of ['', '  ', '1/2%', 'oops']) assert.equal(sumShares(['100', row]).allValid, false);
  assert.equal(isOne(sumShares(['33.33','33.33','33.33']).total), false);
});

test('v1 divides exactly 10000 basis points for every supported heir count', () => {
  for (let n = 1; n <= 20; n++) {
    const values = equalShares(n, 'bps').map(parseShare).map(toBps);
    assert.equal(values.length, n);
    assert.ok(values.every(x => x > 0));
    assert.equal(values.reduce((a,b) => a + b), 10000);
    assert.ok(Math.max(...values) - Math.min(...values) <= 1);
  }
});

test('thirds require exact weights and survive editing without rounding', () => {
  assert.equal(toBps(parseShare('1/3')), null);
  assert.deepEqual(toWeights(equalShares(3, 'weights').map(parseShare)), [1, 1, 1]);
  assert.deepEqual(toWeights([1, 3, 8].map(w => parseShare(shareInput(w, 12)))), [1, 3, 8]);
});
