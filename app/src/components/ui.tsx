import { type ReactNode, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { explorerAddress, explorerTx, VaultStatus } from '../config';
import { useI18n } from '../i18n';
import { shortAddr } from '../lib/format';
import type { TxState } from '../lib/tx';

export function Panel({ title, icon, children, className = '' }: { title?: ReactNode; icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {title && (
        <h2 className="panel-title">
          {icon}
          {title}
        </h2>
      )}
      {children}
    </section>
  );
}

export function Addr({ address, chainId, full = false }: { address: string; chainId?: number; full?: boolean }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const url = chainId ? explorerAddress(chainId, address) : undefined;
  return (
    <span className="addr" dir="ltr">
      <span title={address}>{full ? address : shortAddr(address)}</span>
      <button
        type="button"
        className="icon-btn"
        aria-label={copied ? t('copied') : t('copy')}
        title={copied ? t('copied') : t('copy')}
        onClick={async () => {
          // Only claim "copied" once the browser has actually written it.
          try {
            await navigator.clipboard.writeText(address);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            setCopied(false);
          }
        }}
      >
        {copied ? <Check size={15} /> : <Copy size={15} />}
      </button>
      {url && (
        <a className="icon-btn" href={url} target="_blank" rel="noreferrer" aria-label={t('explorer')} title={t('explorer')}>
          <ExternalLink size={15} />
        </a>
      )}
    </span>
  );
}

export function StatusBadge({ status }: { status: number }) {
  const { t } = useI18n();
  const cls = status === VaultStatus.Active ? 'is-active' : status === VaultStatus.Grace ? 'is-grace' : 'is-open';
  return <span className={`badge ${cls}`}>{t(`status_${status}` as 'status_0')}</span>;
}

export function TxStatus({ state, chainId }: { state: TxState; chainId: number }) {
  const { t } = useI18n();
  if (state.status === 'idle') return null;
  if (state.status === 'error')
    return (
      <p className="tx error" role="alert">
        {state.key ? t(state.key) : t('tx_error', { msg: state.message })}
      </p>
    );
  const link = 'hash' in state ? explorerTx(chainId, state.hash) : undefined;
  const label = state.status === 'wallet' ? t('tx_wallet') : state.status === 'mining' ? t('tx_mining') : t('tx_done');
  return (
    <p className={`tx ${state.status}`} role="status">
      {state.status === 'done' && <Check size={16} />}
      {label}
      {link && (
        <a href={link} target="_blank" rel="noreferrer" aria-label={t('explorer')} title={t('explorer')}>
          <ExternalLink size={14} />
        </a>
      )}
    </p>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p className="tx error" role="alert">
      {children}
    </p>
  ) : null;
}
