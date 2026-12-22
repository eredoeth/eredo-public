import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseLang, LANGS } from '../src/i18n/langs.ts';
import { links, readUrl, tidyUrl } from '../src/router.ts';

const vault = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F';
const heir = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const cid = 'bafybeifuypylhogite67ulcxpyav6zwzuktdlhbh63na6l3the2iyoffum';
const roots = ['https://eredo.eth.limo/', `https://gateway.example/ipfs/${cid}/`].map((u) => new URL(u));
/** What the app shows for an address, and the address it then puts in the address bar. */
const open = (path, root = roots[0]) => {
  const url = new URL(path, root);
  const { lang, route } = readUrl(url, root);
  return { lang, route, tidy: tidyUrl(url, root, lang ?? 'en', route).slice(root.href.length) };
};

test('printed vault links open from the home page for ever, in the language they carry', () => {
  for (const root of roots) {
    assert.deepEqual(open(`#/v/8453/${vault}`, root), { lang: undefined, route: { name: 'vault', chainId: 8453, address: vault }, tidy: `#/v/8453/${vault}` });
    const arabic = open(`#/v/1/${vault}?lang=ar`, root);
    assert.deepEqual(arabic, { lang: 'ar', route: { name: 'vault', chainId: 1, address: vault }, tidy: `ar/#/v/1/${vault}` });
    assert.deepEqual(open(`#/v/1/${vault}/letter?heir=${heir}`, root).route, { name: 'letter', chainId: 1, address: vault, heir });
  }
});
test('links of earlier releases lead to the new pages', () => {
  for (const [old, name, tidy] of [
    ['#/', 'home', ''], ['#/create', 'create', 'create/'], ['#/vaults', 'vaults', 'vaults/'],
    ['?lang=fr', 'home', 'fr/'], ['?lang=ar#/create', 'create', 'ar/create/'], ['#/create?lang=tr', 'create', 'tr/create/'],
    ['?lang=en', 'home', ''], ['#/?section=security', 'home', '#security'],
    [`#/vaults?who=${heir}`, 'vaults', `vaults/#who=${heir}`],
  ]) {
    const seen = open(old);
    assert.equal(seen.route.name, name, old);
    assert.equal(seen.tidy, tidy, old);
  }
});
test('every link leads back to its own route and language, on a domain or a gateway folder', () => {
  const routes = [{ name: 'home', section: undefined }, { name: 'home', section: 'networks' }, { name: 'create' },
    { name: 'vaults', who: undefined }, { name: 'vaults', who: heir }, { name: 'vault', chainId: 8453, address: vault },
    { name: 'letter', chainId: 1, address: vault, heir }, { name: 'letter', chainId: 1, address: vault, heir: undefined }];
  for (const root of roots) for (const { id } of LANGS) for (const route of routes) {
    const url = new URL(links(root.href, id).to(route));
    assert.deepEqual(readUrl(url, root), { lang: id === 'en' ? undefined : id, route });
    assert.equal(tidyUrl(url, root, id, route), url.href);
  }
});
test('the address of a wallet or a vault is never sent to the gateway', () => {
  const href = links(roots[0].href, 'ar');
  for (const link of [href.vaults(heir), href.vault(1, vault), href.letter(1, vault, heir)]) {
    const { pathname, search } = new URL(link);
    assert.doesNotMatch(pathname + search, /0x/i);
  }
});
test('unknown addresses are not pages, and other parameters are kept', () => {
  for (const path of ['nothing/', 'ar/nothing/', '#/nothing', '#/v/1/0x12', `v/1/${vault}`]) assert.equal(open(path).route.name, 'notfound', path);
  assert.equal(open('create/?ref=x&lang=ar').tidy, 'ar/create/?ref=x');
  assert.equal(open('ar/index.html').tidy, 'ar/');
});
test('the address decides the language, then the saved choice, the browser and English', () => {
  assert.equal(chooseLang('fr', 'ar', ['tr-TR']), 'fr');
  assert.equal(chooseLang(undefined, 'ar', ['tr-TR']), 'ar');
  assert.equal(chooseLang(undefined, 'en', ['ar']), 'en');
  assert.equal(chooseLang(undefined, 'xx', ['de-DE', 'pt-PT', 'en']), 'pt');
  assert.equal(chooseLang(undefined, null, ['de-DE']), 'en');
});
