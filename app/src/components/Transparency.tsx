import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, CodeXml, Copy, FileCheck2, FlaskConical, Globe } from 'lucide-react';
import { useI18n } from '../i18n';
import { publicRepo, siteCid } from '../lib/publication';

const resources = [
  ['GitHub', 'tree/main/contracts/src', CodeXml],
  ['tests', 'tree/main/contracts/test', FlaskConical],
  ['review_report', 'blob/main/REVIEW.md', FileCheck2],
  ['IPFS · CID', 'blob/main/IPFS.md', Globe],
] as const;

// The V2 build is only made after both V2 deployments are verified (scripts/build-v2.mjs).
const release = import.meta.env.EREDO_VERIFIED_V2 === true
  ? { name: 'V2', launched: Date.UTC(2026, 11, 22) } : { name: 'V1', launched: Date.UTC(2026, 11, 17) };

export function Transparency() {
  const { t, locale, file } = useI18n();
  const root = file('');
  const [cid, setCid] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    // The CID of the whole site, not of the folder of one language.
    const url = new URL(root, location.href);
    const here = siteCid(url);
    if (here) return setCid(here);
    const ctrl = new AbortController();
    fetch(url, { method: 'HEAD', redirect: 'error', signal: ctrl.signal })
      .then((r) => { if (r.ok && !ctrl.signal.aborted) setCid(siteCid(url, r.headers.get('x-ipfs-path'))); })
      .catch(() => { /* The public release record stays available without gateway headers. */ });
    return () => ctrl.abort();
  }, [root]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(release.launched);
  return (
    <div className="public-record">
      <p><bdi>{release.name}</bdi>{' · '}{t('review_status', { date })}</p>
      <div className="public-links">
        {resources.map(([key, path, Icon]) => (
          <a key={key} href={publicRepo + '/' + path} target="_blank" rel="noopener noreferrer">
            <Icon size={18} aria-hidden="true" />
            <bdi>{key === 'tests' || key === 'review_report' ? t(key) : key}</bdi>
            <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        ))}
      </div>
      {cid && (
        <div className="site-cid">
          <code dir="ltr">ipfs://{cid}</code>
          <button type="button" aria-live="polite" onClick={async (event) => {
            const code = event.currentTarget.previousElementSibling;
            try {
              await navigator.clipboard.writeText('ipfs://' + cid);
              setCopied(true);
            } catch {
              if (code) window.getSelection()?.selectAllChildren(code);
            }
          }}>
            {copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? 'copied' : 'copy')}
          </button>
        </div>
      )}
    </div>
  );
}
