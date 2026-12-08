import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { operationSchema, accountAddress } from '../lib/domain';
import { controls, percentParts, childProportion } from '../lib/controls';
import { assertControlAuthority, callFor, type Chain } from '../lib/chain';
const wallet = (n: number) => encodeAddress(new Uint8Array(32).fill(n), 42);
const account = {
  id: crypto.randomUUID(),
  name: 'Test',
  network: 'test' as const,
  threshold: 2,
  signers: [
    { name: 'A', address: wallet(1) },
    { name: 'B', address: wallet(2) },
  ],
};
const control = (action: string, args: unknown[]) => ({
  kind: 'control',
  action,
  args,
});
assert(operationSchema.safeParse(control('perpetual', ['1', false])).success);
assert(
  !operationSchema.safeParse(control('perpetual', ['1', 'false'])).success,
);
assert(!operationSchema.safeParse(control('tempo', ['1', '359'])).success);
assert(operationSchema.safeParse(control('tempo', ['1', '360'])).success);
assert(!operationSchema.safeParse(control('tempo', ['1', '50401'])).success);
assert(
  !operationSchema.safeParse(control('networkRegistration', ['1', true]))
    .success,
);
assert(
  !operationSchema.safeParse({ ...control('tempo', ['1', '360']), extra: true })
    .success,
);
assert(
  !controls.subnetIdentity.schema.safeParse([
    '1',
    'é'.repeat(129),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ]).success,
);
assert.equal(percentParts('12.3456'), 123456);
assert.equal(childProportion(percentParts('100')), '18446744073709551615');
assert.throws(() => percentParts('100.0001'));
assert.throws(() => percentParts('1e2'));
const children = {
  kind: 'children',
  hotkey: wallet(1),
  netuid: '1',
  children: [{ address: wallet(3), proportion: '18446744073709551615' }],
};
assert(operationSchema.safeParse(children).success);
assert(
  !operationSchema.safeParse({
    ...children,
    children: [...children.children, { address: wallet(4), proportion: '1' }],
  }).success,
);
assert(
  !operationSchema.safeParse({
    ...children,
    children: [{ address: wallet(1), proportion: '1' }],
  }).success,
);
assert(
  !operationSchema.safeParse({
    ...children,
    children: [
      { address: wallet(3), proportion: '1' },
      {
        address: encodeAddress(new Uint8Array(32).fill(3), 0),
        proportion: '1',
      },
    ],
  }).success,
);
const codec = (s: string) => ({ toString: () => s });
let owner = wallet(1);
const mock = {
  query: {
    subtensorModule: {
      networksAdded: async () => codec('true'),
      subnetOwner: async () => codec(owner),
    },
  },
} as unknown as Chain;
const operation = operationSchema.parse(control('tempo', ['1', '360']));
await assert.rejects(
  assertControlAuthority(mock, account, [operation]),
  /owns this subnet/,
);
owner = accountAddress(account);
await assertControlAuthority(mock, account, [operation]);
console.log(
  'PASS guided call allowlist, UTF-8 limits, exact percentage encoding, child allocations and effective multisig ownership',
);

{
  const migration = {
    section: 'pqKeys',
    method: 'bindWithCommitment',
    args: {},
  };
  for (const decoded of [
    migration,
    { section: 'utility', method: 'batchAll', args: { calls: [migration] } },
  ]) {
    const api = {
      tx: { pqKeys: {} },
      registry: { createType: () => ({ toHuman: () => decoded }) },
    } as unknown as Chain;
    assert.throws(
      () => callFor(api, { kind: 'custom', callHex: '0x0000' }),
      /dedicated custody review/,
    );
  }
}

// Current validator/lock proxy grants stay capability-gated on older runtimes.
for (const proxyType of ['Validate', 'Weights', 'Lock'] as const) {
  const op = operationSchema.parse({
    kind: 'addProxy',
    delegate: wallet(3),
    proxyType,
    delay: 0,
  });
  const grant = Object.assign((...args: unknown[]) => args, {
    meta: { args: [{}, { type: { toString: () => 'RuntimeProxyType' } }] },
  });
  const api = (variants: string[]) =>
    ({
      tx: { proxy: { addProxy: grant } },
      registry: {
        createType: (type: string) => {
          assert.equal(type, 'RuntimeProxyType');
          return { defKeys: variants };
        },
      },
    }) as unknown as Chain;
  assert.deepEqual(callFor(api([proxyType]), op), [wallet(3), proxyType, 0]);
  assert.throws(() => callFor(api(['Staking']), op), /cannot be granted/);
}
// A deprecated enum remains decodable for old records and removable, never granted.
{
  const proxy = { delegate: wallet(3), proxyType: 'RootWeights', delay: 0 };
  const api = {
    tx: {
      proxy: {
        addProxy: {
          meta: { args: [{}, { type: { toString: () => 'ProxyType' } }] },
        },
        removeProxy: (...args: unknown[]) => args,
      },
    },
    registry: { createType: () => ({ defKeys: ['RootWeights'] }) },
  } as unknown as Chain;
  assert.throws(
    () => callFor(api, operationSchema.parse({ kind: 'addProxy', ...proxy })),
    /cannot be granted/,
  );
  assert.deepEqual(
    callFor(api, operationSchema.parse({ kind: 'removeProxy', ...proxy })),
    [wallet(3), 'RootWeights', 0],
  );
}
