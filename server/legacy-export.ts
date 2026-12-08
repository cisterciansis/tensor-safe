import { z } from 'zod';
import { addressSchema } from '@/lib/domain';
import {
  auditBinding,
  db,
  failure,
  HttpError,
  noCache,
  unseal,
} from '@/lib/server';

const querySchema = z
  .object({
    table: z
      .enum(['workspaces', 'audit', 'members', 'settlements'])
      .default('workspaces'),
    workspace: z.string().min(1).max(200).optional(),
    after: z.string().max(500).default(''),
  })
  .strict();
/** Worker-only recovery endpoint. The principal comes exclusively from Sites dispatch,
 * never a request body/query or the wallet session. Do not mount on the Node server. */
export async function exportLegacy(request: Request, principal: string | null) {
  try {
    if (request.method !== 'GET') throw new HttpError(405, 'GET required');
    if (!principal)
      throw new HttpError(
        401,
        'Sign in with ChatGPT to export legacy workspaces',
      );
    if (addressSchema.safeParse(principal).success)
      throw new HttpError(403, 'Legacy Sites identity required');
    const params = querySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const database = db();
    const limit = params.table === 'workspaces' ? 5 : 100;
    let rows: Record<string, unknown>[];
    let cursor: string;
    if (params.table === 'workspaces') {
      rows = (
        await database
          .prepare(`SELECT w.*, CASE WHEN w.owner=? THEN 'owner' ELSE m.role END AS role
        FROM workspaces w JOIN legacy_workspaces l ON l.workspace_id=w.id AND l.owner=w.owner LEFT JOIN members m ON m.workspace_id=w.id AND m.user_id=?
        WHERE (w.owner=? OR m.user_id=?) AND w.id>? ORDER BY w.id LIMIT ?`)
          .bind(
            principal,
            principal,
            principal,
            principal,
            params.after,
            limit + 1,
          )
          .all()
      ).results;
      cursor = 'id';
    } else {
      if (!params.workspace) throw new HttpError(400, 'Workspace is required');
      const access = await database
        .prepare(`SELECT w.id,w.owner FROM workspaces w JOIN legacy_workspaces l ON l.workspace_id=w.id AND l.owner=w.owner LEFT JOIN members m
        ON m.workspace_id=w.id AND m.user_id=? WHERE w.id=? AND (w.owner=? OR m.user_id=?)`)
        .bind(principal, params.workspace, principal, principal)
        .first();
      if (!access || addressSchema.safeParse(access.owner).success)
        throw new HttpError(404, 'Workspace not found');
      // Both identifiers come from this fixed server-side allowlist.
      cursor = { audit: 'id', members: 'user_id', settlements: 'evidence' }[
        params.table
      ];
      rows = (
        await database
          .prepare(
            `SELECT * FROM ${params.table} WHERE workspace_id=? AND ${cursor}>?
            AND EXISTS(SELECT 1 FROM workspaces w JOIN legacy_workspaces l ON l.workspace_id=w.id AND l.owner=w.owner LEFT JOIN members m ON m.workspace_id=w.id AND m.user_id=?
              WHERE w.id=? AND (w.owner=? OR m.user_id=?)) ORDER BY ${cursor} LIMIT ?`,
          )
          .bind(
            params.workspace,
            params.after,
            principal,
            params.workspace,
            principal,
            principal,
            limit + 1,
          )
          .all()
      ).results;
    }
    const more = rows.length > limit;
    rows = rows.slice(0, limit);
    const next = more ? String(rows.at(-1)![cursor]) : null;
    if (params.table === 'workspaces')
      rows = rows.filter((row) => !addressSchema.safeParse(row.owner).success);
    // Plaintext is allowed only for the migration-captured, Sites-owned recovery scope.
    const legacyText = (text: string, binding: string) =>
      text.startsWith('enc:') ? unseal(text, binding) : text;
    for (const row of rows) {
      if (params.table === 'workspaces')
        row.state = JSON.parse(
          legacyText(String(row.state), `${String(row.id)}:state`),
        );
      if (params.table === 'audit')
        row.details = JSON.parse(
          legacyText(
            String(row.details),
            auditBinding(
              String(row.workspace_id),
              String(row.id),
              Number(row.version),
              String(row.actor),
              String(row.action),
            ),
          ),
        );
    }
    return Response.json(
      {
        format: 'tensor-safe-legacy-export-v1',
        table: params.table,
        workspace: params.workspace ?? null,
        rows,
        next,
      },
      { headers: noCache },
    );
  } catch (error) {
    return failure(error);
  }
}
