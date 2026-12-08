'use client';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { chainLoginChallengeSchema, chainLoginRemark } from '@/lib/chain-login';
import { addressSchema, blockSchema, hashSchema } from '@/lib/domain';
import { SIGN_IN_TTL_MS } from '@/lib/auth';
import { remarkArguments, remarkCommand } from '@/lib/remark';

async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json();
  if (!response.ok)
    throw Error('Sign-in was not accepted. Check the proof or start again.');
  return data;
}
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Explicit transaction-based login for native PQ/rotating wallets via btcli. */
export function ChainSignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [address, setAddress] = useState('');
  const [proof, setProof] = useState<{
    nonce: string;
    address: string;
    remark: string;
    expiresAt: string;
  }>();
  const secret = useRef('');
  const [block, setBlock] = useState(''),
    [index, setIndex] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function start() {
    setBusy(true);
    setError('');
    setProof(undefined);
    secret.current = '';
    try {
      const account = addressSchema.parse(address);
      const privateSecret = hex(crypto.getRandomValues(new Uint8Array(32)));
      const secretHash = hex(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(privateSecret),
          ),
        ),
      );
      const challenge = chainLoginChallengeSchema.parse(
        await post('/api/session/chain/challenge', {
          address: account,
          secretHash,
        }),
      );
      const issued = Date.parse(challenge.issuedAt),
        expires = Date.parse(challenge.expiresAt);
      if (
        challenge.address !== account ||
        Math.abs(Date.now() - issued) > 60000 ||
        expires <= Date.now() ||
        expires - issued > SIGN_IN_TTL_MS
      )
        throw Error('Unexpected sign-in challenge');
      secret.current = privateSecret;
      setProof({
        ...challenge,
        remark: chainLoginRemark(challenge, location.origin, secretHash),
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!proof) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(remarkArguments(proof.remark), null, 2)], {
        type: 'application/json',
      }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tensor-safe-remark.json';
    a.click();
    URL.revokeObjectURL(url);
  }
  async function complete() {
    if (!proof || !secret.current) return;
    setBusy(true);
    setError('');
    try {
      if (Date.parse(proof.expiresAt) <= Date.now())
        throw Error('Challenge expired. Start again.');
      if (!/^(0|[1-9][0-9]{0,9})$/.test(index))
        throw Error('Enter the extrinsic index within the block');
      const result = await post('/api/session/chain', {
        nonce: proof.nonce,
        secret: secret.current,
        blockHash: hashSchema.parse(block),
        extrinsicIndex: blockSchema.parse(Number(index)),
      });
      const session = z
        .object({ address: addressSchema })
        .strict()
        .parse(result);
      if (session.address !== proof.address)
        throw Error('Unexpected account returned');
      secret.current = '';
      setProof(undefined);
      onSignedIn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="spaced">
      <summary>
        Sign in using an on-chain account (PQ / rotating wallets)
      </summary>
      <p className="muted">
        This alternative costs a Finney transaction fee and publishes a sign-in
        commitment. Use your account’s current wallet in btcli. Keep this page
        open; its private secret stays only in memory.
      </p>
      <label>
        Account address
        <input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          disabled={busy || !!proof}
          placeholder="SS58 or tao_ receiving address"
        />
      </label>
      <button className="button outline" disabled={busy} onClick={start}>
        {proof ? 'Discard challenge & start again' : 'Prepare sign-in remark'}
      </button>
      {proof && (
        <>
          <p className="notice-text">
            Expires {new Date(proof.expiresAt).toLocaleTimeString()}. Download
            the public arguments, replace YOUR_WALLET with your wallet name, and
            review the direct System.remark_with_event call. Do not use a proxy,
            multisig or wrapper.
          </p>
          <button className="text-button" onClick={download}>
            Download public remark arguments
          </button>
          <pre className="code-box">{remarkCommand}</pre>
          <details>
            <summary>Review public sign-in commitment</summary>
            <pre className="code-box">
              {new TextDecoder().decode(
                Uint8Array.from(proof.remark.slice(2).match(/../g)!, (v) =>
                  parseInt(v, 16),
                ),
              )}
            </pre>
          </details>
          <label>
            Finalized block hash
            <input
              value={block}
              onChange={(e) => setBlock(e.target.value)}
              placeholder="0x…"
              disabled={busy}
            />
          </label>
          <label>
            Extrinsic index (within that block)
            <input
              value={index}
              onChange={(e) => setIndex(e.target.value)}
              inputMode="numeric"
              placeholder="0"
              disabled={busy}
            />
          </label>
          <button className="button primary" disabled={busy} onClick={complete}>
            {busy ? 'Verifying finalized proof…' : 'Verify proof & sign in'}
          </button>
        </>
      )}
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
