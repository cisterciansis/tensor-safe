import { openStore } from './db-node';
// One small Node server: the JSON API plus the built single-page app.
import { createServer, type IncomingMessage } from 'node:http';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { setRpc } from '@/lib/chain';
import { ORIGIN } from '@/lib/server';
import { apiResponse, RPC, SECURITY_HEADERS } from './http';
import { startWatcher } from './watch';
import { setWebhookTransport } from './alerts';
import { nodeWebhookTransport } from './alerts-node';
setWebhookTransport(nodeWebhookTransport);

const PORT = Number(process.env.PORT ?? 8787);
const STATIC_DIR = process.env.STATIC_DIR;
// Throws at startup on a malformed RPC_* URL; unset means the public RPC.
setRpc(RPC);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};
async function staticFile(pathname: string): Promise<Response> {
  const notFound = () => new Response('Not found', { status: 404 });
  if (!STATIC_DIR) return notFound();
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  // No dotfiles and nothing outside the build, even through a symlink.
  if (
    decoded.includes('\0') ||
    decoded.split('/').some((p) => p.startsWith('.'))
  )
    return notFound();
  const root = await realpath(resolve(STATIC_DIR));
  const inside = (p: string) => p === root || p.startsWith(root + sep);
  const target = resolve(root, '.' + normalize(decoded));
  const real = await realpath(target).catch(() => null);
  const file =
    real && inside(real) && (await stat(real)).isFile()
      ? real
      : extname(decoded)
        ? null
        : join(root, 'index.html'); // client-side routes
  if (!file || !inside(target)) return notFound();
  return new Response(await readFile(file), {
    headers: {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      // Hashed build assets never change; the HTML always revalidates.
      'Cache-Control': decoded.startsWith('/assets/')
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    },
  });
}

function toRequest(req: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers))
    if (typeof value === 'string') headers.set(name, value);
    else if (value) for (const v of value) headers.append(name, v);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  return new Request(new URL(req.url ?? '/', ORIGIN), {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
    // @ts-expect-error Node requires half-duplex for streamed request bodies.
    duplex: hasBody ? 'half' : undefined,
  });
}

// Sign-in and origin checks bind to PUBLIC_ORIGIN: when serving the app it
// must be set explicitly, and be a bare origin (no path or trailing slash).
if (STATIC_DIR && !process.env.PUBLIC_ORIGIN)
  throw Error('Set PUBLIC_ORIGIN to the https origin users load');
if (new URL(ORIGIN).origin !== ORIGIN)
  throw Error(
    'PUBLIC_ORIGIN must be a bare origin, e.g. https://safe.example.com',
  );
await openStore();
// One watcher per deployment: on by default when serving the build, WATCHER=0 to disable.
if (process.env.WATCHER ? process.env.WATCHER !== '0' : STATIC_DIR)
  startWatcher();
createServer(async (req, res) => {
  let response: Response;
  try {
    const request = toRequest(req);
    const { pathname } = new URL(request.url);
    const api = pathname.startsWith('/api/');
    // Behind our TLS proxy (Caution's Caddy) the client is the right-most
    // X-Forwarded-For hop: the one the proxy added. Earlier hops are client-supplied.
    const forwarded = process.env.TRUST_PROXY
      ? String(req.headers['x-forwarded-for'] ?? '')
          .split(',')
          .at(-1)!
          .trim()
      : '';
    response = api
      ? await apiResponse(request, forwarded || req.socket.remoteAddress || '')
      : ['GET', 'HEAD'].includes(request.method)
        ? await staticFile(pathname)
        : new Response('Method not allowed', { status: 405 });
  } catch (e) {
    console.error('Request failed', e instanceof Error ? e.message : e);
    response = Response.json({ error: 'Server error' }, { status: 500 });
  }
  const headers: Record<string, string | string[]> = { ...SECURITY_HEADERS };
  response.headers.forEach((value, name) => {
    if (name !== 'set-cookie') headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  res.end(
    req.method === 'HEAD'
      ? undefined
      : Buffer.from(await response.arrayBuffer()),
  );
}).listen(PORT, () =>
  console.log(`Tensor Safe listening on :${PORT} for ${ORIGIN}`),
);
