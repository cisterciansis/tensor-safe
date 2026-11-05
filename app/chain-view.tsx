'use client';
import { Copyable } from '@/components/copyable';
import { Tau } from '@/components/tau';
import { Choice } from '@/lib/choices';
import type { Option, u64 } from '@polkadot/types';
import type { Codec } from '@polkadot/types/types';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { connect, readAccount } from '@/lib/chain';
import { readLeaseHistory, type LeasePayout } from '@/lib/lease-history';
import { download } from './signing';
import { Protection, type Announced, type Delegate } from './protection';
import {
  accountKey,
  formatUnits,
  type Account,
  type Operation,
} from '@/lib/domain';
const delegatesOf = (proxies: unknown) =>
  ((proxies as [Delegate[], unknown] | null)?.[0] ?? []) as Delegate[];
const integer = BigInt;
const BLOCK_SECONDS = 12;
const duration = (blocks: number) => {
  const minutes = Math.round((blocks * BLOCK_SECONDS) / 60);
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
};
export function AccountChain({
  account,
  onBalance,
  onPropose,
  onCreate,
}: {
  account: Account;
  onBalance: (amount: string) => void;
  onPropose: () => void;
  /** Saves a ready-made proposal for co-signers; absent for viewers. */
  onCreate?: (title: string, operations: Operation[]) => Promise<void>;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof readAccount>>>(),
    [announced, setAnnounced] = useState<Announced[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [stakes, setStakes] = useState<unknown>();
  async function refresh() {
    setBusy(true);
    setError('');
    let api;
    try {
      api = await connect(account.network);
      const result = await readAccount(api, account);
      setData(result);
      onBalance(result.balance);
      const at = await api.at(result.hash);
      // Calls a time-delayed proxy has announced for this account: the
      // multisig can veto them until their delay passes.
      const delegates = [
        ...new Set(delegatesOf(result.proxies).map((d) => d.delegate)),
      ];
      const lists = await Promise.all(
        delegates.map((d) => at.query.proxy.announcements(d)),
      );
      setAnnounced(
        lists.flatMap((list, i) =>
          (
            (list.toJSON() as [Announced & { real: string }][] | null)?.[0] ??
            []
          )
            .filter((a) => accountKey(a.real) === accountKey(result.address))
            .map((a) => ({
              delegate: delegates[i],
              callHash: a.callHash,
              height: a.height,
            })),
        ),
      );
      const call = at.call.stakeInfoRuntimeApi?.getStakeInfoForColdkey;
      if (call) setStakes((await call(result.address)).toJSON());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await api?.disconnect();
      setBusy(false);
    }
  }
  return (
    <div className="chain-details">
      <div className="panel-title">
        <h3>Finalized chain state</h3>
        <button className="text-button" onClick={refresh} disabled={busy}>
          <RefreshCw size={14} className={busy ? 'spin' : ''} />
          {busy ? 'Reading chain…' : 'Refresh from chain'}
        </button>
      </div>
      {error && <div className="error-box">{error}</div>}
      {data ? (
        <>
          <div className="metrics">
            <div>
              <span>Free TAO</span>
              <strong>
                {formatUnits(data.balance, 9)} <Tau />
              </strong>
            </div>
            <div>
              <span>Reserved</span>
              <strong>
                {formatUnits(data.reserved, 9)} <Tau />
              </strong>
            </div>
            <div>
              <span>Finalized block</span>
              <strong>#{data.block.toLocaleString()}</strong>
            </div>
          </div>
          <div className="detail-row">
            <span>Opening deposit</span>
            <strong>
              {formatUnits(
                (
                  integer(data.depositBase) +
                  integer(account.threshold) * integer(data.depositFactor)
                ).toString(),
                9,
              )}{' '}
              <Tau /> + network fee
            </strong>
          </div>
          <h4 className="section-label">Delegates</h4>
          {delegatesOf(data.proxies).length ? (
            <div className="delegate-list">
              {delegatesOf(data.proxies).map((d) => (
                <div
                  className="detail-row"
                  key={d.delegate + d.proxyType + d.delay}
                >
                  <Copyable
                    value={d.delegate}
                    network={account.network}
                    kind="account"
                    label="delegate"
                  />
                  <span>{d.proxyType}</span>
                  <span className={d.delay ? 'muted' : 'status danger'}>
                    {d.delay
                      ? `${d.delay} blocks ≈ ${duration(d.delay)} to veto`
                      : 'acts instantly'}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No delegates: only the multisig can act.</p>
          )}
          {announced.length > 0 && (
            <>
              <h4 className="section-label">Announced calls waiting</h4>
              {announced.map((a) => {
                const delay = Math.min(
                  ...delegatesOf(data.proxies)
                    .filter((d) => d.delegate === a.delegate)
                    .map((d) => d.delay),
                );
                const ready = a.height + delay;
                return (
                  <div className="detail-row" key={a.delegate + a.callHash}>
                    <span>
                      <Copyable value={a.callHash} label="call hash" /> by{' '}
                      <Copyable
                        value={a.delegate}
                        network={account.network}
                        kind="account"
                        label="delegate"
                      />
                    </span>
                    <span
                      className={
                        ready > data.block ? 'status' : 'status danger'
                      }
                    >
                      {ready > data.block
                        ? `executable in ≈ ${duration(ready - data.block)}`
                        : 'executable now'}
                    </span>
                    {onCreate && (
                      <button
                        className="button outline"
                        onClick={() =>
                          onCreate(
                            `Veto announced call ${a.callHash.slice(0, 10)}…`,
                            [
                              {
                                kind: 'rejectAnnouncement',
                                delegate: a.delegate,
                                callHash: a.callHash,
                              },
                            ],
                          )
                        }
                      >
                        Veto
                      </button>
                    )}
                  </div>
                );
              })}
              <p className="muted">
                A veto is itself a multisig action: co-signers must reach the
                threshold before the delay ends.
              </p>
            </>
          )}
          <div className="action-bar">
            <button className="button outline" onClick={onPropose}>
              Manage proxy permissions
            </button>
            {onCreate && delegatesOf(data.proxies).length > 0 && (
              <button
                className="button outline destructive"
                onClick={() => {
                  if (
                    confirm(
                      'Create a proposal that revokes every delegate of this account? Co-signers still need to approve it.',
                    )
                  )
                    void onCreate('Emergency: revoke all delegates', [
                      { kind: 'removeProxies' },
                    ]);
                }}
              >
                Emergency: revoke all delegates
              </button>
            )}
          </div>
          <Protection
            account={account}
            delegates={delegatesOf(data.proxies)}
            announced={announced}
            onCreate={onCreate}
            onChanged={refresh}
          />
          <details className="technical-review">
            <summary>Raw proxy state</summary>
            <pre className="code-box">
              {JSON.stringify(data.proxies, null, 2)}
            </pre>
          </details>
          <h4 className="section-label">On-chain multisig queue</h4>
          <details className="technical-review">
            <summary>
              {data.pending.length || 'No'} pending on-chain call(s)
            </summary>
            <pre className="code-box">
              {JSON.stringify(data.pending, null, 2)}
            </pre>
          </details>
          <p className="muted">
            Calls opened outside this workspace appear by hash. Preserve their
            original preimage before interacting.
          </p>
          {stakes !== undefined && (
            <>
              <h4 className="section-label">Staked positions</h4>
              <details className="technical-review">
                <summary>Runtime response</summary>
                <pre className="code-box">
                  {JSON.stringify(stakes, null, 2)}
                </pre>
              </details>
            </>
          )}
        </>
      ) : (
        <p className="section-copy">
          Read balances, proxies and pending approvals at a finalized block.
        </p>
      )}
    </div>
  );
}
export function NativeCrowdloan() {
  const [network, setNetwork] = useState<'finney' | 'test'>('finney'),
    [netuid, setNetuid] = useState(''),
    [data, setData] = useState<{
      network: 'finney' | 'test';
      leaseId: string;
      lease: ReturnType<Codec['toJSON']>;
      shares: { address: string; shareRaw: string }[];
      accumulated: string;
      block: number;
    }>(),
    [events, setEvents] = useState<LeasePayout[]>([]),
    [cursor, setCursor] = useState<string>(),
    [oldest, setOldest] = useState<number>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function inspect() {
    setBusy(true);
    setError('');
    setData(undefined);
    setEvents([]);
    setCursor(undefined);
    setOldest(undefined);
    let api;
    try {
      const id = Number(netuid);
      if (!Number.isInteger(id) || id < 1 || id > 65535)
        throw Error('Enter a subnet ID from 1 to 65535');
      api = await connect(network);
      const hash = await api.rpc.chain.getFinalizedHead();
      const at = await api.at(hash);
      const sub = at.query.subtensorModule;
      if (!sub.subnetUidToLeaseId)
        throw Error('This runtime does not expose subnet leases');
      const leaseId = (await sub.subnetUidToLeaseId(id)) as Option<u64>;
      if (leaseId.isNone)
        throw Error('This subnet has no native protocol lease');
      const key = leaseId.unwrap();
      const [lease, shares, accumulated, header] = await Promise.all([
        sub.subnetLeases(key),
        sub.subnetLeaseShares.entries(key),
        sub.accumulatedLeaseDividends(key),
        api.rpc.chain.getHeader(hash),
      ]);
      setData({
        network,
        leaseId: key.toString(),
        lease: lease.toJSON(),
        shares: shares.map(([k, v]) => ({
          address: k.args[1].toString(),
          shareRaw: v.toString(),
        })),
        accumulated: accumulated.toString(),
        block: header.number.toNumber(),
      });
      setCursor(hash.toHex());
      const page = await readLeaseHistory(api, key.toString(), hash.toHex());
      setEvents(page.payouts);
      setCursor(page.next);
      setOldest(page.oldest);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await api?.disconnect();
      setBusy(false);
    }
  }
  async function loadOlder() {
    if (!data || !cursor || busy) return;
    setBusy(true);
    setError('');
    let api;
    try {
      api = await connect(data.network);
      const page = await readLeaseHistory(api, data.leaseId, cursor);
      setEvents((previous) => [...previous, ...page.payouts]);
      setCursor(page.next);
      setOldest(page.oldest);
    } catch (e) {
      setError(
        `History unavailable: ${(e as Error).message}. Loaded payouts are retained; retry with an archive-capable RPC.`,
      );
    } finally {
      await api?.disconnect();
      setBusy(false);
    }
  }
  return (
    <section className="panel padded">
      <div className="panel-title bare">
        <h3>Protocol crowdloan</h3>
        <span className="pill">Automatic on-chain distribution</span>
      </div>
      <p className="section-copy">
        Inspect a leased subnet’s contributor rights and native alpha payouts.
        These are separate from private ownership agreements.
      </p>
      <div className="input-row">
        <label>
          Network
          <Choice
            value={network}
            onChange={(e) => setNetwork(e.target.value as 'finney' | 'test')}
          >
            <option value="finney">Bittensor Mainnet</option>
            <option value="test">Bittensor Testnet</option>
          </Choice>
        </label>
        <label>
          Subnet ID
          <input
            type="number"
            min={1}
            max={65535}
            value={netuid}
            onChange={(e) => setNetuid(e.target.value)}
          />
        </label>
        <button className="button primary" disabled={busy} onClick={inspect}>
          {busy ? 'Reading finalized state…' : 'Inspect subnet'}
        </button>
      </div>
      {error && (
        <p role="alert" className="error-box">
          {error}
        </p>
      )}
      {data && (
        <>
          <div className="metrics">
            <div>
              <span>Lease</span>
              <strong>#{data.leaseId}</strong>
            </div>
            <div>
              <span>Pending lease dividends</span>
              <strong>{formatUnits(data.accumulated, 9)} α</strong>
            </div>
            <div>
              <span>Observed through</span>
              <strong>#{data.block}</strong>
            </div>
          </div>
          <details className="technical-review">
            <summary>Lease configuration</summary>
            <pre className="code-box">
              {JSON.stringify(data.lease, null, 2)}
            </pre>
          </details>
          <h4 className="section-label">Contributor shares</h4>
          {data.shares.map((s) => (
            <div key={s.address} className="detail-row">
              <Copyable
                value={s.address}
                network={data.network}
                kind="account"
                label="contributor"
              />
              <strong>
                {(
                  (BigInt(s.shareRaw) * 10000n) /
                  18446744073709551616n
                ).toString()}{' '}
                / 10,000
              </strong>
            </div>
          ))}
          <h4 className="section-label">Finalized payout history</h4>
          {events.length ? (
            events.map((e) => (
              <div className="detail-row" key={`${e.hash}:${e.eventIndex}`}>
                <Copyable
                  value={e.hash}
                  network={data.network}
                  kind="block"
                  label={`block #${e.block}`}
                />
                <Copyable
                  value={e.contributor}
                  network={data.network}
                  kind="account"
                  label="contributor"
                />
                <strong>{formatUnits(e.alpha, 9)} α</strong>
              </div>
            ))
          ) : (
            <p className="muted">No matching payouts in the loaded range.</p>
          )}
          <p className="muted">
            {oldest === undefined
              ? 'History was not loaded.'
              : `Loaded blocks ${oldest.toLocaleString()}–${data.block.toLocaleString()}.`}{' '}
            Older payouts require archive availability. Export includes the
            loaded range and event identities.
          </p>
          <div className="input-row">
            <button
              className="button outline"
              disabled={busy || !cursor}
              onClick={loadOlder}
            >
              {busy
                ? 'Loading…'
                : cursor
                  ? 'Load 25 older blocks'
                  : 'No older page available'}
            </button>
            <button
              className="button outline"
              disabled={oldest === undefined}
              onClick={() =>
                download(`lease-${data.leaseId}-payouts.json`, {
                  network: data.network,
                  leaseId: data.leaseId,
                  fromBlock: oldest,
                  toBlock: data.block,
                  completeToGenesis: !cursor,
                  payouts: events,
                })
              }
            >
              Export loaded ledger
            </button>
          </div>
        </>
      )}
    </section>
  );
}
