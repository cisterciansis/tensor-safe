import { Enum, Option, Struct, Tuple, Vec } from '@polkadot/types-codec';
import type { Codec } from '@polkadot/types-codec/types';
import type { CallBase, AnyTuple } from '@polkadot/types/types';
type Call = CallBase<AnyTuple>;
import type { Chain } from './chain';

/** Preserve metadata names and enum case for the official SDK's RuntimeCall JSON.
 * The CLI also checks the outer SCALE hash, so an incompatible codec fails closed.
 */
export function cliCall(api: Chain, call: Call) {
  const pallet = api.runtimeMetadata.asLatest.pallets.find(
    (p) => p.index.toNumber() === call.callIndex[0],
  );
  if (!pallet) throw Error('Call pallet is missing from current metadata');
  const args = Object.fromEntries(
    call.meta.args.map((arg, i) => [
      snake(arg.name.toString()),
      cliValue(api, call.args[i]),
    ]),
  );
  return {
    call: `${pallet.name.toString()}.${call.meta.name.toString()}`,
    args,
  };
}
function snake(name: string) {
  return name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}
function cliValue(api: Chain, value: Codec): unknown {
  if ('callIndex' in value && 'meta' in value && 'args' in value) {
    const nested = cliCall(api, value as Call);
    const [module, fn] = nested.call.split('.');
    return { [module]: { [fn]: nested.args } };
  }
  if (value instanceof Option)
    return value.isSome ? cliValue(api, value.unwrap()) : null;
  if (value instanceof Enum)
    return value.isBasic
      ? value.type
      : { [value.type]: cliValue(api, value.value) };
  if (value instanceof Struct)
    return Object.fromEntries(
      [...value.entries()].map(([key, item]) => [
        snake(String(key)),
        cliValue(api, item),
      ]),
    );
  if (value instanceof Vec || value instanceof Tuple)
    return [...value].map((item) => cliValue(api, item));
  // JSON numeric codecs render large integers as hex; the Python codec expects
  // integers. Keep bigint until lossless serialization for Python json.loads.
  if ('toBigInt' in value && typeof value.toBigInt === 'function')
    return value.toBigInt();
  return value.toJSON();
}

/** Python accepts arbitrary-precision JSON integers; JSON.stringify cannot emit bigint. */
export function cliJson(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return `[${value.map(cliJson).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .map(([k, v]) => `${JSON.stringify(k)}:${cliJson(v)}`)
      .join(',')}}`;
  const json = JSON.stringify(value);
  if (json === undefined) throw Error('Unsupported CLI argument');
  return json;
}
