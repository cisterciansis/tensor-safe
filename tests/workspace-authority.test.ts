import assert from 'node:assert/strict';
import { authorityAt, proofAuthority } from '../server/workspace-authority';
import type { Chain } from '../lib/chain';
import {
  checkAttestation,
  changeMessage,
  changeRemark,
  payloadHash,
} from '../lib/auth';

const address = 'example';
const none = { isSome: false };
function storage(tag?: string, descriptor = tag) {
  return async (who: string) => {
    assert.equal(who, address);
    return tag
      ? {
          isSome: true,
          toHex: () => tag,
          unwrap: () => ({ descriptor: { toHex: () => descriptor } }),
        }
      : none;
  };
}
function snapshot(key?: string, frozen: unknown = false, rotating?: string) {
  return {
    registry: { signedExtensions: ['CheckPqBinding'] },
    query: {
      pqKeys: {
        ecFrozen: async () => ({ toJSON: () => frozen }),
        pqKeyOf: storage(key),
        pqCommitmentOf: storage(),
      },
      hashedAccounts: {
        accounts: storage(),
        mlDsaAccounts: storage(rotating, '0xfeed'),
      },
    },
  };
}
const native = snapshot(undefined, false, '0x11');
const current = snapshot('0xabba');
const snapshots: Record<string, unknown> = {
  baseline: snapshot(),
  bound: current,
  other: snapshot('0xdead'),
  freeze: snapshot(undefined, true),
  native,
  rotated: snapshot(undefined, false, '0x12'),
  malformed: snapshot(undefined, null),
  missing: { registry: { signedExtensions: ['CheckPqBinding'] }, query: {} },
};
const version = { specName: 'subtensor', specVersion: 498 };
const api = {
  at: async (hash: string) => ({
    ...(snapshots[hash] as object),
    runtimeVersion: version,
  }),
  rpc: {
    state: {
      getRuntimeVersion: async (hash: string) => ({
        ...version,
        specVersion: hash === 'upgrade' ? 499 : 498,
      }),
    },
    chain: {
      getHeader: async () => ({ parentHash: { toHex: () => 'baseline' } }),
    },
  },
} as unknown as Chain;
assert.equal(await authorityAt(api, 'baseline', address), 'classical');
for (const hash of ['bound', 'freeze', 'native'])
  assert.notEqual(await authorityAt(api, hash, address), 'classical');
assert.notEqual(
  await authorityAt(api, 'bound', address),
  await authorityAt(api, 'other', address),
);
assert.equal(
  await authorityAt(api, 'native', address),
  await authorityAt(api, 'rotated', address),
);
for (const hash of ['malformed', 'missing', 'upgrade'])
  await assert.rejects(authorityAt(api, hash, address));
await assert.rejects(
  proofAuthority(api, { blockHash: 'bound' }, address),
  /changed/,
);
const command = { action: 'addContact', contact: { name: 'A' } };
const c = {
  origin: 'https://wallet.example',
  workspace: 'workspace',
  path: '/api/workspaces/workspace',
  action: command.action,
  summary: 'Add contact',
  network: 'any' as const,
  signer: address,
  payload: payloadHash(command),
  nonce: 'a'.repeat(32),
  issuedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2026-01-01T00:01:00Z',
};
const attestation = {
  signer: address,
  message: changeMessage(c),
  remark: { blockHash: '0x' + 'ee'.repeat(32), extrinsicIndex: 0 },
};
const ctx = { ...c, command, signers: [address] };
assert.equal(checkAttestation(attestation, ctx), false);
const checked = {
  ...ctx,
  verifiedRemarks: new Set([payloadHash(attestation)]),
};
assert.equal(checkAttestation(attestation, checked), true);
assert.equal(
  checkAttestation(attestation, {
    ...checked,
    command: { ...command, contact: { name: 'B' } },
  }),
  false,
);
assert.equal(
  checkAttestation(
    { ...attestation, remark: { ...attestation.remark, extrinsicIndex: 1 } },
    checked,
  ),
  false,
);
assert.notEqual(
  changeRemark(changeMessage({ ...c, network: 'test' })),
  changeRemark(attestation.message),
);
console.log(
  'PASS workspace wallet authority, rotation, proof-block cutover and scoped change receipts',
);
