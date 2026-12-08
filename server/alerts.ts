// Owner-managed alert webhooks: settings routes and SSRF-safe delivery.
// Webhook URLs are bearer secrets: sealed at rest, shown only to the owner,
// never logged.
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import { plainName } from '@/lib/alerts';
import { idSchema } from '@/lib/domain';
import { deliveryStatus, retryAlerts } from './outbox';
import {
  HttpError,
  body,
  db,
  failure,
  identity,
  noCache,
  readWorkspace,
  seal,
  unseal,
} from '@/lib/server';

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

export const webhookSchema = z
  .string()
  .max(512)
  .transform((v, ctx) => {
    try {
      const u = new URL(v);
      // https on the default port only, no credentials in the URL.
      if (u.protocol === 'https:' && !u.port && !u.username && !u.password)
        return u.href;
    } catch {}
    ctx.addIssue({
      code: 'custom',
      message: 'Use an https:// webhook URL without a port or credentials',
    });
    return z.NEVER;
  });
const settingsSchema = z
  .object({
    enabled: z.boolean(),
    webhooks: z
      .array(webhookSchema)
      .max(3)
      .refine((w) => new Set(w).size === w.length, 'Remove duplicate URLs'),
  })
  .strict();

/**
 * POSTs JSON to the pinned, re-checked address. No redirects (3xx is a
 * failure), 5 s overall, and the response body is never read.
 */
export async function deliver(url: string, payload: unknown) {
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

const binding = (workspace: string) => `${workspace}:webhook`;
export async function webhooks(workspace: string, stored?: string) {
  const row = stored
    ? { webhooks: stored }
    : await db()
        .prepare('SELECT webhooks FROM alerts WHERE workspace_id=?')
        .bind(workspace)
        .first<{ webhooks: string }>();
  return row
    ? z
        .array(z.string())
        .parse(JSON.parse(unseal(row.webhooks, binding(workspace))))
    : [];
}

async function owned(request: Request, id: string, owner: boolean) {
  const user = await identity(request);
  idSchema.parse(id);
  const w = await readWorkspace(id, user.userId);
  if (owner && w.role !== 'owner')
    throw new HttpError(403, 'Only the workspace owner manages alerts');
  return w;
}

export async function getAlerts(request: Request, id: string) {
  try {
    const w = await owned(request, id, false);
    const row = await db()
      .prepare('SELECT enabled,webhooks FROM alerts WHERE workspace_id=?')
      .bind(id)
      .first<{ enabled: number; webhooks: string }>();
    const urls = row ? await webhooks(id, row.webhooks) : [];
    // Members learn whether alerts are on; only the owner sees the URLs.
    return Response.json(
      {
        enabled: Boolean(row?.enabled),
        count: urls.length,
        delivery: await deliveryStatus(db(), id),
        ...(w.role === 'owner' ? { webhooks: urls } : {}),
      },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

export async function putAlerts(request: Request, id: string) {
  try {
    await owned(request, id, true);
    const { enabled, webhooks: urls } = settingsSchema.parse(
      await body(request),
    );
    for (const u of urls) await pinnedAddress(new URL(u).hostname);
    await db()
      .prepare(
        'INSERT INTO alerts(workspace_id,enabled,webhooks) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled,webhooks=excluded.webhooks',
      )
      .bind(id, enabled ? 1 : 0, seal(JSON.stringify(urls), binding(id)))
      .run();
    return Response.json(
      { enabled, count: urls.length, webhooks: urls },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

export async function testAlerts(request: Request, id: string) {
  try {
    const w = await owned(request, id, true);
    z.object({})
      .strict()
      .parse(await body(request));
    const text = `Tensor Safe test alert for ${plainName(w.name)}. Alerts reach this channel.`;
    const results = await Promise.all(
      (await webhooks(id)).map((url) =>
        deliver(url, { content: text, text, event: { kind: 'test' } }).then(
          () => ({ ok: true }),
          (e: Error) => ({ ok: false, error: reason(e) }),
        ),
      ),
    );
    return Response.json({ results }, { headers: noCache });
  } catch (e) {
    return failure(e);
  }
}

export async function retryFailedAlerts(request: Request, id: string) {
  try {
    await owned(request, id, true);
    z.object({})
      .strict()
      .parse(await body(request));
    const result = await retryAlerts(db(), id);
    return Response.json(
      { retried: result.meta.changes },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

/** A failure reason safe to show or log: never the URL. */
export const reason = (e: Error) =>
  e instanceof HttpError || /^HTTP \d+$/.test(e.message)
    ? e.message
    : e.name === 'TimeoutError' || e.name === 'AbortError'
      ? 'Timed out'
      : 'Connection failed';
