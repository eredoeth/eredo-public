import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { siteCid } from '../src/lib/publication.ts';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const cid = read('../deployments/website.json').websiteCid;

test('reads the directory CID from a subdomain, gateway path or ENS response', () => {
  assert.equal(siteCid(new URL('https://' + cid + '.ipfs.example.org/')), cid);
  assert.equal(siteCid(new URL('https://example.org/ipfs/' + cid + '/?lang=ar#/vaults')), cid);
  assert.equal(siteCid(new URL('https://eredo.eth.limo/'), '/ipfs/' + cid + '/index.html'), cid);
});
test('ignores query strings, invalid headers and unrecognized paths', () => {
  const location = new URL('https://example.org/?cid=' + cid);
  for (const header of [null, '/ipfs/not-a-cid', '/ipns/' + cid, '/ipfs/' + cid + 'ABC']) {
    assert.equal(siteCid(location, header), undefined);
  }
});
test('each network has exactly two matching source records at its own explorer', () => {
  const { records } = read('../../contracts/verification/explorers.json');
  assert.equal(records.length, 4);
  for (const [name, domain] of [['base', 'basescan.org'], ['ethereum', 'etherscan.io']]) {
    const deployment = read('../deployments/' + name + '.json');
    for (const [contract, key] of [['VaultFactory', 'factory'], ['InheritanceVault', 'implementation']]) {
      const entry = records.find(row => row.chainId === deployment.chainId && row.name === contract);
      assert.equal(entry.deploymentTransaction, deployment.transactionHash);
      assert.equal(entry.address, deployment[key]);
      assert.equal(entry.explorerPage, 'https://' + domain + '/address/' + deployment[key] + '#code');
      assert.equal(entry.explorerMatch, 'Exact Match');
      assert.ok(entry.abiMatches && entry.sourceFilesMatch && entry.creationBytecodeMatches);
    }
  }
});
