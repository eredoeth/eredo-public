// Tells the search engines that share IndexNow (Bing, Yandex, Naver, Seznam, Yep…) that the pages of the site changed.
// Run it once after each release, when eredo.eth.limo serves the new build: npm run notify:search
// It sends only public page addresses. Google does not take part in IndexNow.
import assert from 'node:assert/strict';
import { INDEXNOW_KEY } from './static-pages.mjs';

const site = 'https://eredo.eth.limo/';
const keyLocation = `${site}${INDEXNOW_KEY}.txt`;
const read = async (url) => {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  assert(response.ok, `${url} answers ${response.status}. Is the new release live?`);
  return response.text();
};
const [key, sitemap] = await Promise.all([read(keyLocation), read(`${site}sitemap.xml`)]);
assert.equal(key, INDEXNOW_KEY, 'The site serves another key');
const urlList = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
assert(urlList.length && urlList.every((url) => url.startsWith(site)), 'Unexpected sitemap');
console.log(`${urlList.length} pages found on ${site}`);
const response = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST', signal: AbortSignal.timeout(20000),
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: new URL(site).host, key, keyLocation, urlList }),
});
// 200: accepted. 202: received, the key is still to be checked.
console.log('IndexNow', response.status, (await response.text()).slice(0, 300));
if (!response.ok) process.exitCode = 1;
