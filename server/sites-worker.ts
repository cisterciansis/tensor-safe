import { withStore } from '@/lib/server';
import { openD1, type D1Binding } from './db';
import { apiResponse, SECURITY_HEADERS } from './http';
import { exportLegacy } from './legacy-export';
import { runScheduledAlerts } from './watch';
import assets from 'sites:assets';

type Env = { DB: D1Binding; DATA_KEY?: string };
declare const RELEASE_COMMIT: string;

function staticResponse(request: Request, path: string) {
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 405 });
  const asset =
    assets[path] ?? (!path.includes('.') ? assets['/index.html'] : undefined);
  if (!asset) return new Response(null, { status: 404 });
  return new Response(
    request.method === 'HEAD' ? null : Buffer.from(asset.bytes, 'base64'),
    {
      headers: {
        'Content-Type': asset.type,
        'Cache-Control': path.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      },
    },
  );
}

const worker = {
  async scheduled(_event: unknown, env: Env) {
    await withStore(openD1(env.DB), () => runScheduledAlerts(), env.DATA_KEY);
  },
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    let response: Response;
    try {
      if (url.pathname === '/api/release' && request.method === 'GET')
        response = Response.json(
          { commit: RELEASE_COMMIT },
          { headers: { 'Cache-Control': 'no-store' } },
        );
      else if (
        url.pathname.startsWith('/api/') &&
        !env.DATA_KEY &&
        !['GET', 'HEAD'].includes(request.method)
      )
        response = Response.json(
          { error: 'Encrypted storage is unavailable' },
          { status: 503 },
        );
      else if (url.pathname.startsWith('/api/'))
        response = await withStore(
          openD1(env.DB),
          () =>
            url.pathname === '/api/legacy-export'
              ? exportLegacy(
                  request,
                  request.headers.has('oai-authenticated-user-email')
                    ? request.headers.get('oai-authenticated-user-id')
                    : null,
                )
              : apiResponse(
                  request,
                  request.headers.get('cf-connecting-ip') || 'unknown',
                ),
          env.DATA_KEY,
        );
      else response = staticResponse(request, url.pathname);
    } catch {
      response = Response.json({ error: 'Server error' }, { status: 500 });
    }
    const wrapped = new Response(response.body, response);
    for (const [name, value] of Object.entries(SECURITY_HEADERS))
      wrapped.headers.set(name, value);
    wrapped.headers.set('X-Tensor-Safe-Revision', RELEASE_COMMIT);
    return wrapped;
  },
};

export default worker;
