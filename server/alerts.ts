// Owner-managed alert webhooks: settings routes and SSRF-safe delivery.
// Webhook URLs are bearer secrets: sealed at rest, shown only to the owner,
// never logged.
import { z } from 'zod';
import {
  webhookSchema,
  workerWebhookTransport,
  type WebhookTransport,
} from './webhook-transport';
import { plainName } from '@/lib/alerts';
import { idSchema } from '@/lib/domain';
import { deliveryStatus, retryAlerts } from './outbox';
import {
  HttpError,
  body,
  db,
  failure,
  identity,
  noCache,
  readWorkspace,
  seal,
  unseal,
} from '@/lib/server';

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    webhooks: z
      .array(webhookSchema)
      .max(3)
      .refine((w) => new Set(w).size === w.length, 'Remove duplicate URLs'),
  })
  .strict();

export { webhookSchema } from './webhook-transport';
let transport: WebhookTransport = workerWebhookTransport;
let background: 'off' | 'continuous' | 'scheduled' = 'off';
// Bootstrap configuration only, never selected from a visitor request.
export function setWebhookTransport(value: WebhookTransport) {
  transport = value;
}
export function setAlertBackground(value: typeof background) {
  background = value;
}
export const alertRuntime = () => ({ webhooks: transport.kind, background });
export async function deliver(url: string, payload: unknown) {
  await transport.deliver(url, payload);
}

const binding = (workspace: string) => `${workspace}:webhook`;
export async function webhooks(workspace: string, stored?: string) {
  const row = stored
    ? { webhooks: stored }
    : await db()
        .prepare('SELECT webhooks FROM alerts WHERE workspace_id=?')
        .bind(workspace)
        .first<{ webhooks: string }>();
  return row
    ? z
        .array(z.string())
        .parse(JSON.parse(unseal(row.webhooks, binding(workspace))))
    : [];
}

async function owned(request: Request, id: string, owner: boolean) {
  const user = await identity(request);
  idSchema.parse(id);
  const w = await readWorkspace(id, user.userId);
  if (owner && w.role !== 'owner')
    throw new HttpError(403, 'Only the workspace owner manages alerts');
  return w;
}

export async function getAlerts(request: Request, id: string) {
  try {
    const w = await owned(request, id, false);
    const row = await db()
      .prepare('SELECT enabled,webhooks FROM alerts WHERE workspace_id=?')
      .bind(id)
      .first<{ enabled: number; webhooks: string }>();
    const urls = row ? await webhooks(id, row.webhooks) : [];
    // Members learn whether alerts are on; only the owner sees the URLs.
    return Response.json(
      {
        enabled: Boolean(row?.enabled),
        count: urls.length,
        delivery: await deliveryStatus(db(), id),
        runtime: alertRuntime(),
        ...(w.role === 'owner' ? { webhooks: urls } : {}),
      },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

export async function putAlerts(request: Request, id: string) {
  try {
    await owned(request, id, true);
    const { enabled, webhooks: urls } = settingsSchema.parse(
      await body(request),
    );
    for (const u of urls) await transport.validate(u);
    await db()
      .prepare(
        'INSERT INTO alerts(workspace_id,enabled,webhooks) VALUES(?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET enabled=excluded.enabled,webhooks=excluded.webhooks',
      )
      .bind(id, enabled ? 1 : 0, seal(JSON.stringify(urls), binding(id)))
      .run();
    return Response.json(
      { enabled, count: urls.length, webhooks: urls },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

export async function testAlerts(request: Request, id: string) {
  try {
    const w = await owned(request, id, true);
    z.object({})
      .strict()
      .parse(await body(request));
    const text = `Tensor Safe test alert for ${plainName(w.name)}. Alerts reach this channel.`;
    const results = await Promise.all(
      (await webhooks(id)).map((url) =>
        deliver(url, { content: text, text, event: { kind: 'test' } }).then(
          () => ({ ok: true }),
          (e: Error) => ({ ok: false, error: reason(e) }),
        ),
      ),
    );
    return Response.json({ results }, { headers: noCache });
  } catch (e) {
    return failure(e);
  }
}

export async function retryFailedAlerts(request: Request, id: string) {
  try {
    await owned(request, id, true);
    z.object({})
      .strict()
      .parse(await body(request));
    const result = await retryAlerts(db(), id);
    return Response.json(
      { retried: result.meta.changes },
      { headers: noCache },
    );
  } catch (e) {
    return failure(e);
  }
}

/** A failure reason safe to show or log: never the URL. */
export const reason = (e: Error) =>
  e instanceof HttpError || /^HTTP \d+$/.test(e.message)
    ? e.message
    : e.name === 'TimeoutError' || e.name === 'AbortError'
      ? 'Timed out'
      : 'Connection failed';
