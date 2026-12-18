// The CID of an IPFS directory cannot be hard-coded into a file inside that directory.
// Use the actual gateway location or the same-origin response for this copy of the page.
export const publicRepo = 'https://github.com/eredoeth/eredo-public';

export function siteCid(url: URL, ipfsPath?: string | null): string | undefined {
  const subdomain = /^([a-z2-7]+)\.ipfs\./i.exec(url.hostname)?.[1];
  const fromPath = (path: string) => /^\/ipfs\/([^/]+)(?:\/|$)/.exec(path)?.[1];
  const cid = subdomain ?? fromPath(url.pathname) ?? fromPath(ipfsPath ?? '');
  // The release is a CIDv1 directory using dag-pb and SHA-256.
  return cid && /^bafybei[a-z2-7]{52}$/.test(cid) ? cid : undefined;
}
