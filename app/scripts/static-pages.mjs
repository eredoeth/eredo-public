// Writes one real page per route and per language after the client build: `index.html`, `create/index.html`,
// `ar/index.html`, `ar/create/index.html`… Each one carries its own text, title and links, so a search engine
// or a reader without JavaScript gets the content. The app then takes over in the browser (src/main.tsx).
// The output depends only on the sources and on Node's language data: the same Node version gives the same CID.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';
import { LANG_KEY, LANGS } from '../src/i18n/langs.ts';

const REPO = 'https://github.com/eredoeth/eredo-public';
/**
 * Public values from Google Search Console and Bing Webmaster Tools (HTML tag method). They prove who owns the site.
 * Google refused https://eredo.eth.limo on 22 December 2026 ("invalid site URL"), probably because the Public Suffix
 * List has *.eth.limo.
 */
const VERIFICATION = { 'google-site-verification': '', 'msvalidate.01': '' };
/** Public by design: IndexNow reads it at <site>/<key>.txt to accept the addresses sent by scripts/index-now.mjs. */
export const INDEXNOW_KEY = '99d053b1348a29a5e452a67c3b929487';
/** The example vault of the home page counts from today. The written pages show this fixed day instead. */
const SHOWN_ON = Date.UTC(2026, 11, 22);

/**
 * The only inline script. It hides the written page when the app is about to show another one: a vault link
 * (`#/…`), or the English page opened by someone who reads another language. Same rule as chooseLang().
 */
export const BOOT = `(function(d,a){var s;try{s=localStorage.getItem(${JSON.stringify(LANG_KEY)})}catch(e){}`
  + `if(location.hash[1]==='/'||d.lang==='en'&&(a.includes(s)?s:(navigator.languages||[navigator.language])`
  + `.map(function(l){return l.split('-')[0]}).find(function(l){return a.includes(l)})||'en')!=='en')`
  + `d.className='booting'})(document.documentElement,${JSON.stringify(LANGS.map((l) => l.id))})`;
/** Source expression that allows exactly this script in the Content-Security-Policy. */
export const BOOT_CSP = `'sha256-${createHash('sha256').update(BOOT).digest('base64')}'`;

const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const meta = (key, name, content) => `<meta ${key}="${name}" content="${esc(content)}">`;

function structuredData(page, home, address) {
  const org = `${address('')}#organization`;
  const graph = page.name === 'home' ? [
    { '@type': 'Organization', '@id': org, name: 'Eredo', url: address(''), logo: address('favicon.svg'), sameAs: [REPO] },
    { '@type': 'WebSite', '@id': `${address('')}#website`, name: 'Eredo', url: address(''), inLanguage: LANGS.map((l) => l.id), publisher: { '@id': org } },
    {
      '@type': 'WebApplication', name: 'Eredo', url: address(page.path), description: page.description, inLanguage: page.lang,
      applicationCategory: 'FinanceApplication', operatingSystem: 'Any', browserRequirements: 'Requires JavaScript and a crypto wallet',
      image: address('olive-vault-share.jpg'), publisher: { '@id': org },
    },
  ] : [{
    '@type': 'BreadcrumbList',
    itemListElement: [home, page].map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: p.title.split(' | ')[0], item: address(p.path) })),
  }];
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replaceAll('<', '\\u003c');
}

/** Head of one page. Without a public address (local and test builds) it has no canonical link and no language links. */
export function pageHead(page, pages, publicUrl) {
  const tags = [
    `<title>${esc(page.title)}</title>`,
    meta('name', 'description', page.description),
    meta('property', 'og:title', page.title),
    meta('property', 'og:description', page.description),
    meta('name', 'twitter:title', page.title),
    meta('name', 'twitter:description', page.description),
  ];
  if (publicUrl) {
    const address = (path) => new URL(path, publicUrl).href;
    const same = pages.filter((p) => p.name === page.name);
    const image = address('olive-vault-share.jpg');
    tags.push(
      `<link rel="canonical" href="${address(page.path)}">`,
      ...same.map((p) => `<link rel="alternate" hreflang="${p.lang}" href="${address(p.path)}">`),
      `<link rel="alternate" hreflang="x-default" href="${address(same.find((p) => p.lang === 'en').path)}">`,
      meta('property', 'og:url', address(page.path)),
      meta('property', 'og:image', image),
      meta('name', 'twitter:image', image),
      `<script type="application/ld+json">${structuredData(page, pages.find((p) => p.name === 'home' && p.lang === page.lang), address)}</script>`,
    );
    if (page.path === '') for (const [name, value] of Object.entries(VERIFICATION)) if (value) tags.push(meta('name', name, value));
  }
  return tags;
}

/** Replaces text that must appear once: a silent miss would publish 45 broken pages. */
function put(html, from, to) {
  assert.equal(html.split(from).length, 2, `Expected once in index.html: ${from}`);
  return html.replace(from, () => to);
}

export function writePage(template, page, pages, publicUrl, preload = []) {
  let html = put(template, '<html lang="en" dir="ltr">', `<html lang="${page.lang}" dir="${page.dir}">`);
  html = put(html, '<title>Eredo</title>', [
    ...pageHead(page, pages, publicUrl),
    `<script>${BOOT}</script>`,
    ...preload.map((file) => `<link rel="modulepreload" crossorigin href="./${file}">`),
  ].join('\n    '));
  html = html.replaceAll('="./', `="${page.root}`);
  // After the line above: the links inside the page already start from its own folder.
  return put(html, '<div id="root"></div>', `<div id="root">${page.html}</div>\n    <noscript><p class="notice warn">${esc(page.needsJs)}</p></noscript>`);
}

export function sitemap(pages, publicUrl) {
  const urls = pages.map((p) => `  <url><loc>${new URL(p.path, publicUrl).href}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/** Compiles src/prerender.tsx with the settings of the client build and runs it in its own process. */
async function render(config) {
  const cache = join(config.root, 'node_modules');
  const dir = mkdtempSync(join(cache, '.eredo-pages-'));
  try {
    await build({
      configFile: false, root: config.root, envDir: config.envDir, mode: config.mode, define: config.define, logLevel: 'warn',
      plugins: [react()],
      build: { ssr: 'src/prerender.tsx', outDir: dir, emptyOutDir: true, copyPublicDir: false, target: 'es2022',
        rolldownOptions: { output: { entryFileNames: 'prerender.mjs' } } },
    });
    const out = join(dir, 'pages.json');
    const run = `import { writeFileSync } from 'node:fs'; Date.now = () => ${SHOWN_ON};
      const { renderPages } = await import(${JSON.stringify(pathToFileURL(join(dir, 'prerender.mjs')).href)});
      writeFileSync(${JSON.stringify(out)}, JSON.stringify(await renderPages())); process.exit(0);`;
    execFileSync(process.execPath, ['--input-type=module', '-e', run],
      { stdio: 'inherit', cwd: config.root, env: { ...process.env, NODE_ENV: 'production', TZ: 'UTC' } });
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Files the browser needs for a page besides the entry, so that it does not discover them one after the other. */
function filesOf(bundle, page) {
  const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
  const entry = chunks.find((c) => c.isEntry);
  const wanted = [page.lang !== 'en' && `/src/i18n/${page.lang}.ts`,
    page.name !== 'home' && `/src/pages/${page.name === 'create' ? 'Create' : 'Vaults'}.tsx`].filter(Boolean);
  const files = new Set();
  const add = (chunk) => {
    if (!chunk || files.has(chunk.fileName) || chunk === entry || entry.imports.includes(chunk.fileName)) return;
    files.add(chunk.fileName);
    for (const name of chunk.imports) add(bundle[name]);
  };
  for (const path of wanted) {
    const chunk = chunks.find((c) => c.facadeModuleId?.replaceAll('\\', '/').endsWith(path));
    assert(chunk, `No separate file for ${path}`);
    add(chunk);
  }
  return [...files];
}

/** Vite plugin. `publicUrl()` is read late: it is known only once the configuration is resolved. */
export function staticPages(publicUrl) {
  let config;
  return {
    name: 'eredo-static-pages',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    writeBundle: {
      order: 'post',
      sequential: true,
      async handler(options, bundle) {
        const dist = resolve(config.root, options.dir ?? config.build.outDir);
        const template = readFileSync(join(dist, 'index.html'), 'utf8');
        const pages = await render(config);
        const url = publicUrl();
        for (const page of pages) {
          const file = join(dist, page.path, 'index.html');
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, writePage(template, page, pages, url, filesOf(bundle, page)));
        }
        if (url) {
          writeFileSync(join(dist, 'sitemap.xml'), sitemap(pages, url));
          writeFileSync(join(dist, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
          writeFileSync(join(dist, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${new URL('sitemap.xml', url).href}\n`);
        }
        config.logger.info(`[eredo] ${pages.length} pages written in ${LANGS.length} languages.`);
      },
    },
  };
}
