// <root>/assets/<name>.js in a build, <root>/src/site.ts on the dev server.
const here = import.meta.url;

/** Folder this copy of the site is served from: a domain, or /ipfs/<CID>/ on a gateway. */
export const ROOT = new URL('../', here);
