// Behavioural warnings for co-signers before they approve, adapted from
// Watcher's withdrawal rules (github.com/leticarolina/watcher). Advisory only:
// the multisig threshold is the enforcement; these help humans use it.
import { decodeAddress } from '@polkadot/util-crypto';
import { u8aToHex } from '@polkadot/util';
import {
  accountAddress,
  formatUnits,
  type Account,
  type Proposal,
} from './domain';

export type Risk = { level: 'warn' | 'info'; title: string; detail: string };
type Contact = { name: string; address: string };

const LARGE_SHARE = 60n; // % of free balance in one proposal (Watcher rule 1)
const DRAIN_SHARE = 30n; // % over a rolling window (Watcher rule 3)
const PROBE_SHARE = 5n; // a "test" payment below this % (Watcher rule 2)
const WINDOW_MS = 72 * 60 * 60_000;

const key = (address: string) => {
  try {
    return u8aToHex(decodeAddress(address));
  } catch {
    return address;
  }
};
const transfersOf = (p: Proposal) =>
  p.operations.flatMap((o) =>
    o.kind === 'transfer' ? [{ to: o.to, amount: BigInt(o.amount) }] : [],
  );
const pct = (part: bigint, whole: bigint) =>
  whole > 0n ? (part * 100n) / whole : 100n;
// Address poisoning: same visible ends, different account.
const lookalike = (a: string, b: string) =>
  a !== b && a.slice(0, 4) === b.slice(0, 4) && a.slice(-4) === b.slice(-4);

/**
 * Warnings for one proposal. `balance` is the account's free TAO (base units)
 * when known; balance-based rules are skipped without it.
 */
export function riskSignals(input: {
  proposal: Proposal;
  account: Account;
  proposals: Proposal[];
  contacts: Contact[];
  accounts: Account[];
  balance?: bigint;
  now?: number;
}): Risk[] {
  const { proposal, account, balance, now = Date.now() } = input;
  const risks: Risk[] = [];
  const out = transfersOf(proposal);
  const total = out.reduce((s, t) => s + t.amount, 0n);
  const ours = input.proposals.filter(
    (p) => p.accountId === account.id && p.id !== proposal.id,
  );
  // Addresses this workspace already knows: contacts, signers, own accounts.
  const knownList: Contact[] = [
    ...input.contacts,
    ...account.signers,
    ...input.accounts.map((a) => ({
      name: a.name,
      address: accountAddress(a),
    })),
  ];
  const known = new Set(knownList.map((c) => key(c.address)));
  const paidBefore = new Set(
    ours
      .filter((p) => p.status === 'finalized')
      .flatMap(transfersOf)
      .map((t) => key(t.to)),
  );

  if (balance !== undefined && total > 0n) {
    if (pct(total, balance) >= LARGE_SHARE)
      risks.push({
        level: 'warn',
        title: `Moves ${pct(total, balance)}% of this account's TAO`,
        detail: `${formatUnits(total.toString())} of ${formatUnits(balance.toString())} TAO free. Confirm every recipient out of band before approving.`,
      });
    const recent = ours
      .filter(
        (p) =>
          p.status === 'finalized' && now - Date.parse(p.createdAt) < WINDOW_MS,
      )
      .flatMap(transfersOf)
      .reduce((s, t) => s + t.amount, 0n);
    // Share of what the account held before this window's payments.
    if (recent > 0n && pct(recent + total, balance + recent) >= DRAIN_SHARE)
      risks.push({
        level: 'warn',
        title: 'Steady outflow',
        detail: `With this proposal, ${pct(recent + total, balance + recent)}% of the balance leaves within 72 hours. Slow drains are a common pattern after a key compromise.`,
      });
  }

  for (const { to, amount } of out) {
    const k = key(to);
    const twin = knownList.find((c) => lookalike(c.address, to));
    if (twin)
      risks.push({
        level: 'warn',
        title: `Looks like ${twin.name} but isn't`,
        detail: `${to} shares its first and last characters with a known address. This is how address poisoning works: compare the full address.`,
      });
    if (!known.has(k) && !paidBefore.has(k)) {
      risks.push({
        level: 'info',
        title: 'First payment to this address',
        detail: `${to} isn't a contact and hasn't been paid from this account. Verify it with the recipient directly.`,
      });
      const probe = ours.find(
        (p) =>
          now - Date.parse(p.createdAt) < WINDOW_MS &&
          transfersOf(p).some(
            (t) =>
              key(t.to) === k &&
              balance !== undefined &&
              pct(t.amount, balance) < PROBE_SHARE,
          ),
      );
      if (probe && balance !== undefined && pct(amount, balance) >= PROBE_SHARE)
        risks.push({
          level: 'info',
          title: 'Follows a small test payment',
          detail: `“${probe.title}” sent a small amount here recently. That's good practice, and also how attackers check a stolen route works. Confirm the request came from someone you trust.`,
        });
    }
  }

  for (const op of proposal.operations)
    if (
      op.kind === 'addProxy' &&
      op.delay === 0 &&
      ['Any', 'NonTransfer', 'Transfer', 'SmallTransfer'].includes(op.proxyType)
    )
      risks.push({
        level: 'warn',
        title: `Grants ${op.proxyType} control with no delay`,
        detail: `${op.delegate} could act for this account immediately. A delay of a few hundred blocks makes every call announced first, so co-signers can veto it.`,
      });
    else if (op.kind === 'custom')
      risks.push({
        level: 'info',
        title: 'Custom call',
        detail:
          'Expand the technical details and check the decoded call before approving.',
      });

  return risks;
}
