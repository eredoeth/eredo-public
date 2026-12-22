# Eredo mainnet source verification

The two contracts have the same addresses on Ethereum and Base. Each network maintains its own state. Select the correct chain before checking a vault.

| Network | VaultFactory | InheritanceVault implementation | Deployment record |
| --- | --- | --- | --- |
| Ethereum (1) | [Factory on Etherscan](https://etherscan.io/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [Vault on Etherscan](https://etherscan.io/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) | [Receipt and runtime hashes](../../app/deployments/ethereum.json) |
| Base (8453) | [Factory on BaseScan](https://basescan.org/address/0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c#code) | [Vault on BaseScan](https://basescan.org/address/0xA257d11136b3a88B242b1b2957589CeE0263a8aC#code) | [Receipt and runtime hashes](../../app/deployments/base.json) |

## V2 status on 22 December 2026

| Network | VaultFactoryV2 | InheritanceVaultV2 implementation | Deployment record |
| --- | --- | --- | --- |
| Ethereum (1) | [Factory on Etherscan](https://etherscan.io/address/0xe3082a42615842E758A2F99eeD4bdBF757947BF4#code) | [Vault on Etherscan](https://etherscan.io/address/0xaD120C490038A78A999E24548710a8bB0de69d71#code) | [Receipt and runtime hashes](../../app/deployments/ethereum-v2.json) |
| Base (8453) | [Factory on BaseScan](https://basescan.org/address/0xe3082a42615842E758A2F99eeD4bdBF757947BF4#code) | [Vault on BaseScan](https://basescan.org/address/0xaD120C490038A78A999E24548710a8bB0de69d71#code) | [Receipt and runtime hashes](../../app/deployments/base-v2.json) |

Both explorers returned the published source, compiler settings, constructor arguments and ABI of each V2 contract, and all matched the release inputs. Repeat the check with `npm run verify:v2` in `app/`.

## V1 status on 18 December 2026

**All four pages show Source Code Verified with an [Exact Match](https://info.etherscan.com/types-of-contract-verification/).** The initial API requests remained queued. Direct publication through the two explorers succeeded with the same Solidity inputs. No on-chain transactions were required.

At 14:03 UTC, the [public records](explorers.json) returned by the Etherscan V2 API matched every source file, the constructor arguments and the ABI for each deployment. Both explorers selected a different set of compiler output fields and omitted the empty library map. All code generation settings matched. Recompiling each downloaded input produced the same creation bytecode and ABI as the release. After inserting the immutable implementation address, all four runtime hashes matched the deployment records checked through two RPC providers per network.

Solidity emitted its general EIP-1153 transient storage warning. The OpenZeppelin transient reentrancy guard used here resets the lock in `_nonReentrantAfter()`. This warning did not prevent a match.

## How to review the code

1. Open the factory on the intended network. The factory address is `0xD9252EEefbd6c6aCAF27D9f992Aa3eA31B7f280c`. Check the constructor, `createVault`, fee limits and administrator permissions in [VaultFactory.sol](../src/VaultFactory.sol).
2. Read `implementation()` on that factory. The expected value is `0xA257d11136b3a88B242b1b2957589CeE0263a8aC`. Review the deadline, withdrawal and claim logic in [InheritanceVault.sol](../src/InheritanceVault.sol).
3. Individual vaults are EIP-1167 clones. Check the implementation embedded in the clone on the same network and read the owner's settings from the clone address. Never send a deposit to the shared implementation or factory.

Source verification lets readers compare the published code with the deployed program. It cannot rule out logic errors, lost keys or missed deadlines. See the [security review and remaining risks](../../REVIEW.md).

## Reproducible build

The compiler was `v0.8.39+commit.ce47f2c8`, targeting Cancun with the optimizer enabled for 200 runs. The build disabled via-IR and CBOR metadata and used `bytecodeHash = "none"`. Both main contracts use the MIT license. The Standard JSON inputs below contain the source dependencies and compiler settings.

| Solidity input | Source files | ABI entries | Constructor arguments |
| --- | ---: | ---: | --- |
| [VaultFactory.json](VaultFactory.json) | 19 | 37 | `address admin = 0x2a17aeC87Bc73A4438ec9A37B60215F9D1CEaCd2`, `uint16 initialFeeBps = 30` |
| [InheritanceVault.json](InheritanceVault.json) | 12 | 60 | None |

From this directory, compile each input with the specified version of Solidity.

```bash
solc --standard-json < VaultFactory.json > /tmp/eredo-factory-build.json
solc --standard-json < InheritanceVault.json > /tmp/eredo-vault-build.json
```

## Repeat the checks

With Foundry and the app dependencies installed, run these commands from `app/`. The second command reads `ETHERSCAN_API_KEY` from the environment or the ignored `contracts/.env` file. Keep this key out of client-side configuration.

```bash
npm run check:release
npm run verify:explorers
```

The first command rebuilds the contracts and checks the deployment data against public RPCs. The second checks both explorers using the [source](https://docs.etherscan.io/api-reference/endpoint/getsourcecode) and [ABI](https://docs.etherscan.io/api-reference/endpoint/getabi) endpoints. It checks the contract name, compiler, optimization, constructor arguments, source files and ABI against this release. A missing record or similar match cannot pass. Neither command broadcasts transactions or needs a wallet.

To resume an existing submission, use `npm run verify:explorers -- --watch`. This checks the [verification status](https://docs.etherscan.io/api-reference/endpoint/checkverifystatus) using local request IDs and sends no new requests for publication.
