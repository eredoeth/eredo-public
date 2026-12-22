// This file describes exactly one reviewed release. Do not derive a deploy action from URL parameters.
import assert from 'node:assert/strict';
import { concat, createPublicClient, encodeAbiParameters, formatEther, getContractAddress, http, keccak256,
  parseAbi, serializeTransaction, size, stringToHex, toHex } from 'viem';
import { base, mainnet } from 'viem/chains';
import { inspect, predict, v2Plan } from '../deployments.mjs';

export const safe = '0x2a17aeC87Bc73A4438ec9A37B60215F9D1CEaCd2';
export const sender = '0xF87823B80c958C7cb2cee02FEcdfd1f72570621c';
export const factory = '0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c';
export const implementation = '0xA257d11136b3a88B242b1b2957589CeE0263a8aC';
export const proxy = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
export const owners = [
  sender, '0x59cEc9ad5Bed59Ce22Be3e5de8FB4161C621F27D',
  '0x93A47A64Fc53559CF03E334CA00891f6Ca792b97', '0xEFA0B8bdE79E2d939f3C658202A52C57acD9dE81',
];
const safeImplementations = {
  1: '0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2',
  8453: '0x180193227186ccb85316c94db1f0d156ed932b14712cfaac78901899178572dc',
};
const abi = parseAbi([
  'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)',
  'function masterCopy() view returns (address)', 'function VERSION() view returns (string)',
  'function getModulesPaginated(address,uint256) view returns (address[],address)',
  'function getL1Fee(bytes) view returns (uint256)', 'function getL1FeeUpperBound(uint256) view returns (uint256)',
  'function getOperatorFee(uint256) view returns (uint256)',
]);

export function deploymentData(artifacts) {
  const v2 = artifacts.version === 2 ? v2Plan() : undefined;
  const data = concat([keccak256(stringToHex('eredo.VaultFactory.v' + (v2 ? '2' : '1'))), artifacts.factory.bytecode.object,
    encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [safe, 30])]);
  assert.equal(keccak256(data), v2?.dataHash ?? '0xa2395eda4761a3fe46a4b4f0264685853c79258fb7b6f694c14edd6c411cd2d2');
  assert.equal(predict(artifacts.factory, safe, 30, artifacts.version), v2?.factory ?? factory);
  assert.equal(getContractAddress({ from: v2?.factory ?? factory, nonce: 1n }), v2?.implementation ?? implementation);
  if (v2) {
    assert.ok(v2.safe === safe && v2.sender === sender && v2.proxy === proxy && v2.feeBps === 30);
    assert.ok(Number.isSafeInteger(v2.gasLimit) && v2.gasLimit > 0 && v2.gasLimit < 8000000);
  }
  return data;
}

export async function checkNetwork(id, artifacts) {
  assert.ok(id === 1 || id === 8453);
  const release = artifacts.version === 2 ? v2Plan() : {factory, implementation, gasLimit:4085667};
  return inspectPlan(id, artifacts, release);
}

async function inspectPlan(id, artifacts, {factory, implementation, gasLimit: limit}) {
  const chain = id === 1 ? mainnet : base;
  const rpc = id === 1 ? 'https://ethereum-rpc.publicnode.com' : 'https://base-rpc.publicnode.com';
  const client = createPublicClient({chain, transport: http(rpc, {retryCount: 1, timeout: 10000, batch: {wait: 10}})});
  assert.equal(await client.getChainId(), id);
  const code = (address) => client.getCode({address});
  const read = (functionName, args = [], address = safe) => client.readContract({address, abi, functionName, args});
  const [safeCode, proxyCode, factoryCode, vaultCode, members, threshold, version, singleton, modules] = await Promise.all([
    code(safe), code(proxy), code(factory), code(implementation), read('getOwners'), read('getThreshold'),
    read('VERSION'), read('masterCopy'), read('getModulesPaginated', ['0x0000000000000000000000000000000000000001',10n]),
  ]);
  assert.equal(keccak256(proxyCode), '0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989');
  assert.equal(keccak256(safeCode), '0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f');
  assert.equal(keccak256(await code(singleton)), safeImplementations[id]);
  assert.equal(version,'1.5.0');
  assert.deepEqual(members,owners);
  assert.equal(threshold,3n);
  assert.equal(modules[0].length,0);
  if (factoryCode) {
    // Wait for the same confirmation margin and runtime verification as a release build.
    await inspect(chain, artifacts, {rpc, admin: safe, fee: 30, factory});
    return {id, deployed: true};
  }
  assert.ok(!vaultCode);
  const data = deploymentData(artifacts);
  const request = {account: sender, to: proxy, value: 0n, data};
  const [simulation, gas, price, block, fees, nonce, balance] = await Promise.all([
    client.call(request), client.estimateGas(request), client.getGasPrice(), client.getBlock(),
    client.estimateFeesPerGas(), client.getTransactionCount({address: sender, blockTag: 'pending'}),
    client.getBalance({address: sender, blockTag: 'pending'}),
  ]);
  assert.equal(simulation.data?.toLowerCase(),factory.toLowerCase());
  assert.ok(gas > 0n && gas <= BigInt(limit));
  // Use the chain's EIP-1559 estimate. Check the current base fee again in the wallet before sending.
  const { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip } = fees;
  assert.ok(maxFee >= block.baseFeePerGas + tip);
  const gasLimit = BigInt(limit); // foundry dry-run limit for the reviewed build
  let extra = 0n, reserve = 0n;
  if (id === 8453) {
    const unsigned = serializeTransaction({chainId: id, type: 'eip1559', to: proxy, value: 0n, data,
      nonce, gas: gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip});
    const oracle = (fn, arg) => read(fn, [arg], '0x420000000000000000000000000000000000000F');
    const [l1, op, l1Bound, opBound] = await Promise.all([oracle('getL1Fee',unsigned),oracle('getOperatorFee',gas),
      oracle('getL1FeeUpperBound',BigInt(size(unsigned))),oracle('getOperatorFee',gasLimit)]);
    extra = l1 + op;
    reserve = l1Bound + opBound;
  }
  const budget = gasLimit * maxFee + reserve;
  return {id, safe, sender, factory, implementation, proxy, data, deployed:false,
    estimate: formatEther(gas * price + extra), budget: formatEther(budget), funded: balance >= budget,
    missing: formatEther(balance < budget ? budget - balance : 0n),
    gas: toHex(gasLimit), maxFeePerGas: toHex(maxFee), maxPriorityFeePerGas: toHex(tip),
    block: String(block.number), timestamp: Number(block.timestamp)};
}
