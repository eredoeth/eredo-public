# Eredo website · 18 December 2026

This release targets the V1 factories on Base and Ethereum. It includes contract sources and tests linked from the site, the authority model, an internal review and deposit and gas disclosures. Download the directory by its CID even when the ENS gateway is unavailable.

```text
ipfs://bafybeidtn5hmfv62z7cr4v3tas4w4v5jx7p2xfkiwrqplmfczug5nkh6pm
```

Use an IPFS client or local node. With [Kubo](https://docs.ipfs.tech/install/command-line/) running, open the [local gateway](http://127.0.0.1:8080/ipfs/bafybeidtn5hmfv62z7cr4v3tas4w4v5jx7p2xfkiwrqplmfczug5nkh6pm/) or retrieve and verify a local copy.

```bash
ipfs get /ipfs/bafybeidtn5hmfv62z7cr4v3tas4w4v5jx7p2xfkiwrqplmfczug5nkh6pm -o eredo-site
ipfs add --only-hash -r -Q --cid-version=1 eredo-site
```

The second command should return the exact CID above. IPFS retrieval depends on reachable providers. A CID identifies content and does not guarantee availability. You can also [rebuild the site from source](README.md#test-and-reproduce).

The CID above is independent of the current ENS record. A pin does not change the content hash of `eredo.eth`. Check the release CID before connecting a wallet. Never provide a seed phrase or private key to a website.
