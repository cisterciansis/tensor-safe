-- Durable at-least-once delivery. Payloads use the application's DATA_KEY;
-- destinations are hashes referencing the separately sealed alert settings.
CREATE TABLE alert_outbox (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id),
  network text NOT NULL,
  block_hash text NOT NULL,
  event_index integer NOT NULL,
  webhook text NOT NULL,
  payload text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','delivered','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  available_at integer NOT NULL,
  lease_until integer NOT NULL DEFAULT 0,
  lease_token text,
  last_error text,
  created_at integer NOT NULL,
  delivered_at integer
);
CREATE INDEX alert_outbox_due ON alert_outbox(status,available_at,lease_until);
CREATE INDEX alert_outbox_workspace ON alert_outbox(workspace_id,created_at);
