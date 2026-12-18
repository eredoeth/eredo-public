import { type Address, type Hex, keccak256, toHex } from 'viem';

/**
 * Encrypted message for the heirs (v2 vaults).
 *
 *   K = keyGate XOR HKDF(letterCode)        AES-256-GCM(K) over the text
 *
 * - `letterCode` is printed in the heirs' letter and never leaves the owner's browser otherwise.
 * - `keyGate` is held by the Eredo Worker, which releases it only once the vault is claimable.
 * - A copy of `keyGate` is time-locked with drand (tlock) to a backup date, so the message can still be
 *   opened if the Worker no longer exists. Holders of the letter code can then read it after that date
 *   even if the owner is alive: the backup date must be far enough away, and renewed.
 *
 * Neither the Worker nor anyone reading the blockchain can read the message alone. The ciphertext is stored
 * on chain permanently.
 */

export const MAX_MESSAGE_BYTES = 8192;
/** Leaves room for the IV, the time-locked key and base64 inside the 8 KB on-chain limit. */
export const MAX_TEXT_BYTES = 5000;

type Sealed = { v: 1; iv: string; ct: string; tl?: { r: number; c: string; at: number } };

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const xor = (a: Uint8Array, b: Uint8Array) => a.map((x, i) => x ^ (b[i] ?? 0));
const context = (chainId: number, vault: Address) => enc.encode(`eredo:${chainId}:${vault.toLowerCase()}`);

// ---------------------------------------------------------------- letter code (Crockford base32)

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_BYTES = 20;

function toBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** 32 characters in groups of four: easy to copy by hand, no I, L, O or U. */
export function newLetterCode(): string {
  return toBase32(random(CODE_BYTES)).match(/.{4}/g)!.join('-');
}

/** Accepts lower case, spaces, dashes, and the usual misreadings (O for 0, I or L for 1). */
export function parseLetterCode(input: string): Uint8Array<ArrayBuffer> | null {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== 32) return null;
  const out = new Uint8Array(CODE_BYTES);
  let bits = 0;
  let value = 0;
  let i = 0;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out[i++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  return out;
}

async function codeKey(code: Uint8Array<ArrayBuffer>, chainId: number, vault: Address): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', code, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: context(chainId, vault), info: enc.encode('eredo heir message v1') },
    base,
    256,
  );
  return new Uint8Array(bits);
}

async function aes(key: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt') {
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, [usage]);
}

// ---------------------------------------------------------------- drand time lock (loaded only when used)

async function tlock() {
  return import('tlock-js');
}

async function lockUntil(keyGate: Uint8Array, at: number) {
  const { timelockEncrypt, mainnetClient, roundAt, defaultChainInfo, Buffer } = await tlock();
  const r = roundAt(at * 1000, defaultChainInfo);
  const c = await timelockEncrypt(r, Buffer.from(keyGate), mainnetClient());
  return { r, c, at };
}

async function unlock(c: string): Promise<Uint8Array> {
  const { timelockDecrypt, mainnetClient } = await tlock();
  return new Uint8Array(await timelockDecrypt(c, mainnetClient()));
}

// ---------------------------------------------------------------- seal / open

export type SealedMessage = { blob: Uint8Array; hash: Hex; letterCode: string; keyGate: Uint8Array };

/** Encrypts `text`. `backupAt` (unix seconds): when the drand copy of the Worker's half opens; omit for none. */
export async function sealMessage(args: { text: string; chainId: number; vault: Address; backupAt?: number }): Promise<SealedMessage> {
  const plain = enc.encode(args.text);
  if (plain.length === 0 || plain.length > MAX_TEXT_BYTES) throw new Error('message_size');

  const letterCode = newLetterCode();
  const keyGate = random(32);
  const key = xor(keyGate, await codeKey(parseLetterCode(letterCode)!, args.chainId, args.vault));
  const iv = random(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(args.chainId, args.vault) }, await aes(key, 'encrypt'), plain),
  );

  const sealed: Sealed = { v: 1, iv: b64(iv), ct: b64(ct) };
  if (args.backupAt) sealed.tl = await lockUntil(keyGate, args.backupAt);
  const blob = enc.encode(JSON.stringify(sealed));
  if (blob.length > MAX_MESSAGE_BYTES) throw new Error('message_size');
  return { blob, hash: keccak256(blob), letterCode, keyGate };
}

export function readSealed(blob: Uint8Array): Sealed {
  const s = JSON.parse(dec.decode(blob)) as Sealed;
  if (s.v !== 1 || typeof s.iv !== 'string' || typeof s.ct !== 'string') throw new Error('message_format');
  return s;
}

/** Date after which the drand backup opens, if the message has one. */
export const backupDate = (blob: Uint8Array) => readSealed(blob).tl?.at;

/**
 * Decrypts with the letter code and the Worker's half, or, after the backup date, the drand copy of it.
 * Throws 'bad_code' when the code (or the key half) does not match.
 */
export async function openMessage(args: {
  blob: Uint8Array;
  letterCode: string;
  chainId: number;
  vault: Address;
  keyGate?: Uint8Array;
}): Promise<string> {
  const sealed = readSealed(args.blob);
  const code = parseLetterCode(args.letterCode);
  if (!code) throw new Error('bad_code');
  let keyGate = args.keyGate;
  if (!keyGate) {
    if (!sealed.tl) throw new Error('no_key');
    keyGate = await unlock(sealed.tl.c);
  }
  const key = xor(keyGate, await codeKey(code, args.chainId, args.vault));
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: context(args.chainId, args.vault) },
      await aes(key, 'decrypt'),
      unb64(sealed.ct),
    );
    return dec.decode(plain);
  } catch {
    throw new Error('bad_code');
  }
}

export const blobToHex = (blob: Uint8Array) => toHex(blob);
