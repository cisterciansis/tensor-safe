import type { EventRecord } from '@polkadot/types/interfaces';
import { blake2AsHex } from '@polkadot/util-crypto';
import { hexToU8a } from '@polkadot/util';
import { z } from 'zod';
import type { Chain } from './chain';
import {
  NETWORKS,
  accountKey,
  addressSchema,
  blockSchema,
  hashSchema,
} from './domain';

// Verified against subtensor v498 sdk/python/bittensor/cli/call.py and main.py.
export const remarkCommand =
  'btcli --network finney --wallet YOUR_WALLET --no-mev-shield call System.remark_with_event --args-file tensor-safe-remark.json';
export function remarkArguments(remarkHex: string) {
  z.string()
    .regex(/^0x(?:[0-9a-f]{2}){1,4096}$/)
    .parse(remarkHex);
  return { remark: remarkHex };
}

/** Runtime-authorized direct remarks only: wrappers never prove login authority. */
export async function verifyRemark(
  api: Chain,
  blockHash: string,
  extrinsicIndex: number,
  address: string,
  remarkHex: string,
  network: 'finney' | 'test' = 'finney',
) {
  hashSchema.parse(blockHash);
  blockSchema.parse(extrinsicIndex);
  address = addressSchema.parse(address);
  z.string()
    .regex(/^0x(?:[0-9a-f]{2}){1,4096}$/)
    .parse(remarkHex);
  if (api.genesisHash.toHex() !== NETWORKS[network].genesis)
    throw Error('Wrong sign-in network');
  const [header, finalized] = await Promise.all([
    api.rpc.chain.getHeader(blockHash),
    api.rpc.chain.getFinalizedHead(),
  ]);
  const finalHeader = await api.rpc.chain.getHeader(finalized);
  const height = blockSchema.parse(header.number.toNumber());
  if (
    height > finalHeader.number.toNumber() ||
    (await api.rpc.chain.getBlockHash(height)).toHex() !== blockHash
  )
    throw Error('Sign-in proof must be canonical and finalized');
  const [block, at] = await Promise.all([
    api.rpc.chain.getBlock(blockHash),
    api.at(blockHash),
  ]);
  const tx = block.block.extrinsics[extrinsicIndex];
  // Native PQ transactions may encode a proof in MultiAddress::Raw. The
  // runtime's Remarked sender is the authoritative ensure_signed origin.
  if (
    !tx ||
    !tx.isSigned ||
    tx.method.section !== 'system' ||
    tx.method.method !== 'remarkWithEvent' ||
    tx.method.args.length !== 1 ||
    tx.method.args[0].toHex() !== remarkHex
  )
    throw Error(
      'Sign-in proof must be the exact direct remark from this account',
    );
  const records = await at.query.system.events();
  const events = Array.from(records as unknown as Iterable<EventRecord>)
    .filter(
      (r) =>
        r.phase.isApplyExtrinsic &&
        r.phase.asApplyExtrinsic.toNumber() === extrinsicIndex,
    )
    .map((r) => r.event);
  const remarked = events.filter(
    (e) => e.section === 'system' && e.method === 'Remarked',
  );
  if (
    events.some(
      (e) => e.section === 'system' && e.method === 'ExtrinsicFailed',
    ) ||
    events.filter(
      (e) => e.section === 'system' && e.method === 'ExtrinsicSuccess',
    ).length !== 1 ||
    remarked.length !== 1 ||
    remarked[0].data.length !== 2 ||
    accountKey(remarked[0].data[0].toString()) !== accountKey(address) ||
    remarked[0].data[1].toHex() !== blake2AsHex(hexToU8a(remarkHex))
  )
    throw Error(
      'Finalized remark event does not prove this account and challenge',
    );
  return {
    genesisHash: api.genesisHash.toHex(),
    blockHash,
    blockNumber: height,
    extrinsicIndex,
    extrinsicHash: tx.hash.toHex(),
  };
}
