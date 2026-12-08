import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { addressSchema, blockSchema, hashSchema } from '@/lib/domain';
import {
  chainLoginRemark,
  loginNonceSchema,
  possessionHashSchema,
} from '@/lib/chain-login';
import { SIGN_IN_TTL_MS } from '@/lib/auth';
import { connect, type Chain } from '@/lib/chain';
import { verifyRemark } from '@/lib/remark';
import {
  body,
  db,
  failure,
  HttpError,
  noCache,
  ORIGIN,
  sessionCookie,
  tokenHash,
} from '@/lib/server';
import { proofAuthority, readAuthority } from './workspace-authority';

let proofChain = () => connect('finney', true);
// Test harness dependency injection only; no request or environment bypass.
export function setChainLoginChain(open: () => Promise<Chain>) {
  proofChain = open;
}

// Short sessions: current Finney authority is also revalidated on each use.
const CHAIN_SESSION_MS = 10 * 60_000;
export async function chainChallenge(request: Request) {
  try {
    const { address, secretHash } = z
      .object({ address: addressSchema, secretHash: possessionHashSchema })
      .strict()
      .parse(await body(request));
    const now = Date.now();
    const live = await db()
      .prepare(
        'SELECT count(*) AS total, sum(CASE WHEN address=? THEN 1 ELSE 0 END) AS mine FROM chain_login_challenges WHERE expires>?',
      )
      .bind(address, now)
      .first<{ total: number | string; mine: number | string | null }>();
    if (Number(live?.mine ?? 0) >= 5 || Number(live?.total ?? 0) >= 10000)
      throw new HttpError(429, 'Too many sign-in attempts. Try again shortly.');
    const challenge = {
      nonce: randomBytes(16).toString('hex'),
      address,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SIGN_IN_TTL_MS).toISOString(),
    };
    const remark = chainLoginRemark(challenge, ORIGIN, secretHash);
    await db().batch([
      db().prepare('DELETE FROM sessions WHERE expires<?').bind(now),
      db()
        .prepare('DELETE FROM chain_login_challenges WHERE expires<?')
        .bind(now),
      db()
        .prepare(
          'INSERT INTO chain_login_challenges(nonce,address,remark,secret_hash,expires) VALUES(?,?,?,?,?)',
        )
        .bind(
          challenge.nonce,
          address,
          remark,
          secretHash,
          now + SIGN_IN_TTL_MS,
        ),
    ]);
    return Response.json(challenge, { headers: noCache });
  } catch (error) {
    return failure(error);
  }
}

export async function chainSignIn(request: Request) {
  let api;
  try {
    const { nonce, secret, blockHash, extrinsicIndex } = z
      .object({
        nonce: loginNonceSchema,
        secret: possessionHashSchema,
        blockHash: hashSchema,
        extrinsicIndex: blockSchema,
      })
      .strict()
      .parse(await body(request));
    const secretHash = tokenHash(secret);
    const row = await db()
      .prepare(
        'SELECT address,remark,expires FROM chain_login_challenges WHERE nonce=? AND secret_hash=? AND expires>? AND claim IS NULL',
      )
      .bind(nonce, secretHash, Date.now())
      .first<{ address: string; remark: string; expires: number | string }>();
    if (!row)
      throw new HttpError(401, 'Sign-in proof was not accepted. Start again.');
    api = await proofChain();
    const receipt = await verifyRemark(
      api,
      blockHash,
      extrinsicIndex,
      row.address,
      row.remark,
    );
    const authority = await proofAuthority(api, receipt, row.address);
    if (authority !== (await readAuthority(row.address, 'finney')))
      throw new HttpError(
        401,
        'Account authority changed. Start sign-in again.',
      );
    const token = randomBytes(32).toString('base64url');
    const claim = randomBytes(32).toString('hex');
    const now = Date.now();
    if (Number(row.expires) <= now)
      throw new HttpError(401, 'Sign-in proof expired. Start again.');
    // The claim, session insert and consume are one transaction. Concurrent
    // completions cannot issue two sessions from the same public proof.
    const results = await db().batch([
      db()
        .prepare(
          'UPDATE chain_login_challenges SET claim=? WHERE nonce=? AND secret_hash=? AND expires>? AND claim IS NULL',
        )
        .bind(claim, nonce, secretHash, now),
      db()
        .prepare(
          "INSERT INTO sessions(token_hash,address,expires,credential,authority) SELECT ?,address,?,'chain',? FROM chain_login_challenges WHERE nonce=? AND claim=? AND expires>?",
        )
        .bind(
          tokenHash(token),
          now + CHAIN_SESSION_MS,
          authority,
          nonce,
          claim,
          now,
        ),
      db()
        .prepare('DELETE FROM chain_login_challenges WHERE nonce=? AND claim=?')
        .bind(nonce, claim),
    ]);
    if (results[0].meta.changes !== 1 || results[1].meta.changes !== 1)
      throw new HttpError(
        401,
        'Sign-in proof was already used or expired. Start again.',
      );
    return Response.json(
      { address: row.address },
      {
        headers: {
          ...noCache,
          'Set-Cookie': sessionCookie(token, CHAIN_SESSION_MS / 1000),
        },
      },
    );
  } catch (error) {
    return failure(error);
  } finally {
    await api?.disconnect();
  }
}
