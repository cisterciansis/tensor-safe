import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

process.env.DATA_KEY = randomBytes(32).toString('base64');
const { openSqlite, openPostgres } = await import('../server/db-node');
const { seal } = await import('../lib/server');
const { advanceWatchCursor } = await import('../server/watch');
const {
  enqueueAlert,
  dispatchAlert,
  claimAlert,
  deliveryStatus,
  retryAlerts,
  LEASE_MS,
  MAX_ATTEMPTS,
} = await import('../server/outbox');
const folder = mkdtempSync(join(tmpdir(), 'tensor-outbox-'));
const file = join(folder, 'store.sqlite');
// Only point this at an isolated disposable database: this suite inserts fixtures.
const postgresUrl = process.env.TEST_OUTBOX_DATABASE_URL;
const migrations = join(
  process.cwd(),
  postgresUrl ? 'db/migrations-pg' : 'db/migrations',
);
const open = () =>
  postgresUrl
    ? openPostgres(postgresUrl, migrations)
    : openSqlite(file, migrations);
const db = await open();
const url = 'https://hooks.example/private-token';
const now = 1_000_000;
try {
  for (const workspace of ['a', 'b']) {
    await db
      .prepare(
        'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
      )
      .bind(workspace, 'owner', 'Test', '{}', 'test')
      .run();
    await db
      .prepare(
        'INSERT INTO alerts(workspace_id,enabled,webhooks) VALUES(?,?,?)',
      )
      .bind(workspace, 1, seal(JSON.stringify([url]), `${workspace}:webhook`))
      .run();
  }
  const item = {
    workspace: 'a',
    network: 'finney',
    blockHash: '0x123',
    eventIndex: 0,
    url,
    payload: { text: 'sensitive-event' },
  };
  const id = await enqueueAlert(db, item, now);
  assert.equal(await enqueueAlert(db, item, now), id);
  assert.equal((await deliveryStatus(db, 'a')).counts.pending, 1);
  const raw = JSON.stringify(
    await db.prepare('SELECT * FROM alert_outbox').all(),
  );
  assert.ok(!raw.includes(url) && !raw.includes('sensitive-event'));
  // A separate connection after enqueue observes the persisted job.
  const restarted = await open();
  let delivered: unknown;
  await dispatchAlert(
    restarted,
    async (target, payload) => {
      assert.equal(target, url);
      delivered = payload;
    },
    now,
  );
  assert.deepEqual(delivered, { text: 'sensitive-event', deliveryId: id });
  assert.equal((await deliveryStatus(db, 'a')).counts.delivered, 1);
  assert.equal(
    await dispatchAlert(db, async () => assert.fail('duplicate'), now),
    false,
  );

  const retryId = await enqueueAlert(db, { ...item, eventIndex: 1 }, now);
  await dispatchAlert(
    db,
    async () => {
      throw Error(url);
    },
    now,
  );
  let status = await deliveryStatus(db, 'a');
  assert.equal(status.counts.pending, 1);
  assert.equal(
    status.recent.find((r) => r.id === retryId)?.last_error,
    'Connection failed',
  );
  assert.equal(await claimAlert(restarted, now + 29_999), null);
  await dispatchAlert(db, async () => {}, now + 30_000);
  assert.equal((await deliveryStatus(db, 'a')).counts.delivered, 2);

  // Expired workers cannot overwrite a newer lease's successful delivery.
  const raceId = await enqueueAlert(db, { ...item, eventIndex: 2 }, now);
  let release!: () => void;
  let started!: () => void;
  const start = new Promise<void>((resolve) => {
    started = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const old = dispatchAlert(
    db,
    async () => {
      started();
      await blocked;
      throw Error('old worker');
    },
    now,
  );
  await start;
  assert.equal(await claimAlert(restarted, now), null);
  await dispatchAlert(restarted, async () => {}, now + LEASE_MS + 1);
  release();
  await old;
  assert.equal(
    (await deliveryStatus(db, 'a')).recent.find((r) => r.id === raceId)?.status,
    'delivered',
  );

  const deadId = await enqueueAlert(db, { ...item, eventIndex: 3 }, now);
  await db
    .prepare('UPDATE alert_outbox SET attempts=? WHERE id=?')
    .bind(MAX_ATTEMPTS - 1, deadId)
    .run();
  await dispatchAlert(
    db,
    async () => {
      throw Error('failed');
    },
    now,
  );
  assert.equal((await deliveryStatus(db, 'a')).counts.failed, 1);
  assert.equal((await retryAlerts(db, 'b', now)).meta.changes, 0);
  assert.equal((await retryAlerts(db, 'a', now)).meta.changes, 1);
  assert.equal((await retryAlerts(db, 'a', now)).meta.changes, 0);
  await dispatchAlert(db, async () => {}, now);

  // Revocation is checked at dispatch, including already queued work.
  await enqueueAlert(db, { ...item, eventIndex: 4 }, now);
  await db
    .prepare('UPDATE alerts SET enabled=0 WHERE workspace_id=?')
    .bind('a')
    .run();
  await dispatchAlert(db, async () => assert.fail('disabled destination'), now);
  assert.equal((await deliveryStatus(db, 'a')).counts.cancelled, 1);
  assert.notEqual(await enqueueAlert(db, { ...item, workspace: 'b' }, now), id);
  await db
    .prepare('UPDATE alerts SET webhooks=? WHERE workspace_id=?')
    .bind(seal('[]', 'b:webhook'), 'b')
    .run();
  await dispatchAlert(db, async () => assert.fail('removed destination'), now);
  assert.equal((await deliveryStatus(db, 'b')).counts.cancelled, 1);

  // A crash on the final lease terminates visibly, instead of remaining sending forever.
  const expired = await enqueueAlert(db, { ...item, eventIndex: 5 }, now);
  await db
    .prepare('UPDATE alert_outbox SET attempts=? WHERE id=?')
    .bind(MAX_ATTEMPTS - 1, expired)
    .run();
  assert.equal((await claimAlert(db, now))?.id, expired);
  assert.equal(await claimAlert(restarted, now + LEASE_MS), null);
  status = await deliveryStatus(db, 'a');
  assert.equal(status.counts.failed, 1);
  assert.ok(
    !JSON.stringify(status).includes('sensitive-event') &&
      !JSON.stringify(status).includes(url),
  );
  await advanceWatchCursor(db, 'finney', 200);
  await advanceWatchCursor(restarted, 'finney', 199);
  assert.equal(
    Number(
      (
        await db
          .prepare('SELECT height FROM watch_cursor WHERE network=?')
          .bind('finney')
          .first<{ height: number | string }>()
      )?.height,
    ),
    200,
  );
  const concurrentId = await enqueueAlert(db, { ...item, eventIndex: 6 }, now);
  const claims = await Promise.all([
    claimAlert(db, now),
    claimAlert(restarted, now),
  ]);
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal(claims.find(Boolean)?.id, concurrentId);
  console.log(
    'Durable webhook outbox: persistence, deduplication, leases, retry, revocation and redaction passed',
  );
} finally {
  rmSync(folder, { recursive: true, force: true });
}

// The production adapter keeps its Postgres pool alive for the server lifetime.
if (postgresUrl) process.exit(0);
