// Only isolated, newly spawned loopback Anvil instances receive transactions.
// No .env loading, wallet key, remote RPC or production database.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { concat, createPublicClient, encodeAbiParameters, encodeFunctionData, getAddress, getContractAddress,
  http, keccak256, parseEventLogs, size, stringToHex, zeroAddress } from 'viem';
import { compile, predict } from './deployments.mjs';
import { safe, proxy, sender } from './signing/plan.mjs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const artifacts = compile('../contracts', 2);
const { factory: f, vault: v } = artifacts;
const args = encodeAbiParameters([{type:'address'}, {type:'uint16'}], [safe,30]);
const data = concat([keccak256(stringToHex('eredo.VaultFactory.v2')), f.bytecode.object, args]);
const factory = predict(f, safe, 30, 2);
const implementation = getContractAddress({ from: factory, nonce: 1n });
const sha = data => createHash('sha256').update(Buffer.from(data.slice(2),'hex')).digest('hex');
const plan = { version: 2, safe, sender, feeBps: 30, proxy, factory, implementation,
  dataHash: keccak256(data), sha256: sha(data), gasLimit: 0, chains: {} };
for (const id of [8453,1]) {
  const proc = spawn('anvil', ['--host','127.0.0.1','--port','0','--chain-id', String(id),'--no-cors'], {stdio:['ignore','pipe','ignore']});
  try {
    let port;
    proc.stdout.on('data', chunk => { port ??= /Listening on 127\.0\.0\.1:(\d+)/.exec(String(chunk))?.[1]; });
    for(let retry = 0; !port && retry < 120; retry++) await delay(50);
    assert(port && proc.exitCode === null, 'Local Anvil failed to start');
    const client = createPublicClient({ transport: http('http://127.0.0.1:' + port, {retryCount:0,fetchOptions:{redirect:'error'}}) });
    assert.equal(await client.getChainId(), id);
    const [from, heir, other] = await client.request({method:'eth_accounts'});
    assert.match(await client.request({method:'web3_clientVersion'}),/anvil/i);
    const send = async (to, data, value = '0x0') => {
      const hash = await client.request({ method:'eth_sendTransaction',params:[{from,to,data,value,gas:'0x989680'}] });
      const receipt = await client.waitForTransactionReceipt({hash, pollingInterval:50, timeout:10000});
      assert.equal(receipt.status,'success');
      return receipt;
    };
    const receipt = await send(proxy,data);
    const contract = (address, abi, functionName, args = []) => ({address,abi,functionName,args});
    const read = (fn, params) => client.readContract(contract(factory,f.abi,fn,params));
    assert.equal(await read('owner'),safe);
    assert.equal(await read('implementation'), implementation);
    assert.equal(await read('feeBps'), 30);
    assert.equal(await read('VERSION'), 2n);
    const factoryCode = await client.getCode({address:factory});
    const vaultCode = await client.getCode({address:implementation});
    assert(size(vaultCode) <= 24576 && size(factoryCode) <= 24576 && size(data) - 32 <= 49152);
    plan.chains[id] = { factoryHash: keccak256(factoryCode), vaultHash: keccak256(vaultCode), gasUsed:Number(receipt.gasUsed) };
    plan.gasLimit = Math.max(plan.gasLimit,Math.ceil(Number(receipt.gasUsed)*1.30/10000)*10000);
    const hot = privateKeyToAccount(generatePrivateKey());
    const salt = '0x'+randomBytes(32).toString('hex');
    const created = await send(factory,encodeFunctionData(contract(factory,f.abi,'createVault',
      [salt,hot.address,[heir,other],[1,2],2592000n,604800n,30])),'0x3000');
    const vault = parseEventLogs({abi:f.abi,logs:created.logs,eventName:'VaultCreated'})[0].args.vault;
    assert.equal(await read('isVault',[vault]), true);
    const local = (fn,params) => client.readContract(contract(vault,v.abi,fn,params));
    assert.equal(await local('owner'),getAddress(from));
    assert.equal(await local('entitlement',[zeroAddress,heir]),4096n);
    const deadline = (await client.getBlock()).timestamp + 600n;
    const signature = await hot.signTypedData({domain:{ name:'Eredo InheritanceVault',version:'2',chainId:id,verifyingContract:vault },
      types:{Ping:[{name:'signer',type:'address'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'}]},
      primaryType:'Ping',message:{signer:hot.address,nonce:0n,deadline}});
    await send(vault,encodeFunctionData(contract(vault,v.abi,'pingWithSig',[hot.address,deadline,signature])));
    assert.equal(await local('nonces',[hot.address]),1n);
    console.log(id,'local deployment, vault, weighted share, EIP-712 and nonce OK');
  } finally { proc.kill('SIGTERM'); }
}
const target = new URL('../deployments/v2-plan.json',import.meta.url);
if (process.argv.includes('--write-plan')) writeFileSync(target,JSON.stringify(plan,null,2)+'\n');
else assert.deepEqual(plan,JSON.parse(readFileSync(target,'utf8')));
console.log(plan.factory,plan.implementation,plan.gasLimit);
