// Watch & notify, offline: the webhook SSRF guard, message formatting and
// event matching against events recorded from mainnet (alerts.fixtures.json).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatAlert,
  matchEvents,
  proxyReals,
  type ChainEvent,
} from '../lib/alerts';
import { accountKey } from '../lib/domain';
import { pinnedAddress, publicAddress } from '../server/alerts-node';
import { webhookSchema } from '../server/alerts';

// Public unicast passes; private, loopback, link-local, metadata, CGNAT,
// multicast, documentation and IPv6 translation/mapped forms never do.
for (const ip of ['1.1.1.1', '93.184.215.14', '2606:4700:4700::1111'])
  assert.equal(publicAddress(ip), true, ip);
for (const ip of [
  '0.0.0.0',
  '10.1.2.3',
  '100.64.0.1',
  '127.0.0.1',
  '169.254.169.254',
  '172.16.0.1',
  '172.31.255.255',
  '192.168.1.1',
  '192.0.2.1',
  '198.18.0.1',
  '224.0.0.1',
  '255.255.255.255',
  '::',
  '::1',
  'fe80::1',
  'fc00::1',
  'fd00:ec2::254',
  '::ffff:127.0.0.1',
  '::ffff:169.254.169.254',
  '::ffff:7f00:1',
  '::ffff:8.8.8.8',
  '64:ff9b::a9fe:a9fe',
  '2002:a9fe:a9fe::1',
  '2001::1',
  '2001:db8::1',
  'ff02::1',
  'localhost',
  '',
])
  assert.equal(publicAddress(ip), false, ip);
// IP-literal hosts are checked without DNS; brackets as URL.hostname keeps them.
assert.equal(await pinnedAddress('1.1.1.1'), '1.1.1.1');
for (const host of ['127.0.0.1', '[::1]', '[::ffff:a9fe:a9fe]', '10.0.0.1'])
  await assert.rejects(pinnedAddress(host), /public addresses/, host);
assert.equal(
  webhookSchema.parse('https://discord.com/api/webhooks/1/abc'),
  'https://discord.com/api/webhooks/1/abc',
);
for (const url of [
  'http://hooks.slack.com/x',
  'https://hooks.slack.com:8443/x',
  'https://user:pass@hooks.slack.com/x',
  'ftp://example.com/x',
  'not a url',
  'https://example.com/' + 'a'.repeat(600),
])
  assert.equal(webhookSchema.safeParse(url).success, false, url);

// Recorded events: each watched role matches; unrelated accounts don't.
const { events: recorded } = JSON.parse(
  readFileSync(new URL('./alerts.fixtures.json', import.meta.url), 'utf8'),
) as {
  events: { block: number; event: ChainEvent; reals?: string[] }[];
};
const find = (method: string) =>
  recorded.filter((r) => r.event.method === method);
const keys = (...a: string[]) => new Set(a.map(accountKey));
const events = recorded.map((r) => r.event);
const reals: Record<number, string[]> = {};
for (const r of recorded) if (r.reals) reals[r.event.extrinsic!] = r.reals;
assert.deepEqual(matchEvents(events, new Set()), []);

const [announced] = find('Announced');
const matchedAnnounce = matchEvents(
  [announced.event],
  keys(String(announced.event.data.real)),
);
assert.equal(matchedAnnounce.length, 1);
assert.equal(matchedAnnounce[0].kind, 'announced');
// The delegate itself isn't the watched account.
assert.deepEqual(
  matchEvents([announced.event], keys(String(announced.event.data.proxy))),
  [],
);

const rules: [string, string, string][] = [
  ['ProxyAdded', 'delegator', 'proxyAdded'],
  ['ProxyRemoved', 'delegator', 'proxyRemoved'],
  ['NewMultisig', 'multisig', 'newMultisig'],
  ['MultisigExecuted', 'multisig', 'multisigExecuted'],
  ['MultisigCancelled', 'multisig', 'multisigCancelled'],
  ['Transfer', 'from', 'transfer'],
];
for (const [method, field, kind] of rules) {
  const [r] = find(method);
  const [hit] = matchEvents(events, keys(String(r.event.data[field])));
  assert.equal(hit?.kind, kind, method);
  assert.equal(hit.index, r.event.index);
}
// Incoming transfers and an approving co-signer's own address don't alert.
const [transfer] = find('Transfer');
assert.deepEqual(
  matchEvents([transfer.event], keys(String(transfer.event.data.to))),
  [],
);
const [executed] = find('MultisigExecuted');
assert.deepEqual(
  matchEvents([executed.event], keys(String(executed.event.data.approving))),
  [],
);

// ProxyExecuted names no account: it matches through the extrinsic's proxy reals.
const [proxied, contract] = find('ProxyExecuted');
const realHits = matchEvents(events, keys(proxied.reals![0]), reals);
assert.ok(realHits.some((a) => a.kind === 'proxyExecuted'));
assert.equal(contract.reals!.length, 0);
assert.deepEqual(
  matchEvents([contract.event], keys(proxied.reals![0]), reals),
  [],
);

// proxy reals are found however the proxy call is nested.
const call = (section: string, method: string, args: [string, unknown][]) => ({
  section,
  method,
  meta: { args: args.map(([name]) => ({ name })) },
  args: args.map(([, v]) => v),
});
const inner = call('proxy', 'proxyAnnounced', [
  ['delegate', 'D'],
  ['real', 'R2'],
  ['force_proxy_type', null],
  ['call', call('balances', 'transferKeepAlive', [['dest', 'X']])],
]);
const tree = call('utility', 'batchAll', [
  [
    'calls',
    [
      call('proxy', 'proxy', [
        ['real', 'R1'],
        ['force_proxy_type', null],
        ['call', inner],
      ]),
    ],
  ],
]);
assert.deepEqual(proxyReals(tree), ['R1', 'R2']);

// Messages: the announcement carries delegate, call hash, executable block and link.
const text = formatAlert(
  { ...matchedAnnounce[0], delay: 3600, executableAt: announced.block + 3600 },
  {
    name: 'Treasury',
    network: 'finney',
    block: announced.block,
    link: 'https://safe.example',
  },
);
assert.equal(
  text,
  `ALERT Treasury (Mainnet): delegate ${String(announced.event.data.proxy)} announced proxy call ${String(announced.event.data.call_hash)} at #${announced.block}. Executable from #${announced.block + 3600} (delay 3600 blocks). Reject it before then. https://safe.example`,
);
assert.match(
  formatAlert(matchedAnnounce[0], { name: 'T', network: 'test', block: 1 }),
  /^ALERT T \(Testnet\): .*Delay unknown; review now\.$/,
);
// User-chosen names can't carry mentions, markup or links.
const [hit] = matchEvents(
  [transfer.event],
  keys(String(transfer.event.data.from)),
);
const plain = formatAlert(hit, {
  name: '@everyone <!channel> [x](https://evil.example) *Ops*',
  network: 'finney',
  block: transfer.block,
});
assert.equal(
  plain,
  'everyone channel xhttpsevilexample Ops (Mainnet): 25 TAO sent to 5E1iKi…VDFX at #9442944.',
);
const failed = {
  ...hit,
  kind: 'multisigExecuted' as const,
  data: { ...executed.event.data, result: { err: { module: { index: 1 } } } },
};
assert.match(
  formatAlert(failed, { name: 'Ops', network: 'finney', block: 1 }),
  /executed \(FAILED\)/,
);

console.log(
  'PASS alert SSRF guard, webhook URLs, recorded-event matching, proxy reals and messages',
);
