-- Watch & notify: per-workspace alert settings (webhook URLs sealed), the
-- watcher's last processed block per network, and one row per delivered
-- (event, webhook) so restarts and extra instances never double-send.
CREATE TABLE `alerts` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`webhooks` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
CREATE INDEX `alerts_enabled` ON `alerts` (`enabled`);

CREATE TABLE `watch_cursor` (
	`network` text PRIMARY KEY NOT NULL,
	`height` integer NOT NULL
);

CREATE TABLE `alert_deliveries` (
	`network` text NOT NULL,
	`block_hash` text NOT NULL,
	`event_index` integer NOT NULL,
	`webhook` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`network`, `block_hash`, `event_index`, `webhook`)
);
CREATE INDEX `alert_deliveries_created` ON `alert_deliveries` (`created_at`);
