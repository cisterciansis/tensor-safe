# Native PQ signing across an air gap

The **btcli** signing panel can download an air-gapped PQ handoff. The companion `scripts/pq-offline.py` uses the released Bittensor SDK's native request, signature verification and submission APIs. It does not implement new cryptography, put keys in the browser, or claim that existing Vault/Ledger devices understand PQ requests.

The three stages are deliberately separate:

1. On an online machine, prepare the exact reviewed call with current public authority and nonce.
2. On an offline signing computer, verify independently trusted metadata and the reviewed call hash, decode the transaction, then unlock an existing local wallet to sign.
3. Bring only the resulting proof file online. Verify it and recheck current authority before submitting. Reconcile the finalized block and transaction hashes in the web app.

Install the published `bittensor==11.3.8` package with Python 3.10–3.14 in an isolated environment. The offline machine needs a trusted offline installation of the same SDK and its dependencies. The helper has been exercised with `bittensor-core==0.1.15`. Never install software or metadata from the online request merely because it is attached to that request.

## Prepare online

Download the handoff from the signing panel and obtain the signer's **public 66-byte descriptor**. This is not its seed, mnemonic or private key. Existing rotating signers must already be registered and have sufficient funds on the selected chain.

```sh
python scripts/pq-offline.py prepare \
  --handoff tensor-safe-HASH-offline.json \
  --descriptor 0xPUBLIC_DESCRIPTOR \
  --out request.json --metadata-out metadata.scale
```

These uppercase values are placeholders to replace. This step reads live state and creates a 128-block mortal request; it does not sign or broadcast. Metadata is exported for transport, but the offline signer must independently trust its SHA-256, chain genesis and expected call hash. Copying all three from an untrusted online computer is not independent verification.

## Sign offline

Transfer `request.json` and the verified metadata to the offline computer. Use the expected **outer call hash** from the web review, and the metadata digest obtained through an independently trusted channel. Review the decoded complete transaction, signer, network, nonce and era. The helper requires typing the complete expected call hash before opening the wallet file.

```sh
python scripts/pq-offline.py sign \
  --request request.json --network test \
  --expected-call-hash 0xREVIEWED_CALL_HASH \
  --metadata metadata.scale --metadata-sha256 TRUSTED_METADATA_SHA256 \
  --wallet LOCAL_WALLET_NAME --wallet-path /offline/wallets \
  --out proof.json
```

Use `--network finney` only when intentionally operating on mainnet. The helper has no mnemonic or seed flags. It opens the existing SDK wallet locally; its files stay offline. JSON proof files are bound to the complete original request and contain no private key. Files are created exclusively and cannot silently overwrite earlier requests or proofs. The SDK derives the requested generation from the local root and checks its public commitment; it does not overwrite the wallet file. A stale generation or altered commitment is rejected. Do not sign competing requests for the same rotating key generation.

## Submit online

Return only `proof.json` to the online computer. Keep the original `request.json` unchanged.

```sh
python scripts/pq-offline.py submit \
  --request request.json --proof proof.json --network test \
  --expected-call-hash 0xREVIEWED_CALL_HASH
```

The helper verifies the native proof, requires the full call hash again, and delegates finalized authority, nonce and runtime rechecks to the SDK before broadcasting directly without a MEV wrapper. An expired era or changed authority requires fresh preparation and offline review. There is no automatic retry or replacement transaction. The result prints an extrinsic hash and finalized block for web reconciliation. As with other external signing, this does not reserve an in-app broadcast attempt; coordinate concurrent signers.

## QR and device limits

Use files on a controlled removable medium for this implementation. The SDK's native formats are `bittensor/ms/v2/extrinsic/1` and `bittensor/pq/extrinsic/1`; they sign the full native payload and authority state, not the legacy 256-byte-hashed Polkadot payload. A device must explicitly implement this protocol before it can replace the offline computer. Standard sr25519/ed25519 Vault QR remains a separate workflow.

Disposable fixed-key measurements with core 0.1.15:

| Scheme | Public signing key | Public descriptor | Native proof |
| --- | ---: | ---: | ---: |
| ML-DSA-65 | 1,952 bytes | 66 bytes | 5,367 bytes |
| Falcon-512 | 897 bytes | 66 bytes | 1,669 bytes |
| Falcon-1024 | 1,793 bytes | 66 bytes | 3,179 bytes |

These are measured complete native proofs, including their protocol material, not bare signature sizes. A normal single QR is not an interchangeable transport for them; no new PQ QR protocol is invented here.

## Verification and limits

`tests/pq-offline.test.py` exercises fixed keys and all three rotating PQ schemes at generation 3 using disposable in-memory keys with live metadata, native prepare/sign/attach/decode, mismatched network/call/era, tampered proofs and request files, duplicate JSON fields, trusted metadata hashes and exclusive file creation:

```sh
python tests/pq-offline.test.py metadata.scale 499 2 test
```

The offline suite passed against testnet runtime 499, transaction version 2 and its live V14 metadata. No user keys were accessed, and no mainnet transaction was broadcast. Public testnet genesis/runtime access succeeded; account-state requests hit HTTP 429, and faucet funding requires human verification. Consequently a funded, finalized native PQ transaction and physical-device signing remain unverified.

The helper intentionally uses two SDK internal adapters (`RuntimeCodec` and the transport's metadata/attach methods) because the published public API does not export all metadata access. Its compatibility target is pinned and covered by the SDK integration test; upgrade it deliberately with that check.

Official implementation: [native PQ requests and proof attachment](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/mldsa_signing.py), [client prepare/submit APIs](https://github.com/RaoFoundation/subtensor/blob/3efc1d78cd9f64f8e27a40cada82669295782f5f/sdk/python/bittensor/client.py).

Read-only Vault protocol verification separately passed using testnet V15 metadata pinned to finalized block `0x12c98162989170aaf6a9a5f1fad8823010ebb65392ec6e7cb32b7cb8244ab87f` (height8617275, spec499). Both classical schemes encoded and decoded five QR frames, verified response signatures and reconstructed the signed extrinsic. This used disposable keys and an assumed zero nonce; it does not establish live account validity or physical Vault firmware compatibility.
