import {
  changeRemark,
  parseChange,
  payloadHash,
  type Attestation,
} from './auth';
import { type Chain } from './chain';
import { verifyRemark } from './remark';
import { NETWORKS, type Workspace } from './domain';

// Positive verification is tied to the complete immutable receipt. Never trust
// an ID supplied by the browser or stored alongside the workspace record.
const verified = new Map<string, Awaited<ReturnType<typeof verifyRemark>>>();
export function receiptNetwork(a: Attestation) {
  return parseChange(a.message)?.network === 'test' ? 'test' : 'finney';
}
export async function verifyChangeReceipt(api: Chain, a: Attestation) {
  if (!('remark' in a)) throw Error('Expected a finalized change approval');
  const network = receiptNetwork(a);
  if (api.genesisHash.toHex() !== NETWORKS[network].genesis)
    throw Error('Wrong approval network');
  const id = payloadHash(a);
  let receipt = verified.get(id);
  if (!receipt) {
    const { blockHash, extrinsicIndex } = a.remark;
    receipt = await verifyRemark(
      api,
      blockHash,
      extrinsicIndex,
      a.signer,
      changeRemark(a.message),
      network,
    );
    if (verified.size >= 2048) verified.delete(verified.keys().next().value!);
    verified.set(id, receipt);
  }
  return receipt;
}
export function chainAttestations(workspace: Workspace) {
  return [
    ...workspace.accounts,
    ...workspace.contacts,
    ...workspace.agreements,
    ...workspace.agreements.flatMap((a) => a.revisions),
  ].flatMap((record) =>
    record.attestation && 'remark' in record.attestation
      ? [record.attestation]
      : [],
  );
}
export async function verifyWorkspaceReceipts(
  records: Attestation[],
  api: (network: keyof typeof NETWORKS) => Promise<Chain>,
) {
  const ids = new Set<string>();
  if (!records.length) return ids;

  for (const a of records) {
    if (!parseChange(a.message)) continue;
    await verifyChangeReceipt(await api(receiptNetwork(a)), a);
    ids.add(payloadHash(a));
  }
  return ids;
}
