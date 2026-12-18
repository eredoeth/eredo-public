import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keccak256 } from 'viem';
import { MAX_MESSAGE_BYTES, newLetterCode, openMessage, parseLetterCode, readSealed, sealMessage } from '../src/lib/message.ts';

const vault = '0x4c9648ca7dc00d6B10236829709373dfE067f8e4';
const chainId = 8453;

test('letter codes: 32 Crockford characters in 8 groups, misreadings tolerated', () => {
  const code = newLetterCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  const bytes = parseLetterCode(code);
  assert.equal(bytes.length, 20);
  assert.deepEqual(parseLetterCode(code.toLowerCase().replaceAll('-', ' ')), bytes);
  assert.deepEqual(parseLetterCode(code.replaceAll('0', 'O').replaceAll('1', 'l')), bytes);
  assert.equal(parseLetterCode(code.slice(0, -1)), null);
  assert.equal(parseLetterCode(code.slice(0, -1) + 'U'), null);
});

test('seal then open with the letter code and the Worker half', async () => {
  const text = 'السلام عليكم — the family photos are in the blue box. 📷';
  const s = await sealMessage({ text, chainId, vault });
  assert.ok(s.blob.length <= MAX_MESSAGE_BYTES);
  assert.equal(s.hash, keccak256(s.blob));
  assert.equal(readSealed(s.blob).tl, undefined);
  assert.equal(await openMessage({ blob: s.blob, letterCode: s.letterCode, keyGate: s.keyGate, chainId, vault }), text);
});

test('neither half alone opens the message, and it is bound to its vault and chain', async () => {
  const s = await sealMessage({ text: 'secret', chainId, vault });
  const other = newLetterCode();
  await assert.rejects(openMessage({ blob: s.blob, letterCode: other, keyGate: s.keyGate, chainId, vault }), /bad_code/);
  const wrongGate = new Uint8Array(32);
  await assert.rejects(openMessage({ blob: s.blob, letterCode: s.letterCode, keyGate: wrongGate, chainId, vault }), /bad_code/);
  await assert.rejects(openMessage({ blob: s.blob, letterCode: s.letterCode, chainId, vault }), /no_key/);
  await assert.rejects(openMessage({ blob: s.blob, letterCode: s.letterCode, keyGate: s.keyGate, chainId: 1, vault }), /bad_code/);
  await assert.rejects(
    openMessage({ blob: s.blob, letterCode: s.letterCode, keyGate: s.keyGate, chainId, vault: '0x0000000000000000000000000000000000000001' }),
    /bad_code/,
  );
});

test('the longest accepted text fits the on-chain limit', async () => {
  const s = await sealMessage({ text: 'ك'.repeat(2500), chainId, vault }); // 5000 UTF-8 bytes
  assert.ok(s.blob.length <= MAX_MESSAGE_BYTES - 1200, `blob ${s.blob.length} leaves room for the drand copy`);
  await assert.rejects(sealMessage({ text: 'x'.repeat(5001), chainId, vault }), /message_size/);
});
