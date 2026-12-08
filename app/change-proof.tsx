import { useState } from 'react';
import { changeRemark, parseChange, type Attestation } from '@/lib/auth';

export function ChangeProof({
  message,
  signer,
  onSave,
  onCancel,
}: {
  message: string;
  signer: string;
  onSave: (proof: Attestation) => Promise<void>;
  onCancel: () => void;
}) {
  const [blockHash, setBlock] = useState('');
  const [index, setIndex] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const change = parseChange(message)!;
  const network = change.network === 'test' ? 'test' : 'finney';
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await onSave({
            message,
            signer,
            remark: {
              blockHash: blockHash.trim(),
              extrinsicIndex: Number(index),
            },
          });
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <strong>{change.summary}</strong>
      <p>
        Approve this change by sending a remark on{' '}
        {network === 'test' ? 'testnet' : 'Finney'} from {signer}. A network fee
        applies. The account and approval hash will be public. The workspace
        details stay off chain.
      </p>
      <label>
        Command for your signing machine
        <textarea
          readOnly
          rows={4}
          value={`btcli --network ${network} --wallet YOUR_WALLET --no-mev-shield call System.remark_with_event --args '${JSON.stringify({ remark: changeRemark(message) })}'`}
        />
      </label>
      <details>
        <summary>Review signed workspace details</summary>
        <pre>{message}</pre>
      </details>
      <p>
        After finalization, enter the receipt before{' '}
        {new Date(change.expiresAt).toLocaleTimeString()}.
      </p>
      <label>
        Finalized block hash
        <input
          required
          pattern="0x[0-9a-f]{64}"
          value={blockHash}
          onChange={(e) => setBlock(e.target.value)}
        />
      </label>
      <label>
        Extrinsic index in block
        <input
          required
          type="number"
          min="0"
          max="4294967295"
          step="1"
          value={index}
          onChange={(e) => setIndex(e.target.value)}
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="button primary" disabled={busy}>
        Verify and save
      </button>
      <button type="button" className="button outline" onClick={onCancel}>
        Back to editing
      </button>
    </form>
  );
}
