// Read-only release checks. This module runs in Node, never in a visitor's browser.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  concat, createPublicClient, encodeAbiParameters, formatEther, getAddress, getContractAddress,
  http, isAddress, keccak256, padHex, parseAbi, stringToHex, zeroAddress,
} from 'viem';
import { base, mainnet, sepolia } from 'viem/chains';

export function v2Plan() {
  return JSON.parse(readFileSync(new URL('../deployments/v2-plan.json', import.meta.url), 'utf8'));
}

const deployer = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const salt = version => keccak256(stringToHex('eredo.VaultFactory.v' + version));
const abi = parseAbi([
  'function owner() view returns (address)',
  'function pendingOwner() view returns (address)',
  'function implementation() view returns (address)',
  'function feeBps() view returns (uint16)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
]);
function requireValue(ok, reason) {
  if (!ok) throw new Error(reason);
}

export function compile(contracts, version = 1) {
  execFileSync('forge', ['build', '--skip', 'test', '--skip', 'script'], { cwd: contracts, stdio: 'inherit' });
  const artifact = (name) => JSON.parse(readFileSync(join(contracts, 'out', name + '.sol', name + '.json'), 'utf8'));
  requireValue([1, 2].includes(version), 'Unknown release');
  const suffix = version === 2 ? 'V2' : '';
  return { version, factory: artifact('VaultFactory'+suffix), vault: artifact('InheritanceVault'+suffix) };
}

export function predict(artifact, admin, fee, version = 1) {
  const args = encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [admin, fee]);
  return getContractAddress({ from: deployer, opcode: 'CREATE2', salt: salt(version), bytecode: concat([artifact.bytecode.object, args]) });
}

// Both contracts have one immutable address, the implementation itself. Compare every byte.
function runtime(artifact, implementation) {
  const { object, immutableReferences } = artifact.deployedBytecode;
  const groups = Object.values(immutableReferences);
  requireValue(groups.length === 1 && groups[0].length, 'unexpected immutable layout');
  let code = object;
  for (const { start, length } of groups[0]) {
    requireValue(length === 32, 'unexpected immutable size');
    const offset = 2 + start * 2;
    code = code.slice(0, offset) + padHex(implementation, { size: 32 }).slice(2) + code.slice(offset + 64);
  }
  return code.toLowerCase();
}

export async function inspect(chain, artifacts, { rpc, admin, fee, factory, sender }) {
  const client = createPublicClient({ chain, transport: http(rpc || undefined, { timeout: 12000, retryCount: 2, batch: { wait: 12 } }) });
  const check = (ok, message) => requireValue(ok, chain.name + ' — ' + message);
  const remote = async (promise, operation) => {
    try {
      return await promise;
    } catch {
      // Provider URLs may embed credentials. Don't log raw transport errors.
      throw new Error(chain.name + ' — failed to read ' + operation);
    }
  };
  check(await remote(client.getChainId(), 'chain ID') === chain.id, 'incorrect RPC chain');
  // Load-balanced RPC providers may return a tip ahead of a worker serving state.
  // Pin all reads to one recent block and leave a small margin for synchronization.
  const head = await remote(client.getBlockNumber(), 'block number');
  const blockNumber = head > 3n ? head - 3n : head;
  const codeAt = (address) => remote(client.getCode({ address, blockNumber }), 'code');
  const read = (address, functionName) => remote(client.readContract({ abi, address, functionName, blockNumber }), functionName);
  check(isAddress(admin ?? '') && admin !== zeroAddress, 'set the intended public admin address');
  check(Number.isInteger(fee) && fee >= 0 && fee <= 100, 'invalid expected fee');
  admin = getAddress(admin);
  const predicted = predict(artifacts.factory, admin, fee, artifacts.version);
  const release = artifacts.version === 2 ? v2Plan() : undefined;
  if (release) check(predicted === release.factory && admin === release.safe && fee === release.feeBps, 'wrong V2 plan');
  const [adminCode, code, deployerCode] = await Promise.all([codeAt(admin), codeAt(predicted), codeAt(deployer)]);
  const adminType = !adminCode ? 'no code' : adminCode.startsWith('0xef0100') ? 'delegated EOA' : 'contract';
  console.log(`${chain.name} (${chain.id}) block ${blockNumber}, predicted ${predicted}, factory ${code ? 'present' : 'absent'}, admin ${adminType}`);
  if (sender && isAddress(sender)) {
    const balance = await remote(client.getBalance({ address: sender, blockNumber }), 'sender balance');
    console.log(`${chain.name} sender ${sender} balance ${formatEther(balance)} ETH`);
  }
  check(deployerCode, 'CREATE2 deployer missing');
  if (chain.id !== sepolia.id) {
    check(adminType === 'contract', 'a deployed multisig is required');
    const [owners, threshold] = await Promise.all([read(admin, 'getOwners'), read(admin, 'getThreshold')]);
    check(threshold >= 2n && threshold <= BigInt(new Set(owners).size), 'expected a multisig threshold of at least two');
    console.log(`${chain.name} threshold ${threshold} of ${owners.length}, verify the intended signers independently: ${owners.join(', ')}`);
  }
  check(isAddress(factory ?? '') && getAddress(factory) === predicted, 'factory setting does not match CREATE2 deployment');
  check(code, 'factory missing');
  const implementation = getContractAddress({ from: predicted, nonce: 1n });
  const [vaultCode, actualImpl, actualOwner, pending, actualFee] = await Promise.all([
    codeAt(implementation), read(factory, 'implementation'), read(factory, 'owner'), read(factory, 'pendingOwner'), read(factory, 'feeBps'),
  ]);
  check(actualImpl === implementation && code === runtime(artifacts.factory, implementation), 'factory bytecode mismatch');
  if (release) {
    const hashes = release.chains[chain.id];
    check(vaultCode && implementation === release.implementation && keccak256(code) === hashes.factoryHash &&
      keccak256(vaultCode) === hashes.vaultHash, 'V2 runtime mismatch for chain');
  } else check(vaultCode === runtime(artifacts.vault, implementation), 'implementation bytecode mismatch');
  check(actualOwner === admin && pending === zeroAddress && actualFee === fee, 'unexpected owner, ownership transfer or fee');
  console.log(`${chain.name} verified factory and implementation ${implementation}, fee ${fee} bps`);
}

// An unconfigured test build can be built offline. No fallback from a global or testnet address.
export async function verifyMainnets(env, contracts) {
  const configured = [base, mainnet].filter((chain) => env['VITE_FACTORY_' + chain.id]?.trim());
  if (!configured.length) return;
  const v2 = env.EREDO_RELEASE === '2';
  if (v2) requireValue(configured.length === 2, 'V2 release expects Base and Ethereum');
  const artifacts = compile(contracts, v2 ? 2 : 1);
  for (const chain of configured) {
    await inspect(chain, artifacts, {
      rpc: env['VITE_RPC_' + chain.id],
      factory: env['VITE_FACTORY_' + chain.id].trim(),
      admin: env['EREDO_ADMIN_' + chain.id],
      fee: Number(env['EREDO_FEE_BPS_' + chain.id] || 30),
    });
  }
}
