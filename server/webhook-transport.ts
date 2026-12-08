import { z } from 'zod';
import { HttpError } from '@/lib/server';

export const webhookSchema = z
  .string()
  .max(512)
  .transform((v, ctx) => {
    try {
      const u = new URL(v);
      if (u.protocol === 'https:' && !u.port && !u.username && !u.password)
        return u.href;
    } catch {}
    ctx.addIssue({
      code: 'custom',
      message: 'Use an https:// webhook URL without a port or credentials',
    });
    return z.NEVER;
  });
export type WebhookTransport = {
  kind: 'public-https' | 'providers-only';
  validate(url: string): Promise<void>;
  deliver(url: string, payload: unknown): Promise<void>;
};
/** Workers cannot pin DNS. Restrict egress to provider-controlled HTTPS paths. */
export function providerWebhook(url: string) {
  const target = new URL(webhookSchema.parse(url));
  const allowed =
    target.hostname === 'discord.com'
      ? /^\/api\/webhooks\/[0-9]+\/[A-Za-z0-9._-]+$/.test(target.pathname)
      : target.hostname === 'hooks.slack.com' &&
        /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(
          target.pathname,
        );
  if (!allowed || target.search || target.hash)
    throw new HttpError(
      400,
      'This deployment supports Discord and Slack HTTPS webhook URLs only',
    );
  return target;
}
export const workerWebhookTransport: WebhookTransport = {
  kind: 'providers-only',
  validate: async (url) => {
    providerWebhook(url);
  },
  async deliver(url, payload) {
    const target = providerWebhook(url); // Revalidate every retry, not only settings.
    const response = await fetch(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    await response.body?.cancel().catch(() => {});
    if (response.status < 200 || response.status >= 300)
      throw Error(`HTTP ${response.status}`);
  },
};
