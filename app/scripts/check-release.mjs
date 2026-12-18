// Read-only checks of both deployments, the production build and the public website.
// No wallet, authentication or transaction broadcasting.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createPublicClient, decodeAbiParameters, encodeFunctionData, http, keccak256, parseAbi,
  parseEventLogs, stringToHex, toHex, zeroAddress } from 'viem';
import { base, mainnet } from 'viem/chains';
import { namehash, packetToBytes } from 'viem/ens';
import { compile } from './deployments.mjs';
import { checkNetwork, deploymentData, factory, implementation, proxy, safe, sender } from './signing/plan.mjs';

function loadRecord(name) {
  return JSON.parse(readFileSync(new URL(`../deployments/${name}.json`, import.meta.url)));
}
const artifacts = compile('../contracts');
const abi = artifacts.factory.abi;
const input = deploymentData(artifacts);
const targets = [
  { chain: base, file: 'base', urls: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'] },
  { chain: mainnet, file: 'ethereum', urls: ['https://ethereum-rpc.publicnode.com', mainnet.rpcUrls.default.http[0]] },
];

async function checkDeployment({ chain, file, urls }) {
  const record = loadRecord(file);
  assert.equal(record.chainId, chain.id);
  assert.equal(keccak256(input), record.inputKeccak256);
  assert.deepEqual([factory, implementation, safe, sender, proxy],
    [record.factory, record.implementation, record.initialOwner, record.sender, record.proxy]);
  assert.equal((await checkNetwork(chain.id, artifacts)).deployed, true);
  for (const rpc of urls) await checkReceipt(chain, record, rpc);
}

async function checkReceipt(chain, record, rpc) {
  const hash = record.transactionHash;
  const client = createPublicClient({ chain, transport: http(rpc, { timeout: 12000, retryCount: 1 }) });
  assert.equal(await client.getChainId(), chain.id);
  const [tx, receipt, block, initialFinalized] = await Promise.all([
    client.getTransaction({ hash }), client.getTransactionReceipt({ hash }),
    client.getBlock({ blockNumber: BigInt(record.blockNumber) }), client.getBlock({ blockTag: 'finalized' }),
  ]);
  assert.equal(receipt.status, 'success');
  assert.equal(receipt.blockHash, record.blockHash);
  assert.equal(String(receipt.gasUsed), record.gasUsed);
  assert.equal(String(receipt.effectiveGasPrice), record.effectiveGasPriceWei);
  if (chain.id === base.id) assert.equal(String(receipt.l1Fee), record.l1FeeWei);
  assert.equal(String(receipt.effectiveGasPrice * receipt.gasUsed + (receipt.l1Fee ?? 0n)), record.totalNetworkFeeWei);
  assert.equal(new Date(Number(block.timestamp) * 1000).toISOString(), record.blockTime);
  assert.equal(tx.blockHash, block.hash);
  assert.equal(block.hash, record.blockHash);
  assert.equal(tx.input, input.toLowerCase());
  assert.equal(tx.from, sender.toLowerCase());
  assert.equal(tx.to, proxy.toLowerCase());
  assert.equal(tx.value, 0n);
  const logs = parseEventLogs({ abi, logs: receipt.logs }).filter(l => l.address.toLowerCase() === factory.toLowerCase());
  assert.ok(logs.some(l => l.eventName === 'FeeBpsSet' && l.args.feeBps === record.initialFeeBps));
  assert.ok(logs.some(l => l.eventName === 'OwnershipTransferred' && l.args.newOwner === safe && l.args.previousOwner === zeroAddress));
  assert.equal(keccak256(await client.getCode({ address: factory })), record.factoryRuntimeKeccak256);
  assert.equal(keccak256(await client.getCode({ address: implementation })), record.implementationRuntimeKeccak256);

  const salt = keccak256(stringToHex('Eredo - public read-only release check'));
  const args = [salt, zeroAddress, [safe], [10000], 15552000n, 2592000n, record.initialFeeBps];
  const address = factory;
  const predicted = await client.readContract({ abi, address, functionName: 'predictVault', args: [sender, salt] });
  const { result } = await client.simulateContract({ abi, address, functionName: 'createVault', account: sender, args, value: 0n });
  assert.equal(result, predicted);
  // Some public providers rotate between workers at different finalized heights.
  let finalized = initialFinalized;
  for (let retry = 0; finalized.number < block.number && retry < 3; retry++) {
    await delay(3000);
    finalized = await client.getBlock({ blockTag: 'finalized' });
  }
  console.log(rpc, 'receipt, runtime hashes, events and read-only creation passed. Finalized block', String(finalized.number));
  if (finalized.number < block.number) {
    console.warn('Deployment is included. Finality still pending on this provider.');
    process.exitCode = 1;
  }
}

for (const target of targets) {
  if (process.argv.includes('--base') && target.chain.id !== base.id) continue;
  await checkDeployment(target);
}
if (!process.argv.includes('--website')) process.exit(process.exitCode ?? 0);

const website = loadRecord('website');
assert.deepEqual(website.chains, targets.map(({ chain }) => chain.id));
const cid = website.websiteCid;
const repo = mkdtempSync(join(tmpdir(), 'eredo-release-'));
const ipfs = (...args) => execFileSync('ipfs', args, { encoding: 'utf8', env: { ...process.env, IPFS_PATH: repo } }).trim();
let expected;
try {
  ipfs('init', '--profile=test');
  assert.equal(ipfs('add', '--only-hash', '-r', '-Q', '--cid-version=1', 'dist'), cid, 'Unexpected local website build');
  expected = '0xe301' + ipfs('cid', 'format', '-b', 'base16', cid).slice(1);
} finally {
  rmSync(repo, { recursive: true, force: true });
}
const { name, resolver, transactionHash, blockNumber, recipient } = website.ensUpdate;
const client = createPublicClient({ chain: mainnet, transport: http('https://ethereum-rpc.publicnode.com') });
assert.equal(await client.getChainId(), mainnet.id);
const address = await client.getEnsResolver({ name });
assert.equal(address, resolver);
// The ENS app may forward the call. Check the outer transaction and the resolver event separately.
const [tx, update] = await Promise.all([
  client.getTransaction({ hash: transactionHash }), client.getTransactionReceipt({ hash: transactionHash }),
]);
assert.equal(update.status, 'success');
assert.equal(update.blockNumber, BigInt(blockNumber));
assert.equal(update.blockHash, website.ensUpdate.blockHash);
assert.equal(update.to, recipient.toLowerCase());
assert.equal(update.from, website.ensUpdate.sender.toLowerCase());
assert.equal(tx.value, 0n);
assert.equal(keccak256(tx.input), website.ensUpdate.inputKeccak256);
assert.ok(update.logs.some(log => log.address.toLowerCase() === resolver.toLowerCase() && log.data.includes(expected.slice(2))));
const resolverAbi = parseAbi(['function resolve(bytes,bytes) view returns (bytes)', 'function contenthash(bytes32) view returns (bytes)']);
const query = encodeFunctionData({ abi: resolverAbi, functionName: 'contenthash', args: [namehash(name)] });
const reply = await client.readContract({ address, abi: resolverAbi, functionName: 'resolve', args: [toHex(packetToBytes(name)), query] });
const [contenthash] = decodeAbiParameters([{ type: 'bytes' }], reply);
const matches = contenthash === expected;
console.log('ENS resolver', address, 'matches production CID:', matches);
const site = await fetch('https://eredo.eth.limo/', { redirect: 'error', signal: AbortSignal.timeout(20000) });
const path = site.headers.get('x-ipfs-path');
console.log('Official gateway', site.status, path);
if (!matches || !site.ok || path?.split('/')[2] !== cid) {
  console.warn('ENS or the gateway has not switched to the two-network build.');
  process.exitCode = 1;
} else {
  assert.ok(Buffer.from(await site.arrayBuffer()).equals(readFileSync('dist/index.html')), 'Homepage bytes differ');
  console.log('Official HTML matches the two-network release.');
}
