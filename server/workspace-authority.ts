// Workspace identities are anchored to Finney. A testnet key binding cannot
// change mainnet workspace ownership. Network-specific attestations also
// check the funding network before accepting a new classical signature.
import { createHash } from 'node:crypto';
import { connect, type Chain } from '@/lib/chain';
import { NETWORKS } from '@/lib/domain';

type Network = keyof typeof NETWORKS;
const connections = new Map<Network, Promise<Chain>>();
export function authorityChain(network: Network): Promise<Chain> {
  const existing = connections.get(network);
  if (existing) return existing;
  const opening = connect(network).catch((e) => {
    connections.delete(network);
    throw e;
  });
  connections.set(network, opening);
  return opening;
}

export const CLASSICAL = 'classical';
export async function authorityAt(api: Chain, hash: string, address: string) {
  // api.at decodes a block using its execution (parent) runtime. Avoid
  // interpreting post-upgrade storage using the previous runtime's layout.
  const [at, post] = await Promise.all([
    api.at(hash),
    api.rpc.state.getRuntimeVersion(hash),
  ]);
  if (
    at.runtimeVersion.specName.toString() !== post.specName.toString() ||
    at.runtimeVersion.specVersion.toString() !== post.specVersion.toString()
  )
    throw Error(
      'Runtime changed in this block. Retry at the next finalized block.',
    );
  const pq = at.query.pqKeys;
  const hashed = at.query.hashedAccounts;
  if (
    !!pq !== at.registry.signedExtensions.includes('CheckPqBinding') ||
    (pq && (!pq.ecFrozen || !pq.pqKeyOf || !pq.pqCommitmentOf)) ||
    (hashed && (!hashed.accounts || !hashed.mlDsaAccounts))
  )
    throw Error('Unrecognized wallet authority metadata');

  // A native hashed account keeps its immutable descriptor across normal
  // spending-key rotations. Rotating while approving a change must not revoke
  // the session that needs to submit that very change.
  const [frozen, key, commitment, legacy, native] = await Promise.all([
    pq ? pq.ecFrozen().then((v) => v.toJSON()) : false,
    pq ? pq.pqKeyOf(address) : null,
    pq ? pq.pqCommitmentOf(address) : null,
    hashed ? hashed.accounts(address) : null,
    hashed ? hashed.mlDsaAccounts(address) : null,
  ]);
  if (typeof frozen !== 'boolean') throw Error('Invalid wallet freeze state');
  const fields = [key, commitment, legacy, native].map((v, index) => {
    if (!v) return null;
    if (!('isSome' in v) || typeof v.isSome !== 'boolean')
      throw Error('Invalid wallet authority state');
    if (!v.isSome) return null;
    let hex: string = v.toHex();
    if (index >= 2) {
      const record = (
        v as unknown as { unwrap(): { descriptor?: { toHex(): string } } }
      ).unwrap();
      hex = record.descriptor?.toHex() ?? '';
    }
    if (!/^0x(?:[a-f0-9]{2})+$/.test(hex) || hex.length > 20_000)
      throw Error('Invalid wallet authority bytes');
    return hex;
  });
  if (!frozen && fields.every((v) => v === null)) return CLASSICAL;
  return createHash('sha256')
    .update(JSON.stringify([frozen, ...fields]))
    .digest('hex');
}

// Installed only by the isolated HTTP test entry point. There is no request,
// environment or configuration switch that bypasses the production policy.
export let readAuthority = workspaceAuthority;
export function setAuthorityReader(reader: typeof workspaceAuthority) {
  readAuthority = reader;
}
export async function proofAuthority(
  api: Chain,
  receipt: { blockHash: string },
  address: string,
) {
  const current = await authorityAt(api, receipt.blockHash, address);
  const header = await api.rpc.chain.getHeader(receipt.blockHash);
  if (current !== (await authorityAt(api, header.parentHash.toHex(), address)))
    throw Error(
      'Wallet authority changed during the proof block. Create a fresh proof.',
    );
  return current;
}
export async function workspaceAuthority(
  address: string,
  network: Network = 'finney',
) {
  const api = await authorityChain(network);
  const head = await api.rpc.chain.getFinalizedHead();
  const at = await api.at(head);
  const timestamp = Number((await at.query.timestamp.now()).toString());
  const lag = Date.now() - timestamp;
  if (!Number.isSafeInteger(timestamp) || lag < -60_000 || lag > 180_000)
    throw Error('Finalized wallet state is stale');
  return authorityAt(api, head.toHex(), address);
}
