/** Read-only SDK interoperability check. Set BT_CORE_PYTHON to a Python with bittensor-core. */
import assert from 'node:assert/strict';
import type { Option, Bytes } from '@polkadot/types';
import { u8aToHex } from '@polkadot/util';
import { execFileSync } from 'node:child_process';
import { connect } from '../lib/chain';
import { cliCall, cliJson } from '../lib/external-signing';
const python = process.env.BT_CORE_PYTHON;
if (!python)
  throw Error(
    'Set BT_CORE_PYTHON to a Python interpreter with the official bittensor-core installed',
  );
const api = await connect('finney', true);
try {
  const address = '0x' + '01'.repeat(32);
  const inner = api.tx.utility.batchAll([
    api.tx.balances.transferKeepAlive(address, '18446744073709551615'),
    api.tx.proxy.addProxy(address, 'Weights', 0),
    api.tx.system.remarkWithEvent('0x010203'),
  ]);
  const cases = [
    api.tx.multisig.asMultiSafe(2, [address], null, inner.method, {
      refTime: '18446744073709551615',
      proofSize: 0,
    }),
    api.tx.multisig.asMultiSafe(
      2,
      [address],
      { height: 10, index: 3 },
      inner.method,
      { refTime: 100, proofSize: 0 },
    ),
    api.tx.multisig.cancelAsMultiSafe(
      2,
      [address],
      { height: 10, index: 3 },
      '0x' + 'ab'.repeat(32),
    ),
  ];
  const vectors = cases.map((tx) => {
    const call = cliCall(api, tx.method);
    return {
      call: call.call,
      argsJson: cliJson(call.args),
      expected: tx.method.toHex(),
    };
  });
  const metadata = (await api.call.metadata.metadataAtVersion(15)) as Option<Bytes>;
  const input = JSON.stringify({
    metadata: u8aToHex(metadata.unwrap().toU8a(true)),
    spec: api.runtimeVersion.specVersion.toNumber(),
    version: api.runtimeVersion.transactionVersion.toNumber(),
    vectors,
  });
  const result = execFileSync(
    python,
    [
      '-c',
      `import json,sys
from bittensor_core import Runtime
v=json.loads(sys.stdin.read())
r=Runtime(bytes.fromhex(v['metadata'][2:]),v['spec'],v['version'])
for case in v['vectors']:
 module,function=case['call'].split('.')
 raw=bytes(r.compose_call(module,function,json.loads(case['argsJson'])))
 assert '0x'+raw.hex()==case['expected'], case['call']
print('PASS official Rust SDK byte-equality: safe open, continuation/execution and cancellation; Finney spec', v['spec'])`,
    ],
    { input, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  );
  assert(result.includes('PASS'));
  console.log(result.trim());
} finally {
  await api.disconnect();
}
