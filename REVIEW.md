# Eredo internal security review · 18 December 2026

**Scope.** This limited review covers ownership, fees, custody, deadline behavior, deployed code and the web disclosures for the Base and Ethereum deployments on 17 December 2026. It includes source inspection, read-only chain checks and local tests. No independent audit report was supplied. The maintainer reports a separate specialist review. No paid bug bounty is offered by this document.

## Findings and changes

| Area | What we checked | Result and action |
| --- | --- | --- |
| Source visibility | The factory and shared implementation on both chains | All four public records show Exact Match. Source files, constructor inputs and ABIs matched the release. The website now links to the [explorers](contracts/verification/README.md), GitHub sources and tests. |
| Administrator disclosure | The factory has an owner distinct from each vault owner | Earlier copy omitted the factory's authority. The website now explains it and the 1% cap. The controls below apply to the observed deployment. |
| Deposit liquidity | Trading and staking positions cannot be managed from these vaults | The home and creation pages now explain the transfer of assets, withdrawal deadline and recurring gas costs before a user deposits. |
| Operational history | Finalized factory logs since deployment | No vault creation events were observed in the ranges below. A short operating history limits evidence of real-world reliability. |
| Availability | The website previously depended on users knowing an ENS gateway | The release CID is published separately. The interface also displays the CID from a supported IPFS URL or the same-origin gateway header. Gateways may be unavailable or serve outdated data. |

## Who controls what

- [VaultFactory](contracts/src/VaultFactory.sol) uses [Ownable2Step](https://docs.openzeppelin.com/contracts/5.x/api/access#Ownable2Step). At the checked blocks, its owner was Safe `0x2a17aeC87Bc73A4438ec9A37B60215F9D1CEaCd2` on both networks. Separate live reads confirmed a threshold of three of four signers and no enabled modules. The threshold and membership can change. Signer independence cannot be verified from addresses.
- `transferOwnership` nominates a successor. The successor must call `acceptOwnership`. The owner can cancel the nomination or renounce ownership. A successor need not be a multisig. Check `owner()` and `pendingOwner()` on the correct factory before relying on current governance.
- `setFeeBps` sets the rate for future vaults up to 100 basis points. Both factories reported 30 basis points (0.30%). Each vault fixes its rate at creation. It applies to claims. The factory can transfer its entire ETH or ERC-20 balance using `withdrawFees`, including funds sent to it in error. **Send deposits only to your own vault.**
- [InheritanceVault](contracts/src/InheritanceVault.sol) stores the creator as the owner. The factory role alone grants no power to withdraw, change heirs, change the timer, upgrade or pause existing vaults. An issuer can still restrict a token. A separate ping key can reset the timer within its allowed window. It cannot withdraw.
- A vault covers deposited assets only. Trading or staking them requires an owner withdrawal while active or in grace. Withdrawals reset the timer. Once the chain timestamp exceeds the end of grace, the owner loses access permanently. Anyone can trigger an individual claim, with payment to the registered heir. A deposit does not renew the timer.
- This design uses separate EIP-1167 vaults. A [Safe module](https://docs.safe.global/advanced/smart-account-modules) can instead operate on assets in an existing Safe under its own permissions. Eredo has no such module. Check-ins require gas on the same network. Keep ETH outside the vault in the signing account. See [Ethereum gas](https://ethereum.org/en/developers/docs/gas/) and [Base fees](https://docs.base.org/base-chain/network-information/network-fees).

## Snapshot and evidence

| Network | From block | Through finalized block | UTC on 18 December | VaultCreated logs | Pending factory owner |
| --- | ---: | ---: | --- | ---: | --- |
| [Ethereum](https://etherscan.io/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#readContract) | 26,652,207 | 26,657,700 | 14:01:47 | 0 | Zero address |
| [Base](https://basescan.org/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#readContract) | 71,729,018 | 72,058,719 | 13:55:19 | 0 | Zero address |

The ranges include the deployment transactions. Event counts describe this period only and exclude unrelated transfers. Two independent RPCs per chain confirmed the deployment receipts and deployed code. [Public data](contracts/verification/explorers.json) contains the compiler input digests and runtime hashes.

## Test evidence

Foundry 1.10.1 and Solidity 0.8.39 ran **91 tests in 8 suites with zero failures and zero skips**, including two invariant suites. Forge lint returned no findings. Three web tests passed for CID handling and deployment links. No formal proof is claimed.

Two new [regression tests](contracts/test/InheritanceVault.t.sol) exercise the distinction between the factory and each vault.

- `test_FactoryTransferChangesOnlyFactoryAuthority` checks pending and accepted ownership, fixed existing fees, unchanged vault ownership and the successor's lack of withdrawal or ping privileges.
- `test_FactoryBalanceAndVaultBalanceRemainSeparate` checks balance separation, withdrawals at the grace boundary and the final restriction after expiry.

The check excludes independent assessment of the signers and wallets, guarantees about third-party token behavior, legal enforceability, and continuous gateway availability. The tests cannot guarantee that all bugs have been found. No live test deposits or changes to deployed bytecode were made.
