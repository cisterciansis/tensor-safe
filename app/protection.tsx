'use client';
// Watcher-style protection with native proxies: a delayed hot key whose every
// action is announced first, a guardian that can cancel instantly, and
// one-step rotation. Setup and rotation are ordinary multisig proposals.
import { useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { assertClassicalOrigin, connect } from '@/lib/chain';
import {
  accountAddress,
  accountKey,
  type Account,
  type Operation,
} from '@/lib/domain';
import { metadataProof, proofHash } from '@/lib/offline';
import { signerFor, useWallets, walletName } from './wallets';

export type Delegate = { delegate: string; proxyType: string; delay: number };
export type Announced = { delegate: string; callHash: string; height: number };

// Restricted types whose runtime filter includes the proxy pallet's
// reject/remove calls (subtensor runtime/src/proxy_filters), so a zero-delay
// delegate of these types can cancel without being able to spend.
const GUARDIAN_TYPES = ['NonFungible', 'NonTransfer', 'NonCritical', 'Any'];
// Proxy types this app can add again during rotation.
const ROTATABLE = new Set([
  'Any',
  'NonTransfer',
  'NonFungible',
  'NonCritical',
  'Staking',
  'Validate',
  'Weights',
  'Lock',
  'Registration',
  'Transfer',
  'SmallTransfer',
  'ChildKeys',
  'SwapHotkey',
  'Owner',
]);
const DELAYS: [string, number][] = [
  ['1 hour', 300],
  ['12 hours', 3_600],
  ['24 hours', 7_200],
];

export function Protection({
  account,
  delegates,
  announced,
  onCreate,
  onChanged,
}: {
  account: Account;
  delegates: Delegate[];
  announced: Announced[];
  onCreate?: (title: string, operations: Operation[]) => Promise<void>;
  onChanged: () => void;
}) {
  const wallets = useWallets();
  const [role, setRole] = useState<'hot' | 'guardian'>('hot'),
    [address, setAddress] = useState(''),
    [delay, setDelay] = useState(3_600),
    [rotating, setRotating] = useState<Delegate>(),
    [fresh, setFresh] = useState(''),
    [freshDelay, setFreshDelay] = useState(0),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);

  // A connected wallet that is a zero-delay guardian of this account.
  const guardian = wallets
    .flatMap((w) => w.accounts)
    .find((a) =>
      delegates.some(
        (d) =>
          d.delay === 0 &&
          GUARDIAN_TYPES.includes(d.proxyType) &&
          accountKey(d.delegate) === accountKey(a.address),
      ),
    );
  const hasHotKey = delegates.some((d) => d.proxyType === 'Any' && d.delay > 0);
  const hasGuardian = delegates.some(
    (d) =>
      d.delay === 0 &&
      GUARDIAN_TYPES.includes(d.proxyType) &&
      d.proxyType !== 'Any',
  );

  /** The guardian signs proxy.proxy(real, inner) itself: no multisig round. */
  async function guardianAct(label: string, inner: Operation) {
    if (!guardian) return;
    if (!confirm(`${label} now, signed by your guardian key ${guardian.name}?`))
      return;
    setBusy(true);
    setMessage('Check your wallet…');
    let api: Awaited<ReturnType<typeof connect>> | undefined;
    try {
      api = await connect(account.network);
      await assertClassicalOrigin(api, guardian.address);
      const call =
        inner.kind === 'rejectAnnouncement'
          ? api.tx.proxy.rejectAnnouncement(inner.delegate, inner.callHash)
          : api.tx.proxy.removeProxies();
      const tx = api.tx.proxy.proxy(accountAddress(account), null, call);
      const tree = await metadataProof(api);
      const signer = signerFor(wallets, guardian);
      if (!signer) throw Error('Reconnect the guardian wallet and try again.');
      await new Promise<void>((resolve, reject) => {
        tx.signAndSend(
          guardian.address,
          {
            signer,
            nonce: -1,
            era: 64,
            mode: 1,
            metadataHash: proofHash(tree),
          },
          ({ status, events, dispatchError }) => {
            if (dispatchError) return reject(Error(dispatchError.toString()));
            if (!status.isFinalized) return setMessage('Waiting for finality…');
            // The outer call can succeed while the proxied call fails.
            const executed = events.find(
              ({ event }) =>
                event.section === 'proxy' && event.method === 'ProxyExecuted',
            );
            const ok = executed?.event.data[0] as unknown as { isOk?: boolean };
            if (ok?.isOk) resolve();
            else reject(Error('The chain rejected the guardian call.'));
          },
        ).catch(reject);
      });
      setMessage(`${label}: done and finalized.`);
      onChanged();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      await api?.disconnect();
      setBusy(false);
    }
  }

  return (
    <section className="protection">
      <h4 className="section-label">
        {hasHotKey && hasGuardian ? (
          <ShieldCheck size={15} />
        ) : (
          <ShieldAlert size={15} />
        )}{' '}
        Protection
      </h4>
      <p className="muted">
        A delayed hot key can act for this account alone, but every action is
        announced first and waits out its delay. A guardian key, ideally on a
        hardware wallet, can request a veto or revocation without a delay. Its
        other permissions depend on its proxy type. An Any proxy can spend
        funds.
      </p>

      {guardian && announced.length > 0 && (
        <div className="guardian-actions">
          <strong>Guardian · {guardian.name}</strong>
          {announced.map((a) => (
            <button
              key={a.callHash}
              className="button primary"
              disabled={busy}
              onClick={() =>
                guardianAct(`Veto ${a.callHash.slice(0, 10)}…`, {
                  kind: 'rejectAnnouncement',
                  delegate: a.delegate,
                  callHash: a.callHash,
                })
              }
            >
              Veto {a.callHash.slice(0, 10)}… now
            </button>
          ))}
        </div>
      )}
      {guardian && delegates.length > 0 && (
        <button
          className="button outline destructive"
          disabled={busy}
          onClick={() =>
            guardianAct('Revoke every delegate', { kind: 'removeProxies' })
          }
        >
          Revoke all delegates now (guardian)
        </button>
      )}

      {onCreate && (
        <>
          <div className="segmented">
            <button
              type="button"
              className={role === 'hot' ? 'selected' : ''}
              onClick={() => setRole('hot')}
            >
              Delayed hot key
            </button>
            <button
              type="button"
              className={role === 'guardian' ? 'selected' : ''}
              onClick={() => setRole('guardian')}
            >
              Guardian
            </button>
          </div>
          <div className="input-row">
            <input
              aria-label="Key address"
              placeholder="5… address of the new key"
              value={address}
              onChange={(e) => setAddress(e.target.value.trim())}
            />
            {role === 'hot' && (
              <select
                aria-label="Delay"
                className="native-select"
                value={delay}
                onChange={(e) => setDelay(Number(e.target.value))}
              >
                {DELAYS.map(([label, blocks]) => (
                  <option key={blocks} value={blocks}>
                    {label} to veto
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="button outline"
              disabled={!address || busy}
              onClick={() =>
                onCreate(
                  role === 'hot'
                    ? 'Add delayed hot key'
                    : 'Add guardian (NonFungible)',
                  [
                    {
                      kind: 'addProxy',
                      delegate: address,
                      proxyType: role === 'hot' ? 'Any' : 'NonFungible',
                      delay: role === 'hot' ? delay : 0,
                    },
                  ],
                ).then(() => setAddress(''))
              }
            >
              Propose
            </button>
          </div>
          <p className="muted">
            {role === 'hot'
              ? 'Any-type, so it can announce; it can never act without waiting out the delay. Choose a delay longer than your co-signers or guardian need to react.'
              : 'NonFungible with no delay: can veto and revoke, but not move or lock TAO or alpha. It does keep subnet-admin and weight permissions, so give it to someone you trust with those.'}
          </p>

          {delegates.length > 0 && (
            <>
              <h4 className="section-label">Rotate a delegate</h4>
              <div className="input-row">
                <select
                  aria-label="Delegate to rotate"
                  className="native-select"
                  value={rotating ? delegates.indexOf(rotating) : ''}
                  onChange={(e) => {
                    const d = delegates[Number(e.target.value)];
                    setRotating(d);
                    setFreshDelay(d?.delay ?? 0);
                  }}
                >
                  <option value="">Choose a delegate…</option>
                  {delegates.map((d, i) => (
                    <option
                      key={i}
                      value={i}
                      disabled={!ROTATABLE.has(d.proxyType)}
                    >
                      {d.proxyType} · {d.delegate.slice(0, 8)}… · {d.delay}{' '}
                      blocks
                    </option>
                  ))}
                </select>
                <input
                  aria-label="Fresh key address"
                  placeholder="5… fresh key"
                  value={fresh}
                  onChange={(e) => setFresh(e.target.value.trim())}
                />
                {/* Rotation is the moment to add a veto window to an instant key. */}
                <select
                  aria-label="New key delay"
                  className="native-select"
                  value={freshDelay}
                  onChange={(e) => setFreshDelay(Number(e.target.value))}
                >
                  {[
                    ...new Set([
                      rotating?.delay ?? 0,
                      0,
                      ...DELAYS.map(([, b]) => b),
                    ]),
                  ].map((blocks) => (
                    <option key={blocks} value={blocks}>
                      {blocks
                        ? `${DELAYS.find(([, b]) => b === blocks)?.[0] ?? `${blocks} blocks`} to veto`
                        : 'No delay'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="button outline"
                  disabled={!rotating || !fresh || busy}
                  onClick={() =>
                    rotating &&
                    onCreate(`Rotate ${rotating.proxyType} delegate`, [
                      // Cancel what the old key announced, then swap keys atomically.
                      ...announced
                        .filter(
                          (a) =>
                            accountKey(a.delegate) ===
                            accountKey(rotating.delegate),
                        )
                        .map((a): Operation => ({
                          kind: 'rejectAnnouncement',
                          delegate: a.delegate,
                          callHash: a.callHash,
                        })),
                      {
                        kind: 'removeProxy',
                        delegate: rotating.delegate,
                        proxyType: rotating.proxyType,
                        delay: rotating.delay,
                      },
                      {
                        kind: 'addProxy',
                        delegate: fresh,
                        proxyType: rotating.proxyType as Extract<
                          Operation,
                          { kind: 'addProxy' }
                        >['proxyType'],
                        delay: freshDelay,
                      },
                    ]).then(() => {
                      setRotating(undefined);
                      setFresh('');
                    })
                  }
                >
                  Propose rotation
                </button>
              </div>
            </>
          )}
        </>
      )}
      {!guardian && announced.length > 0 && (
        <p className="muted">
          Connect a guardian wallet to veto instantly, or veto through the
          multisig above.
          {wallets.some((w) => w.injected) &&
            ` Connected: ${wallets
              .filter((w) => w.injected)
              .map((w) => walletName(w.id))
              .join(', ')}.`}
        </p>
      )}
      {message && <output className="notice-text">{message}</output>}
    </section>
  );
}
