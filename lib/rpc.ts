// Operator-chosen RPC endpoints (RPC_FINNEY, RPC_TEST), so no third-party RPC
// sees which wallets and treasuries users look at. They feed the CSP and every
// chain connection, so the shape is strict: scheme://host[:port][/path], no
// credentials, query, fragment, whitespace or CSP separators. connect() still
// pins the genesis hash, so an endpoint can't switch chains.
import { NETWORKS } from './domain';

export type Endpoint = { ws: string; http: string };
const SHAPE = /^[a-z]+:\/\/[\w.:[\]-]+(\/[\w.~/-]*)?$/;
const LOCAL = ['localhost', '127.0.0.1'];

function parse(value: string, tls: string, plain: string) {
  let url: URL | undefined;
  try {
    if (typeof value === 'string' && value.length <= 256 && SHAPE.test(value))
      url = new URL(value);
  } catch {
    // reported below
  }
  const scheme = url?.protocol.slice(0, -1);
  if (
    !url ||
    (scheme !== tls && !(scheme === plain && LOCAL.includes(url.hostname)))
  )
    throw Error(
      `Invalid RPC URL ${JSON.stringify(value)}: use ${tls}:// (${plain}:// only for localhost)`,
    );
  return {
    tls: scheme === tls,
    rest: url.host + (url.pathname === '/' ? '' : url.pathname),
  };
}

/** A wss:// endpoint and its HTTP twin: explicit, or derived (same host and path). */
export function rpcEndpoint(ws: string, http?: string): Endpoint {
  const w = parse(ws, 'wss', 'ws');
  const h = http ? parse(http, 'https', 'http') : w;
  return {
    ws: `${w.tls ? 'wss' : 'ws'}://${w.rest}`,
    http: `${h.tls ? 'https' : 'http'}://${h.rest}`,
  };
}

/** Server configuration; unset or empty variables mean the public defaults. */
export function rpcFromEnv(env: Record<string, string | undefined>) {
  return {
    finney: rpcEndpoint(
      env.RPC_FINNEY || NETWORKS.finney.ws,
      env.RPC_FINNEY_HTTP || undefined,
    ),
    test: rpcEndpoint(
      env.RPC_TEST || NETWORKS.test.ws,
      env.RPC_TEST_HTTP || undefined,
    ),
  };
}
