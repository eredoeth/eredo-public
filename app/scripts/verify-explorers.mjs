// Source publication only. The wallet and the site are not involved.
// Run in app/ with --submit to publish, or without arguments to check the four records.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv, isDeepStrictEqual } from 'node:util';
import { encodeAbiParameters, zeroAddress } from 'viem';
import { v2Plan } from './deployments.mjs';
import { factory, implementation, safe } from './signing/plan.mjs';

const root = fileURLToPath(new URL('../../contracts/', import.meta.url));
const compiler = 'v0.8.39+commit.ce47f2c8';
const submit = process.argv.includes('--submit');
const plan = process.argv.includes('--v2') ? v2Plan() : null;
const inputs = plan ? [
  ['InheritanceVaultV2', plan.implementation, '', '125f8b52b80ced27a6a5f335f8066f74548ed218aa847a1d58ba9614054c3ddc'],
  ['VaultFactoryV2', plan.factory, encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [safe, 30]).slice(2),
    'd4eb1a59ce798b0dbb4fb63d5bcba028bea6bcf41881b0c3f0f45ba113de8f33'],
] : [
  ['InheritanceVault', implementation, '', '86a7289311084b78868689a56f6e84030f72c1d6f8f1e28c69d122c8a9689075'],
  ['VaultFactory', factory, encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [safe, 30]).slice(2),
    'c75684db587ba7413cd8e61364d52ed9da12cd1f8f7c55962b9175d03a4ae69c'],
];
const chains = [[1, 'etherscan.io'], [8453, 'basescan.org']];
const key = (process.env.ETHERSCAN_API_KEY || (existsSync(root + '.env') &&
  parseEnv(readFileSync(root + '.env', 'utf8')).ETHERSCAN_API_KEY) || '').trim();

function inputFor(name, digest) {
  const sourceCode = readFileSync(root + 'verification/' + name + '.json', 'utf8');
  if (createHash('sha256').update(sourceCode).digest('hex') !== digest) throw Error('Unexpected release input for ' + name);
  const { sources } = JSON.parse(sourceCode);
  for (const [file, source] of Object.entries(sources)) {
    if (source.content !== readFileSync(root + file, 'utf8')) throw Error('Source changed since deployment: ' + file);
  }
  return sourceCode;
}

// Use the same official V2 host for both explorers. Never log the request URL, headers or raw errors.
async function api(id, action, params, attempts = 0) {
  await delay(attempts ? 2500 * attempts : 850);
  const url = new URL('https://api.etherscan.io/v2/api');
  const fields = { chainid: String(id), module: 'contract', action, apikey: key, ...params };
  const post = action === 'verifysourcecode';
  const form = new URLSearchParams(fields);
  if (post) url.searchParams.set('chainid', String(id));
  else url.search = form.toString();
  let response, payload;
  try {
    response = await fetch(url, {
      method: post ? 'POST' : 'GET', body: post ? form : undefined,
      redirect: 'error', signal: AbortSignal.timeout(45000),
    });
    payload = await response.json();
  } catch {
    if (!post && attempts < 2) return api(id, action, params, attempts + 1);
    throw Error('Explorer unavailable' + (response ? ' (HTTP ' + response.status + ')' : ''));
  }
  const result = payload.result;
  if (String(payload.status) !== '1') {
    const reason = typeof result === 'string' ? result.replaceAll(key, '[redacted]').slice(0, 220) : 'unexpected explorer response';
    if (!post && attempts < 2 && /max calls per sec|rate limit reached/i.test(reason))
      return api(id, action, params, attempts + 1);
    if (action === 'checkverifystatus' && /pending in queue/i.test(reason)) return null;
    if (action === 'getabi' && /source code not verified/i.test(reason)) return null;
    if (post && /already verified/i.test(reason)) return null;
    throw Error(action + ' — ' + reason);
  }
  return result;
}

function sortedAbi(abi) {
  const signature = entry => JSON.stringify([entry.type, entry.name, entry.inputs?.map(arg => arg.type)]);
  return abi.slice().sort((a, b) => signature(a).localeCompare(signature(b)));
}

// Explorers request their own output fields and omit an empty library map.
function compileSettings({ outputSelection, libraries = {}, ...settings }) {
  return { ...settings, libraries };
}

async function checkSource(id, name, address, args, sourceCode) {
  const [row] = await api(id, 'getsourcecode', { address });
  if (!row?.SourceCode?.trim()) return false;
  if (row.SimilarMatch && row.SimilarMatch.toLowerCase() !== zeroAddress) return false;
  const raw = row.SourceCode.trim();
  const published = JSON.parse(raw.startsWith('{{') ? raw.slice(1, -1) : raw);
  const expected = JSON.parse(sourceCode);
  const localAbi = JSON.parse(readFileSync(root + 'out/' + name + '.sol/' + name + '.json', 'utf8')).abi;
  if (row.ContractName !== name || row.ContractFileName !== 'src/' + name + '.sol' ||
      row.CompilerVersion !== compiler || row.LicenseType !== 'MIT' || row.EVMVersion !== 'cancun' ||
      String(row.OptimizationUsed) !== '1' || Number(row.Runs) !== 200) throw Error('Unexpected contract name or compiler settings');
  if ((row.ConstructorArguments || '').replace(/^0x/i, '').toLowerCase() !== args) throw Error('Constructor arguments differ');
  if (published.language !== expected.language || !isDeepStrictEqual(published.sources, expected.sources))
    throw Error('Published source files differ from the release');
  if (!isDeepStrictEqual(compileSettings(published.settings), compileSettings(expected.settings)))
    throw Error('Published compiler settings differ from the release');
  const abi = await api(id, 'getabi', { address });
  if (abi === null) return false;
  for (const data of [row.ABI, abi]) {
    if (!isDeepStrictEqual(sortedAbi(JSON.parse(data)), sortedAbi(localAbi))) throw Error('Published ABI differs from the release');
  }
  return true;
}

// Keep resumable job IDs outside version control. Re-running after a timeout must not create duplicate requests.
const jobsPath = root + (plan ? 'cache/verification-' + plan.factory + '.json' : 'cache/verification-requests.json');
const jobs = existsSync(jobsPath) ? JSON.parse(readFileSync(jobsPath, 'utf8')) : {};
function saveJobs() {
  mkdirSync(root + 'cache', { recursive: true });
  writeFileSync(jobsPath, JSON.stringify(jobs, null, 2) + '\n', { mode: 0o600 });
}
async function queue(id, name, address, args, sourceCode) {
  const guid = await api(id, 'verifysourcecode', {
    contractaddress: address, sourceCode, contractname: 'src/' + name + '.sol:' + name,
    compilerversion: compiler, codeformat: 'solidity-standard-json-input', optimizationUsed: '1',
    runs: '200', constructorArguments: args, evmVersion: 'cancun', licenseType: '3',
  });
  if (guid) {
    if (typeof guid !== 'string' || !/^[a-z0-9_-]+$/i.test(guid)) throw Error('Unexpected verification ID');
    jobs[id + '-' + name] = guid;
    saveJobs();
    console.log(id, name, 'submitted');
  }
}

for (const [name, , , digest] of inputs) inputFor(name, digest);
if (process.argv.includes('--inputs-only')) { console.log('Source inputs match'); process.exit(0); }
if (!key || !/^[A-Za-z0-9_-]{12,128}$/.test(key)) {
  console.error('Both public inputs match. Set ETHERSCAN_API_KEY in contracts/.env to contact the explorers.');
  process.exit(2);
}
if (submit) {
  // Verify receipts and both code pairs before sending any sources.
  execFileSync(process.execPath, plan ? ['scripts/check-v2.mjs','--require-deployed'] : ['scripts/check-release.mjs'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'inherit',
    env: { ...process.env, ETHERSCAN_API_KEY: '', PATH: homedir() + '/.foundry/bin:' + process.env.PATH },
  });
}
const wait = (submit || process.argv.includes('--watch')) && !process.argv.includes('--queue-only');
const pending = new Map();
function failed(id, name, error) {
  console.error(id, name, String(error.message).replaceAll(key, '[redacted]').slice(0, 240));
  process.exitCode = 1;
}
for (const [id, host] of chains) {
  for (const [name, address, args, digest] of inputs) {
    const job = id + '-' + name;
    const sourceCode = inputFor(name, digest);
    const matches = () => checkSource(id, name, address, args, sourceCode);
    console.log(name, 'https://' + host + '/address/' + address + '#code');
    try {
      if (await matches()) {
        console.log(id, name, 'public source and ABI match');
        continue;
      }
      if (submit && !jobs[job]) await queue(id, name, address, args, sourceCode);
      if (submit && jobs[job] && !wait) {
        console.log(id, name, 'queued for verification');
        continue;
      }
      if (!wait || !jobs[job]) throw Error('No matching verified source returned');
      pending.set(job, {id, name, matches});
    } catch (e) { failed(id, name, e); }
  }
}

for (let round = 0; pending.size && round < 35; round++) {
  await delay(round ? 20000 : 5000);
  for (const [job, entry] of pending) {
    const { id, name, matches } = entry;
    try {
      if (!entry.approved) {
        const status = await api(id, 'checkverifystatus', { guid: jobs[job] });
        if (status === null) {
          // The source index and the submission queue can update at different times.
          if (round % 4 === 3 && await matches()) {
            console.log(id, name, 'public source and ABI match');
            pending.delete(job);
          }
          continue;
        }
        if (!/pass.*verified|already verified/i.test(status)) throw Error('Check verification status');
        entry.approved = true;
        console.log(id, name, 'explorer confirmed verification');
      }
      if (await matches()) {
        console.log(id, name, 'public source and ABI match');
        pending.delete(job);
      }
    } catch (e) {
      pending.delete(job);
      failed(id, name, e);
    }
  }
}
for (const { id, name } of pending.values()) failed(id, name, Error('Still pending. Resume with --watch.'));
