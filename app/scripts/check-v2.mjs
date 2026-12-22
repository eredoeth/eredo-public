import { compile, v2Plan, inspect } from './deployments.mjs';
import { checkNetwork, deploymentData } from './signing/plan.mjs';
import { createPublicClient, http, keccak256 } from 'viem';
import { base, mainnet } from 'viem/chains';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const artifacts = compile('../contracts', 2);
const plan = v2Plan();
assert.equal(createHash('sha256').update(Buffer.from(deploymentData(artifacts).slice(2),'hex')).digest('hex'),plan.sha256);
for (const chain of [base,mainnet]) {
  try {
    const {data, ...result} = await checkNetwork(chain.id, artifacts);
    console.log(chain.name, JSON.stringify(result));
    if (!result.deployed) {
      if (process.argv.includes('--require-deployed')) throw new Error('V2 is not deployed');
      continue;
    }
    // Not publicnode on Base: it returned day-old finalized blocks on 22 December 2026.
    const endpoints = chain.id === 8453 ? ['https://gateway.tenderly.co/public/base','https://mainnet.base.org']
      : ['https://ethereum-rpc.publicnode.com','https://ethereum.reth.rs/rpc'];
    for (const rpc of endpoints) {
      const client = createPublicClient({chain,transport:http(rpc,{timeout:12000,retryCount:1})});
      const block = await client.getBlock({blockTag:'finalized'});
      for (const [address, hash] of [[plan.factory,plan.chains[chain.id].factoryHash],
        [plan.implementation,plan.chains[chain.id].vaultHash]]) {
        const code = await client.getCode({address,blockNumber:block.number});
        assert(code && keccak256(code) === hash, 'Waiting for matching finalized V2 runtime');
      }
    }
    await inspect(chain,artifacts,{rpc:endpoints[1],
      admin:plan.safe,fee:plan.feeBps,factory:plan.factory});
  } catch(e) {
    console.error(chain.name, e.shortMessage ?? e.message.split('\n')[0].slice(0,150));
    process.exitCode=1;
  }
}
