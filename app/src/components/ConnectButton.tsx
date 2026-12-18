import { useRef, useEffect, useState } from 'react';
import { KeyRound, LogOut, Wallet } from 'lucide-react';
import { useConnect, useConnection, useConnectors, useDisconnect } from 'wagmi';
import { chainById } from '../config';
import { useI18n } from '../i18n';
import { errMsg, shortAddr } from '../lib/format';

export function ConnectButton() {
  const { t } = useI18n();
  const connection = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const [open, setOpen] = useState(false);

  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        container.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (connection.isConnected && connection.address) {
    const chain = chainById(connection.chainId ?? 0)?.name;
    return (
      <div className="connect">
        <span className="account" title={`${connection.address}${chain ? ` (${chain})` : ''}`} dir="ltr">
          <span className="account-dot" />
          {shortAddr(connection.address)}
        </span>
        <button type="button" className="icon-btn" onClick={() => disconnect.mutate({})} aria-label={t('disconnect')} title={t('disconnect')}>
          <LogOut size={17} />
        </button>
      </div>
    );
  }

  // EIP-6963 discovered wallets (MetaMask, Rabby…) make the generic "injected" entry redundant.
  const discovered = connectors.some((c) => c.type === 'injected' && c.id !== 'injected');
  const list = connectors.filter((c) => !(c.id === 'injected' && discovered));

  return (
    <div className="connect" ref={container}>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => setOpen((o) => !o)}
        disabled={connect.isPending}
        aria-expanded={open}
        aria-label={t('connect')}
      >
        <Wallet size={18} aria-hidden="true" />
        <span className="connect-label">{t('connect')}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          {list.map((c) => (
            <button
              key={c.uid}
              type="button"
              role="menuitem"
              onClick={() => {
                connect.mutate({ connector: c });
                setOpen(false);
              }}
            >
              {c.icon ? <img src={c.icon} alt="" width={22} height={22} /> : c.id === 'baseAccount' ? <KeyRound size={20} /> : <Wallet size={20} />}
              {c.id === 'baseAccount' ? t('connector_baseAccount') : c.id === 'injected' ? t('connector_injected') : c.name}
            </button>
          ))}
          {connect.error && <p className="tx error" style={{ padding: '6px 12px' }}>{errMsg(connect.error)}</p>}
        </div>
      )}
    </div>
  );
}
