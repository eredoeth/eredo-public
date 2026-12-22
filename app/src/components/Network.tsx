import { ArrowUpRight, BadgeCheck, Boxes, Layers3, Vault } from 'lucide-react';
import v2 from '../../deployments/v2-plan.json';
import { records } from '../../../contracts/verification/explorers.json';
import { explorerAddress, factoryAddress, isSupportedChainId, visibleChains } from '../config';
import { useI18n } from '../i18n';
import { Transparency } from './Transparency';
import { shortAddr } from '../lib/format';

export function NetworkIcon({ id }: { id: number }) {
  if (id === 8453 || id === 84532) return (
    <svg className="network-mark" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="4" fill="#0046ff" />
    </svg>
  );
  if (id === 31337) return <Boxes size={20} aria-hidden="true" />;
  return (
    <svg className="network-mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 0 4.6 12.2 12 16.5 19.4 12.2Z" fill="#677291" />
      <path d="M12 0v16.5l7.4-4.3Z" fill="#303c58" />
      <path d="m4.6 13.7 7.4 10.3 7.4-10.3L12 18Z" fill="#6d7692" />
      <path d="M12 18v6l7.4-10.3Z" fill="#303c58" />
    </svg>
  );
}

// A different factory or a testnet must never inherit a mainnet verification label.
const networks = visibleChains.filter((c) => c.id === 1 || c.id === 8453 || isSupportedChainId(c.id));
const verified = networks.flatMap((chain) => {
  if (chain.id !== 8453 && chain.id !== 1) return [];
  if (import.meta.env.EREDO_VERIFIED_V2 === true && factoryAddress(chain.id) === v2.factory) {
    // The production V2 builder checks all four sources and both chain-specific runtimes.
    const contracts = [{ name: 'VaultFactoryV2', address: v2.factory }, { name: 'InheritanceVaultV2', address: v2.implementation }]
      .map(item => ({ ...item, explorerPage: explorerAddress(chain.id, item.address) + '#code' }));
    return [{ chain, explorer: chain.id === 8453 ? 'BaseScan' : 'Etherscan', contracts }];
  }
  const entries = records.filter((r) => r.chainId === chain.id && r.explorerMatch === 'Exact Match'
    && r.sourceFilesMatch && r.abiMatches && r.explorerPage === explorerAddress(chain.id, r.address) + '#code');
  const factory = entries.find((r) => r.name === 'VaultFactory' && r.address === factoryAddress(chain.id));
  const vault = entries.find((r) => r.name === 'InheritanceVault');
  if (!factory || !vault || factory.deploymentTransaction !== vault.deploymentTransaction) return [];
  const contracts = [factory, vault].map(({name, address, explorerPage}) => ({name, address, explorerPage}));
  return [{ chain, explorer: chain.id === 8453 ? 'BaseScan' : 'Etherscan', contracts }];
});
const others = networks.filter((c) => !verified.some(({ chain }) => chain.id === c.id));
export const hasVerifiedContracts = verified.length > 0;

export function Networks() {
  const { t } = useI18n();
  return (
    <section className="networks" id="networks" aria-labelledby="contracts-title">
      <div className="wrap">
        <h2 className="section-title" id="contracts-title">{t(hasVerifiedContracts ? 'verified_contracts' : 'networks')}</h2>
        {hasVerifiedContracts && (
          <>
            <p className="contracts-intro">{t('contracts_intro')}</p>
            <div className="contract-grid">
              {verified.map(({ chain, explorer, contracts }) => (
                <article className="contract-book" key={chain.id}>
                  <h3>
                    <NetworkIcon id={chain.id} /><bdi dir="ltr">{chain.name}</bdi>
                    <span><BadgeCheck size={18} aria-hidden="true" />{explorer}</span>
                  </h3>
                  {contracts.map(({ name, address, explorerPage }) => {
                    const factory = name.startsWith('VaultFactory');
                    const Icon = factory ? Layers3 : Vault;
                    return (
                      <a key={name} className="contract-link" href={explorerPage} target="_blank" rel="noopener noreferrer"
                        title={address}>
                        <Icon className="contract-kind" size={22} strokeWidth={1.6} aria-hidden="true" />
                        <span className="contract-meta">
                          <strong dir="ltr">{name}</strong>
                          <span>{t(factory ? 'factory_role' : 'vault_role')}</span>
                        </span>
                        <code dir="ltr">{shortAddr(address)}</code>
                        <ArrowUpRight className="contract-arrow" size={20} aria-hidden="true" />
                        <span className="sr-only">{chain.name} · {explorer} · {t('source_tab')}</span>
                      </a>
                    );
                  })}
                </article>
              ))}
            </div>
            <Transparency />
          </>
        )}
        {others.map((chain) => {
          const address = factoryAddress(chain.id);
          const link = address && explorerAddress(chain.id, address);
          return (
            <div key={chain.id} className="network-row">
              <NetworkIcon id={chain.id} />
              <strong dir="ltr">{chain.name}</strong>
              {'testnet' in chain && chain.testnet && <small>{t('testnet')}</small>}
              {address ? (
                <a href={link} rel="noopener noreferrer" target="_blank" title={address} dir="ltr">
                  {shortAddr(address)} {link && <ArrowUpRight size={16} aria-hidden="true" />}
                </a>
              ) : <span>{t('planned')}</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
