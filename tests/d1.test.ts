import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Miniflare } from 'miniflare';
import { openD1 } from '../server/db';
import { exportLegacy } from '../server/legacy-export';
import { withStore, db as currentDb, seal, unseal } from '../lib/server';
import {
  enqueueAlert,
  claimAlert,
  dispatchAlert,
  deliveryStatus,
  LEASE_MS,
} from '../server/outbox';

const worker = new Miniflare({
  modules: true,
  script: 'export default { fetch(){return new Response("ok")} }',
  compatibilityDate: '2026-07-30',
  d1Databases: ['DB'],
});
try {
  const binding = await worker.getD1Database('DB');
  const database = openD1(binding);
  const files = readdirSync('drizzle')
    .filter((f) => f.endsWith('.sql'))
    .sort();
  assert.equal(
    files.length,
    3,
    'preserved initial schema and appended migrations',
  );
  for (const [index, file] of files.entries()) {
    for (const sql of readFileSync(`drizzle/${file}`, 'utf8')
      .split('--> statement-breakpoint')
      .filter((s) => s.trim()))
      await binding.prepare(sql).run();
    if (index === 0)
      await database
        .prepare(
          'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
        )
        .bind('w', 'owner', 'legacy', '{}', 'initial')
        .run();
  }
  assert.deepEqual(await database.prepare('SELECT * FROM workspaces').first(), {
    id: 'w',
    owner: 'owner',
    name: 'legacy',
    version: 0,
    state: '{}',
    mutation: 'initial',
  });
  // A failed later write rolls back the state update and nonce together.
  const mutation = (nonce: string, version: number, evidence = nonce) =>
    database.batch([
      database
        .prepare(
          'UPDATE workspaces SET version=version+1, mutation=? WHERE id=? AND version=?',
        )
        .bind(nonce, 'w', version),
      database
        .prepare(
          'INSERT INTO signed_nonces(nonce,expires) SELECT ?,? WHERE EXISTS(SELECT 1 FROM workspaces WHERE id=? AND mutation=?)',
        )
        .bind(nonce, 999999, 'w', nonce),
      database
        .prepare(
          'INSERT INTO settlements(evidence,workspace_id,proposal_id) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM workspaces WHERE id=? AND mutation=?)',
        )
        .bind(evidence, 'w', nonce, 'w', nonce),
    ]);
  await mutation('first', 0);
  await assert.rejects(mutation('rollback', 1, 'first'));
  assert.equal(
    (await database.prepare('SELECT version FROM workspaces').first())?.version,
    1,
  );
  assert.equal(
    await database
      .prepare('SELECT nonce FROM signed_nonces WHERE nonce=?')
      .bind('rollback')
      .first(),
    null,
  );
  const results = await Promise.all([mutation('a', 1), mutation('b', 1)]);
  assert.equal(results.filter((r) => r[0].meta.changes === 1).length, 1);
  assert.equal(
    (await database.prepare('SELECT * FROM signed_nonces').all()).results
      .length,
    2,
  );
  // The same nonce on two different current versions must also roll back the CAS.
  await assert.rejects(mutation('first', 2));
  assert.equal(
    (await database.prepare('SELECT version FROM workspaces').first())?.version,
    2,
  );
  await database
    .prepare('INSERT INTO challenges VALUES(?,?,?,?)')
    .bind('nonce', 'address', 'message', 100)
    .run();
  const consumed = await Promise.all(
    [0, 1].map(() =>
      database
        .prepare('DELETE FROM challenges WHERE nonce=? RETURNING address')
        .bind('nonce')
        .first(),
    ),
  );
  assert.equal(consumed.filter(Boolean).length, 1);
  await database
    .prepare('INSERT INTO chain_login_challenges VALUES(?,?,?,?,?,NULL)')
    .bind('login', 'address', 'remark', 'hash', 1000)
    .run();
  const login = (claim: string) =>
    database.batch([
      database
        .prepare(
          'UPDATE chain_login_challenges SET claim=? WHERE nonce=? AND claim IS NULL AND expires>?',
        )
        .bind(claim, 'login', 1),
      database
        .prepare(
          "INSERT INTO sessions(token_hash,address,expires,credential,authority) SELECT ?,address,?,'chain','pq' FROM chain_login_challenges WHERE nonce=? AND claim=? AND expires>?",
        )
        .bind(claim, 1000, 'login', claim, 1),
      database
        .prepare('DELETE FROM chain_login_challenges WHERE nonce=? AND claim=?')
        .bind('login', claim),
    ]);
  const logins = await Promise.all([login('claim-a'), login('claim-b')]);
  assert.equal(logins.filter((r) => r[1].meta.changes === 1).length, 1);
  assert.equal(
    (await database.prepare('SELECT * FROM sessions').all()).results.length,
    1,
  );
  await withStore(
    database,
    async () => {
      const request = (query = '') =>
        new Request(`https://example.test/api/legacy-export${query}`);
      assert.equal((await exportLegacy(request(), null)).status, 401);
      assert.deepEqual(
        (await (await exportLegacy(request(), 'stranger')).json()).rows,
        [],
      );
      assert.equal(
        (await exportLegacy(request('?table=audit&workspace=w'), 'stranger'))
          .status,
        404,
      );
      assert.equal(
        (await exportLegacy(request('?principal=owner'), 'stranger')).status,
        400,
      );
      const ownerExport = await (await exportLegacy(request(), 'owner')).json();
      assert.equal(ownerExport.rows[0].id, 'w');
      assert.deepEqual(ownerExport.rows[0].state, {});
      await database
        .prepare('INSERT INTO members VALUES(?,?,?)')
        .bind('w', 'legacy-viewer', 'viewer')
        .run();
      assert.equal(
        (await (await exportLegacy(request(), 'legacy-viewer')).json()).rows[0]
          .id,
        'w',
      );
      for (let i = 0; i < 6; i++)
        await database
          .prepare(
            'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
          )
          .bind(`z${i}`, 'owner', 'Test', '{}', 'initial')
          .run();
      await database
        .prepare(
          "INSERT INTO legacy_workspaces SELECT id,owner FROM workspaces WHERE id LIKE 'z%'",
        )
        .run();
      const first = await (await exportLegacy(request(), 'owner')).json();
      assert.equal(first.rows.length, 5);
      const second = await (
        await exportLegacy(request(`?after=${first.next}`), 'owner')
      ).json();
      assert.equal(second.rows.length, 2);
      assert.equal(second.next, null);
      await database
        .prepare('INSERT INTO audit VALUES(?,?,?,?,?,?,?)')
        .bind(
          'audit',
          'w',
          'owner',
          'update',
          1,
          '2026-01-01',
          '{"original":true}',
        )
        .run();
      assert.deepEqual(
        (
          await (
            await exportLegacy(
              request('?table=audit&workspace=w'),
              'legacy-viewer',
            )
          ).json()
        ).rows[0].details,
        { original: true },
      );
      await database
        .prepare('DELETE FROM members WHERE workspace_id=? AND user_id=?')
        .bind('w', 'legacy-viewer')
        .run();
      assert.equal(
        (
          await exportLegacy(
            request('?table=audit&workspace=w'),
            'legacy-viewer',
          )
        ).status,
        404,
      );
      const wallet = encodeAddress(new Uint8Array(32).fill(1));
      assert.equal((await exportLegacy(request(), wallet)).status, 403);
      await database
        .prepare(
          'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
        )
        .bind('new', 'owner', 'New', '{}', 'initial')
        .run();
      assert.equal(
        (await exportLegacy(request('?table=audit&workspace=new'), 'owner'))
          .status,
        404,
      );
      await database
        .prepare('UPDATE workspaces SET owner=? WHERE id=?')
        .bind(wallet, 'w')
        .run();
      assert.equal(
        (await exportLegacy(request('?table=audit&workspace=w'), 'owner'))
          .status,
        404,
      );
      await database
        .prepare('UPDATE workspaces SET owner=? WHERE id=?')
        .bind('owner', 'w')
        .run();
      assert.throws(() => unseal('{}', 'w:state'));
    },
    randomBytes(32).toString('base64'),
  );
  const keyA = randomBytes(32).toString('base64'),
    keyB = randomBytes(32).toString('base64');
  await Promise.all(
    [keyA, keyB, undefined].map((key) =>
      withStore(
        database,
        async () => {
          await Promise.resolve();
          assert.equal(currentDb(), database);
          const text = seal('record', 'binding');
          await Promise.resolve();
          assert.equal(unseal(text, 'binding'), 'record');
          if (key) assert.throws(() => unseal('record', 'binding'));
          else assert.equal(text, 'record');
        },
        key,
      ),
    ),
  );
  await withStore(
    database,
    async () => {
      const url = 'https://hooks.example.test/private';
      await database
        .prepare('INSERT INTO alerts VALUES(?,?,?)')
        .bind('w', 1, seal(JSON.stringify([url]), 'w:webhook'))
        .run();
      const item = {
        workspace: 'w',
        network: 'finney',
        blockHash: '0xabc',
        eventIndex: 0,
        url,
        payload: { text: 'private' },
      };
      const id = await enqueueAlert(database, item, 100);
      assert.equal(await enqueueAlert(database, item, 100), id);
      const claims = await Promise.all([
        claimAlert(database, 100),
        claimAlert(database, 100),
      ]);
      assert.equal(claims.filter(Boolean).length, 1);
      let count = 0;
      await dispatchAlert(
        database,
        async (target, payload) => {
          assert.equal(target, url);
          assert.ok(payload);
          count++;
        },
        100 + LEASE_MS,
      );
      assert.equal(count, 1);
      assert.equal((await deliveryStatus(database, 'w')).counts.delivered, 1);
      assert.equal(
        await dispatchAlert(
          database,
          async () => assert.fail('duplicate'),
          100 + LEASE_MS,
        ),
        false,
      );
      assert.ok(
        !JSON.stringify(
          await database.prepare('SELECT payload FROM alert_outbox').all(),
        ).includes('private'),
      );
    },
    keyA,
  );
  console.log(
    'Local D1: migrations, rollback, CAS/nonces, one-use sessions, request key isolation and outbox leases passed',
  );
} finally {
  await worker.dispose();
}
