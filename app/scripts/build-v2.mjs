// Build a separate V2 site only when deployment, explorers and service configuration agree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { build, loadEnv } from 'vite';
import { v2Plan } from './deployments.mjs';

const settings = loadEnv('v2', process.cwd(), ['VITE_WORKER_URL','VITE_TELEGRAM_BOT']);
const bot = settings.VITE_TELEGRAM_BOT;
assert(/^[A-Za-z0-9_]{2,29}bot$/i.test(bot ?? '') && settings.VITE_WORKER_URL,
  'Set VITE_WORKER_URL and VITE_TELEGRAM_BOT in app/.env.v2.local first');
const endpoint = new URL(settings.VITE_WORKER_URL);
assert(endpoint.protocol === 'https:' && endpoint.origin === settings.VITE_WORKER_URL, 'Expected a bare HTTPS Worker origin');
const plan = v2Plan();
for (const command of [['scripts/rehearse-v2.mjs'], ['scripts/check-v2.mjs','--require-deployed'],
  ['scripts/verify-explorers.mjs','--v2']]) execFileSync(process.execPath, command, {stdio:'inherit'});
const origin = 'https://eredo.eth.limo';
const response = await fetch(endpoint.origin+'/ready',{headers:{Origin:origin},redirect:'error',signal:AbortSignal.timeout(15000)});
assert(response.ok && response.headers.get('access-control-allow-origin') === origin, 'Worker readiness or CORS failed');
const ready = await response.json();
assert.equal(ready.version, 2);
assert.equal(ready.app, origin);
assert.equal(ready.bot, bot);
assert.deepEqual(ready.relay,[8453]);
for (const id of [1,8453]) {
  assert.equal(ready.factories[id],plan.factory);
  process.env['VITE_FACTORY_'+id] = plan.factory;
  process.env['EREDO_ADMIN_'+id] = plan.safe;
  process.env['EREDO_FEE_BPS_'+id] = String(plan.feeBps);
}
Object.assign(process.env,{ EREDO_RELEASE:'2', VITE_PUBLIC_URL:origin+'/', VITE_HIDE_TESTNETS:'true',
  VITE_WORKER_URL:endpoint.origin, VITE_TELEGRAM_BOT:bot, VITE_RELAY_CHAINS:'8453',
  VITE_RPC_1:'https://ethereum-rpc.publicnode.com', VITE_RPC_8453:'https://base-rpc.publicnode.com' });
await build({mode:'v2',build:{outDir:'dist-v2'},define:{'import.meta.env.EREDO_VERIFIED_V2':'true'}});
