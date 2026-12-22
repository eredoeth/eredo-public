import { createConfig, http } from 'wagmi';
import { base, baseSepolia, foundry, mainnet, sepolia } from 'wagmi/chains';
import { baseAccount, injected } from 'wagmi/connectors';
import { type Address, fallback, getAddress, isAddress, zeroAddress } from 'viem';

export const chains = [base, mainnet, baseSepolia, sepolia, foundry] as const;
export type ChainId = (typeof chains)[number]['id'];

const env = import.meta.env as Record<string, string | undefined>;

const rpc = (id: number, fallbackUrl?: string) => http(env[`VITE_RPC_${id}`] || fallbackUrl, { batch: true });

// Retry public reads on a second endpoint for the same chain. Preserve custom RPC choices.
function mainnetRpc(chain: typeof base | typeof mainnet, primary: string) {
  if (env[`VITE_RPC_${chain.id}`] !== primary) return rpc(chain.id);
  return fallback([
    http(primary, { batch: true, retryCount: 0, timeout: 6000 }),
    http(chain.rpcUrls.default.http[0], { batch: true }),
  ]);
}

export const config = createConfig({
  chains,
  // telemetry off: the Base Account SDK otherwise reports usage to Coinbase by default.
  connectors: [baseAccount({ appName: 'Eredo', preference: { telemetry: false } }), injected()],
  transports: {
    [base.id]: mainnetRpc(base, 'https://base-rpc.publicnode.com'),
    [mainnet.id]: mainnetRpc(mainnet, 'https://ethereum-rpc.publicnode.com'),
    [baseSepolia.id]: rpc(baseSepolia.id),
    [sepolia.id]: rpc(sepolia.id),
    [foundry.id]: rpc(foundry.id, 'http://127.0.0.1:8545'),
  },
});

declare module 'wagmi' {
  interface Register {
    config: typeof config;
  }
}

// ---------------------------------------------------------------- factory

/** CREATE2 address of the factory on a local Anvil node (admin = Anvil account #0, fee 30 bps). */
const LOCAL_FACTORY: Address = '0x0E857063451Cde0B0E6a217334848e0d066fd731';

function envAddress(key: string): Address | undefined {
  const v = env[key]?.trim();
  return v && isAddress(v) && v !== zeroAddress ? getAddress(v) : undefined;
}

export function factoryAddress(chainId: number): Address | undefined {
  const specific = envAddress(`VITE_FACTORY_${chainId}`);
  if (specific) return specific;
  // Only the Sepolia test deployment is a default: VaultFactoryV2, deployed on 19 December 2026
  // (tx 0x604d9128…ac0a, admin 0xF878…621c, fee 30 bps). Never reuse a testnet address on mainnet.
  if (chainId === sepolia.id) return '0xA728eC390519f7bD8D6fFE465BBbd0e4e5c77EcD';
  if (chainId === foundry.id && import.meta.env.DEV && env.VITE_ENABLE_LOCAL === 'true') return LOCAL_FACTORY;
  return undefined;
}

/**
 * Earlier factories, kept so their vaults stay reachable (view, ping, withdraw, claim, letter).
 * Creation always goes through factoryAddress(); a v1 factory configured there still creates v1 vaults.
 */
const LEGACY_FACTORIES: Partial<Record<number, readonly Address[]>> = {
  // v1 (basis-point shares), deployed on 17 December 2026 at the same CREATE2 address on both mainnets.
  [base.id]: ['0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c'],
  [mainnet.id]: ['0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c'],
  // v1 on Sepolia (16 December 2026), then the 2026-12-07 release (commit 53d9e48, six-argument createVault).
  [sepolia.id]: ['0x769B951FB9Bd40617F0c6aC06B016d75CE14a81D', '0xBf6c8E6101DAbaDB0E86f359DB0117729776F20F'],
  // v1 on a local Anvil node (development only: the local chain is hidden in production builds).
  [foundry.id]: [LOCAL_FACTORY],
};

/** Every factory whose registry is trusted on this chain: the current one first, then the legacy ones. */
export function knownFactories(chainId: number): Address[] {
  const all = [factoryAddress(chainId), ...(LEGACY_FACTORIES[chainId] ?? [])].filter((a): a is Address => !!a);
  return all.filter((a, i) => all.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i);
}

/** Chains shown in the UI: local node only in dev, testnets unless hidden. */
export const visibleChains = chains.filter(
  (c) => (c.id !== foundry.id || (import.meta.env.DEV && !!factoryAddress(foundry.id))) && (!('testnet' in c && c.testnet) || env.VITE_HIDE_TESTNETS !== 'true'),
);

/** Chains where the factory is deployed (or configured). */
export const supportedChains = visibleChains.filter((c) => factoryAddress(c.id));

export function chainById(id: number) {
  return chains.find((c) => c.id === id);
}

export function isSupportedChainId(id: number): id is ChainId {
  return supportedChains.some((c) => c.id === id);
}

/** Hiding testnet creation must not break a letter or reminder for an existing Sepolia vault. */
export function isVaultChainId(id: number): id is ChainId {
  return id === sepolia.id || isSupportedChainId(id);
}

export function explorerTx(chainId: number, hash: string) {
  const url = chainById(chainId)?.blockExplorers?.default.url;
  return url ? `${url}/tx/${hash}` : undefined;
}

export function explorerAddress(chainId: number, address: string) {
  const url = chainById(chainId)?.blockExplorers?.default.url;
  return url ? `${url}/address/${address}` : undefined;
}

export const PUBLIC_URL = env.VITE_PUBLIC_URL;

// ---------------------------------------------------------------- Eredo Worker (optional)

/**
 * The Cloudflare Worker that sends Telegram reminders, relays signed check-ins and holds one half of each
 * heir-message key. Everything it offers is optional: without it the vault works exactly the same.
 */
export const WORKER_URL = (() => {
  const raw = env.VITE_WORKER_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return undefined;
    const loopback = import.meta.env.DEV && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    return url.protocol === 'https:' || loopback ? url.origin : undefined;
  } catch {
    return undefined;
  }
})();
/** Telegram bot username, without "@". */
const botName = env.VITE_TELEGRAM_BOT?.trim().replace(/^@/, '');
export const TELEGRAM_BOT = botName && /^[a-z0-9_]{2,29}bot$/i.test(botName) ? botName : undefined;
/** Chains on which the Worker pays the gas of signed check-ins. */
export const RELAY_CHAINS: readonly number[] = (env.VITE_RELAY_CHAINS ?? '8453')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0);

// ---------------------------------------------------------------- tokens

export type TokenInfo = {
  address: Address; // zeroAddress = native ETH
  symbol: string;
  decimals: number;
  /** The issuer can blacklist addresses (USDC, USDT…). */
  freezable?: boolean;
};

export const ETH_TOKEN: TokenInfo = { address: zeroAddress, symbol: 'ETH', decimals: 18 };

export const KNOWN_TOKENS: Record<number, TokenInfo[]> = {
  [mainnet.id]: [
    { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6, freezable: true },
    { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', decimals: 6, freezable: true },
    { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', symbol: 'WETH', decimals: 18 },
    { address: '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', symbol: 'WBTC', decimals: 8 },
    { address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', symbol: 'DAI', decimals: 18 },
  ],
  [base.id]: [
    { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6, freezable: true },
    { address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', decimals: 18 },
    { address: '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', symbol: 'cbBTC', decimals: 8, freezable: true },
    { address: '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', symbol: 'DAI', decimals: 18 },
  ],
};

// ---------------------------------------------------------------- vault rules (mirror the contract)

export const DAY = 86_400;
export const MIN_INTERVAL_DAYS = 30;
export const MAX_INTERVAL_DAYS = 3650;
export const MIN_GRACE_DAYS = 7;
export const MAX_GRACE_DAYS = 365;
export const MAX_HEIRS = 20;
export const BPS = 10_000;

export enum VaultStatus {
  Active = 0,
  Grace = 1,
  Claimable = 2,
}
