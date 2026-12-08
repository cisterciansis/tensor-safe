'use client';
// While the app is open: finalized events on this workspace's accounts as a
// toast (and a browser notification, if allowed). Best effort; the server's
// webhooks are the reliable path. Also the owner's webhook settings.
import { useEffect, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { z } from 'zod';
import { blockAlerts, formatAlert } from '@/lib/alerts';
import { connect, type Chain } from '@/lib/chain';
import { accountAddress, accountKey, type Workspace } from '@/lib/domain';

// Only the latest blocks: a tab that slept doesn't replay a backlog.
const CATCH_UP = 20;

export function LiveAlerts({ workspace }: { workspace: Workspace | null }) {
  const [toast, setToast] = useState('');
  // One line per watched account, so the effect re-runs only when they change.
  const watch = (workspace?.accounts ?? [])
    .map((a) => [a.network, accountKey(accountAddress(a)), a.name].join('\t'))
    .sort()
    .join('\n');
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 15_000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    let stopped = false;
    const apis: Chain[] = [];
    const rows = watch ? watch.split('\n').map((l) => l.split('\t')) : [];
    for (const network of ['finney', 'test'] as const) {
      const names = new Map(
        rows.filter(([n]) => n === network).map(([, key, name]) => [key, name]),
      );
      if (!names.size) continue;
      connect(network)
        .then(async (api) => {
          apis.push(api);
          if (stopped) return api.disconnect();
          let last = 0;
          let busy = false;
          await api.rpc.chain.subscribeFinalizedHeads(async (head) => {
            const target = head.number.toNumber();
            if (busy) return;
            busy = true;
            try {
              last = Math.max(last || target - 1, target - CATCH_UP);
              while (!stopped && last < target) {
                const block = last + 1;
                const { alerts } = await blockAlerts(
                  api,
                  block,
                  new Set(names.keys()),
                );
                last = block;
                for (const a of alerts)
                  show(
                    formatAlert(a, {
                      name: names.get(accountKey(a.account)) ?? '',
                      network,
                      block,
                    }),
                  );
              }
            } catch {
              // retried from `last` on the next head
            } finally {
              busy = false;
            }
          });
        })
        .catch(() => {});
    }
    function show(text: string) {
      setToast(text);
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      )
        try {
          new Notification('Tensor Safe', { body: text });
        } catch {
          // some mobile browsers only notify from a service worker
        }
    }
    return () => {
      stopped = true;
      for (const api of apis) void api.disconnect();
    };
  }, [watch]);
  return toast ? (
    <output
      className="flash"
      style={{ top: 'max(24px, env(safe-area-inset-top))', bottom: 'auto' }}
    >
      {toast}
      <button aria-label="Dismiss alert" onClick={() => setToast('')}>
        <X size={16} />
      </button>
    </output>
  ) : null;
}

const deliverySchema = z
  .object({
    counts: z.record(z.string().max(20), z.number().int().nonnegative()),
    recent: z
      .array(
        z
          .object({
            id: z.string().length(64),
            status: z.enum([
              'pending',
              'sending',
              'delivered',
              'failed',
              'cancelled',
            ]),
            attempts: z.number().int().nonnegative(),
            last_error: z.string().max(200).nullable(),
            created_at: z.number().int().nonnegative(),
            available_at: z.number().int().nonnegative(),
            delivered_at: z.number().int().nonnegative().nullable(),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
const runtimeSchema = z
  .object({
    webhooks: z.enum(['public-https', 'providers-only']),
    background: z.enum(['off', 'continuous', 'scheduled']),
  })
  .strict();
const responseSchema = z.object({
  runtime: runtimeSchema.optional(),
  error: z.string().optional(),
  details: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
  count: z.number().optional(),
  retried: z.number().int().nonnegative().optional(),
  delivery: deliverySchema.optional(),
  webhooks: z.array(z.string()).optional(),
  results: z
    .array(z.object({ ok: z.boolean(), error: z.string().optional() }))
    .optional(),
});
async function call(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(
    path,
    body === undefined
      ? { method }
      : {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  const result = responseSchema.parse(await response.json());
  if (!response.ok)
    throw Error(
      (result.error ?? 'Request failed') +
        (result.details ? ': ' + result.details.join('; ') : ''),
    );
  return result;
}

/** Settings group: owners manage webhooks; members see only whether alerts are on. */
export function AlertSettings({ workspace }: { workspace: Workspace | null }) {
  const id = workspace?.id;
  const owner = workspace?.role === 'owner';
  const path = `/api/workspaces/${id}/alerts`;
  const [saved, setSaved] = useState({ enabled: false, count: 0 });
  const [delivery, setDelivery] = useState<z.infer<typeof deliverySchema>>();
  const [runtime, setRuntime] = useState<z.infer<typeof runtimeSchema>>();
  const [enabled, setEnabled] = useState(false);
  const [urls, setUrls] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState(() =>
    typeof Notification === 'undefined' ? 'denied' : Notification.permission,
  );
  useEffect(() => {
    if (!id) return;
    let alive = true;
    call(`/api/workspaces/${id}/alerts`)
      .then((r) => {
        if (!alive) return;
        setSaved({ enabled: !!r.enabled, count: r.count ?? 0 });
        setDelivery(r.delivery);
        setRuntime(r.runtime);
        setEnabled(!!r.enabled);
        setUrls((r.webhooks ?? []).join('\n'));
      })
      .catch((e) => alive && setStatus((e as Error).message));
    return () => {
      alive = false;
    };
  }, [id]);
  async function run(work: () => Promise<string>) {
    setBusy(true);
    try {
      setStatus(await work());
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!id) return null;
  return (
    <section className="group">
      <div className="group-title">
        <h2>Alerts</h2>
        <span className="pill role">{saved.enabled ? 'On' : 'Off'}</span>
      </div>
      <div className="panel padded">
        <p className="muted">
          {runtime?.background === 'continuous'
            ? 'Background chain monitoring and delivery retries are running on this deployment.'
            : runtime?.background === 'scheduled'
              ? 'Background monitoring uses an operator-configured scheduler. Delivery depends on that scheduler running.'
              : 'Background alerts are off for this deployment. Saving webhooks or sending a test does not enable unattended chain monitoring or retries. An operator must enable a watcher or configure a scheduler; browser notifications only work while this page is open.'}
        </p>
        {runtime?.webhooks === 'providers-only' && (
          <p className="muted">
            This hosted deployment supports Discord and Slack webhook URLs only.
            Custom endpoints require the self-hosted Node server with DNS-pinned
            delivery.
          </p>
        )}
        {owner ? (
          <div className="form-stack">
            <label className="cancel-choice">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              Send alerts for this workspace’s accounts
            </label>
            <label>
              Webhook URLs, one per line (up to 3)
              <textarea
                rows={3}
                value={urls}
                spellCheck={false}
                autoComplete="off"
                placeholder="https://discord.com/api/webhooks/…"
                onChange={(e) => setUrls(e.target.value)}
              />
            </label>
            <div className="action-bar">
              <button
                className="button primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const r = await call(path, 'PUT', {
                      enabled,
                      webhooks: urls
                        .split('\n')
                        .map((u) => u.trim())
                        .filter(Boolean),
                    });
                    setSaved({ enabled: !!r.enabled, count: r.count ?? 0 });
                    return 'Alert settings saved.';
                  })
                }
              >
                Save
              </button>
              <button
                className="button outline"
                disabled={busy || !saved.count}
                onClick={() =>
                  run(async () => {
                    const { results = [] } = await call(
                      `${path}/test`,
                      'POST',
                      {},
                    );
                    return results
                      .map(
                        (r, i) =>
                          `Webhook ${i + 1}: ${r.ok ? 'delivered' : r.error}`,
                      )
                      .join(' · ');
                  })
                }
              >
                Send test
              </button>
            </div>
          </div>
        ) : (
          <p className="muted">
            Alerts are {saved.enabled ? 'on' : 'off'}
            {saved.count
              ? ` with ${saved.count} webhook${saved.count > 1 ? 's' : ''}`
              : ''}
            . The workspace owner manages them.
          </p>
        )}
        <div className="form-stack">
          <strong>Webhook delivery</strong>
          {delivery && (
            <p className="muted">
              {delivery.counts.pending ?? 0} queued ·{' '}
              {delivery.counts.sending ?? 0} sending ·{' '}
              {delivery.counts.failed ?? 0} failed ·{' '}
              {delivery.counts.delivered ?? 0} delivered
            </p>
          )}
          <div className="action-bar">
            <button
              className="button outline"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  setDelivery((await call(path)).delivery);
                  return 'Delivery status refreshed.';
                })
              }
            >
              Refresh delivery status
            </button>
            {owner && (
              <button
                className="button outline"
                disabled={busy || !delivery?.counts.failed}
                onClick={() =>
                  run(async () => {
                    const result = await call(`${path}/retry`, 'POST', {});
                    setDelivery((await call(path)).delivery);
                    return `${result.retried ?? 0} failed deliveries queued again.`;
                  })
                }
              >
                Retry failed deliveries
              </button>
            )}
          </div>
          {delivery?.recent.map((row) => (
            <p className="muted" key={row.id}>
              {new Date(row.created_at).toLocaleString()} · {row.status} ·{' '}
              {row.attempts} attempts
              {row.last_error ? ` · ${row.last_error}` : ''}
              {row.status === 'pending'
                ? ` · next try ${new Date(row.available_at).toLocaleString()}`
                : ''}
            </p>
          ))}
          <p className="muted">
            Retries survive restarts. Delivery is at least once: a webhook may
            receive a duplicate after a connection loss. Relays can deduplicate
            using deliveryId. Failed deliveries stop after 12 attempts.
          </p>
        </div>
        {permission === 'default' && (
          <button
            className="list-button"
            onClick={async () =>
              setPermission(await Notification.requestPermission())
            }
          >
            <Bell size={17} /> Show browser notifications while the app is open
          </button>
        )}
        {status && <p className="notice-text">{status}</p>}
      </div>
      <p className="group-footer">
        Finalized delayed-proxy announcements, proxy changes, proxy and multisig
        activity, and transfers out of these accounts. Works with Discord, Slack
        or any JSON webhook; Telegram through a bot relay URL. Open tabs also
        show them here.
      </p>
    </section>
  );
}
