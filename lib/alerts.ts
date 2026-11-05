// Watch & notify: which finalized events on a watched account matter, and the
// short message an owner receives. Shared by the server watcher and the
// in-app live alerts, so both read the chain the same way.
import type { Call, EventRecord } from '@polkadot/types/interfaces';
import type { Chain } from './chain';
import { accountKey, formatUnits, type Account } from './domain';

/** One finalized event, decoded to plain JSON with metadata field names. */
export type ChainEvent = {
  index: number;
  section: string;
  method: string;
  data: Record<string, unknown>;
  extrinsic?: number;
};
export type AlertKind =
  | 'announced'
  | 'proxyAdded'
  | 'proxyRemoved'
  | 'proxyExecuted'
  | 'newMultisig'
  | 'multisigApproval'
  | 'multisigExecuted'
  | 'multisigCancelled'
  | 'transfer';
export type Alert = ChainEvent & {
  kind: AlertKind;
  /** The watched account the event concerns. */
  account: string;
  /** Announced only: the earliest block the delegate can execute the call. */
  executableAt?: number;
  delay?: number;
};

// Field names and order verified against live finney/test metadata (spec 488).
// The value is the field holding the watched account.
const WATCHED: Record<string, [AlertKind, string]> = {
  'proxy.Announced': ['announced', 'real'],
  'proxy.ProxyAdded': ['proxyAdded', 'delegator'],
  'proxy.ProxyRemoved': ['proxyRemoved', 'delegator'],
  'multisig.NewMultisig': ['newMultisig', 'multisig'],
  'multisig.MultisigApproval': ['multisigApproval', 'multisig'],
  'multisig.MultisigExecuted': ['multisigExecuted', 'multisig'],
  'multisig.MultisigCancelled': ['multisigCancelled', 'multisig'],
  'balances.Transfer': ['transfer', 'from'],
};

export function normalize(record: EventRecord, index: number): ChainEvent {
  const { event, phase } = record;
  const data: Record<string, unknown> = {};
  event.meta.fields.forEach((f, i) => {
    const v = event.data[i] as unknown as {
      toJSON(): unknown;
      toBigInt?: () => bigint;
    };
    // Integers as decimal strings: u64 balances exceed JSON numbers.
    data[f.name.toString() || String(i)] = v.toBigInt
      ? String(v.toBigInt())
      : v.toJSON();
  });
  return {
    index,
    section: event.section,
    method: event.method,
    data,
    extrinsic: phase.isApplyExtrinsic
      ? phase.asApplyExtrinsic.toNumber()
      : undefined,
  };
}

const key = (address: unknown) => {
  try {
    return accountKey(String(address));
  } catch {
    return undefined;
  }
};

/**
 * Events concerning a watched account (keys from accountKey). ProxyExecuted
 * carries only its result, so `reals` maps an extrinsic index to the `real`
 * of every proxy call inside it.
 */
export function matchEvents(
  events: ChainEvent[],
  watched: Set<string>,
  reals: Record<number, string[]> = {},
): Alert[] {
  const alerts: Alert[] = [];
  for (const e of events) {
    const name = `${e.section}.${e.method}`;
    if (name === 'proxy.ProxyExecuted') {
      // Any watched real in the extrinsic counts: with several proxy calls in
      // one batch we can't tell which result is whose, so over-report.
      const real = (reals[e.extrinsic ?? -1] ?? []).find((r) =>
        watched.has(key(r) ?? ''),
      );
      if (real) alerts.push({ ...e, kind: 'proxyExecuted', account: real });
      continue;
    }
    const rule = WATCHED[name];
    const account = rule && e.data[rule[1]];
    if (rule && watched.has(key(account) ?? ''))
      alerts.push({ ...e, kind: rule[0], account: String(account) });
  }
  return alerts;
}

type Arg = {
  section?: unknown;
  meta?: { args: { name: { toString(): string } }[] };
  args?: unknown[];
};
/** The `real` of every proxy.proxy / proxyAnnounced call, however nested. */
export function proxyReals(call: Arg, out: string[] = []) {
  if (typeof call?.section !== 'string' || !call.meta || !call.args) return out;
  const { method } = call as unknown as Call;
  call.meta.args.forEach((a, i) => {
    const v = call.args![i];
    if (
      call.section === 'proxy' &&
      (method === 'proxy' || method === 'proxyAnnounced') &&
      a.name.toString() === 'real'
    )
      out.push(String(v));
    else if (Array.isArray(v)) for (const c of v) proxyReals(c as Arg, out);
    else proxyReals(v as Arg, out);
  });
  return out;
}

/** Decodes one finalized block and returns its alerts for the watched keys. */
export async function blockAlerts(
  api: Chain,
  height: number,
  watched: Set<string>,
) {
  const hash = (await api.rpc.chain.getBlockHash(height)).toHex();
  if (!watched.size) return { hash, alerts: [] };
  const at = await api.at(hash);
  const records = (await at.query.system.events()) as unknown as EventRecord[];
  const events = records.map(normalize);
  const reals: Record<number, string[]> = {};
  if (
    events.some((e) => e.section === 'proxy' && e.method === 'ProxyExecuted')
  ) {
    const { block } = await api.rpc.chain.getBlock(hash);
    for (const e of events)
      if (e.method === 'ProxyExecuted' && e.extrinsic !== undefined)
        reals[e.extrinsic] = proxyReals(
          block.extrinsics[e.extrinsic].method as unknown as Arg,
        );
  }
  const alerts = matchEvents(events, watched, reals);
  for (const a of alerts.filter((x) => x.kind === 'announced')) {
    // Announcement height plus that delegate's delay. Several definitions for
    // one delegate: the shortest delay is when it first becomes executable.
    // A node that pruned that state falls back to the current proxies.
    const [defs] = (await at.query.proxy
      .proxies(a.account)
      .catch(() => api.query.proxy.proxies(a.account))) as unknown as [
      { delegate: unknown; delay: { toNumber(): number } }[],
    ];
    const delays = defs
      .filter((d) => key(d.delegate) === key(a.data.proxy))
      .map((d) => d.delay.toNumber());
    if (delays.length) {
      a.delay = Math.min(...delays);
      a.executableAt = height + a.delay;
    }
  }
  return { hash, alerts };
}

const text = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number'
    ? String(v)
    : JSON.stringify(v ?? '');
const short = (v: unknown) => {
  const s = text(v);
  return s.length > 14 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
};
const outcome = (r = '') => (r.includes('"err"') ? 'FAILED' : 'ok');

/**
 * User-chosen names reduced to letters, digits, spaces, _ and -, so they
 * can't carry mentions, markup or links (not even bare domains).
 */
export const plainName = (name: string) =>
  name.replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 60);

/** A short plain message for Discord, Slack or a relay. */
export function formatAlert(
  a: Alert,
  context: {
    name: string;
    network: Account['network'];
    block: number;
    link?: string;
  },
) {
  const name = plainName(context.name);
  const where = `${name || short(a.account)} (${context.network === 'test' ? 'Testnet' : 'Mainnet'})`;
  const d = Object.fromEntries(
    Object.entries(a.data).map(([k, v]) => [k, text(v)]),
  );
  const at = `at #${context.block}`;
  const message = {
    announced: `ALERT ${where}: delegate ${d.proxy} announced proxy call ${d.call_hash} ${at}. ${
      a.executableAt === undefined
        ? 'Delay unknown; review now.'
        : `Executable from #${a.executableAt} (delay ${a.delay} blocks). Reject it before then.`
    }`,
    proxyAdded: `${where}: proxy added, ${short(d.delegatee)} as ${d.proxy_type} with delay ${d.delay}, ${at}.`,
    proxyRemoved: `${where}: proxy removed, ${short(d.delegatee)} (${d.proxy_type}), ${at}.`,
    proxyExecuted: `${where}: a proxy call ran for this account ${at} (${outcome(d.result)}).`,
    newMultisig: `${where}: new multisig proposal ${short(d.call_hash)} by ${short(d.approving)} ${at}.`,
    multisigApproval: `${where}: ${short(d.approving)} approved ${short(d.call_hash)} ${at}.`,
    multisigExecuted: `${where}: multisig call ${short(d.call_hash)} executed (${outcome(d.result)}) ${at}.`,
    multisigCancelled: `${where}: multisig call ${short(d.call_hash)} cancelled by ${short(d.cancelling)} ${at}.`,
    transfer: `${where}: ${formatUnits(d.amount ?? '0', 9)} TAO sent to ${short(d.to)} ${at}.`,
  }[a.kind];
  return context.link ? `${message} ${context.link}` : message;
}
