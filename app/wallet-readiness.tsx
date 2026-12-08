import { useState } from 'react';
import { connect } from '@/lib/chain';
import { addressSchema, type Account } from '@/lib/domain';
import { Choice } from '@/lib/choices';

export function WalletReadiness({ address }: { address?: string }) {
  const [network, setNetwork] = useState<Account['network']>('finney');
  const [wallet, setWallet] = useState(address ?? '');
  const [status, setStatus] = useState('');
  const [activeMigration, setActiveMigration] = useState(false);
  const [busy, setBusy] = useState(false);
  async function inspect() {
    let api;
    setBusy(true);
    setStatus('');
    setActiveMigration(false);
    try {
      const id = addressSchema.parse(wallet);
      api = await connect(network);
      const hash = await api.rpc.chain.getFinalizedHead();
      const at = await api.at(hash);
      const pq = at.query.pqKeys;
      if (!!pq !== at.registry.signedExtensions.includes('CheckPqBinding'))
        throw Error('Unrecognized migration metadata');
      const [height, native, key, commitment, frozen] = await Promise.all([
        api.rpc.chain.getHeader(hash),
        at.query.hashedAccounts?.mlDsaAccounts?.size(id),
        pq?.pqKeyOf.size(id),
        pq?.pqCommitmentOf.size(id),
        pq?.ecFrozen(),
      ]);
      if (pq && typeof frozen?.toJSON() !== 'boolean')
        throw Error('Unrecognized migration policy');
      const bound = key && !key.isZero();
      const committed = commitment && !commitment.isZero();
      setActiveMigration(!!pq);
      setStatus(
        [
          `Finalized block ${height.number.toString()}.`,
          native && !native.isZero()
            ? 'Native PQ account registered.'
            : 'No native PQ registration found.',
          !pq
            ? 'Same-address migration is unavailable on this network.'
            : bound
              ? 'A PQ signing key is bound.'
              : committed
                ? 'A signing commitment is bound.'
                : 'No same-address binding found.',
          frozen?.toJSON() === true ? 'Classical transactions are frozen.' : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch {
      setStatus(
        'Unable to verify this address and network. Check the address and try again.',
      );
    } finally {
      await api?.disconnect();
      setBusy(false);
    }
  }
  return (
    <section className="panel padded form-stack">
      <h3>PQ wallets and migration</h3>
      <p className="muted">
        Check a co-signer’s address before changing how it signs. A new member
        address changes the treasury address; migrating an individual key at the
        same address requires runtime support.
      </p>
      <label>
        Network
        <Choice
          disabled={busy}
          value={network}
          onChange={(e) => {
            setNetwork(e.target.value as Account['network']);
            setStatus('');
            setActiveMigration(false);
          }}
        >
          <option value="finney">Finney</option>
          <option value="test">Testnet</option>
        </Choice>
      </label>
      <label>
        Signer address
        <input
          disabled={busy}
          value={wallet}
          placeholder="SS58 or tao_ address"
          onChange={(e) => {
            setWallet(e.target.value);
            setStatus('');
            setActiveMigration(false);
          }}
        />
      </label>
      <button
        type="button"
        className="button outline"
        disabled={busy || !wallet.trim()}
        onClick={inspect}
      >
        {busy ? 'Checking finalized state…' : 'Check wallet'}
      </button>
      {status && <output>{status}</output>}
      {activeMigration && (
        <p>
          On your signing machine, check the installed CLI with{' '}
          <code>btcli wallet pq-status --help</code> and{' '}
          <code>btcli wallet migrate --help</code>. Review the destination key,
          address and current multisig approvals before signing.
        </p>
      )}
      <details>
        <summary>Set up a new PQ co-signer</summary>
        <ol>
          <li>
            Create the key on its signing machine with a compatible official
            SDK. Check the account types offered by{' '}
            <code>btcli wallet new-coldkey --help</code>.
          </li>
          <li>
            For a rotating wallet, check registration with{' '}
            <code>btcli wallet register --help</code> before receiving funds.
          </li>
          <li>
            In Accounts, add the public receiving address and select the signer
            scheme. Use the btcli option when reviewing proposals.
          </li>
        </ol>
      </details>
    </section>
  );
}
