import { type Address, getAddress, keccak256, type Hash, type Hex } from 'viem';
import { RELAY_CHAINS, TELEGRAM_BOT, WORKER_URL } from '../config';

/**
 * Client for the optional Eredo Worker (Telegram reminders, gas-free check-ins, message key gate).
 * The signed texts below must match the Worker byte for byte: it rebuilds them to verify the signature.
 */

export const workerAvailable = !!WORKER_URL;
export const telegramAvailable = !!WORKER_URL && !!TELEGRAM_BOT;
export const relayAvailable = (chainId: number) => !!WORKER_URL && RELAY_CHAINS.includes(chainId);

export class WorkerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  if (!WORKER_URL) throw new WorkerError(0, 'worker_unavailable');
  let res: Response;
  try {
    res = await fetch(`${WORKER_URL}${path}`, {
      ...init,
      redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new WorkerError(0, 'worker_unreachable');
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new WorkerError(res.status, typeof body.error === 'string' ? body.error : `http_${res.status}`);
  return body as T;
}

// ---------------------------------------------------------------- Telegram

export const telegramText = (chainId: number, vault: Address, issuedAt: number) =>
  `Eredo Telegram reminders\nVault: ${getAddress(vault)}\nChain: ${chainId}\nIssued at: ${issuedAt}`;

/** Owner reminders: the owner signs, the Worker checks owner() on chain and returns a one-time bot link. */
export async function linkTelegram(chainId: number, vault: Address, sign: (text: string) => Promise<Hex>) {
  const issuedAt = nowSeconds();
  const signature = await sign(telegramText(chainId, vault, issuedAt));
  const response = await call<{ token: string; link: string }>('/subscribe', {
    method: 'POST',
    body: JSON.stringify({ chainId, vault: getAddress(vault), issuedAt, signature }),
  });
  if (!TELEGRAM_BOT || !/^[A-Za-z0-9_-]{32}$/.test(response.token)
    || response.link !== `https://t.me/${TELEGRAM_BOT}?start=o_${response.token}`)
    throw new WorkerError(200, 'invalid_bot_link');
  return response;
}

/** Heirs subscribe without a signature: whether a vault is claimable is public anyway. */
export const heirTelegramLink = (chainId: number, vault: Address) =>
  TELEGRAM_BOT ? `https://t.me/${TELEGRAM_BOT}?start=h${chainId}_${vault.slice(2).toLowerCase()}` : undefined;

// ---------------------------------------------------------------- relayed check-in

export const PING_TYPES = {
  Ping: [
    { name: 'signer', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
} as const;

export const pingDomain = (chainId: number, vault: Address) =>
  ({ name: 'Eredo InheritanceVault', version: '2', chainId, verifyingContract: getAddress(vault) }) as const;

export async function relayPing(args: { chainId: number; vault: Address; signer: Address; deadline: bigint; signature: Hex }) {
  const r = await call<{ hash: Hash }>('/relay/ping', {
    method: 'POST',
    body: JSON.stringify({ ...args, vault: getAddress(args.vault), signer: getAddress(args.signer), deadline: args.deadline.toString() }),
  });
  if (!/^0x[0-9a-f]{64}$/i.test(r.hash)) throw new WorkerError(200, 'invalid_hash');
  return r.hash;
}

// ---------------------------------------------------------------- message key gate

export const messageKeyText = (chainId: number, vault: Address, messageHash: Hex, issuedAt: number, gateHash: Hex) =>
  `Eredo message key\nVault: ${getAddress(vault)}\nChain: ${chainId}\nMessage hash: ${messageHash.toLowerCase()}\nKey commitment: ${gateHash.toLowerCase()}\nIssued at: ${issuedAt}`;

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Stores the Worker's half of the key. Called before the setMessage transaction. */
export async function uploadKeyGate(args: {
  chainId: number;
  vault: Address;
  messageHash: Hex;
  keyGate: Uint8Array;
  sign: (text: string) => Promise<Hex>;
}) {
  const issuedAt = nowSeconds();
  const signature = await args.sign(messageKeyText(args.chainId, args.vault, args.messageHash, issuedAt, keccak256(args.keyGate)));
  const stored = await call<{ ok: true }>('/message-key', {
    method: 'POST',
    body: JSON.stringify({
      chainId: args.chainId,
      vault: getAddress(args.vault),
      messageHash: args.messageHash,
      keyGate: b64(args.keyGate),
      issuedAt,
      signature,
    }),
  });
  if (stored.ok !== true) throw new WorkerError(200, 'bad_ack');
}

/** Released by the Worker only once the vault is claimable and the hash matches the one on chain. */
export async function fetchKeyGate(chainId: number, vault: Address, hash: Hex): Promise<Uint8Array> {
  const r = await call<{ keyGate: string; messageHash: Hex }>(`/message-key?chainId=${chainId}&vault=${getAddress(vault)}`);
  if (r.messageHash !== hash) throw new WorkerError(200, 'wrong_message');
  const key = unb64(r.keyGate);
  if (key.length !== 32) throw new WorkerError(200, 'bad_key');
  return key;
}
