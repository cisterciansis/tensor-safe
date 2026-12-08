import assert from 'node:assert/strict';
import { join } from 'node:path';
import { encodeAddress } from '@polkadot/util-crypto';
import {
  providerWebhook,
  workerWebhookTransport,
} from '../server/webhook-transport';
import { alertRuntime } from '../server/alerts';
import { openSqlite } from '../server/db-node';
import { withStore, seal } from '../lib/server';
import { runScheduledAlerts } from '../server/watch';
import { accountAddress, type Account } from '../lib/domain';
import type { Chain } from '../lib/chain';

assert.deepEqual(alertRuntime(), {
  webhooks: 'providers-only',
  background: 'off',
});
const discord = 'https://discord.com/api/webhooks/123/abc_DEF-123';
const slack = 'https://hooks.slack.com/services/T123/B456/abc789';
for (const url of [discord, slack])
  assert.equal(providerWebhook(url).href, url);
for (const url of [
  'https://127.0.0.1/x',
  'https://169.254.169.254/latest/meta-data',
  'https://[::1]/x',
  'https://discord.com.evil.example/api/webhooks/123/abc',
  'https://discord.com@evil.example/api/webhooks/123/abc',
  'http://discord.com/api/webhooks/123/abc',
  'https://discord.com:8443/api/webhooks/123/abc',
  discord + '?url=http://localhost',
  discord + '#fragment',
  'https://discord.com/redirect',
  'https://hooks.slack.com/services/../redirect',
  'https://custom.example/webhook',
])
  assert.throws(() => providerWebhook(url));
const originalFetch = globalThis.fetch;
let calls = 0;
try {
  globalThis.fetch = async (input, init) => {
    calls++;
    assert.ok(input instanceof URL);
    assert.equal(input.href, discord);
    assert.equal(init?.redirect, 'manual');
    assert.equal(init?.method, 'POST');
    assert.ok(init?.signal);
    assert.ok(typeof init?.body === 'string');
    assert.deepEqual(JSON.parse(init.body), { text: 'test' });
    return new Response(null, { status: 204 });
  };
  await workerWebhookTransport.deliver(discord, { text: 'test' });
  assert.equal(calls, 1);
  await assert.rejects(
    workerWebhookTransport.deliver('https://127.0.0.1/x', {}),
  );
  assert.equal(calls, 1);
  globalThis.fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { Location: 'http://169.254.169.254' },
    });
  await assert.rejects(workerWebhookTransport.deliver(discord, {}), /HTTP 302/);
} finally {
  globalThis.fetch = originalFetch;
}

const database = openSqlite(':memory:', join(process.cwd(), 'db/migrations'));
const account: Account = {
  id: 'account',
  name: 'Test safe',
  network: 'finney',
  threshold: 2,
  signers: [
    { name: 'A', address: encodeAddress(new Uint8Array(32).fill(1), 42) },
    { name: 'B', address: encodeAddress(new Uint8Array(32).fill(2), 42) },
  ],
};
await withStore(database, async () => {
  await database
    .prepare(
      'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
    )
    .bind(
      'workspace',
      'owner',
      'Test',
      seal(JSON.stringify({ accounts: [account] }), 'workspace:state'),
      'initial',
    )
    .run();
  await database
    .prepare('INSERT INTO alerts(workspace_id,enabled,webhooks) VALUES(?,?,?)')
    .bind('workspace', 1, seal(JSON.stringify([discord]), 'workspace:webhook'))
    .run();
  await database
    .prepare('INSERT INTO watch_cursor(network,height) VALUES(?,?)')
    .bind('finney', 100)
    .run();
  let disconnected = 0,
    drains = 0;
  const api = {
    rpc: {
      chain: {
        getFinalizedHead: async () => 'finalized',
        getHeader: async () => ({ number: { toNumber: () => 120 } }),
      },
    },
    disconnect: async () => {
      disconnected++;
    },
  } as unknown as Chain;
  const io = {
    connect: async (network: string, http?: boolean) => {
      assert.equal(network, 'finney');
      assert.equal(http, true);
      return api;
    },
    blockAlerts: async (_api: Chain, height: number) => ({
      hash: `0x${height.toString(16).padStart(64, '0')}` as const,
      alerts: [
        {
          index: 0,
          section: 'balances',
          method: 'Transfer',
          kind: 'transfer' as const,
          account: accountAddress(account),
          data: { amount: '1' },
        },
      ],
    }),
    dispatchAlert: async () => {
      drains++;
      return false;
    },
  };
  assert.deepEqual(await runScheduledAlerts(io), {
    blocks: 8,
    deliveries: 0,
    failedNetworks: [],
  });
  assert.equal(disconnected, 1);
  assert.equal(
    (
      await database
        .prepare('SELECT height FROM watch_cursor WHERE network=?')
        .bind('finney')
        .first<{ height: number }>()
    )?.height,
    108,
  );
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS n FROM alert_outbox')
        .first<{ n: number }>()
    )?.n,
    8,
  );
  const failed = await runScheduledAlerts({
    ...io,
    blockAlerts: async () => {
      throw Error('RPC unavailable');
    },
  });
  assert.deepEqual(failed, {
    blocks: 0,
    deliveries: 0,
    failedNetworks: ['finney'],
  });
  assert.equal(disconnected, 2);
  assert.equal(drains, 4);
  assert.equal(
    (
      await database
        .prepare('SELECT height FROM watch_cursor WHERE network=?')
        .bind('finney')
        .first<{ height: number }>()
    )?.height,
    108,
  );
  await runScheduledAlerts(io);
  assert.equal(
    (
      await database
        .prepare('SELECT height FROM watch_cursor WHERE network=?')
        .bind('finney')
        .first<{ height: number }>()
    )?.height,
    116,
  );
  assert.equal(
    (
      await database
        .prepare('SELECT count(*) AS n FROM alert_outbox')
        .first<{ n: number }>()
    )?.n,
    16,
  );
});
// An isolate serving another database must never reuse the previous watch cache.
const empty = openSqlite(':memory:', join(process.cwd(), 'db/migrations'));
await withStore(empty, async () => {
  const result = await runScheduledAlerts({
    connect: async () => {
      throw Error('No accounts should be scanned');
    },
    blockAlerts: async () => {
      throw Error('No scan');
    },
    dispatchAlert: async () => false,
  });
  assert.deepEqual(result, { blocks: 0, deliveries: 0, failedNetworks: [] });
});
assert.equal(alertRuntime().background, 'off'); // A test/manual invocation never claims a scheduler is installed.
console.log(
  'PASS Worker provider egress, redirect denial, finite scheduled catch-up, durable cursor, RPC failure recovery and database isolation',
);
