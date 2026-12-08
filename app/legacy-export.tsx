import { useState } from 'react';

async function pages(table: string, workspace?: string) {
  const rows: Record<string, unknown>[] = [];
  const query = new URLSearchParams({ table });
  if (workspace) query.set('workspace', workspace);
  for (;;) {
    const response = await fetch('/api/legacy-export?' + query, {
      cache: 'no-store',
    });
    if (!response.ok)
      throw Error(
        'Export failed. Sign in to Sites with your original ChatGPT account and try again.',
      );
    const page = await response.json();
    if (
      page.format !== 'tensor-safe-legacy-export-v1' ||
      !Array.isArray(page.rows)
    )
      throw Error('Unexpected export format.');
    rows.push(...page.rows);
    if (page.next === null) return rows;
    if (
      typeof page.next !== 'string' ||
      page.next <= (query.get('after') || '')
    )
      throw Error('Invalid export cursor.');
    query.set('after', page.next);
  }
}

export function LegacyExport() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function download() {
    setBusy(true);
    try {
      const workspaces = await pages('workspaces');
      if (!workspaces.length) {
        setMessage('No earlier workspaces for this ChatGPT account.');
        return;
      }
      const records = [];
      for (const workspace of workspaces) {
        const id = String(workspace.id);
        records.push({
          workspace,
          members: await pages('members', id),
          audit: await pages('audit', id),
          settlements: await pages('settlements', id),
        });
      }
      const url = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify(
              { format: 'tensor-safe-legacy-export-v1', records },
              null,
              2,
            ),
          ],
          { type: 'application/json' },
        ),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'tensor-safe-legacy-workspaces.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage('Export downloaded. Store it privately.');
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>Workspaces created with ChatGPT sign-in</summary>
      <p>
        Download your previous workspace records and audit history. New
        workspaces use wallet sign-in.
      </p>
      <button className="button outline" disabled={busy} onClick={download}>
        {busy ? 'Exporting…' : 'Download earlier workspaces'}
      </button>
      <output>{message}</output>
    </details>
  );
}
