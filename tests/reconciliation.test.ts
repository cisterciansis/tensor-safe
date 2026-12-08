import assert from 'node:assert/strict';
import { reconcile, type Chain } from '../lib/chain';
import { accountAddress, type Account, type Proposal } from '../lib/domain';
import { encodeAddress } from '@polkadot/util-crypto';
const a = encodeAddress(new Uint8Array(32).fill(1)),
  b = encodeAddress(new Uint8Array(32).fill(2));
const account: Account = {
  id: 'a',
  name: 't',
  network: 'test',
  threshold: 2,
  signers: [
    { name: 'a', address: a },
    { name: 'b', address: b },
  ],
};
const p: Proposal = {
  id: 'p',
  accountId: 'a',
  title: 'p',
  operations: [],
  callHex: '0x0102',
  callHash: 'hash',
  genesisHash: 'genesis',
  specVersion: 1,
  createdAt: '',
  status: 'proposed',
};
const scalar = (value: string) => ({
  toString: () => value,
  toHex: () => value,
});
const event = (section: string, method: string, data: unknown[] = []) => ({
  phase: { isApplyExtrinsic: true, asApplyExtrinsic: { toNumber: () => 0 } },
  event: { section, method, data },
});
const timepoint = (height: number, index: number) => ({
  height: { toNumber: () => height },
  index: { toNumber: () => index },
});
const executed = (ok: boolean, hash = 'hash', when = timepoint(90, 2)) =>
  event('multisig', 'MultisigExecuted', [
    scalar(a),
    when,
    scalar(accountAddress(account)),
    scalar(hash),
    { isOk: ok },
  ]);
function chain(events: unknown[], final = 100, preimage = '0x0102'): Chain {
  return {
    genesisHash: scalar('genesis'),
    rpc: {
      chain: {
        getHeader: async (hash: string) => ({
          number: { toNumber: () => (hash === 'final' ? final : 100) },
        }),
        getFinalizedHead: async () => 'final',
        getBlockHash: async () => scalar('block'),
        getBlock: async () => ({
          block: {
            extrinsics: [
              {
                hash: scalar('tx'),
                method: {
                  section: 'multisig',
                  method: 'asMulti',
                  args: [0, 0, 0, scalar(preimage)],
                },
              },
            ],
          },
        }),
      },
    },
    at: async () => ({ query: { system: { events: async () => events } } }),
  } as unknown as Chain;
}
assert.equal(
  (await reconcile(chain([executed(true)]), account, p, 'block', 'tx')).outcome,
  'executed',
);
assert.equal(
  (await reconcile(chain([executed(false)]), account, p, 'block', 'tx'))
    .outcome,
  'failed',
);
await assert.rejects(() =>
  reconcile(chain([executed(true, 'wrong')]), account, p, 'block', 'tx'),
);
await assert.rejects(() =>
  reconcile(chain([executed(true)], 99), account, p, 'block', 'tx'),
);
await assert.rejects(() =>
  reconcile(chain([executed(true)], 100, 'wrong'), account, p, 'block', 'tx'),
);
await assert.rejects(() =>
  reconcile(
    chain([event('system', 'ExtrinsicFailed')]),
    account,
    p,
    'block',
    'tx',
  ),
);
const reserved = {
  ...p,
  attempt: { hash: 'tx', signer: a, expires: 128, nonce: '0' },
};
assert.equal(
  (
    await reconcile(
      chain([event('system', 'ExtrinsicFailed')]),
      account,
      reserved,
      'block',
      'tx',
    )
  ).outcome,
  'rejected',
);
assert.equal(
  (
    await reconcile(
      chain([
        event('multisig', 'MultisigApproval', [
          scalar(a),
          timepoint(90, 2),
          scalar(accountAddress(account)),
          scalar('hash'),
        ]),
      ]),
      account,
      reserved,
      'block',
      'tx',
    )
  ).outcome,
  'approved',
);
await assert.rejects(() =>
  reconcile(
    chain([executed(true), event('proxy', 'ProxyExecuted', [{ isOk: false }])]),
    account,
    p,
    'block',
    'tx',
  ),
);
const imported: Proposal = {
  ...p,
  external: true,
  openingTimepoint: { height: 90, index: 2 },
};
assert.equal(
  (await reconcile(chain([executed(true)]), account, imported, 'block', 'tx'))
    .outcome,
  'executed',
);
for (const ok of [true, false]) {
  for (const when of [timepoint(89, 2), timepoint(90, 1)]) {
    await assert.rejects(
      () =>
        reconcile(
          chain([executed(ok, 'hash', when)]),
          account,
          imported,
          'block',
          'tx',
        ),
      /No multisig outcome/,
    );
  }
}
const legacyImport = { ...p, external: true };
await assert.rejects(
  () =>
    reconcile(chain([executed(true)]), account, legacyImport, 'block', 'tx'),
  /no opening timepoint/,
);
// Legacy reserved attempts remain recoverable because their exact tx hash is pinned.
assert.equal(
  (
    await reconcile(
      chain([executed(true)]),
      account,
      { ...reserved, external: true },
      'block',
      'tx',
    )
  ).outcome,
  'executed',
);
const cancelled = (when: ReturnType<typeof timepoint>) =>
  event('multisig', 'MultisigCancelled', [
    scalar(a),
    when,
    scalar(accountAddress(account)),
    scalar('hash'),
  ]);
await assert.rejects(
  () =>
    reconcile(
      chain([cancelled(timepoint(89, 2))]),
      account,
      { ...imported, attempt: reserved.attempt },
      'block',
      'tx',
    ),
  /No multisig outcome/,
);
assert.equal(
  (
    await reconcile(
      chain([cancelled(timepoint(90, 2))]),
      account,
      { ...imported, attempt: reserved.attempt },
      'block',
      'tx',
    )
  ).outcome,
  'cancelled',
);
await assert.rejects(
  () =>
    reconcile(
      chain([
        event('multisig', 'MultisigApproval', [
          scalar(a),
          timepoint(89, 2),
          scalar(accountAddress(account)),
          scalar('hash'),
        ]),
      ]),
      account,
      { ...imported, attempt: reserved.attempt },
      'block',
      'tx',
    ),
  /No multisig outcome/,
);
console.log(
  'PASS finalized exact-call/timepoint matching, legacy import safety, nested dispatch, and approval-versus-payment',
);
