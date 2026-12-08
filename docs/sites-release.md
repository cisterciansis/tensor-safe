# Hosted release

The Sites deployment keeps its existing origin and D1 database. Node container deployments keep their own runtime, database and watcher. For Sites release validation run `npm ci --ignore-scripts`, `npm run check`, `npm test`, and `npm run test:sites` in a clean checkout. The last command builds the Worker, compares its served assets to the SPA build and exercises native D1 transactions and migrations.

The release build embeds its Git revision in `GET /api/release` and the `X-Tensor-Safe-Revision` header. If the Sites source mirror has a different history, set `SITES_RELEASE_COMMIT` to the reviewed GitHub SHA. The build requires an identical Git tree. Compare live bytes and hosted archive digest against the release artifact. A server-reported revision alone does not prove independent attestation.

Set a persistent `DATA_KEY` via Sites secrets before permitting wallet writes. Existing Sites records use a separate read-only recovery path. See [storage](sites-storage.md), [background alerts](hosted-alerts.md), and the [PQ offline workflow](pq-offline.md).
