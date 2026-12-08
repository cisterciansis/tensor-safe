// Watch & notify: follows finalized blocks on each network and posts alerts
// to the webhooks of workspaces that turned them on. Every block is processed
// in order; the last one is stored per network, so a restart or reconnect
// backfills the gap (up to BACKFILL blocks). Run it in one instance only
// (WATCHER=0 elsewhere). Outbox workers use database leases and retry durably.
import { blockAlerts, formatAlert, type Alert } from '@/lib/alerts';
import { connect } from '@/lib/chain';
import { accountAddress, accountKey, type Account } from '@/lib/domain';
import { ORIGIN, db, unseal } from '@/lib/server';
import { webhooks } from './alerts';
import { dispatchAlert, enqueueAlert } from './outbox';
import type { Database } from './db';

type Network = Account['network'];
type Watch = { workspace: string; name: string; urls: string[] };
// Public nodes prune state after a few hundred blocks; older gaps are logged and skipped.
const BACKFILL = 300;
const TTL = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

let cache:
  | { at: number; networks: Record<Network, Map<string, Watch[]>> }
  | undefined;
/** Watched account keys per network, from workspaces with alerts on. */
async function watched(network: Network) {
  if (!cache || Date.now() - cache.at > TTL) {
    const rows = await db()
      .prepare(
        'SELECT a.workspace_id,a.webhooks,w.state FROM alerts a JOIN workspaces w ON w.id=a.workspace_id WHERE a.enabled=1',
      )
      .all<{ workspace_id: string; webhooks: string; state: string }>();
    const networks: Record<Network, Map<string, Watch[]>> = {
      finney: new Map(),
      test: new Map(),
    };
    for (const r of rows.results)
      try {
        const urls = await webhooks(r.workspace_id, r.webhooks);
        if (!urls.length) continue;
        const { accounts } = JSON.parse(
          unseal(r.state, `${r.workspace_id}:state`),
        ) as { accounts: Account[] };
        for (const a of accounts) {
          const key = accountKey(accountAddress(a));
          const list = networks[a.network].get(key) ?? [];
          networks[a.network].set(key, [
            ...list,
            { workspace: r.workspace_id, name: a.name, urls },
          ]);
        }
      } catch (e) {
        console.error(
          `Watcher skipped workspace ${r.workspace_id}`,
          message(e),
        );
      }
    // Dedupe rows only matter while a block can still be reprocessed.
    await db()
      .prepare('DELETE FROM alert_deliveries WHERE created_at<?')
      .bind(Date.now() - 7 * 86_400_000)
      .run();
    await db()
      .prepare(
        "DELETE FROM alert_outbox WHERE status IN ('delivered','cancelled') AND created_at<?",
      )
      .bind(Date.now() - 7 * 86_400_000)
      .run();
    cache = { at: Date.now(), networks };
  }
  return cache.networks[network];
}

/** Durably enqueues each event before the watcher advances its cursor. */
async function notify(
  network: Network,
  block: number,
  hash: string,
  alert: Alert,
  watch: Watch,
) {
  const text = formatAlert(alert, {
    name: watch.name,
    network,
    block,
    link: ORIGIN,
  });
  const { index, extrinsic, kind, section, method, account, data } = alert;
  const payload = {
    content: text,
    text,
    event: {
      kind,
      network,
      block,
      blockHash: hash,
      index,
      extrinsic,
      section,
      method,
      account,
      data,
      executableAt: alert.executableAt,
      delay: alert.delay,
      workspace: watch.workspace,
      link: ORIGIN,
    },
  };
  for (const url of watch.urls)
    await enqueueAlert(db(), {
      workspace: watch.workspace,
      network,
      blockHash: hash,
      eventIndex: index,
      url,
      payload,
    });
}

// A reconnect can leave an older pump completing after the new one.
export async function advanceWatchCursor(
  database: Database,
  network: Network,
  height: number,
) {
  await database
    .prepare(
      'INSERT INTO watch_cursor(network,height) VALUES(?,?) ON CONFLICT(network) DO UPDATE SET height=excluded.height WHERE watch_cursor.height<excluded.height',
    )
    .bind(network, height)
    .run();
}

async function follow(network: Network) {
  const api = await connect(network);
  let stopped = false;
  let stall: ReturnType<typeof setInterval> | undefined;
  try {
    await new Promise<void>((_, reject) => {
      const stop = (e: Error) => {
        stopped = true;
        reject(e);
      };
      let target = 0;
      let last: number | undefined;
      let busy = false;
      let seen = Date.now();
      api.on('disconnected', () => stop(Error('RPC disconnected')));
      api.on('error', () => stop(Error('RPC error')));
      // A half-open socket delivers nothing; reconnect rather than wait.
      stall = setInterval(() => {
        if (Date.now() - seen > 120_000)
          stop(Error('No finalized head for 2 minutes'));
      }, 30_000);
      const pump = async () => {
        if (busy) return;
        busy = true;
        try {
          if (last === undefined) {
            const row = await db()
              .prepare('SELECT height FROM watch_cursor WHERE network=?')
              .bind(network)
              .first<{ height: number | string }>();
            last = row ? Number(row.height) : target - 1;
          }
          if (target - last > BACKFILL) {
            console.warn(
              `Watcher ${network}: skipped blocks ${last + 1}-${target - BACKFILL}, beyond the ${BACKFILL}-block backfill`,
            );
            last = target - BACKFILL;
          }
          while (!stopped && last < target) {
            const height: number = last + 1;
            const map = await watched(network);
            const { hash, alerts } = await blockAlerts(
              api,
              height,
              new Set(map.keys()),
            );
            for (const a of alerts)
              for (const w of map.get(accountKey(a.account)) ?? [])
                await notify(network, height, hash, a, w);
            await advanceWatchCursor(db(), network, height);
            last = height;
          }
        } catch (e) {
          stop(e as Error);
        } finally {
          busy = false;
        }
      };
      api.rpc.chain
        .subscribeFinalizedHeads((head) => {
          seen = Date.now();
          target = head.number.toNumber();
          void pump();
        })
        .catch(stop);
    });
  } finally {
    stopped = true;
    clearInterval(stall);
    await api.disconnect().catch(() => {});
  }
}

/** One finalized-head subscription per network, reconnecting with backoff. */
export function startWatcher() {
  // Independent of RPC health: persisted deliveries continue during chain outages.
  void (async () => {
    for (;;) {
      try {
        if (await dispatchAlert(db())) continue;
      } catch {
        console.error('Alert outbox worker failed; retrying');
      }
      await sleep(2_000);
    }
  })();
  for (const network of ['finney', 'test'] as const)
    void (async () => {
      let delay = 5_000;
      for (;;) {
        const started = Date.now();
        try {
          await follow(network);
        } catch (e) {
          console.error(`Watcher ${network}: ${message(e)}`);
        }
        // A connection that held for 10 minutes resets the backoff.
        if (Date.now() - started > 600_000) delay = 5_000;
        await sleep(delay);
        delay = Math.min(delay * 2, 300_000);
      }
    })();
  console.log('Watcher following finalized blocks on finney and test');
}
