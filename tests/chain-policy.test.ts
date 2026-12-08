import assert from 'node:assert/strict';
import { assertClassicalOrigin, type Chain } from '../lib/chain';

const signer = 'outer-signing-member';
const finalized = 'finalized-checkpoint';
const reads: string[] = [];
function policy(frozen: unknown = false, keySize = 0, commitmentSize = 0) {
  const size = (kind: string, value: number) => async (address: string) => {
    assert.equal(address, signer);
    reads.push(kind);
    return { isZero: () => value === 0 };
  };
  return {
    ecFrozen: async () => ({ toJSON: () => frozen }),
    pqKeyOf: { size: size('key', keySize) },
    pqCommitmentOf: { size: size('commitment', commitmentSize) },
  };
}
function chain(
  pqKeys?: unknown,
  signedExtensions: string[] = pqKeys ? ['CheckPqBinding'] : [],
) {
  return {
    rpc: { chain: { getFinalizedHead: async () => finalized } },
    at: async (hash: string) => {
      assert.equal(hash, finalized);
      return { query: { pqKeys }, registry: { signedExtensions } };
    },
    // Conflicting latest-state data must never override the finalized policy.
    query: { pqKeys: policy(true, 1, 1) },
  } as unknown as Chain;
}

await assertClassicalOrigin(chain(), signer);
await assertClassicalOrigin(chain(policy(), ['CheckPqBinding']), signer);
assert.deepEqual(reads, ['key', 'commitment']);

await assert.rejects(
  assertClassicalOrigin(chain(undefined, ['CheckPqBinding']), signer),
  /Unsupported PQ policy metadata/,
);
await assert.rejects(
  assertClassicalOrigin(chain(policy(), []), signer),
  /Unsupported PQ policy metadata/,
);
for (const missing of ['ecFrozen', 'pqKeyOf', 'pqCommitmentOf'] as const) {
  const incomplete = { ...policy(), [missing]: undefined };
  await assert.rejects(
    assertClassicalOrigin(chain(incomplete), signer),
    /Unsupported PQ policy metadata/,
  );
}
for (const denied of [
  policy(true),
  policy(false, 1),
  policy(false, 0, 1),
  policy(null),
  policy('false'),
  policy(0),
]) {
  await assert.rejects(
    assertClassicalOrigin(chain(denied), signer),
    /Classical signing is unavailable/,
  );
}

const unavailable = async () => {
  throw Error('RPC unavailable');
};
for (const failure of [
  { ...policy(), ecFrozen: unavailable },
  { ...policy(), pqKeyOf: { size: unavailable } },
  { ...policy(), pqCommitmentOf: { size: unavailable } },
]) {
  await assert.rejects(
    assertClassicalOrigin(chain(failure), signer),
    /RPC unavailable/,
  );
}
const missingSnapshot = chain();
missingSnapshot.at = unavailable;
await assert.rejects(
  assertClassicalOrigin(missingSnapshot, signer),
  /RPC unavailable/,
);

console.log(
  'PASS finalized classical signer policy, PQ bindings, freeze and unavailable state',
);
