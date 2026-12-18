# Eredo · Ethereum and Base

Review the [Solidity contracts](contracts/src), [Foundry tests](contracts/test), [website source](app/src) and [web tests](app/test). Read the [internal review](REVIEW.md) for the authority model, fees, test results and limitations. The V1 contracts were deployed on 17 December 2026. No independent audit report is published here.

**[Website CID and gateway-independent access](IPFS.md)**

## Mainnet code

Both networks use [VaultFactory.sol](contracts/src/VaultFactory.sol) and [InheritanceVault.sol](contracts/src/InheritanceVault.sol). The factory Safe can manage factory assets and set the fee for new vaults up to 1%. Its role gives it no withdrawal, pause or upgrade authority over existing vaults.

**Development code.** The V2 contracts, exact weights, inheritance calculator, NFT support and signed check-ins are separate work in progress. The production build uses V1. Optional Worker services are disabled in this build and the backend is outside this source snapshot. The mainnet verification and internal review cover V1.

| Network | VaultFactory | InheritanceVault implementation |
| --- | --- | --- |
| Ethereum | [Etherscan](https://etherscan.io/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [Etherscan](https://etherscan.io/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) |
| Base | [BaseScan](https://basescan.org/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [BaseScan](https://basescan.org/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) |

[Verification inputs and hashes](contracts/verification/README.md) are available for both deployments. Each user's vault is an EIP-1167 clone. The displayed addresses are shared contracts. Send funds only to the individual vault you control.

## Test and reproduce

The reference build used Foundry 1.10.1, Solidity 0.8.39, Node.js 26 and Kubo 0.43.2. These tests require no wallet key or funded account. Public RPC access is needed for the mainnet release checks.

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

For a mainnet build, copy `.env.example` to `.env.production.local` and uncomment the Base and Ethereum settings, both public RPC settings and `VITE_HIDE_TESTNETS=true`. Keep private credentials out of browser configuration. The following commands reproduce the public configuration from a fresh checkout with Node, Foundry and an initialized Kubo installation.

```bash
sed -E 's/^# ((VITE_FACTORY|VITE_RPC|EREDO_|VITE_HIDE_TESTNETS).*)$/\1/' .env.example > .env.production.local
npm run build
ipfs add --only-hash -r -Q --cid-version=1 dist
```

Compare the result with the [published CID](IPFS.md). The optional `npm run verify:explorers` check uses an Etherscan API key in the process environment after compilation. The historical ENS receipt under `app/deployments/website.json` identifies a separate release.

## Before depositing

Only deposited assets are covered. Keep ETH for check-ins in the signing wallet on the correct network. If the grace period ends without a check-in, the owner permanently loses access. This software does not replace a legal will. Smart contract and operational risks remain.
