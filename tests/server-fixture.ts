// Real routes and database, deterministic finalized wallet state without a public RPC.
import { readFileSync } from 'node:fs';
import { setAuthorityReader } from '../server/workspace-authority';
setAuthorityReader(async (address, network) => {
  const states = JSON.parse(
    readFileSync(process.env.TEST_AUTHORITY_FILE!, 'utf8'),
  );
  const value = states[network + ':' + address] ?? 'classical';
  if (value === 'unavailable') throw Error('Test RPC unavailable');
  return value;
});
await import('../server/main');
