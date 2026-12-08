import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Metadata, TypeRegistry } from '@polkadot/types';
import metadataHex from '@polkadot/types-support/metadata/static-substrate';
import { decorateExtrinsics } from '@polkadot/types/metadata/decorate/extrinsics';
import { cliCall, cliJson } from '../lib/external-signing';
import type { Chain } from '../lib/chain';
const registry = new TypeRegistry();
const metadata = new Metadata(registry, metadataHex);
registry.setMetadata(metadata);
const tx = decorateExtrinsics(registry, metadata.asLatest, metadata.version);
const api = { runtimeMetadata: metadata } as unknown as Chain;
const big = 18446744073709551615n;
const address = '0x' + '01'.repeat(32);
const inner = tx.balances.transferKeepAlive({ Id: address }, big);
const batch = tx.utility.batchAll([inner, tx.system.remark('0x6162')]);
const outer = tx.multisig.asMulti(
  2,
  [address],
  { height: 10, index: 3 },
  batch,
  { refTime: big, proofSize: 0 },
);
const result = cliCall(api, outer);
assert.equal(result.call, 'Multisig.as_multi');
const json = cliJson(result.args);
const decoded = execFileSync(
  'python3',
  [
    '-c',
    'import json,sys; v=json.loads(sys.stdin.read()); assert v["call"]["Utility"]["batch_all"]["calls"][0]["Balances"]["transfer_keep_alive"]["value"] == 18446744073709551615; assert v["max_weight"]["ref_time"] == 18446744073709551615; print("OK")',
  ],
  { input: json, encoding: 'utf8' },
);
assert.equal(decoded.trim(), 'OK');
assert.equal(
  cliCall(
    api,
    tx.multisig.cancelAsMulti(
      2,
      [address],
      { height: 10, index: 3 },
      '0x' + 'ab'.repeat(32),
    ),
  ).call,
  'Multisig.cancel_as_multi',
);
assert.equal(
  cliJson({ value: 'shell\'$(secret)"', none: null }),
  JSON.stringify({ value: 'shell\'$(secret)"', none: null }),
);
assert.throws(() => cliJson(undefined), /Unsupported/);
console.log(
  'PASS external full-call JSON preserves nested calls, enum names and arbitrary-precision integers',
);

// Exercise the public handoff lifecycle without signing or sending a transaction.
const { externalApproval } = await import('../lib/chain');
const { blake2AsHex, encodeAddress } = await import('@polkadot/util-crypto');
const member = encodeAddress(new Uint8Array(32).fill(1), 42);
const peer = encodeAddress(new Uint8Array(32).fill(2), 42);
const account = {
  id: crypto.randomUUID(),
  name: 'PQ',
  network: 'finney' as const,
  mode: 'legacy' as const,
  threshold: 2,
  signers: [
    { name: 'A', address: member, scheme: 'mldsa65' as const },
    { name: 'B', address: peer, scheme: 'mldsa65' as const },
  ],
};
const proposal = {
  id: crypto.randomUUID(),
  accountId: account.id,
  title: 'Test',
  operations: [{ kind: 'custom' as const, callHex: inner.toHex() }],
  callHex: inner.toHex(),
  callHash: blake2AsHex(inner.toU8a()),
  genesisHash: '0x' + 'aa'.repeat(32),
  specVersion: 498,
  status: 'proposed' as const,
  createdAt: new Date().toISOString(),
  external: true,
  openingTimepoint: { height: 10, index: 3 },
};
const when = registry.createType('Timepoint', { height: 10, index: 3 });
let pending: unknown = { when, approvals: [member], depositor: member };
const wrap = (method: typeof inner) => ({
  method,
  paymentInfo: async () => ({ weight: { refTime: 100, proofSize: 0 } }),
});
const calls = Object.assign(
  (call: typeof inner) => wrap(call),
  Object.fromEntries(
    Object.entries(tx).map(([section, methods]) => [
      section,
      Object.fromEntries(
        Object.entries(methods).map(([name, fn]) => [
          name,
          (...args: unknown[]) => wrap(fn(...args)),
        ]),
      ),
    ]),
  ),
);
const mock = {
  registry,
  runtimeMetadata: metadata,
  tx: calls,
  genesisHash: { toHex: () => proposal.genesisHash },
  runtimeVersion: { specVersion: { toNumber: () => 498 } },
  query: {
    multisig: {
      multisigs: async () => ({ isSome: !!pending, unwrap: () => pending }),
    },
  },
} as unknown as Chain;
const full = await externalApproval(mock, account, proposal, member);
assert.equal(full.call, 'Multisig.as_multi');
assert.deepEqual(full.offlineHandoff, {
  format: 'tensor-safe/pq-handoff/1',
  network: account.network,
  genesisHash: proposal.genesisHash,
  signer: member,
  callHex: full.callHex,
  callHash: full.callHash,
  specVersion: proposal.specVersion,
});
assert(full.command.includes(`--expected-call-hash ${full.callHash}`));
assert(!full.command.includes('<your-wallet>'));
assert.equal(
  (await externalApproval(mock, account, proposal, member, true)).call,
  'Multisig.cancel_as_multi',
);
await assert.rejects(
  externalApproval(mock, account, proposal, peer, true),
  /opening depositor/,
);
await assert.rejects(
  externalApproval(
    mock,
    account,
    { ...proposal, openingTimepoint: { height: 11, index: 3 } },
    member,
  ),
  /instance/,
);
await assert.rejects(
  externalApproval(mock, account, { ...proposal, status: 'cancelled' }, member),
  /no longer pending/,
);
pending = null;
await assert.rejects(
  externalApproval(mock, account, proposal, member, true),
  /instance/,
);
console.log(
  'PASS PQ full-call execution, cancellation authority and stale proposal rejection',
);

const { vaultFrame, verifyOfflineSignature } = await import('../lib/offline');
const { Keyring } = await import('@polkadot/keyring');
const { cryptoWaitReady, blake2AsU8a } = await import('@polkadot/util-crypto');
const { u8aToHex, u8aConcat } = await import('@polkadot/util');
await cryptoWaitReady();
for (const scheme of ['sr25519', 'ed25519'] as const) {
  const pair = new Keyring({ type: scheme }).addFromSeed(
    new Uint8Array(32).fill(9),
  );
  const tag = scheme === 'sr25519' ? 1 : 0;
  for (const size of [64, 300]) {
    const payload = new Uint8Array(size).fill(7);
    const sig = pair.sign(size > 256 ? blake2AsU8a(payload) : payload);
    const typed = u8aToHex(u8aConcat(new Uint8Array([tag]), sig));
    assert.equal(
      verifyOfflineSignature(payload, u8aToHex(sig), pair.address, scheme),
      typed,
    );
    assert.equal(
      verifyOfflineSignature(payload, typed, pair.address, scheme),
      typed,
    );
    assert.throws(
      () =>
        verifyOfflineSignature(
          payload,
          u8aToHex(u8aConcat(new Uint8Array([1 - tag]), sig)),
          pair.address,
          scheme,
        ),
      /Signature type/,
    );
    assert.throws(
      () =>
        verifyOfflineSignature(
          new Uint8Array(size).fill(8),
          typed,
          pair.address,
          scheme,
        ),
      /does not match/,
    );
    const frame = vaultFrame(
      pair.address,
      proposal.genesisHash,
      payload,
      scheme,
    );
    assert.deepEqual(frame.slice(0, 3), new Uint8Array([0x53, tag, 6]));
    assert.deepEqual(frame.slice(3, 35), pair.publicKey);
    assert.deepEqual(frame.slice(35, -32), payload);
    assert.equal(u8aToHex(frame.slice(-32)), proposal.genesisHash);
  }
}
console.log(
  'PASS sr25519/ed25519 Vault frames, typed/raw signatures, long payloads and mismatch rejection',
);

const { reconcile } = await import('../lib/chain');
const { accountAddress } = await import('../lib/domain');
const scalar = (value: string) => ({
  toString: () => value,
  toHex: () => value,
});
function evidence(
  method: typeof inner,
  name: string,
  data: unknown[],
  success = true,
) {
  const events = [
    { section: 'multisig', method: name, data },
    ...(success
      ? [{ section: 'system', method: 'ExtrinsicSuccess', data: [] }]
      : []),
  ].map((event) => ({
    event,
    phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => 0 } },
  }));
  return {
    genesisHash: mock.genesisHash,
    rpc: {
      chain: {
        getHeader: async () => ({ number: { toNumber: () => 100 } }),
        getFinalizedHead: async () => 'block',
        getBlockHash: async () => scalar('block'),
        getBlock: async () => ({
          block: {
            extrinsics: [
              {
                hash: scalar('tx'),
                isSigned: true,
                signer: {
                  isRaw: true,
                  toString: () => {
                    throw Error('Native PQ proof is not SS58');
                  },
                },
                method,
              },
            ],
          },
        }),
      },
    },
    at: async () => ({
      registry,
      tx: calls,
      query: { system: { events: async () => events } },
    }),
  } as unknown as Chain;
}
const nativeCall = tx.utility.batchAll([
  inner,
  tx.system.remarkWithEvent(
    '0x' + Buffer.from(`TensorSafe:${proposal.id}`).toString('hex'),
  ),
]);
const native = {
  ...proposal,
  external: undefined,
  openingTimepoint: undefined,
  callHex: nativeCall.toHex(),
  callHash: blake2AsHex(nativeCall.toU8a()),
};
const start = tx.multisig.asMulti(2, [peer], null, nativeCall, {
  refTime: 100,
  proofSize: 0,
});
const startData = [
  scalar(member),
  scalar(accountAddress(account)),
  scalar(native.callHash),
];
const opened = await reconcile(
  evidence(start, 'NewMultisig', startData),
  account,
  native,
  'block',
  'tx',
);
assert.equal(opened.outcome, 'approved');
assert('openingTimepoint' in opened);
assert.deepEqual(opened.openingTimepoint, { height: 100, index: 0 });
const continueCall = tx.multisig.asMulti(2, [peer], when, inner, {
  refTime: 100,
  proofSize: 0,
});
const eventData = [
  scalar(member),
  when,
  scalar(accountAddress(account)),
  scalar(proposal.callHash),
];
assert.equal(
  (
    await reconcile(
      evidence(continueCall, 'MultisigApproval', eventData),
      account,
      proposal,
      'block',
      'tx',
    )
  ).outcome,
  'approved',
);
const cancelCall = tx.multisig.cancelAsMulti(
  2,
  [peer],
  when,
  proposal.callHash,
);
assert.equal(
  (
    await reconcile(
      evidence(cancelCall, 'MultisigCancelled', eventData),
      account,
      proposal,
      'block',
      'tx',
    )
  ).outcome,
  'cancelled',
);
await assert.rejects(
  reconcile(
    evidence(start, 'NewMultisig', startData, false),
    account,
    native,
    'block',
    'tx',
  ),
  /successful/,
);
await assert.rejects(
  reconcile(
    evidence(start, 'NewMultisig', startData),
    account,
    { ...native, id: 'non-unique' },
    'block',
    'tx',
  ),
  /uniquely/,
);
await assert.rejects(
  reconcile(
    evidence(continueCall, 'MultisigCancelled', eventData),
    account,
    proposal,
    'block',
    'tx',
  ),
  /exact direct/,
);
await assert.rejects(
  reconcile(
    evidence(
      tx.multisig.asMulti(3, [peer], when, inner, {
        refTime: 100,
        proofSize: 0,
      }),
      'MultisigApproval',
      eventData,
    ),
    account,
    proposal,
    'block',
    'tx',
  ),
  /bytes differ/,
);
await assert.rejects(
  reconcile(
    evidence(continueCall, 'MultisigApproval', [
      scalar(peer),
      ...eventData.slice(1),
    ]),
    account,
    proposal,
    'block',
    'tx',
  ),
  /bytes differ/,
);
await assert.rejects(
  reconcile(
    evidence(start, 'NewMultisig', startData),
    account,
    { ...native, openingTimepoint: { height: 90, index: 2 } },
    'block',
    'tx',
  ),
  /No multisig outcome/,
);
console.log(
  'PASS external opening, approval and cancellation reconciliation; exact signed call and event binding',
);
