# Hosted alert operation

The Worker and Node server share settings, event matching, encrypted outbox, leases, retry policy and cursor logic. Their network transports differ deliberately.

## Webhook transport

The Node server installs `nodeWebhookTransport` at startup. It supports arbitrary public HTTPS webhooks, validates every resolved address, pins the outgoing connection to a checked address and rejects redirects.

Workers cannot perform equivalent DNS pinning. Their default transport accepts only exact HTTPS hosts and provider-owned webhook paths:

- `discord.com/api/webhooks/{numeric id}/{token}`
- `hooks.slack.com/services/{team}/{channel}/{token}`

No custom hosts, credentials, non-default ports, query strings, fragments or redirects are accepted. Every retry revalidates the destination. The request times out after five seconds; response bodies and destination URLs are not logged. This trust boundary relies on Discord/Slack controlling these hostnames, rather than accepting user-controlled DNS. Use the Node deployment for custom integrations.

## Unattended monitoring

`runScheduledAlerts()` is a finite HTTP-only job. A host-owned scheduled handler must invoke it inside the same request-local database and encryption-key context as the API. Each run processes at most eight blocks per active network and eight outbox attempts, persists the cursor only after enqueue succeeds, and resumes unfinished work on the next run. Retry processing runs before and after chain scanning so a chain outage does not stop already queued delivery. Concurrent delivery uses the existing outbox leases; cursor updates never regress.

A Cloudflare Worker `scheduled(event, env, ctx)` export alone does not install a cron trigger. On infrastructure supporting Cron Triggers, an operator must configure a one-minute trigger and verify invocation and database readback. Monitor failed invocations and backlog: runtime limits or RPC throttling can prevent catch-up. Gaps beyond 300 blocks remain outside the supported backfill window.

The current Sites hosting manifest does not provide a verified Cron Trigger declaration. Sites describes unattended work through a linked cloud automation plus an authenticated writer. This port does not expose an unauthenticated scheduling URL or start work on visitor requests. Until a supported unattended invocation is configured and tested, background alerts are **off on Sites**. Webhook settings and manual test delivery can work while background monitoring and retries are off.

`GET /api/workspaces/{id}/alerts` reports actual bootstrap policy in `runtime.webhooks` and `runtime.background`. The Settings UI uses this capability response, not the URL/domain, to explain the current state. `setAlertBackground('scheduled')` is reserved for a host with an installed scheduler; an isolated/manual invocation must not set it. Node's running watcher reports `continuous`; an unstarted Node watcher also reports `off`.

Browser notifications are separate: they work only while the page is open. They do not replace an unattended watcher, and alerts must not be the only protection for a time-sensitive proxy veto.
