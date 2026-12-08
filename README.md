# Tensor Safe

A Safe-inspired, non-custodial Bittensor treasury workspace: a React single-page app and one small Node server. You sign in with your wallet, and changes that decide where money goes are wallet-signed so every browser can detect tampering. Independent project; not affiliated with Safe.

## What works

- Wallet sign-in (Sr25519/Ed25519 message or a finalized Finney transaction proof), wallet-address members with owner/manager/viewer roles, and append-only audit events.
- Wallet-signed accounts, contacts and cap tables, re-verified in every browser and required before payouts.
- Deterministic multisig creation/import, finalized balance/proxy/approval inspection, configuration export.
- TAO transfers, same-subnet alpha transfers, limit-price staking/unstaking, proxy add/remove, advanced SCALE calls and atomic batches.
- Existing on-chain multisig preimage import, approval, final execution, depositor cancellation and failed/cancelled proposal rebuild.
- Injected wallet signing, including Ledger accounts exposed by compatible extensions. No direct USB transport.
- Polkadot Vault command-6 proof-carrying QR, sr25519/ed25519 signature scanning, photo import and pasting, strict verification, nonce/runtime/era checks and payload export.
- Private ownership revisions, exact integer allocations, immutable interval reservations and finalized settlement reconciliation.
- Native lease/crowdloan inspection with contributor shares, pending dividends and paginated payout history and event-identified JSON export. Protocol dividends never become private payables.

## Explicit limits

This is research-lab software, not an audited custody product. No real funds were moved during development. Hardware-device operation and a funded multi-party testnet lifecycle still need validation.

Ordinary owner emission credits have no dedicated runtime event. **Automatic archive reconstruction is implemented for stable, unleased subnets on verified runtimes 454, 486, 488 and 498.** Sync runs in 16-block durable checkpoints, checks exact fixed-point owner-cut accrual and epoch drains, and rejects lease, ownership, registration, runtime or privileged-storage transitions. The configured RPC must retain the requested archive. Unsupported intervals use an explicitly declared, independently reconciled amount and source reference. Neither path infers revenue from balance growth or an APY timer. Auto-locked credits are recorded as earned, not necessarily spendable; a payout still requires available stake. Native lease history loads 25 finalized blocks per page and follows canonical parent hashes to genesis. Exports state their loaded range; archive availability determines how far back scanning can proceed.

Vetoing announcements, revoking delegates and rotating keys have guided flows (see Protection). Other advanced proxy operations (announcing, delayed execution, pure proxies and beneficiary-specific calls) use reviewed SCALE calls. External accounts must supply their exact multisig preimage. Mainnet and testnet genesis hashes are pinned.

Workspace identity follows Finney for every session, including workspaces containing testnet accounts. Classical sign-in requires a current, unbound classical authority. Each authenticated request checks finalized authority again. A changed authority invalidates the session; unavailable or stale RPC state suspends access. Existing classical cookies go through the same check. PQ, rotating and offline wallets can sign in using a direct finalized Finney remark and a browser-held private challenge secret. This is a public transaction with a fee. The SDK does not currently support arbitrary message signatures from PQ wallets.

For account, contact and cap-table changes, choose **On-chain approval** to authorize the exact change with your wallet. A public digest binds the origin, action, funding network, account, payload, nonce and expiry. Use the funding network for account and agreement changes, and Finney for shared contacts. The app independently checks the canonical receipt when reading a signed record. Historical receipts require an RPC that retains the block and associated events; loss of archive access can prevent verification. A new key binding does not rewrite existing approvals.

## Run locally

Node >=22.13; npm.

```sh
npm ci
npm run dev        # Vite on http://localhost:3000, API on :8787 (SQLite in data/)
```

Open http://localhost:3000 and sign in with a browser wallet (Talisman, SubWallet or Polkadot.js).

```sh
npm test           # domain, accounting, wallet formats, sign-in and full server flow (offline)
npm run check      # TypeScript and lint
npm run test:chain # read-only live metadata + local test-key signing, never broadcast
npm run build      # dist/client (static app) + dist/server/main.js
npm start          # serve both from one process
```

## Self-host

One machine with Docker and a domain name pointed at it:

```sh
git clone https://github.com/cisterciansis/tensor-safe && cd tensor-safe
cp .env.example .env        # set DOMAIN; optionally DATA_KEY
docker compose up -d --build
```

Caddy obtains the HTTPS certificate and proxies to the app; data lives in SQLite on a Docker volume (`data`). Back up that volume and, if you set it, `DATA_KEY`. Without the key the data can't be read.

Without Docker: `npm ci && npm run build`, then run `PUBLIC_ORIGIN=https://your.domain STATIC_DIR=dist/client npm start` behind any TLS reverse proxy (set `TRUST_PROXY=1` if the proxy sets `X-Forwarded-For`). Wallet sign-in needs HTTPS for its secure cookie, except on `localhost`. For several instances or a host without a durable disk, set `DATABASE_URL` to Postgres.

## Small architecture

- `lib/domain.ts`: strict boundary schemas, address identity, integer math, interval rules and signed-record checks.
- `lib/chain.ts`: metadata-aware call construction, multisig lifecycle and finalized outcome verification.
- `lib/auth.ts`: the exact sign-in and signed-change messages wallets sign, shared by browser and server.
- `lib/accrual.ts`: bounded, runtime-allowlisted (454, 486, 488, 498) archive reconstruction with continuity and ownership checks.
- `lib/offline.ts`: metadata proofs and strict signed-payload verification.
- `server/`: `node:http` server (`main.ts`), wallet sessions (`session.ts`), workspace commands (`workspace.ts`, `workspaces.ts`) and storage (`db.ts`: SQLite, or Postgres when `DATABASE_URL` is set). Each state update uses a version compare-and-swap and one transaction holding the audit record, settlement evidence and signed-change nonce.
- `db/migrations`, `db/migrations-pg`: numbered SQL applied at startup.
- `app/`: the single-page app (`page.tsx`, `forms.tsx`, `signing.tsx`, `wallets.tsx`, `sign-in.tsx`, …).

The workspace document is intentionally bounded to 2 MB, 50 accounts and 5,000 proposals. A single optimistic version serializes workspace mutations; normalize hot tables if sustained contention or larger histories require it. Integer units are decimal strings in JSON and BigInt in calculations. Largest-remainder allocation breaks ties by decoded AccountId, conserving every unit.

Every newly constructed proposal appends an on-chain reference inside `utility.batchAll`, producing a distinct call hash even when two payment periods have identical recipients/amounts. No browser storage is authoritative. No seeds/private keys are accepted or stored.

## Signing and recovery

1. Review the exact decoded call, fee estimate, network, signer and approval threshold.
2. Sign with an injected wallet or Vault. Metadata-bound mortal payloads expire after 128 blocks.
3. The server verifies the signature and current multisig call, then reserves the attempt before the browser broadcasts.
4. Finalization is reconciled against the canonical block, exact preimage and nested multisig result. An approval is not a payment.
5. If broadcasting fails, retain the transaction hash. Reconcile the finalized block if it was included. An expired attempt can be released only when the finalized signer nonce proves it was not consumed. If the nonce advanced, locate the included transaction; do not guess and retry.
6. Reconcile a depositor cancellation or inner execution failure before rebuilding. Rebuilding preserves the distribution allocation and creates a fresh proposal/reference.

Runtime upgrades require fresh proposal review. Pending old-runtime proposals may still be cancelled by their depositor. Imported external preimages remain explicitly external and do not use the app's generated reference.

## Quantum-safe wallets (subtensor#3220)

The app understands ML-DSA-65, Falcon-512/1024 and rotating ("hashed") receiving descriptors and the off-curve multisig format from subtensor#3220; this is address and account support, not browser PQ signing. Derivation is checked against the v488 source and its golden vector. Network capabilities and registration state are read from runtime metadata and finalized storage; unsupported operations do not fall back to a weaker path. Rotating-wallet registration requires governance to enable hashed accounts.

- **Addresses.** Every address field accepts SS58 or a `tao_` receiving address (60 or 103 characters). A `tao_` address is checksum-verified and resolved to its permanent account; the descriptor is kept with the contact or signer. Paying, adding as a co-signer, or granting a proxy to a `tao_` account requires its finalized registration on that network.
- **Off-curve multisig.** New accounts can use the registration-free off-curve derivation (`Multisig.*_safe`), which no raw Sr25519/Ed25519 key can sign for. The derivation is identity: stored accounts without a mode stay legacy and are never reinterpreted. The server refuses to record a safe account on a network without the safe calls. Only a quorum that always includes quantum-resistant members is quantum-resistant.
- **Signing.** Extensions support standard Sr25519/Ed25519; Vault command-6 QR supports standard Sr25519/Ed25519 with camera, local photo import or pasted signatures. Ledger requires a compatible extension. External members receive a full `Multisig.as_multi[_safe]` (or depositor-only cancellation) JSON handoff with an expected outer call hash. An all-PQ quorum can execute externally using a compatible official SDK CLI, then reconcile finalized hashes in-app. No hardware/PQ device round trip has been validated. See [external signing and migration](docs/external-signing.md).

**Proposed same-address PQ migration (subtensor#3397).** As checked on December 8, 2026, [PR3397](https://github.com/RaoFoundation/subtensor/pull/3397) is an open, unmerged draft targeting runtime 501. The sampled finalized runtimes were Finney 498 and testnet 499. Neither exposed `PqKeys` or `CheckPqBinding`. These are dated observations, not activation assumptions. The draft adds PQ key binding, rolling commitments, seed-proof recovery and an EC freeze. Binding makes an account reject classical transaction signatures. The app checks the outer signing member against finalized `EcFrozen`, `PqKeyOf` and `PqCommitmentOf` when present and refuses incomplete policy metadata or unavailable reads. It does not generate PQ keys, migrate accounts, produce seed proofs or sign PQ transactions. Ledger-derived recovery proofs do not establish Ledger PQ signing support. Migrating a derived treasury to a single bound key can change its threshold custody model and is not offered as a normal multisig upgrade.

`lib/wallets.ts` holds the formats; `tests/wallets.test.ts` checks them against the runtime and SDK golden vectors.

## Sign-in, signed changes and hosting

**Sign-in.** The server issues a one-time message bound to its public origin, your address, a nonce and a 10-minute expiry. Your wallet signs it (wrapped in `<Bytes>`, so it can never be a transaction) and the server opens a 12-hour HttpOnly, SameSite=Strict session. Challenges are single use and rate-limited.

**Signed changes.** Adding an account, contact or cap table, and revising a cap table, require a wallet signature over the exact request: origin, route, workspace, action, network, body hash, signer, nonce and expiry. The server rejects a mismatch or replay and stores the signature with the record. Every browser re-checks it: a record changed after signing shows _Not wallet-signed_, and payouts refuse a cap table that doesn't verify.

**Hosting.** Configuration is environment variables:

| Variable             | Purpose                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------- |
| `PUBLIC_ORIGIN`      | Exact origin users load (`https://…`). Required in production; sign-in and same-origin checks bind to it. |
| `PORT`, `STATIC_DIR` | Listen port and the built `dist/client` to serve.                                                         |
| `DATABASE_URL`       | Postgres (TLS mode in the URL). Without it, SQLite at `DATABASE_PATH` (default `data/tensor-safe.db`).    |
| `DATA_KEY`           | Optional base64 32-byte key. Workspace state and audit details are then AES-256-GCM sealed at rest.       |
| `TRUST_PROXY`        | Set behind a TLS proxy so rate limits use `X-Forwarded-For`.                                              |
| `DB_DIR`             | Directory holding `migrations/` and `migrations-pg/` (default `./db`).                                    |
| `RPC_FINNEY`         | Optional mainnet subtensor `wss://` endpoint (`ws://` only for localhost). Default: the public RPC.       |
| `RPC_TEST`           | The same for testnet.                                                                                     |
| `RPC_*_HTTP`         | Optional HTTPS URL for the server's own calls. Default: the `wss://` URL's host and path over `https://`. |
| `WATCHER`            | `0` turns the alert watcher off, `1` on. Default: on when `STATIC_DIR` is set, off in `npm run dev`.      |

By default the public opentensor RPC sees which wallets and treasuries users look at; your own node keeps those queries private. Browsers connect to `RPC_FINNEY`/`RPC_TEST` directly (it needs a publicly trusted certificate) and learn it from `GET /api/config`. A malformed URL stops startup, and the pinned genesis hashes still reject a node on the wrong chain.

Responses carry a strict Content-Security-Policy (scripts only from this origin; network only to this origin and the configured RPC endpoints), frame denial and no-referrer. For the attested deployment on AWS Nitro Enclaves via Caution, see `docs/deploy-caution.md`.

Cryptographic operations use the Polkadot libraries' JavaScript implementations; no WebAssembly is compiled at runtime.

Research and pinned source references: `docs/chain-research.md`, `docs/accounting-research.md`, `docs/signing-research.md`.

The optional `inspect_treasury_workspace` WebMCP tool exposes the current read-only state. Its runtime registration could not be exercised because this environment did not provide a supported WebMCP validation context. Browser checks used the local development and production servers with mock wallet extensions; hardware wallets and Polkadot Vault have not been exercised on real devices.

## Protection: delayed keys, guardians and rotation

A watcher-style withdrawal delay, built from the native proxy pallet rather than a contract. Each account's chain view has a Protection panel:

- **Delayed hot key.** Proposes `addProxy(key, Any, delay)` with a 1, 12 or 24 hour delay. The key can act for the account alone, but every call must first be announced (`proxy.announce`) and can only run after the delay. Only `Any` proxies can announce on subtensor.
- **Guardian.** Proposes `addProxy(key, NonFungible, 0)`. The runtime filter lets this type call `proxy.rejectAnnouncement` and `removeProxies` but not move or lock TAO or alpha. It keeps subnet-admin and weight permissions, so choose someone you trust with those. A connected guardian wallet vetoes an announcement or revokes every delegate in one signature (`proxy.proxy(account, rejectAnnouncement | removeProxies)`), with no multisig round. The app waits for finality and checks `ProxyExecuted`.
- **Veto and revoke through the multisig.** Each announced call is listed with its time to executable and a **Veto** button that proposes `rejectAnnouncement`. **Revoke all delegates** proposes `removeProxies`.
- **Rotate.** One atomic batch rejects the old key's pending announcements, removes it, and adds a fresh key of the same type with a delay you choose (rotation is a good moment to give an instant key a veto window).

Before any approval, the review lists risk signals for the proposal. Warnings cover moving 60% or more of the free balance in one call, 30% or more within 72 hours, a recipient that matches a known address on its first and last four characters but is a different address (address poisoning), and granting `Any`/`NonTransfer`/`Transfer`/`SmallTransfer` with no delay. First-time recipients, a payment that follows a small test payment, and custom calls are flagged for information. Rules are in `lib/risk.ts`; they inform and never block.

## Alerts

The watcher queues notifications for finalized events on workspace accounts durably. Events can still be missed beyond the backfill window, and webhook delivery can exhaust retries. Monitor the chain independently when a delayed proxy needs a timely veto (veto with `proxy.rejectAnnouncement`, revoke the delegate):

- `proxy.Announced` for the account (highest priority): delegate, call hash and the block it becomes executable (announcement height plus that delegate's delay from `proxy.proxies`).
- `proxy.ProxyAdded` / `ProxyRemoved`, and `proxy.ProxyExecuted` when a proxy call ran for the account.
- `multisig.NewMultisig`, `MultisigApproval`, `MultisigExecuted` (ok or failed) and `MultisigCancelled`.
- `balances.Transfer` out of the account.

In Settings, the owner turns alerts on and adds up to 3 `https://` webhook URLs (Discord, Slack or any JSON endpoint; Telegram through a bot-relay URL). Members see whether alerts are on and redacted delivery status; only owners can view destinations or retry failed deliveries. URLs are bearer secrets: sealed with `DATA_KEY`, never shown to members or logged. Each POST carries `content` and `text` (the same short message), a structured `event`, and a stable `deliveryId` for receiver deduplication. The server resolves the host, refuses private, loopback, link-local, metadata and other non-public IPv4/IPv6 ranges, connects to the checked address, follows no redirects and gives up after 5 s. **Send test** checks the setup.

The watcher (`server/watch.ts`) follows finalized heads with one WebSocket per network and processes every block in order. It stores the last block per network and backfills after a restart or reconnect, up to 300 blocks; a longer gap is logged and skipped. Events enter the durable outbox before the block cursor advances, deduplicated per (workspace, network, block, event, webhook). Payloads are sealed with `DATA_KEY`; the queue stores a hash of the destination, never its URL. Delivery uses an expiring 60-second lease, retries from 30 seconds up to 1 hour between attempts, and stops after 12 attempts. Settings shows queue counts and the latest 10 attempts; owners can retry failed jobs. Disabling alerts or removing a destination cancels queued delivery when it is next claimed. Successful and cancelled records are retained for 7 days; pending and failed jobs remain. Delivery is at least once: a crash after HTTP acceptance can cause a duplicate, so receivers should deduplicate `deliveryId`. The retry worker runs independently of RPC health while `WATCHER` is enabled. Existing delivery records from before migration 0005 cannot be recovered because they contain no payload. With several app instances, run the watcher in one only (`WATCHER=0` on the others). While the app is open, the browser also follows the current workspace's accounts and shows a toast, plus a browser notification if you allow it.

Public nodes prune state after a few hundred blocks. If a delegate's delay at the announcement block is no longer available, the current `proxy.proxies` value is used.

## Guided owner and validator administration

Subnet owner controls cover account conviction/perpetual locks, additional alpha locking, automatic owner-earnings locking, complete public profile replacement, and a small verified owner hyperparameter allowlist. Validator controls cover public coldkey profiles, delegate/child commission and child-validator allocation replacement. Current values are read from finalized state before editing; each change is reviewed and saved as an ordinary multisig proposal. Runtime configuration windows, cooldowns, ownership and stake requirements remain authoritative.

The optional technical review exposes call hash, exact preimage, account/network, construction runtime, finalized timepoint, depositor, approvals and decoded target. Missing pending storage is never interpreted as proof of payment.

Run `npx tsx tests/controls.integration.ts` for read-only live call encoding verification. Research: `docs/owner-controls-research.md` and `docs/validator-controls-research.md`. `docs/capability-parity.md` records capability boundaries; `docs/release-verification.md` explains the release manifest and future Caution integration. `npm run release:manifest` requires committed source, builds it and hashes the source and emitted artifacts. It does not assert an audit or enclave deployment.

## License and security

Apache-2.0; see `LICENSE`. Contributions welcome: see `CONTRIBUTING.md`. Report vulnerabilities privately as described in `SECURITY.md`.

Validator weight submission belongs in the validator scoring process, using the SDK’s `SetWeights`/`bt.set_weights`; timelocked commits are automatically revealed by the chain. The treasury UI manages custody and delegation, not the scoring loop. `Weights` delegates only weight-setting/commit/reveal calls; `Validate` additionally permits serving endpoints, commitments and EVM-key association. `Lock` controls conviction locks (including moving them and perpetual mode), not stake deposits/withdrawals/transfers. New grants and rotations validate the proxy enum against connected runtime metadata; deprecated historical grants remain removable. See the [official validating guide](https://www.bittensor.com/docs/guides/validating).
