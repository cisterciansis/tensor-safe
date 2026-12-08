# Sites storage and legacy recovery

Sites binds D1 per request with `withStore(openD1(env.DB), work, env.DATA_KEY)`.
The optional 32-byte base64 DATA_KEY is request-local. Configure it through the
Sites secret store, never in build configuration. New wallet state, audit details,
and webhook destinations/payloads are encrypted when the key is present.
Node SQLite/Postgres initialization remains in `server/db-node.ts`.

D1 uses native ordered atomic `batch` calls. Conditional writes remain in SQL;
JavaScript must not substitute read-then-write transactions. Failure of any batch
statement rolls back the complete batch, including version changes and nonces.
Run `npm run test:d1` for actual local D1 migrations, rollback, concurrency,
sessions, legacy export, encryption context, and outbox regression checks.

The original Sites migration and snapshot are preserved. Append migrations under
`drizzle/`, retaining journal/snapshot history. Migration 0002 snapshots the IDs
and original owners of workspaces that existed before the wallet-based port.
Application code must never add entries to that recovery scope.

Only the Sites Worker mounts `/api/legacy-export`. Dispatch supplies the trusted
`oai-authenticated-user-id`; query/body strings and wallet cookies cannot choose
this principal. The endpoint requires a non-wallet Sites principal and a matching
owner/member in an original legacy workspace whose owner is unchanged and is
also outside the wallet namespace. It accepts plaintext only for those recovery
records, allowing a DATA_KEY to protect new wallet records without rewriting or
losing old signed history. Normal wallet routes retain strict encrypted-store
plaintext rejection. Do not mount this endpoint on an untrusted header ingress.

Export `table=workspaces` first; then export each workspace's `audit`, `members`,
and `settlements` using `workspace=<id>`. Continue each query with `after=<next>`
until `next` is null. All pages are authorized separately; revocation stops
further access. There is no identity relinking, authority rewrite, webhook-secret
export, or wallet import that silently converts historical agreements. Recovery
is read-only; historical authority is retained in the exported records.
