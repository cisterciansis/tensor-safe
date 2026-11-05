import assert from 'node:assert/strict';
import { rpcEndpoint, rpcFromEnv } from '../lib/rpc';

// Unset (or empty) means today's public endpoints.
assert.deepEqual(rpcFromEnv({ RPC_TEST: '' }), {
  finney: {
    ws: 'wss://entrypoint-finney.opentensor.ai',
    http: 'https://entrypoint-finney.opentensor.ai',
  },
  test: {
    ws: 'wss://test.finney.opentensor.ai',
    http: 'https://test.finney.opentensor.ai',
  },
});

// The HTTP twin keeps host, port and path; an explicit override wins.
assert.deepEqual(rpcEndpoint('wss://node.example:9944/rpc'), {
  ws: 'wss://node.example:9944/rpc',
  http: 'https://node.example:9944/rpc',
});
assert.deepEqual(rpcEndpoint('ws://127.0.0.1:9944'), {
  ws: 'ws://127.0.0.1:9944',
  http: 'http://127.0.0.1:9944',
});
assert.equal(
  rpcEndpoint('ws://localhost:9944', 'http://localhost:9933').http,
  'http://localhost:9933',
);
assert.equal(
  rpcFromEnv({
    RPC_FINNEY: 'wss://a.example',
    RPC_FINNEY_HTTP: 'https://b.example',
  }).finney.http,
  'https://b.example',
);

// Plaintext only to localhost; no credentials, query, fragment, CSP separators
// or other schemes.
for (const bad of [
  'ws://node.example:9944',
  'ws://10.0.0.5:9944',
  'https://node.example',
  'wss://user:pass@node.example',
  'wss://node.example/?x=1',
  'wss://node.example/#x',
  'wss://node.example/a;script-src *',
  'wss://node.example https://evil.example',
  ' wss://node.example',
  'wss://node.example:99999',
  'wss://',
  'node.example',
  '',
])
  assert.throws(() => rpcEndpoint(bad), /Invalid RPC URL/, bad);
assert.throws(
  () => rpcEndpoint('wss://node.example', 'http://node.example'),
  /Invalid RPC URL/,
);
assert.throws(() => rpcFromEnv({ RPC_TEST: 'wss://bad host' }), /RPC URL/);

console.log('PASS RPC endpoint validation, derivation and defaults');
