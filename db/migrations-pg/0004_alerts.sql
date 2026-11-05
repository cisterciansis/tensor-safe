-- Postgres twin of ../migrations/0004_alerts.sql. Times are epoch ms.
CREATE TABLE alerts (
	workspace_id text PRIMARY KEY REFERENCES workspaces(id),
	enabled integer NOT NULL,
	webhooks text NOT NULL
);
CREATE INDEX alerts_enabled ON alerts (enabled);

CREATE TABLE watch_cursor (
	network text PRIMARY KEY,
	height bigint NOT NULL
);

CREATE TABLE alert_deliveries (
	network text NOT NULL,
	block_hash text NOT NULL,
	event_index integer NOT NULL,
	webhook text NOT NULL,
	created_at bigint NOT NULL,
	PRIMARY KEY (network, block_hash, event_index, webhook)
);
CREATE INDEX alert_deliveries_created ON alert_deliveries (created_at);
