import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { verifyMainnets } from './scripts/deployments.mjs';

function releaseChecks(): Plugin {
  return {
    name: 'eredo-release',
    async configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || config.root, ['VITE_', 'EREDO_']);
      await verifyMainnets(env, config.root + '/../contracts');
    },
  };
}

/**
 * Content-Security-Policy for the production build only (Vite's dev server injects inline scripts).
 * IPFS gateways and .eth.limo serve no custom headers, so it goes in a <meta> tag.
 * - script-src 'self': no inline or third-party script, even if one is injected into the page.
 *   'wasm-unsafe-eval' lets a bundled WebAssembly module (from the wallet SDK) compile; it does not allow eval().
 * - connect-src https: wss:: RPCs are configurable (VITE_RPC_*) and ENS resolution may call CCIP gateways.
 * - frame-ancestors cannot be set from <meta>; framing is refused in main.tsx instead.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:", // Vite inlines small font files as data: URLs
  "connect-src 'self' https: wss:", // 'self': the Base Account SDK reads the page's own COOP header
  "frame-src 'none'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

function securityHeaders(): Plugin {
  let publicUrl: URL | undefined;
  return {
    name: 'eredo-security',
    apply: 'build',
    configResolved(config) {
      const env = loadEnv(config.mode, config.envDir || config.root, 'VITE_');
      if (env.VITE_PUBLIC_URL) {
        publicUrl = new URL(env.VITE_PUBLIC_URL);
        if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash)
          throw new Error('VITE_PUBLIC_URL must be a public HTTPS homepage.');
      }
      if (!env.VITE_PUBLIC_URL)
        config.logger.warn(
          '\n[eredo] VITE_PUBLIC_URL is not set: the heirs\' letter and calendar reminder will carry whatever ' +
            'address the app was opened from (a gateway, or a phishing mirror). Set it to the official URL.\n',
        );
    },
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
      ...(publicUrl ? [
        { tag: 'link', attrs: { rel: 'canonical', href: publicUrl.href } },
        { tag: 'meta', attrs: { property: 'og:url', content: publicUrl.href } },
        { tag: 'meta', attrs: { property: 'og:image', content: new URL('olive-vault-share.jpg', publicUrl).href } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: new URL('olive-vault-share.jpg', publicUrl).href } },
      ] : []),
    ],
  };
}

// base: './' => relative asset paths, so the build works from any IPFS gateway path.
export default defineConfig({
  base: './',
  plugins: [react(), releaseChecks(), securityHeaders()],
  build: { target: 'es2022', sourcemap: false },
});
