// Node-only DNS pinning; deliberately excluded from the Worker import graph.
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { HttpError } from '@/lib/server';
import { webhookSchema, type WebhookTransport } from './webhook-transport';
// Private, loopback, link-local (cloud metadata), CGNAT, benchmarking,
// documentation, multicast and reserved ranges. IPv6 must also be global
// unicast (2000::/3), which excludes ::1, IPv4-mapped, NAT64, ULA (fd00:ec2::254
// metadata) and link-local; 6to4 and Teredo could embed a private IPv4.
const BLOCKED = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  BLOCKED.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const)
  BLOCKED.addSubnet(net, bits, 'ipv6');
const GLOBAL6 = new BlockList();
GLOBAL6.addSubnet('2000::', 3, 'ipv6');

export function publicAddress(ip: string) {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED.check(ip, 'ipv4');
  if (family === 6)
    return GLOBAL6.check(ip, 'ipv6') && !BLOCKED.check(ip, 'ipv6');
  return false;
}

// c-ares with a short timeout, so a slow DNS server can't stall the thread pool.
const resolver = new Resolver({ timeout: 2000, tries: 2 });
/** Resolves a webhook host; every address must be public. Returns one to pin. */
export async function pinnedAddress(hostname: string) {
  const host = hostname.replace(/^\[(.*)\]$/, '$1');
  const addresses = isIP(host)
    ? [host]
    : (
        await Promise.all([
          resolver.resolve4(host).catch(() => []),
          resolver.resolve6(host).catch(() => []),
        ])
      ).flat();
  if (!addresses.length || !addresses.every(publicAddress))
    throw new HttpError(
      400,
      'Webhook host must resolve to public addresses only',
    );
  return addresses[0];
}

/**
 * POSTs JSON to the pinned, re-checked address. No redirects (3xx is a
 * failure), 5 s overall, and the response body is never read.
 */
async function deliver(url: string, payload: unknown) {
  const target = new URL(webhookSchema.parse(url));
  const address = await pinnedAddress(target.hostname);
  const family = isIP(address);
  const data = Buffer.from(JSON.stringify(payload));
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(
      target,
      {
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length,
          'User-Agent': 'TensorSafe-Alerts',
        },
        // Connect to the address checked above, so DNS rebinding can't swap it.
        // TLS still verifies the certificate against the URL's hostname.
        lookup: ((
          _host: string,
          o: { all?: boolean },
          cb: (err: null, a: unknown, family?: number) => void,
        ) =>
          o.all
            ? cb(null, [{ address, family }])
            : cb(null, address, family)) as never,
      },
      (res) => {
        res.destroy();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.end(data);
  });
  if (status < 200 || status >= 300) throw Error(`HTTP ${status}`);
}

export const nodeWebhookTransport: WebhookTransport = {
  kind: 'public-https',
  validate: async (url) => {
    await pinnedAddress(new URL(webhookSchema.parse(url)).hostname);
  },
  deliver,
};
