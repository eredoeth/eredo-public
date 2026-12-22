import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { BOOT, BOOT_CSP, INDEXNOW_KEY, sitemap, writePage } from '../scripts/static-pages.mjs';
import { chooseLang, dirOf, LANGS } from '../src/i18n/langs.ts';
import { links } from '../src/router.ts';

const template = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const publicUrl = new URL('https://eredo.eth.limo/');
const dicts = Object.fromEntries(await Promise.all(LANGS.map(async ({ id }) => [id, (await import(`../src/i18n/${id}.ts`)).default])));
const pages = LANGS.flatMap(({ id: lang }) => ['home', 'create', 'vaults'].map((name) => {
  const path = links('', lang).to({ name });
  return { name, lang, path, root: '../'.repeat(path.split('/').length - 1) || './', dir: dirOf(lang), html: '<h1>text</h1>',
    title: dicts[lang][`meta_${name}_title`], description: dicts[lang][`meta_${name}_desc`], needsJs: dicts[lang].needs_js };
}));
const all = (html, pattern) => [...html.matchAll(pattern)].map((m) => m[1]);

test('titles and descriptions fit in search results and differ from page to page', () => {
  for (const { title, description, path } of pages) {
    assert.ok(title.length <= 60 && title.endsWith(' | Eredo'), `${path}: ${title.length}`);
    assert.ok(description.length <= 160 && description.length >= 50, `${path}: ${description.length}`);
  }
  assert.equal(new Set(pages.map((p) => p.title)).size, 45);
  assert.equal(new Set(pages.map((p) => p.description)).size, 45);
});
test('each page names itself as the original and lists its translations, which list it back', () => {
  for (const page of pages) {
    const html = writePage(template, page, pages, publicUrl);
    assert.deepEqual(all(html, /rel="canonical" href="([^"]+)"/g), [publicUrl.href + page.path]);
    const alternates = [...html.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(alternates, [...pages.filter((p) => p.name === page.name).map((p) => [p.lang, publicUrl.href + p.path]),
      ['x-default', publicUrl.href + links('', 'en').to({ name: page.name })]]);
    assert.match(html, new RegExp(`<html lang="${page.lang}" dir="${page.dir}">`));
    assert.equal(all(html, /(<h1)/g).length, 1);
    for (const data of all(html, /ld\+json">(.*?)<\/script>/g)) assert.equal(JSON.parse(data)['@context'], 'https://schema.org');
  }
});
test('files are found from every folder', () => {
  const html = writePage(template, pages.find((p) => p.path === 'ar/create/'), pages, publicUrl, ['assets/a.js']);
  assert.match(html, /href="\.\.\/\.\.\/favicon\.svg"/);
  assert.match(html, /modulepreload" crossorigin href="\.\.\/\.\.\/assets\/a\.js"/);
  assert.doesNotMatch(html, /="\.\/(?!\.)/);
});
test('without a public address the build claims none', () => {
  const html = writePage(template, pages[0], pages, undefined);
  assert.doesNotMatch(html, /canonical|hreflang|eredo\.eth\.limo/);
});
test('the sitemap lists the 45 pages', () => {
  assert.deepEqual(all(sitemap(pages, publicUrl), /<loc>([^<]+)</g), pages.map((p) => publicUrl.href + p.path));
});
test('the IndexNow key follows the protocol', () => {
  assert.match(INDEXNOW_KEY, /^[A-Za-z0-9-]{8,128}$/);
});
test('the inline script matches its hash and hides only pages about to be replaced', () => {
  assert.equal(BOOT_CSP, `'sha256-${createHash('sha256').update(BOOT).digest('base64')}'`);
  const hidden = (lang, hash, saved, languages) => {
    const documentElement = { lang, className: '' };
    vm.runInNewContext(BOOT, { document: { documentElement }, location: { hash }, navigator: { languages, language: languages[0] },
      localStorage: { getItem() { if (saved === 'blocked') throw new Error('blocked'); return saved; } } });
    return documentElement.className === 'booting';
  };
  assert.equal(hidden('en', '#/v/1/0x', null, ['en-US']), true);
  assert.equal(hidden('ar', '#/v/1/0x', null, ['ar']), true);
  assert.equal(hidden('ar', '#how', 'fr', ['fr']), false);
  for (const saved of [null, 'blocked', 'xx', 'en', 'ar']) for (const languages of [['en-US'], ['ar-TN', 'fr'], ['de', 'fr-FR'], ['de']])
    assert.equal(hidden('en', '', saved, languages), chooseLang(undefined, saved, languages) !== 'en', `${saved} ${languages}`);
});
