import { useState } from 'react';
import { FileText, LockKeyhole, Mail } from 'lucide-react';
import { type Address, hexToBytes, keccak256 } from 'viem';
import { useReadContract, useSignMessage } from 'wagmi';
import { vaultAbiV2 } from '../abi';
import { type ChainId, DAY } from '../config';
import { useI18n } from '../i18n';
import { fmtDay } from '../lib/format';
import { backupDate, blobToHex, MAX_TEXT_BYTES, openMessage, readSealed, sealMessage } from '../lib/message';
import { TxFailure, useTx, useWrite } from '../lib/tx';
import type { VaultData } from '../lib/vault';
import { fetchKeyGate, uploadKeyGate, workerAvailable, WorkerError } from '../lib/worker';
import { href } from '../router';
import { ErrorText, Panel, TxStatus } from './ui';

type Vault = VaultData;
const YEAR = 365 * DAY;
const BACKUPS = [2, 5, 10] as const;
// Keep the printable code in this tab's memory only. Tie it to the ciphertext and signer.
let recent: { hash: string; code: string; owner: string } | undefined;
export const recentLetterCode = (hash?: string, account?: string) =>
  recent && recent.hash === hash && recent.owner === account ? recent.code : '';

/** Heir message of a v2 vault: the owner writes or deletes it while alive; anyone with the letter code opens it once claimable. */
export function MessagePanel(props: { chainId: ChainId; address: Address; vault: Vault; isOwner: boolean; alive: boolean; now: number }) {
  const { chainId, address, vault, isOwner, alive, now } = props;
  const { t, locale } = useI18n();
  const stored = useReadContract({
    address,
    abi: vaultAbiV2,
    functionName: 'message',
    chainId,
    query: { enabled: !!vault.messageHash },
  });
  const blob = stored.data && stored.data !== '0x' ? hexToBytes(stored.data) : undefined;
  // The bytes come from the data contract; they are used only if they match the hash the vault stores.
  const intact = !!blob && keccak256(blob) === vault.messageHash;
  let backup: number | undefined;
  try {
    backup = intact && blob ? backupDate(blob) : undefined;
  } catch {
    backup = undefined;
  }

  if (!vault.messageHash && !(isOwner && alive)) return null;

  return (
    <Panel title={t('msg_title')} icon={<Mail size={20} />}>
      {vault.messageHash ? (
        <div className="stack" style={{ gap: 6 }}>
          <p>
            <LockKeyhole size={16} /> {t('msg_present')}
          </p>
          {backup && <p className="hint">{t('msg_backup_on', { date: fmtDay(backup, locale) })}</p>}
          {alive && isOwner && backup && backup - now < 180 * DAY && (
            <p className="notice warn" role="alert">
              {t('msg_backup_soon', { date: fmtDay(backup, locale) })}
            </p>
          )}
          {alive && !isOwner && <p className="hint">{t('msg_locked')}</p>}
        </div>
      ) : (
        <p className="muted">{t('msg_none')}</p>
      )}

      {!alive && vault.messageHash && <OpenMessage chainId={chainId} address={address} blob={intact ? blob : undefined} backup={backup} now={now} />}
      {alive && isOwner && <Compose chainId={chainId} address={address} vault={vault} />}
    </Panel>
  );
}

function Compose({ chainId, address, vault }: { chainId: ChainId; address: Address; vault: Vault }) {
  const { t, locale } = useI18n();
  const write = useWrite();
  const sign = useSignMessage();
  const tx = useTx(chainId);
  const clearTx = useTx(chainId);
  const [text, setText] = useState('');
  const [years, setYears] = useState<number>(0);
  const [error, setError] = useState('');
  const [code, setCode] = useState<string>();
  const bytes = new TextEncoder().encode(text).length;
  // setMessage also refreshes the timer. Base the backup on the renewed deadline.
  const backupBase = Math.floor(Date.now() / 1000) + vault.interval + vault.grace;
  const backupAt = years ? backupBase + years * YEAR : undefined;

  if (!workerAvailable) return <p className="hint">{t('msg_worker_needed')}</p>;

  return (
    <div className="stack" style={{ gap: 12, marginTop: 12 }}>
      {code ? (
        <div className="notice letter-code-box" role="status">
          <p>{t('msg_saved_code')}</p>
          <p className="letter-code mono" dir="ltr">
            {code}
          </p>
          <a className="btn btn-primary" href={href.letter(chainId, address)}>
            <FileText size={18} /> {t('msg_print_letters')}
          </a>
        </div>
      ) : (
        <details className="setting" open={tx.state.status !== 'idle' || undefined}>
          <summary>{vault.messageHash ? t('msg_replace') : t('msg_write')}</summary>
          <form
            className="stack"
            style={{ gap: 10 }}
            onSubmit={async (e) => {
              e.preventDefault();
              setError('');
              if (!text.trim() || bytes > MAX_TEXT_BYTES) return setError(t('err_msg_size'));
              let letterCode = '';
              let expectedHash = '';
              const r = await tx.run(async () => {
                const sealed = await sealMessage({ text, chainId, vault: address, backupAt });
                letterCode = sealed.letterCode;
                expectedHash = sealed.hash;
                // The Worker's half first: if the transaction then fails, it only holds a key to nothing.
                try {
                  await uploadKeyGate({
                    chainId,
                    vault: address,
                    messageHash: sealed.hash,
                    keyGate: sealed.keyGate,
                    sign: (message) => sign.mutateAsync({ message }),
                  });
                } catch (err) {
                  if (err instanceof WorkerError) throw new TxFailure('err_msg_worker');
                  throw err;
                }
                return write.mutateAsync({ address, abi: vaultAbiV2, functionName: 'setMessage', args: [blobToHex(sealed.blob)], chainId });
              }, { address, abi: vaultAbiV2, eventName: 'MessageSet', match: args => args.hash === expectedHash });
              if (r) {
                recent = { hash: expectedHash, code: letterCode, owner: vault.owner };
                setTimeout(() => { if (recent?.hash === expectedHash) recent = undefined; }, 15 * 60_000);
                setText('');
                setCode(letterCode);
              }
            }}
          >
            <p className="hint">{t('msg_hint')}</p>
            <textarea
              className="input"
              dir="auto"
              rows={6}
              placeholder={t('msg_placeholder')}
              value={text}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setText(e.target.value)}
            />
            <small className={bytes > MAX_TEXT_BYTES ? 'warn-text' : 'muted'} dir="ltr">
              {bytes} / {MAX_TEXT_BYTES}
            </small>
            <label className="field">
              {t('msg_backup')}
              <select className="select" value={years} onChange={(e) => setYears(Number(e.target.value))}>
                {BACKUPS.map((y) => (
                  <option key={y} value={y}>
                    {fmtDay(backupBase + y * YEAR, locale)}
                  </option>
                ))}
                <option value={0}>{t('msg_backup_none')}</option>
              </select>
              <span className="hint">{t('msg_backup_hint')}</span>
            </label>
            <p className="hint">{t('msg_sign_note')}</p>
            <ErrorText>{error}</ErrorText>
            <TxStatus state={tx.state} chainId={chainId} />
            <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={tx.busy || clearTx.busy}>
              {t('msg_save')}
            </button>
          </form>
        </details>
      )}

      {vault.messageHash && !code && (
        <div className="stack" style={{ gap: 6 }}>
          <TxStatus state={clearTx.state} chainId={chainId} />
          <button
            type="button"
            className="btn btn-link"
            style={{ alignSelf: 'flex-start' }}
            disabled={tx.busy || clearTx.busy}
            onClick={() =>
              clearTx.run(() => write.mutateAsync({ address, abi: vaultAbiV2, functionName: 'clearMessage', chainId }), {
                address,
                abi: vaultAbiV2,
                eventName: 'MessageSet',
              })
            }
          >
            {t('msg_clear')}
          </button>
          <p className="hint">{t('msg_clear_hint')}</p>
        </div>
      )}
    </div>
  );
}

function OpenMessage(props: { chainId: ChainId; address: Address; blob?: Uint8Array; backup?: number; now: number }) {
  const { chainId, address, blob, backup, now } = props;
  const { t, locale } = useI18n();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState<string>();

  if (text !== undefined)
    return (
      <div className="message-open" dir="auto">
        {text}
      </div>
    );

  return (
    <form
      className="stack"
      style={{ gap: 10, marginTop: 12 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        if (!blob) return setError(t('err_msg_read'));
        setBusy(true);
        try {
          readSealed(blob);
          let keyGate: Uint8Array | undefined;
          try {
            keyGate = await fetchKeyGate(chainId, address, keccak256(blob));
          } catch (err) {
            // Without the Worker, the drand copy opens after the backup date.
            if (!backup || now < backup) {
              const date = backup ? fmtDay(backup, locale) : '—';
              return setError(err instanceof WorkerError && err.status === 403 ? t('err_msg_not_open') : t('err_msg_gate', { date }));
            }
          }
          setText(await openMessage({ blob, letterCode: code, chainId, vault: address, keyGate }));
        } catch (err) {
          setError(err instanceof Error && err.message === 'bad_code' ? t('err_msg_code') : t('err_msg_read'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="field">
        {t('msg_code')}
        <input
          dir="ltr"
          className="input mono"
          autoComplete="off"
          spellCheck={false}
          placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </label>
      <ErrorText>{error}</ErrorText>
      <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={busy || !code.trim()}>
        {busy ? t('loading') : t('msg_open')}
      </button>
    </form>
  );
}
