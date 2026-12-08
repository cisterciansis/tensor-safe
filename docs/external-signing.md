# External signing and migration

The browser builds and reviews the exact full multisig call. Select **btcli**, choose a member, prepare the action, download its arguments, and run the displayed command from that directory with your local wallet name replacing `YOUR_WALLET`. Use the official Subtensor SDK CLI whose `btcli call --help` includes `--args-file` and `--expected-call-hash`. A similarly named older CLI may not support these flags.

Full calls open, approve and execute a pending multisig. Cancellation is a separate full call that only the opening depositor may sign. Safe accounts always use the safe pallet methods. There is no requirement that the last co-signer have a browser wallet. The wallet backend must support that member's scheme and current runtime; the web app never receives its private key. Use the final block hash and extrinsic hash with **Reconcile finalized transaction** afterward. External signing does not reserve an in-app broadcast attempt; coordinate signers and regenerate stale handoffs after another member acts.

The handoff pins the outer SCALE call hash, including the full inner call, sorted signatories, threshold, timepoint and weight limit. JSON preserves Rust enum names and arbitrary-precision integers. The CLI recomposes from its metadata and refuses a different hash. Commands use a downloaded JSON file instead of interpolating user content into a shell argument. The CLI manages nonce, metadata payload, fees and its own signing backend. Always review its preview and network before confirming. An opening command has no on-chain timepoint yet; do not reuse it after an operation closes.

## Wallet setup and migration

On the trusted signer machine, consult:

```sh
btcli wallet new-coldkey --help
btcli wallet register --help
btcli wallet announce-coldkey-swap --help
btcli wallet swap-check --help
btcli wallet swap-coldkey --help
```

The upstream SDK supports standard or hashed/rotating wallet types and scheme selection. New keys derive new addresses; registration availability is governed on-chain. A coldkey swap moves balance, stake and subnet ownership after an announcement delay. It does **not** replace a member of a multisig without changing that multisig's derived address. Create and review a new multisig for a changed signer set, then migrate its holdings through explicit reviewed transactions. Never upload seed phrases or recovery QR images to the web app.

Same-address PQ bindings proposed in [PR 3397](https://github.com/RaoFoundation/subtensor/pull/3397) are separate from the already available HashedAccounts system. As checked on 2026-12-08, the PR is draft and Finney spec 498 does not expose PqKeys. This app does not fabricate an upgrade command or bind a threshold treasury as a single-key account.

## Vault interoperability

The UOS command-6 transport uses crypto identifier 0 for standard ed25519 and 1 for standard sr25519, matching the official SDK. The browser emits the selected member’s identifier and requires the matching signature scheme. Camera scanning, PNG/JPEG/WebP signature photo import (up to 10 MB), and signature pasting all pass through the same cryptographic payload verification. Photos are decoded locally, never uploaded. The app checks nonce, runtime and mortal era before submission. Signing JSON exports are review artifacts, not a promise that arbitrary wallets import that file. Real Ledger, Vault and PQ devices have not been exercised in this environment.

## Source evidence

Verified against upstream commit `3efc1d78cd9f64f8e27a40cada82669295782f5f`; this documents source compatibility, not an assertion that every installed/PyPI CLI contains it:

- [Raw call command and expected-call-hash check](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/cli/call.py)
- [Nested RuntimeCall JSON](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/cli/call_names.py)
- [SCALE integer and call encoding](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/bittensor-core/src/codec/encode.rs)
- [Wallet setup and coldkey swap commands](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/cli/commands/wallet.py)

- [Official Vault UOS command-6 framing](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/vault/uos.py)

For native ML-DSA/Falcon signing on a disconnected computer, use the [PQ signed-file handoff](pq-offline.md). It is separate from the classical Vault QR format.
