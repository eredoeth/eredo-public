# Eredo · Ethereum and Base

Review the [Solidity contracts](contracts/src), [Foundry tests](contracts/test), [website source](app/src) and [web tests](app/test). Read the [internal review](REVIEW.md) for the authority model, fees, test results and limitations. The V2 contracts were deployed on 22 December 2026 and the V1 contracts on 17 December 2026. No independent audit report is published here.

**[Website CID and gateway-independent access](IPFS.md)**

## Mainnet code

The website creates vaults with V2: [VaultFactoryV2.sol](contracts/src/VaultFactoryV2.sol) and [InheritanceVaultV2.sol](contracts/src/InheritanceVaultV2.sol). V2 adds exact share weights, NFTs, signed check-ins and an encrypted message for heirs. The factory Safe can manage factory assets and set the fee for new vaults up to 1%. Its role gives it no withdrawal, pause or upgrade authority over existing vaults.

| Network | VaultFactoryV2 | InheritanceVaultV2 implementation |
| --- | --- | --- |
| Ethereum | [Etherscan](https://etherscan.io/address/0xe3082a42615842E758A2F99eeD4bdBF757947BF4#code) | [Etherscan](https://etherscan.io/address/0xaD120C490038A78A999E24548710a8bB0de69d71#code) |
| Base | [BaseScan](https://basescan.org/address/0xe3082a42615842E758A2F99eeD4bdBF757947BF4#code) | [BaseScan](https://basescan.org/address/0xaD120C490038A78A999E24548710a8bB0de69d71#code) |

The website also uses an optional service for Telegram reminders, fee-free check-ins on Base and one half of each message key. Its source is outside this repository. Vaults, deposits, direct check-ins and claims work without it.

### V1

Vaults created with [VaultFactory.sol](contracts/src/VaultFactory.sol) and [InheritanceVault.sol](contracts/src/InheritanceVault.sol) keep their rules and stay reachable from the website.

| Network | VaultFactory | InheritanceVault implementation |
| --- | --- | --- |
| Ethereum | [Etherscan](https://etherscan.io/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [Etherscan](https://etherscan.io/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) |
| Base | [BaseScan](https://basescan.org/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [BaseScan](https://basescan.org/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) |

[Verification inputs and hashes](contracts/verification/README.md) are available for both deployments. Each user's vault is an EIP-1167 clone. The displayed addresses are shared contracts. Send funds only to the individual vault you control.

## Test and reproduce

The reference build used Foundry 1.10.1, Solidity 0.8.39, Node.js 26.15.0 and Kubo 0.43.2. These tests require no wallet key or funded account. Public RPC access is needed for the mainnet release checks.

```bash
git clone https://github.com/eredoeth/eredo-public.git
cd eredo-public
git submodule update --init --depth 1
cd contracts
forge test
forge lint
cd ../app
npm ci --ignore-scripts
npm test
npm run typecheck
npm run check:release
```

To rebuild the V2 website, copy [v2.env.example](app/deployments/v2.env.example) to `app/.env.v2.local` and set these public values. The build first checks both deployments, the four explorer records and the service. It needs Foundry, and an Etherscan API key in the `ETHERSCAN_API_KEY` environment variable.

```bash
printf '%s\n' 'VITE_WORKER_URL=https://eredo-worker.eredo.workers.dev' 'VITE_TELEGRAM_BOT=eredo_bot' > .env.v2.local
npm run build:v2
ipfs add --only-hash -r -Q --cid-version=1 dist-v2
```

Compare the result with the [published CID](IPFS.md). `npm run check:v2 -- --require-deployed` checks the deployed V2 code alone, without an API key.

## Before depositing

Only deposited assets are covered. Keep ETH for check-ins in the signing wallet on the correct network. If the grace period ends without a check-in, the owner permanently loses access. This software does not replace a legal will. Smart contract and operational risks remain.
