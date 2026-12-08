import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeAddress, blake2AsHex } from '@polkadot/util-crypto';
import { hexToU8a } from '@polkadot/util';
import { verifyRemark, remarkArguments, remarkCommand } from '../lib/remark';
import { chainLoginRemark } from '../lib/chain-login';
import { NETWORKS } from '../lib/domain';
import type { Chain } from '../lib/chain';

const address = encodeAddress(new Uint8Array(32).fill(1), 42);
const other = encodeAddress(new Uint8Array(32).fill(2), 42);
const blockHash = '0x' + 'ab'.repeat(32),
  txHash = '0x' + 'cd'.repeat(32);
const secret = '12'.repeat(32);
const commitment = createHash('sha256').update(secret).digest('hex');
const challenge = {
  nonce: '34'.repeat(16),
  address,
  issuedAt: '2026-12-08T10:00:00.000Z',
  expiresAt: '2026-12-08T10:10:00.000Z',
};
const remark = chainLoginRemark(challenge, 'https://safe.example', commitment);
assert.ok(!new TextDecoder().decode(hexToU8a(remark)).includes(secret));
for (const [key, value] of Object.entries({
  nonce: '56'.repeat(16),
  address: other,
  expiresAt: '2026-12-08T10:09:00.000Z',
}))
  assert.notEqual(
    chainLoginRemark(
      { ...challenge, [key]: value },
      'https://safe.example',
      commitment,
    ),
    remark,
  );
assert.notEqual(
  chainLoginRemark(challenge, 'https://other.example', commitment),
  remark,
);
assert.notEqual(
  chainLoginRemark(challenge, 'https://safe.example', '78'.repeat(32)),
  remark,
);
assert.deepEqual(remarkArguments(remark), { remark });
assert.match(
  remarkCommand,
  /--no-mev-shield call System\.remark_with_event --args-file/,
);
const codec = (value: string) => ({
  toHex: () => value,
  toString: () => value,
});
const runtimeVersion = {
  specName: codec('node-subtensor'),
  specVersion: codec('498'),
};
const event = (
  method: string,
  data: ReturnType<typeof codec>[] = [],
  index = 2,
) => ({
  phase: {
    isApplyExtrinsic: true,
    asApplyExtrinsic: { toNumber: () => index },
  },
  event: { section: 'system', method, data },
});
function fixture(remarkValue = remark) {
  const tx = {
    isSigned: true,
    method: {
      section: 'system',
      method: 'remarkWithEvent',
      args: [codec(remarkValue)],
    },
    hash: codec(txHash),
    // Native PQ MultiAddress::Raw has no SS58 signer string; event origin rules.
    signer: {
      isRaw: true,
      toString(): never {
        throw Error('Raw native PQ proof is not an SS58 address');
      },
    },
  };
  const state = {
    height: 10,
    finalized: 12,
    canonical: blockHash,
    events: [
      event('Remarked', [
        codec(address),
        codec(blake2AsHex(hexToU8a(remarkValue))),
      ]),
      event('ExtrinsicSuccess'),
    ],
  };
  const api = {
    genesisHash: codec(NETWORKS.finney.genesis),
    rpc: {
      state: { getRuntimeVersion: async () => runtimeVersion },
      chain: {
        getHeader: async (hash: string) => ({
          parentHash: codec('0x' + 'ef'.repeat(32)),
          number: {
            toNumber: () => (hash === 'final' ? state.finalized : state.height),
          },
        }),
        getFinalizedHead: async () => 'final',
        getBlockHash: async () => codec(state.canonical),
        getBlock: async () => ({
          block: { extrinsics: [undefined, undefined, tx] },
        }),
      },
    },
    at: async () => ({
      runtimeVersion,
      registry: { signedExtensions: [] as string[] },
      query: { system: { events: async () => state.events } },
    }),
    disconnect: async () => {},
  };
  return { api, state, tx };
}
async function check(change?: (f: ReturnType<typeof fixture>) => void) {
  const f = fixture();
  change?.(f);
  return verifyRemark(f.api as unknown as Chain, blockHash, 2, address, remark);
}
assert.deepEqual(await check(), {
  genesisHash: NETWORKS.finney.genesis,
  blockHash,
  blockNumber: 10,
  extrinsicIndex: 2,
  extrinsicHash: txHash,
});
await assert.rejects(
  check((f) => {
    f.api.genesisHash = codec(NETWORKS.test.genesis);
  }),
);
await assert.rejects(
  check((f) => {
    f.state.finalized = 9;
  }),
);
await assert.rejects(
  check((f) => {
    f.state.canonical = '0x' + '01'.repeat(32);
  }),
);
await assert.rejects(
  check((f) => {
    f.tx.isSigned = false;
  }),
);
await assert.rejects(
  check((f) => {
    f.tx.method.section = 'proxy';
    f.tx.method.method = 'proxy';
  }),
);
await assert.rejects(
  check((f) => {
    f.tx.method.section = 'multisig';
    f.tx.method.method = 'asMulti';
  }),
);
await assert.rejects(
  check((f) => {
    f.tx.method.args = [codec('0x00')];
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events[0].event.data[0] = codec(other);
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events[0].event.data[1] = codec(txHash);
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events.push(f.state.events[0]);
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events.push(event('ExtrinsicFailed'));
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events.pop();
  }),
);
await assert.rejects(
  check((f) => {
    f.state.events[0].phase.asApplyExtrinsic.toNumber = () => 1;
  }),
);

// Actual handlers + migrated store, injecting only the unavailable RPC transport.
process.env.DATABASE_PATH = ':memory:';
process.env.PUBLIC_ORIGIN = 'http://localhost:3000';
const { db: store, identity } = await import('../lib/server');
const { chainChallenge, chainSignIn, setChainLoginChain } =
  await import('../server/chain-login');
const { setAuthorityReader } = await import('../server/workspace-authority');
const { openStore } = await import('../server/db-node');
await openStore();
let latestAuthority = 'classical';
setAuthorityReader(async () => latestAuthority);
const request = (path: string, payload: unknown) =>
  new Request('http://localhost:3000' + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify(payload),
  });
async function startHandler() {
  const response = await chainChallenge(
    request('/api/session/chain/challenge', {
      address,
      secretHash: commitment,
    }),
  );
  assert.equal(response.status, 200);
  const c = await response.json();
  const f = fixture(chainLoginRemark(c, 'http://localhost:3000', commitment));
  setChainLoginChain(async () => f.api as unknown as Chain);
  return {
    c,
    f,
    finish: (privateSecret = secret) =>
      chainSignIn(
        request('/api/session/chain', {
          nonce: c.nonce,
          secret: privateSecret,
          blockHash,
          extrinsicIndex: 2,
        }),
      ),
  };
}
const happy = await startHandler();
assert.equal((await happy.finish('00'.repeat(32))).status, 401);
const success = await happy.finish();
assert.equal(success.status, 200);
assert.equal((await success.json()).address, address);
const cookie = success.headers.get('set-cookie')!;
assert.match(cookie, /HttpOnly/);
assert.match(cookie, /Max-Age=600/);
assert.equal(
  (
    await identity(
      new Request('http://localhost:3000/api/session', {
        headers: { Cookie: cookie },
      }),
    )
  ).userId,
  address,
);
assert.equal((await happy.finish()).status, 401);
latestAuthority = 'changed';
await assert.rejects(
  identity(
    new Request('http://localhost:3000/api/session', {
      headers: { Cookie: cookie },
    }),
  ),
);
latestAuthority = 'classical';
const rpcFailure = await startHandler();
setChainLoginChain(async () => {
  throw Error('Fixture RPC rejected');
});
assert.equal((await rpcFailure.finish()).status, 400);
const wrongProof = await startHandler();
wrongProof.f.tx.method.section = 'proxy';
assert.equal((await wrongProof.finish()).status, 400);
const changed = await startHandler();
latestAuthority = 'changed';
assert.equal((await changed.finish()).status, 401);
latestAuthority = 'classical';
const late = await startHandler();
setChainLoginChain(async () => {
  await store()
    .prepare('UPDATE chain_login_challenges SET expires=0 WHERE nonce=?')
    .bind(late.c.nonce)
    .run();
  return late.f.api as unknown as Chain;
});
assert.equal((await late.finish()).status, 401);
assert.equal(
  (await store()
    .prepare('SELECT count(*) AS total FROM sessions')
    .first<{ total: number }>())!.total,
  0,
);
console.log(
  'PASS chain-login handlers: valid proof/session, wrong secret, replay, expiry during RPC, RPC rejection and authority revocation',
);
const migrated = await startHandler();
const parent = '0x' + 'ef'.repeat(32);
Object.assign(migrated.f.api, {
  at: async (hash: string) => ({
    runtimeVersion,
    registry: { signedExtensions: ['CheckPqBinding'] },
    query: {
      system: { events: async () => migrated.f.state.events },
      pqKeys: {
        ecFrozen: async () => ({ toJSON: () => hash !== parent }),
        pqKeyOf: async () => ({ isSome: false }),
        pqCommitmentOf: async () => ({ isSome: false }),
      },
    },
  }),
});
assert.equal((await migrated.finish()).status, 400);
console.log(
  'PASS sign-in rejects a proof block that also changes wallet authority',
);
const concurrent = await startHandler();
const completed = await Promise.all([concurrent.finish(), concurrent.finish()]);
assert.deepEqual(
  completed.map((r) => r.status).sort((a, b) => a - b),
  [200, 401],
);
assert.equal(
  (await store()
    .prepare('SELECT count(*) AS total FROM sessions')
    .first<{ total: number }>())!.total,
  1,
);
console.log(
  'PASS concurrent chain-proof completion issues exactly one session',
);
