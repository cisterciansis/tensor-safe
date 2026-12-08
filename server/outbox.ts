import { createHash, randomUUID } from 'node:crypto';
import type { Database } from './db';
import { seal, unseal } from '@/lib/server';
import { deliver, reason, webhookSchema } from './alerts';

export const MAX_ATTEMPTS = 12;
export const LEASE_MS = 60_000; // Longer than the bounded DNS + HTTPS attempt.
export const webhookId = (url: string) =>
  createHash('sha256').update(url).digest('hex');
const binding = (id: string) => `alert-outbox:${id}`;

/** Called before advancing the block cursor. Replaying a block is idempotent. */
export async function enqueueAlert(
  database: Database,
  item: {
    workspace: string;
    network: string;
    blockHash: string;
    eventIndex: number;
    url: string;
    payload: unknown;
  },
  now = Date.now(),
) {
  const webhook = webhookId(item.url);
  const id = webhookId(
    JSON.stringify([
      item.workspace,
      item.network,
      item.blockHash,
      item.eventIndex,
      webhook,
    ]),
  );
  await database
    .prepare(`INSERT INTO alert_outbox
    (id,workspace_id,network,block_hash,event_index,webhook,payload,available_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
    .bind(
      id,
      item.workspace,
      item.network,
      item.blockHash,
      item.eventIndex,
      webhook,
      seal(JSON.stringify(item.payload), binding(id)),
      now,
      now,
    )
    .run();
  return id;
}

type Delivery = {
  id: string;
  workspace_id: string;
  webhook: string;
  payload: string;
  attempts: number;
};
/** Atomic compare-and-set lease works on SQLite and Postgres, including competing workers. */
export async function claimAlert(database: Database, now = Date.now()) {
  await database
    .prepare(`UPDATE alert_outbox SET status='failed',lease_token=NULL,
    last_error='Worker lease expired after final attempt' WHERE status='sending' AND lease_until<=? AND attempts>=?`)
    .bind(now, MAX_ATTEMPTS)
    .run();
  const token = randomUUID();
  const row = await database
    .prepare(`UPDATE alert_outbox SET status='sending',
    attempts=attempts+1,lease_until=?,lease_token=?
    WHERE id=(SELECT id FROM alert_outbox WHERE attempts<? AND
      ((status='pending' AND available_at<=?) OR (status='sending' AND lease_until<=?))
      ORDER BY available_at,created_at,id LIMIT 1)
    AND attempts<? AND ((status='pending' AND available_at<=?) OR (status='sending' AND lease_until<=?))
    RETURNING id,workspace_id,webhook,payload,attempts`)
    .bind(now + LEASE_MS, token, MAX_ATTEMPTS, now, now, MAX_ATTEMPTS, now, now)
    .first<Delivery>();
  return row ? { ...row, token, attempts: Number(row.attempts) } : null;
}

/** Delivery is at least once: a crash after HTTP acceptance can cause a retry. */
export async function dispatchAlert(
  database: Database,
  send = deliver,
  now = Date.now(),
) {
  const row = await claimAlert(database, now);
  if (!row) return false;
  let status = 'delivered',
    error: string | null = null;
  try {
    const settings = await database
      .prepare('SELECT enabled,webhooks FROM alerts WHERE workspace_id=?')
      .bind(row.workspace_id)
      .first<{ enabled: number; webhooks: string }>();
    const urls =
      settings && Number(settings.enabled) === 1
        ? (JSON.parse(
            unseal(settings.webhooks, `${row.workspace_id}:webhook`),
          ) as unknown)
        : [];
    if (!Array.isArray(urls)) throw Error('Invalid webhook settings');
    const url = urls
      .map((v) => webhookSchema.parse(v))
      .find((v) => webhookId(v) === row.webhook);
    if (!url) status = 'cancelled'; // Revocation also cancels queued retries.
    else {
      const payload = JSON.parse(unseal(row.payload, binding(row.id)));
      await send(url, { ...payload, deliveryId: row.id });
    }
  } catch (e) {
    status = row.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
    error = reason(e instanceof Error ? e : Error('Delivery failed'));
  }
  const next = now + Math.min(30_000 * 2 ** (row.attempts - 1), 3_600_000);
  // An expired worker cannot overwrite the outcome of a replacement lease.
  await database
    .prepare(`UPDATE alert_outbox SET status=?,available_at=?,last_error=?,
    delivered_at=?,lease_until=0,lease_token=NULL WHERE id=? AND status='sending' AND lease_token=?`)
    .bind(
      status,
      next,
      error,
      status === 'delivered' ? now : null,
      row.id,
      row.token,
    )
    .run();
  return true;
}

export async function deliveryStatus(database: Database, workspace: string) {
  const [counts, recent] = await Promise.all([
    database
      .prepare(
        'SELECT status,count(*) AS count FROM alert_outbox WHERE workspace_id=? GROUP BY status',
      )
      .bind(workspace)
      .all<{ status: string; count: number | string }>(),
    database
      .prepare(`SELECT id,status,attempts,last_error,created_at,available_at,delivered_at
      FROM alert_outbox WHERE workspace_id=? ORDER BY created_at DESC,id LIMIT 10`)
      .bind(workspace)
      .all<{
        id: string;
        status: string;
        attempts: number;
        last_error: string | null;
        created_at: number | string;
        available_at: number | string;
        delivered_at: number | string | null;
      }>(),
  ]);
  return {
    counts: Object.fromEntries(
      counts.results.map((r) => [r.status, Number(r.count)]),
    ),
    recent: recent.results.map((r) => ({
      ...r,
      attempts: Number(r.attempts),
      created_at: Number(r.created_at),
      available_at: Number(r.available_at),
      delivered_at: r.delivered_at === null ? null : Number(r.delivered_at),
    })),
  };
}
export async function retryAlerts(
  database: Database,
  workspace: string,
  now = Date.now(),
) {
  return database
    .prepare(`UPDATE alert_outbox SET status='pending',attempts=0,available_at=?,
    lease_until=0,lease_token=NULL,last_error=NULL WHERE workspace_id=? AND status='failed'`)
    .bind(now, workspace)
    .run();
}
