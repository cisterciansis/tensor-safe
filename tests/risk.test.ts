import assert from 'node:assert/strict';
import { encodeAddress } from '@polkadot/util-crypto';
import { riskSignals } from '../lib/risk';
import type { Account, Operation, Proposal } from '../lib/domain';

const addr = (n: number) => encodeAddress(new Uint8Array(32).fill(n), 42);
const TAO = 1_000_000_000n;
const now = Date.parse('2026-11-05T12:00:00Z');
const account: Account = {
  id: crypto.randomUUID(),
  name: 'Treasury',
  network: 'finney',
  threshold: 2,
  signers: [
    { name: 'Alice', address: addr(1) },
    { name: 'Bob', address: addr(2) },
  ],
};
const proposal = (
  operations: Operation[],
  extra: Partial<Proposal> = {},
): Proposal => ({
  id: crypto.randomUUID(),
  accountId: account.id,
  title: 'Payment',
  operations,
  callHex: '0x00',
  callHash: '0x' + '0'.repeat(64),
  genesisHash: '0x' + '0'.repeat(64),
  specVersion: 486,
  createdAt: new Date(now - 60_000).toISOString(),
  status: 'proposed',
  ...extra,
});
const pay = (to: string, tao: bigint): Operation => ({
  kind: 'transfer',
  to,
  amount: (tao * TAO).toString(),
});
const contacts = [{ name: 'Validator ops', address: addr(9) }];
const titles = (p: Proposal, history: Proposal[] = [], balance = 100n * TAO) =>
  riskSignals({
    proposal: p,
    account,
    proposals: history,
    contacts,
    accounts: [account],
    balance,
    now,
  }).map((r) => r.title);

// A routine payment to a known contact raises nothing.
assert.deepEqual(titles(proposal([pay(addr(9), 5n)])), []);

// Rule 1: a large share of the balance.
assert.ok(
  titles(proposal([pay(addr(9), 70n)])).includes(
    "Moves 70% of this account's TAO",
  ),
);
assert.ok(
  !titles(proposal([pay(addr(9), 59n)])).some((t) => t.startsWith('Moves')),
);

// Rule 3: a slow drain across the 72-hour window.
const paid = (tao: bigint, hoursAgo: number, to = addr(9)) =>
  proposal([pay(to, tao)], {
    status: 'finalized',
    createdAt: new Date(now - hoursAgo * 3_600_000).toISOString(),
  });
assert.ok(
  titles(
    proposal([pay(addr(9), 15n)]),
    [paid(10n, 5), paid(10n, 20)],
    80n * TAO,
  ).includes('Steady outflow'),
);
// Payments outside the window don't count.
assert.ok(
  !titles(proposal([pay(addr(9), 15n)]), [
    paid(10n, 100),
    paid(10n, 120),
  ]).includes('Steady outflow'),
);

// New recipients are flagged once; paid-before or known ones aren't.
assert.ok(
  titles(proposal([pay(addr(7), 1n)])).includes(
    'First payment to this address',
  ),
);
assert.ok(
  !titles(proposal([pay(addr(7), 1n)]), [paid(1n, 500, addr(7))]).includes(
    'First payment to this address',
  ),
);
assert.ok(
  !titles(proposal([pay(addr(2), 1n)])).includes(
    'First payment to this address',
  ),
);

// Rule 2: a small test payment followed by a large one to the same new address.
const probe = proposal([pay(addr(7), 1n)], {
  title: 'Test',
  createdAt: new Date(now - 3_600_000).toISOString(),
});
assert.ok(
  titles(proposal([pay(addr(7), 20n)]), [probe]).includes(
    'Follows a small test payment',
  ),
);

// Address poisoning: same visible ends as a contact, different account.
const contact = addr(9);
const poisoned = contact.slice(0, 4) + 'x'.repeat(40) + contact.slice(-4);
assert.ok(
  titles(proposal([pay(poisoned, 1n)])).includes(
    "Looks like Validator ops but isn't",
  ),
);

// Immediate powerful proxies are flagged; delayed ones aren't.
const proxy = (delay: number): Operation => ({
  kind: 'addProxy',
  delegate: addr(5),
  proxyType: 'Any',
  delay,
});
assert.ok(
  titles(proposal([proxy(0)])).includes('Grants Any control with no delay'),
);
assert.deepEqual(titles(proposal([proxy(300)])), []);

// Without a known balance, balance rules are skipped rather than guessed.
assert.ok(
  !riskSignals({
    proposal: proposal([pay(addr(9), 1_000n)]),
    account,
    proposals: [],
    contacts,
    accounts: [account],
    now,
  }).some((r) => r.title.startsWith('Moves')),
);
console.log(
  'PASS risk signals: large share, rolling drain, new recipient, test-payment pattern, address poisoning and undelayed proxies',
);
