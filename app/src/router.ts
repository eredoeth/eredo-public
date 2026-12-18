import { useEffect, useState } from 'react';
import { type Address, getAddress, isAddress } from 'viem';

// Hash routing: works from any IPFS gateway or ENS (.eth.limo) without server rewrites.
export type Route =
  | { name: 'home'; section?: string }
  | { name: 'create' }
  | { name: 'vaults'; who?: string }
  | { name: 'vault'; chainId: number; address: Address }
  | { name: 'letter'; chainId: number; address: Address; heir?: Address }
  | { name: 'notfound' };

export const href = {
  home: '#/',
  section: (id: 'how' | 'security' | 'networks') => `#/?section=${id}`,
  create: '#/create',
  vaults: (who?: string) => (who ? `#/vaults?who=${encodeURIComponent(who)}` : '#/vaults'),
  vault: (chainId: number, address: string) => `#/v/${chainId}/${address}`,
  letter: (chainId: number, address: string, heir?: string) =>
    `#/v/${chainId}/${address}/letter${heir ? `?heir=${heir}` : ''}`,
};

export function navigate(to: string) {
  window.location.hash = to.startsWith('#') ? to.slice(1) : to;
}

function parse(hash: string): Route {
  const [path = '/', query = ''] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);

  if (parts.length === 0) return { name: 'home', section: params.get('section') ?? undefined };
  if (parts[0] === 'create' && parts.length === 1) return { name: 'create' };
  if (parts[0] === 'vaults' && parts.length === 1) return { name: 'vaults', who: params.get('who') ?? undefined };
  if (parts[0] === 'v' && parts.length >= 3) {
    const chainId = Number(parts[1]);
    const addr = parts[2] ?? '';
    if (!Number.isInteger(chainId) || !isAddress(addr)) return { name: 'notfound' };
    const address = getAddress(addr);
    if (parts.length === 3) return { name: 'vault', chainId, address };
    if (parts.length === 4 && parts[3] === 'letter') {
      const heir = params.get('heir');
      return { name: 'letter', chainId, address, heir: heir && isAddress(heir) ? getAddress(heir) : undefined };
    }
  }
  return { name: 'notfound' };
}

export function useRoute(): Route {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onChange = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parse(hash);
}
