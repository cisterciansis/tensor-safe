import { z } from 'zod';
import { stringToHex } from '@polkadot/util';
import { addressSchema, NETWORKS } from './domain';

export const loginNonceSchema = z.string().regex(/^[0-9a-f]{32}$/);
export const possessionHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const chainLoginChallengeSchema = z
  .object({
    nonce: loginNonceSchema,
    address: addressSchema,
    issuedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .strict();
/** Public commitment only; the browser possession secret never enters this text. */
export function chainLoginRemark(
  challenge: z.infer<typeof chainLoginChallengeSchema>,
  origin: string,
  secretHash: string,
) {
  possessionHashSchema.parse(secretHash);
  return stringToHex(
    JSON.stringify({
      purpose: 'Tensor Safe on-chain sign-in',
      version: 1,
      request: 'POST /api/session/chain',
      origin,
      network: 'finney',
      genesisHash: NETWORKS.finney.genesis,
      ...chainLoginChallengeSchema.parse(challenge),
      secretHash,
    }),
  );
}
