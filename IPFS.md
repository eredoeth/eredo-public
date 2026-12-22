# Eredo website · 22 December 2026

This release creates V2 vaults on Base and Ethereum and still opens V1 vaults. Its home, create and vaults pages are also written as static HTML in 15 languages. Download the directory by its CID even when the ENS gateway is unavailable.

```text
ipfs://bafybeia6wenkq7lak77zyrtfbx5im4rig5hqs6cpej36itdl6qpa4hdvyq
```

Use an IPFS client or local node. With [Kubo](https://docs.ipfs.tech/install/command-line/) running, open the [local gateway](http://127.0.0.1:8080/ipfs/bafybeia6wenkq7lak77zyrtfbx5im4rig5hqs6cpej36itdl6qpa4hdvyq/) or retrieve and verify a local copy.

```bash
ipfs get /ipfs/bafybeia6wenkq7lak77zyrtfbx5im4rig5hqs6cpej36itdl6qpa4hdvyq -o eredo-site
ipfs add --only-hash -r -Q --cid-version=1 eredo-site
```

The second command should return the exact CID above. IPFS retrieval depends on reachable providers. A CID identifies content and does not guarantee availability. You can also [rebuild the site from source](README.md#test-and-reproduce).

The CID above is independent of the current ENS record. A pin does not change the content hash of `eredo.eth`. Check the release CID before connecting a wallet. Never provide a seed phrase or private key to a website.

The first V2 website, also of 22 December 2026, remains available as `ipfs://bafybeifuypylhogite67ulcxpyav6zwzuktdlhbh63na6l3the2iyoffum`.

The V1 website of 18 December 2026 remains available as `ipfs://bafybeidtn5hmfv62z7cr4v3tas4w4v5jx7p2xfkiwrqplmfczug5nkh6pm`. It cannot manage V2 vaults.
