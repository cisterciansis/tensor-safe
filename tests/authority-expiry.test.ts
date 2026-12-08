// Real route/storage checks: an authority RPC may complete after credentials expire.
import assert from 'node:assert/strict';
import { Keyring } from '@polkadot/keyring';
import { stringToU8a, u8aToHex, u8aWrapBytes } from '@polkadot/util';
import { randomUUID } from 'node:crypto';
import { changeMessage, payloadHash } from '../lib/auth';
process.env.DATABASE_PATH = ':memory:';
delete process.env.DATABASE_URL;
const { db, ORIGIN, identity, tokenHash, seal } = await import('../lib/server');
const { challenge, signIn } = await import('../server/session');
const { updateWorkspace } = await import('../server/workspace');
const { setAuthorityReader } = await import('../server/workspace-authority');
const { openStore } = await import('../server/db-node');
await openStore();
const alice = new Keyring({ type: 'sr25519', ss58Format: 42 }).addFromUri(
  '//Alice',
);
const sign = (message: string) =>
  u8aToHex(alice.sign(u8aWrapBytes(stringToU8a(message))));
const actualNow = Date.now;
let now = actualNow();
Date.now = () => now;
const request = (path: string, value: unknown, cookie?: string) =>
  new Request(ORIGIN + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(value),
  });
try {
  const ch = (await (
    await challenge(
      request('/api/session/challenge', { address: alice.address }),
    )
  ).json()) as { nonce: string; message: string };
  setAuthorityReader(async () => {
    now += 3600_000;
    return 'classical';
  });
  assert.equal(
    (
      await signIn(
        request('/api/session', {
          nonce: ch.nonce,
          signature: sign(ch.message),
        }),
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await db()
        .prepare('SELECT count(*) AS n FROM sessions')
        .first<{ n: number }>()
    )?.n,
    0,
  );

  const token = 'a'.repeat(43);
  const cookie = `${ORIGIN.startsWith('https:') ? '__Host-' : ''}ts_session=${token}`;
  await db()
    .prepare('INSERT INTO sessions(token_hash,address,expires) VALUES(?,?,?)')
    .bind(tokenHash(token), alice.address, now + 1000)
    .run();
  await assert.rejects(
    identity(new Request(ORIGIN, { headers: { Cookie: cookie } })),
    /Sign in again/,
  );
  assert.equal(
    (
      await db()
        .prepare('SELECT count(*) AS n FROM sessions')
        .first<{ n: number }>()
    )?.n,
    0,
  );

  await db()
    .prepare('INSERT INTO sessions(token_hash,address,expires) VALUES(?,?,?)')
    .bind(tokenHash(token), alice.address, now + 3600_000)
    .run();
  const id = randomUUID();
  await db()
    .prepare(
      'INSERT INTO workspaces(id,owner,name,state,mutation) VALUES(?,?,?,?,?)',
    )
    .bind(
      id,
      alice.address,
      'Test',
      seal(
        JSON.stringify({
          accounts: [],
          contacts: [],
          agreements: [],
          distributions: [],
          proposals: [],
        }),
        `${id}:state`,
      ),
      'initial',
    )
    .run();
  const unsigned = {
    action: 'addContact',
    contact: { name: 'Alice', address: alice.address },
  };
  const message = changeMessage({
    origin: ORIGIN,
    path: `/api/workspaces/${id}`,
    workspace: id,
    action: unsigned.action,
    summary: 'Add Alice',
    network: 'any',
    signer: alice.address,
    payload: payloadHash(unsigned),
    nonce: 'a'.repeat(32),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 1000).toISOString(),
  });
  let reads = 0;
  setAuthorityReader(async () => {
    if (++reads === 2) now += 2000;
    return 'classical';
  });
  const result = await updateWorkspace(
    request(
      `/api/workspaces/${id}`,
      {
        version: 0,
        command: {
          ...unsigned,
          attestation: {
            signer: alice.address,
            message,
            signature: sign(message),
          },
        },
      },
      cookie,
    ),
    id,
  );
  assert.equal(result.status, 403, await result.clone().text());
  assert.match(((await result.json()) as { error: string }).error, /expired/);
  assert.equal(
    (
      await db()
        .prepare('SELECT version FROM workspaces WHERE id=?')
        .bind(id)
        .first<{ version: number }>()
    )?.version,
    0,
  );
  assert.equal(
    (
      await db()
        .prepare('SELECT count(*) AS n FROM signed_nonces')
        .first<{ n: number }>()
    )?.n,
    0,
  );
  console.log(
    'PASS authority RPC cannot extend challenge, session or signed-change expiry',
  );
} finally {
  Date.now = actualNow;
}
