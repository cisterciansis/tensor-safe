import { challenge, current, signIn, signOut } from './session';
import { chainChallenge, chainSignIn } from './chain-login';
import { createWorkspace, listWorkspaces } from './workspaces';
import { getWorkspace, updateWorkspace } from './workspace';
import { getAlerts, putAlerts, testAlerts, retryFailedAlerts } from './alerts';
import { SECURE } from '@/lib/server';
import { rpcFromEnv } from '@/lib/rpc';

export const RPC = rpcFromEnv(process.env);
// Scripts and data only from this origin and the configured RPC endpoints.
export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${RPC.finney.ws} ${RPC.finney.http} ${RPC.test.ws} ${RPC.test.http}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
  ...(SECURE
    ? { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains' }
    : {}),
};
const UUID =
  /^\/api\/workspaces\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const ALERTS =
  /^\/api\/workspaces\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/alerts(\/test|\/retry)?$/;

// Fixed-window limit per client; enough to blunt sign-in abuse. Memory is
// bounded by evicting the oldest windows, never by resetting everyone.
const hits = new Map<string, { count: number; reset: number }>();
function limited(key: string, limit: number) {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.reset < now) {
    hits.delete(key);
    if (hits.size >= 20_000)
      for (const old of [...hits.keys()].slice(0, 2_000)) hits.delete(old);
    hits.set(key, { count: 1, reset: now + 60_000 });
    return false;
  }
  return ++entry.count > limit;
}
/** One bucket per IPv4 address or IPv6 /64, which one host can't escape. */
function clientKey(ip: string) {
  const v4 = ip.replace(/^::ffff:/, '');
  if (!v4.includes(':')) return v4;
  const [head, tail = ''] = v4.split('::');
  const groups = [
    ...head.split(':').filter(Boolean),
    ...Array(8).fill('0'),
  ].slice(0, 8 - tail.split(':').filter(Boolean).length);
  return [...groups, ...tail.split(':').filter(Boolean)].slice(0, 4).join(':');
}

function route(request: Request): Promise<Response> | Response {
  const { pathname } = new URL(request.url);
  const { method } = request;
  // The browser learns the operator's endpoints here; the CSP allows only these.
  if (pathname === '/api/config')
    return method === 'GET'
      ? Response.json(
          { rpc: { finney: { ws: RPC.finney.ws }, test: { ws: RPC.test.ws } } },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      : notAllowed();
  if (pathname === '/api/session/challenge' && method === 'POST')
    return challenge(request);
  if (pathname === '/api/session/chain/challenge')
    return method === 'POST' ? chainChallenge(request) : notAllowed();
  if (pathname === '/api/session/chain')
    return method === 'POST' ? chainSignIn(request) : notAllowed();
  if (pathname === '/api/session')
    return method === 'GET'
      ? current(request)
      : method === 'POST'
        ? signIn(request)
        : method === 'DELETE'
          ? signOut(request)
          : notAllowed();
  if (pathname === '/api/workspaces')
    return method === 'GET'
      ? listWorkspaces(request)
      : method === 'POST'
        ? createWorkspace(request)
        : notAllowed();
  const workspace = pathname.match(UUID)?.[1];
  if (workspace)
    return method === 'GET'
      ? getWorkspace(request, workspace)
      : method === 'POST'
        ? updateWorkspace(request, workspace)
        : notAllowed();
  const alerts = pathname.match(ALERTS);
  if (alerts)
    return alerts[2]
      ? method !== 'POST'
        ? notAllowed()
        : // Each test sends real requests out; a few per workspace a minute.
          limited(`${alerts[1]}:alert-test`, 5)
          ? Response.json({ error: 'Too many requests' }, { status: 429 })
          : alerts[2] === '/retry'
            ? retryFailedAlerts(request, alerts[1])
            : testAlerts(request, alerts[1])
      : method === 'GET'
        ? getAlerts(request, alerts[1])
        : method === 'PUT'
          ? putAlerts(request, alerts[1])
          : notAllowed();
  return Response.json({ error: 'Not found' }, { status: 404 });
}
const notAllowed = () =>
  Response.json({ error: 'Method not allowed' }, { status: 405 });

export function apiResponse(request: Request, ip: string) {
  const session = new URL(request.url).pathname.startsWith('/api/session');
  if (
    limited(
      session ? `${clientKey(ip)}:session` : clientKey(ip),
      session ? 20 : 300,
    )
  )
    return Response.json({ error: 'Too many requests' }, { status: 429 });
  return route(request);
}
