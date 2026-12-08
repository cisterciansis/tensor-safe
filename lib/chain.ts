import { cliCall, cliJson } from './external-signing';
import { controls } from './controls';
import type { Enum } from '@polkadot/types-codec';
import type {
  AccountInfo,
  Call,
  Multisig,
  EventRecord,
  Event,
  DispatchError,
} from '@polkadot/types/interfaces';
import type { Option, Vec, Result, Null } from '@polkadot/types';
import { ApiPromise, HttpProvider, WsProvider } from '@polkadot/api';
import type { SubmittableExtrinsic } from '@polkadot/api/types';
import { blake2AsHex } from '@polkadot/util-crypto';
import { hexToU8a, stringToHex } from '@polkadot/util';
import {
  NETWORKS,
  accountAddress,
  accountKey,
  type Account,
  type Operation,
  type Proposal,
} from './domain';
import { accountId, browserSignable } from './wallets';
export type Chain = ApiPromise;
type Endpoints = Record<Account['network'], { ws: string; http: string }>;
let rpc: Endpoints = { finney: NETWORKS.finney, test: NETWORKS.test };
/** Operator endpoints, validated by lib/rpc.ts; connect() still pins genesis. */
export function setRpc(endpoints: Endpoints) {
  rpc = endpoints;
}
export async function connect(network: Account['network'], http = false) {
  const provider = http
    ? new HttpProvider(rpc[network].http)
    : new WsProvider(rpc[network].ws, 1000);
  const api = new ApiPromise({
    provider,
    noInitWarn: true,
    initWasm: false,
    throwOnConnect: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      api.isReadyOrError,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error('RPC connection timed out. Try again.')),
          60000,
        );
      }),
    ]);
  } catch (error) {
    await api.disconnect();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  if (api.genesisHash.toHex() !== NETWORKS[network].genesis) {
    await api.disconnect();
    throw Error('RPC genesis does not match the selected network');
  }
  return api;
}
export function callFor(
  api: Chain,
  op: Operation,
): SubmittableExtrinsic<'promise'> {
  const sub = api.tx.subtensorModule;
  switch (op.kind) {
    case 'children':
      return api.tx.subtensorModule.setChildren(
        op.hotkey,
        op.netuid,
        op.children.map((c) => [c.proportion, c.address]),
      );
    case 'control': {
      const config = controls[op.action];
      config.schema.parse(op.args);
      const call = api.tx[config.section]?.[config.method];
      if (!call)
        throw Error('This action is unavailable in the selected runtime');
      const args =
        op.action === 'subnetIdentity'
          ? [op.args[0], ...op.args.slice(1).map((v) => stringToHex(String(v)))]
          : op.action === 'validatorIdentity'
            ? op.args.map((v) => stringToHex(String(v)))
            : op.args;
      return call(...args);
    }
    case 'transfer':
      return api.tx.balances.transferKeepAlive(op.to, op.amount);
    case 'alpha':
      return sub.transferStake(
        op.to,
        op.hotkey,
        op.netuid,
        op.netuid,
        op.amount,
      );
    case 'stake':
      return sub.addStakeLimit(
        op.hotkey,
        op.netuid,
        op.amount,
        op.limitPrice,
        false,
      );
    case 'unstake':
      return sub.removeStakeLimit(
        op.hotkey,
        op.netuid,
        op.amount,
        op.limitPrice,
        false,
      );
    case 'addProxy': {
      // Preserve historical grants for removal, but never create an unsupported grant.
      const type = api.tx.proxy.addProxy.meta.args[1].type.toString();
      const variants = api.registry.createType<Enum>(type).defKeys;
      if (!variants.includes(op.proxyType) || op.proxyType === 'RootWeights')
        throw Error(
          'This proxy type cannot be granted on the selected runtime',
        );
      return api.tx.proxy.addProxy(op.delegate, op.proxyType, op.delay);
    }
    case 'removeProxy':
      return api.tx.proxy.removeProxy(op.delegate, op.proxyType, op.delay);
    case 'rejectAnnouncement':
      return api.tx.proxy.rejectAnnouncement(op.delegate, op.callHash);
    case 'removeProxies':
      return api.tx.proxy.removeProxies();
    case 'custom': {
      const call = api.registry.createType('Call', op.callHex);
      // Inspect runtime-decoded calls, including utility batches and proxy wrappers.
      // Opaque hashes cannot be decoded here and still require independent review.
      if (api.tx.pqKeys && containsPqCall(call.toHuman()))
        throw Error(
          'PQ key migration requires a dedicated custody review. Use the official migration tooling.',
        );
      return api.tx(call);
    }
  }
}
function containsPqCall(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  if ('section' in value && value.section === 'pqKeys' && 'method' in value)
    return true;
  return Object.values(value).some(containsPqCall);
}

export function buildCall(
  api: Chain,
  operations: Operation[],
  reference?: string,
) {
  const calls = operations.map((o) => callFor(api, o));
  if (reference)
    calls.push(
      api.tx.system.remarkWithEvent(stringToHex(`TensorSafe:${reference}`)),
    );
  return calls.length === 1 ? calls[0] : api.tx.utility.batchAll(calls);
}
export async function assertControlAuthority(
  api: Chain,
  account: Account,
  operations: Operation[],
) {
  for (const op of operations) {
    if (op.kind === 'children') {
      if (
        BigInt(
          (await api.query.subtensorModule.owner.size(op.hotkey)).toString(),
        ) === 0n ||
        accountKey(
          (await api.query.subtensorModule.owner(op.hotkey)).toString(),
        ) !== accountKey(accountAddress(account))
      )
        throw Error('This account does not own the parent validator hotkey');
      continue;
    }
    if (op.kind !== 'control') continue;
    const config = controls[op.action];
    config.schema.parse(op.args);
    const sub = api.query.subtensorModule;
    const address = accountAddress(account);
    const subnetIndex = config.fields.findIndex(
      (field) => field === 'Subnet ID',
    );
    if (
      subnetIndex >= 0 &&
      (await sub.networksAdded(op.args[subnetIndex])).toString() !== 'true'
    )
      throw Error('Subnet does not exist');
    if (config.authority === 'owner') {
      if (
        accountKey((await sub.subnetOwner(op.args[0])).toString()) !==
        accountKey(address)
      )
        throw Error('Choose the account that owns this subnet on-chain');
    }
    if (config.authority === 'hotkeyOwner') {
      if (
        BigInt((await sub.owner.size(op.args[0])).toString()) === 0n ||
        accountKey((await sub.owner(op.args[0])).toString()) !==
          accountKey(address)
      )
        throw Error(
          'Choose the coldkey account that owns this validator hotkey',
        );
    }
    if (op.action === 'childTake') {
      const maximum = BigInt((await sub.maxChildkeyTake()).toString());
      if (BigInt(String(op.args[2])) > maximum)
        throw Error('Child commission exceeds the current chain maximum');
    }
    if (op.action === 'increaseTake' || op.action === 'decreaseTake') {
      const current = BigInt((await sub.delegates(op.args[0])).toString());
      const value = BigInt(String(op.args[1]));
      const maximum = BigInt((await sub.maxDelegateTake()).toString());
      const minimum = BigInt((await sub.minDelegateTake()).toString());
      if (value > maximum || value < minimum)
        throw Error('Commission is outside the current chain limits');
      if (op.action === 'increaseTake' ? value <= current : value >= current)
        throw Error(
          'Commission direction no longer matches current chain state; create a fresh proposal',
        );
    }
  }
}
export async function prepareProposal(
  api: Chain,
  account: Account,
  id: string,
  title: string,
  operations: Operation[],
): Promise<Proposal> {
  await assertControlAuthority(api, account, operations);
  const tx = buildCall(api, operations, id);
  return {
    id,
    accountId: account.id,
    title,
    operations,
    callHex: tx.method.toHex(),
    callHash: blake2AsHex(tx.method.toU8a()),
    genesisHash: api.genesisHash.toHex(),
    specVersion: api.runtimeVersion.specVersion.toNumber(),
    createdAt: new Date().toISOString(),
    status: 'proposed',
  };
}
export async function assertProposal(api: Chain, p: Proposal) {
  if (api.genesisHash.toHex() !== p.genesisHash)
    throw Error('Network genesis does not match proposal');
  if (api.runtimeVersion.specVersion.toNumber() !== p.specVersion)
    throw Error(
      'Runtime upgraded: rebuild and review this proposal before signing',
    );
  if (
    blake2AsHex(hexToU8a(p.callHex)) !== p.callHash ||
    buildCall(
      api,
      p.operations,
      p.external ? undefined : p.id,
    ).method.toHex() !== p.callHex
  )
    throw Error('Proposal call does not match its immutable actions');
}
/** Classical signing policy mirrored from pallet-pq-keys::is_ec_allowed.
 * Read metadata and all policy values at one checkpoint; never infer activation from a spec number.
 */
export async function assertClassicalOrigin(api: Chain, signer: string) {
  const at = await api.at(await api.rpc.chain.getFinalizedHead());
  const pq = at.query.pqKeys;
  if (!pq) {
    if (at.registry.signedExtensions.includes('CheckPqBinding'))
      throw Error('Unsupported PQ policy metadata');
    return;
  }
  if (
    !at.registry.signedExtensions.includes('CheckPqBinding') ||
    !pq.ecFrozen ||
    !pq.pqKeyOf ||
    !pq.pqCommitmentOf
  )
    throw Error('Unsupported PQ policy metadata');
  const [freeze, key, commitment] = await Promise.all([
    pq.ecFrozen(),
    pq.pqKeyOf.size(signer),
    pq.pqCommitmentOf.size(signer),
  ]);
  if (freeze.toJSON() !== false || !key.isZero() || !commitment.isZero())
    throw Error(
      'Classical signing is unavailable for this account. Use a compatible external wallet.',
    );
}

export async function multisigCall(
  api: Chain,
  account: Account,
  p: Proposal,
  signer: string,
  cancel = false,
) {
  return prepareMultisig(api, account, p, signer, cancel, true);
}
async function prepareMultisig(
  api: Chain,
  account: Account,
  p: Proposal,
  signer: string,
  cancel: boolean,
  browser: boolean,
) {
  if (p.attempt)
    throw Error(
      'Reconcile the existing signing attempt before preparing another action',
    );
  if (p.status !== 'proposed')
    throw Error('This proposal is no longer pending');
  if (!cancel) await assertProposal(api, p);
  else if (
    api.genesisHash.toHex() !== p.genesisHash ||
    blake2AsHex(hexToU8a(p.callHex)) !== p.callHash
  )
    throw Error('Proposal network or call hash mismatch');
  const member = account.signers.find(
    (s) => accountKey(s.address) === accountKey(signer),
  );
  if (!member) throw Error('Connected signer is not an owner of this multisig');
  if (browser && !browserSignable(member.scheme, member.rotating))
    throw Error('This signer requires an external wallet');
  if (browserSignable(member.scheme, member.rotating))
    await assertClassicalOrigin(api, signer);
  if (!cancel) await assertControlAuthority(api, account, p.operations);
  const other = account.signers
    .map((s) => s.address)
    .filter((s) => accountKey(s) !== accountKey(signer))
    .sort((a, b) => accountKey(a).localeCompare(accountKey(b)));
  const stored = await api.query.multisig.multisigs(
    accountAddress(account),
    p.callHash,
  );
  // Runtime metadata owns the codec shape; this adapter is the only dynamic boundary.
  const pending = (stored as Option<Multisig>).isSome
    ? (stored as Option<Multisig>).unwrap()
    : null;
  if (
    (p.external && !p.openingTimepoint) ||
    (p.openingTimepoint && !sameOpening(p, pending?.when))
  )
    throw Error(
      'Imported proposal instance is unverified or changed. Re-import the pending call before signing',
    );
  if (cancel) {
    if (
      !pending ||
      accountKey(pending.depositor.toString()) !== accountKey(signer)
    )
      throw Error('Only the opening depositor can cancel a pending multisig');
    return (
      account.mode === 'safe'
        ? safeCalls(api).cancelAsMultiSafe
        : api.tx.multisig.cancelAsMulti
    )(account.threshold, other, pending.when, p.callHash);
  }
  if (
    pending?.approvals.some(
      (a) => accountKey(a.toString()) === accountKey(signer),
    ) &&
    pending.approvals.length < account.threshold - 1
  )
    throw Error('This signer has already approved');
  const inner = api.tx(api.registry.createType('Call', p.callHex));
  const info = await inner.paymentInfo(accountAddress(account));
  return (
    account.mode === 'safe'
      ? safeCalls(api).asMultiSafe
      : api.tx.multisig.asMulti
  )(account.threshold, other, pending?.when ?? null, p.callHex, info.weight);
}
/** Safe multisig calls, detected from runtime metadata; never falls back to legacy. */
export function safeCalls(api: Chain) {
  const m = api.tx.multisig;
  if (!m.asMultiSafe || !m.approveAsMultiSafe || !m.cancelAsMultiSafe)
    throw Error('This network does not support quantum-safe multisigs yet');
  return m;
}
/**
 * Registration state of a rotating (hashed) account on this network.
 * Multisig payments must not fund an unregistered rotating recipient.
 */
export async function hashedRegistration(api: Chain, address: string) {
  const registry = api.query.hashedAccounts;
  if (!registry?.accounts || !registry.mlDsaAccounts) return 'unsupported';
  const at = await api.at(await api.rpc.chain.getFinalizedHead());
  const id = accountId(address);
  const [v1, v2] = await Promise.all([
    at.query.hashedAccounts.accounts(id),
    at.query.hashedAccounts.mlDsaAccounts(id),
  ]);
  if ((v1 as Option<Null>).isSome || (v2 as Option<Null>).isSome)
    return 'registered';
  // Registration stays closed until governance enables hashed accounts.
  const enabled = at.query.adminUtils?.hashedAccountsEnabled;
  return enabled && (await enabled()).toString() !== 'true'
    ? 'unsupported'
    : 'unregistered';
}
/** Full-call external handoff: the final co-signer can execute without a browser wallet. */
export async function externalApproval(
  api: Chain,
  account: Account,
  p: Proposal,
  signer: string,
  cancel = false,
) {
  const tx = await prepareMultisig(api, account, p, signer, cancel, false);
  const spec = cliCall(api, tx.method);
  const hash = blake2AsHex(tx.method.toU8a());
  const filename = `tensor-safe-${hash.slice(2, 18)}.json`;
  return {
    call: spec.call,
    argsJson: cliJson(spec.args),
    filename,
    callHex: tx.method.toHex(),
    callHash: hash,
    network: account.network,
    offlineHandoff: {
      format: 'tensor-safe/pq-handoff/1',
      network: account.network,
      genesisHash: api.genesisHash.toHex(),
      signer,
      callHex: tx.method.toHex(),
      callHash: hash,
      specVersion: api.runtimeVersion.specVersion.toNumber(),
    },
    command: `btcli call ${spec.call} --args-file ${filename} --expected-call-hash ${hash} --network ${account.network} --no-mev-shield -w YOUR_WALLET`,
  };
}
export async function readAccount(api: Chain, account: Account) {
  const address = accountAddress(account);
  const hash = await api.rpc.chain.getFinalizedHead();
  const at = await api.at(hash);
  const [balance, proxies, pending, header] = await Promise.all([
    at.query.system.account(address),
    at.query.proxy.proxies(address),
    at.query.multisig.multisigs.entries(address),
    api.rpc.chain.getHeader(hash),
  ]);
  return {
    address,
    block: header.number.toNumber(),
    hash: hash.toHex(),
    genesisHash: api.genesisHash.toHex(),
    balance: (balance as AccountInfo).data.free.toString(),
    reserved: (balance as AccountInfo).data.reserved.toString(),
    frozen: (balance as AccountInfo).data.get('frozen')?.toString() ?? '0',
    proxies: proxies.toJSON(),
    pending: pending.map(([k, v]) => ({
      hash: k.args[1].toString(),
      ...(v.toJSON() as object),
    })),
    depositBase: api.consts.multisig.depositBase.toString(),
    depositFactor: api.consts.multisig.depositFactor.toString(),
  };
}
function sameOpening(p: Proposal, when?: Multisig['when']) {
  return (
    !p.openingTimepoint ||
    (!!when &&
      when.height.toNumber() === p.openingTimepoint.height &&
      when.index.toNumber() === p.openingTimepoint.index)
  );
}
export async function reconcile(
  api: Chain,
  account: Account,
  p: Proposal,
  blockHash: string,
  extrinsicHash: string,
) {
  if (api.genesisHash.toHex() !== p.genesisHash) throw Error('Wrong network');
  // A recorded attempt pins exact signed bytes; older imports without either
  // anchor must be explicitly re-imported, never matched to historical calls.
  if (p.external && !p.openingTimepoint && !p.attempt)
    throw Error(
      'Imported proposal has no opening timepoint. Re-import the pending call before reconciliation',
    );
  const [header, finalized] = await Promise.all([
    api.rpc.chain.getHeader(blockHash),
    api.rpc.chain.getFinalizedHead(),
  ]);
  const finalHeader = await api.rpc.chain.getHeader(finalized);
  if (
    header.number.toNumber() > finalHeader.number.toNumber() ||
    (await api.rpc.chain.getBlockHash(header.number.toNumber())).toHex() !==
      blockHash
  )
    throw Error('Block is not canonical and finalized');
  const block = await api.rpc.chain.getBlock(blockHash);
  const index = block.block.extrinsics.findIndex(
    (e) => e.hash.toHex() === extrinsicHash,
  );
  if (index < 0)
    throw Error('Transaction not found in supplied finalized block');
  const at = await api.at(blockHash);
  const all = await at.query.system.events();
  const events = (all as unknown as Vec<EventRecord>)
    .filter(
      (r: EventRecord) =>
        r.phase.isApplyExtrinsic &&
        r.phase.asApplyExtrinsic.toNumber() === index,
    )
    .map((r: EventRecord) => r.event);
  if (p.attempt && p.attempt.hash !== extrinsicHash)
    throw Error('Evidence does not match the reserved signing attempt');
  if (
    events.some(
      (e: Event) => e.section === 'system' && e.method === 'ExtrinsicFailed',
    )
  ) {
    if (!p.attempt)
      throw Error('Unrelated failed extrinsic cannot change a proposal');
    // A rejected approval can leave earlier approvals live. Keep the same proposal.
    return {
      outcome: 'rejected' as const,
      evidence: `${p.genesisHash}:${blockHash}:${index}`,
    };
  }
  function externalOutcome(event: Event, cancel: boolean) {
    if (
      !events.some(
        (e) => e.section === 'system' && e.method === 'ExtrinsicSuccess',
      )
    )
      throw Error('External reconciliation requires a successful extrinsic');
    if (
      blake2AsHex(hexToU8a(p.callHex)) !== p.callHash ||
      (!p.external &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          p.id,
        ))
    )
      throw Error(
        'External evidence requires a uniquely identified immutable proposal',
      );
    if (!p.external) {
      const native = at.registry.createType('Call', p.callHex);
      const calls =
        native.section === 'utility' && native.method === 'batchAll'
          ? (native.args[0] as Vec<Call>)
          : null;
      const reference = calls?.[calls.length - 1];
      if (
        !reference ||
        reference.section !== 'system' ||
        reference.method !== 'remarkWithEvent' ||
        reference.args[0].toHex() !== stringToHex(`TensorSafe:${p.id}`)
      )
        throw Error('Native proposal call lacks its unique reference');
    }
    const extrinsic = block.block.extrinsics[index];
    // Native PQ addresses can carry Raw proofs; the successful runtime event
    // identifies the authenticated multisig origin.
    const signer = event.data[0].toString();
    if (
      !extrinsic.isSigned ||
      !account.signers.some((s) => accountKey(s.address) === accountKey(signer))
    )
      throw Error('External signer does not match the multisig event');
    const outer = extrinsic.method;
    const method = cancel
      ? account.mode === 'safe'
        ? 'cancelAsMultiSafe'
        : 'cancelAsMulti'
      : account.mode === 'safe'
        ? 'asMultiSafe'
        : 'asMulti';
    if (outer.section !== 'multisig' || outer.method !== method)
      throw Error(
        'External evidence must contain the exact direct multisig call',
      );
    const opening = event.method === 'NewMultisig';
    const when = opening ? null : event.data[1];
    const other = account.signers
      .map((s) => s.address)
      .filter((s) => accountKey(s) !== accountKey(signer))
      .sort((a, b) => accountKey(a).localeCompare(accountKey(b)));
    const args = cancel
      ? [account.threshold, other, when, p.callHash]
      : [account.threshold, other, when, p.callHex, outer.args[4]];
    const expected = at.registry.createType('Call', {
      callIndex: outer.callIndex,
      args,
    });
    if (expected.toHex() !== outer.toHex())
      throw Error(
        'External call bytes differ from the reviewed multisig action',
      );
    return opening
      ? { height: header.number.toNumber(), index }
      : {
          height: (when as Multisig['when']).height.toNumber(),
          index: (when as Multisig['when']).index.toNumber(),
        };
  }
  const cancelled = events.find(
    (e: Event) =>
      e.section === 'multisig' &&
      e.method === 'MultisigCancelled' &&
      sameOpening(p, e.data[1] as Multisig['when']) &&
      accountKey(e.data[2].toString()) ===
        accountKey(accountAddress(account)) &&
      e.data[3].toHex() === p.callHash,
  );
  if (cancelled) {
    if (!p.attempt) externalOutcome(cancelled, true);
    return {
      outcome: 'cancelled' as const,
      evidence: `${p.genesisHash}:${blockHash}:${index}`,
    };
  }
  const execution = events.find(
    (e: Event) =>
      e.section === 'multisig' &&
      e.method === 'MultisigExecuted' &&
      sameOpening(p, e.data[1] as Multisig['when']) &&
      accountKey(e.data[2].toString()) ===
        accountKey(accountAddress(account)) &&
      e.data[3].toHex() === p.callHash,
  );
  if (!execution) {
    const approval = events.find((e: Event) => {
      if (e.section !== 'multisig') return false;
      if (e.method === 'NewMultisig')
        return (
          !p.external &&
          !p.openingTimepoint &&
          accountKey(e.data[1].toString()) ===
            accountKey(accountAddress(account)) &&
          e.data[2].toHex() === p.callHash
        );
      return (
        e.method === 'MultisigApproval' &&
        sameOpening(p, e.data[1] as Multisig['when']) &&
        accountKey(e.data[2].toString()) ===
          accountKey(accountAddress(account)) &&
        e.data[3].toHex() === p.callHash
      );
    });
    if (approval) {
      const openingTimepoint = !p.attempt
        ? externalOutcome(approval, false)
        : approval.method === 'NewMultisig'
          ? { height: header.number.toNumber(), index }
          : undefined;
      return {
        outcome: 'approved' as const,
        evidence: `${p.genesisHash}:${blockHash}:${index}`,
        openingTimepoint,
      };
    }
    throw Error('No multisig outcome matches this proposal');
  }
  const outer = block.block.extrinsics[index].method;
  if (
    outer.section !== 'multisig' ||
    outer.method !== (account.mode === 'safe' ? 'asMultiSafe' : 'asMulti') ||
    outer.args[3].toHex() !== p.callHex
  )
    throw Error('Finalized call preimage differs from the proposal');
  if (!(execution.data[4] as Result<Null, DispatchError>).isOk)
    return {
      outcome: 'failed' as const,
      evidence: `${p.genesisHash}:${blockHash}:${index}`,
    };
  if (
    events.some(
      (e: Event) =>
        (e.section === 'proxy' &&
          e.method === 'ProxyExecuted' &&
          !(e.data[0] as Result<Null, DispatchError>).isOk) ||
        (e.section === 'utility' &&
          ['BatchInterrupted', 'ItemFailed'].includes(e.method)),
    )
  )
    throw Error('An inner operation failed');
  return {
    outcome: 'executed' as const,
    evidence: `${p.genesisHash}:${blockHash}:${index}`,
    block: header.number.toNumber(),
    extrinsicHash,
  };
}
