import type { Plugin } from 'vite';

/** CSP source expression of the only inline script. */
export const BOOT_CSP: string;
export function staticPages(publicUrl: () => URL | undefined): Plugin;
