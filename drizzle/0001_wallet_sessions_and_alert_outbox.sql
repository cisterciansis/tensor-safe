CREATE TABLE `alert_deliveries` (
	`network` text NOT NULL,
	`block_hash` text NOT NULL,
	`event_index` integer NOT NULL,
	`webhook` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`network`, `block_hash`, `event_index`, `webhook`)
);
--> statement-breakpoint
CREATE INDEX `alert_deliveries_created` ON `alert_deliveries` (`created_at`);--> statement-breakpoint
CREATE TABLE `alert_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`network` text NOT NULL,
	`block_hash` text NOT NULL,
	`event_index` integer NOT NULL,
	`webhook` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`available_at` integer NOT NULL,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`delivered_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "alert_outbox_status" CHECK("alert_outbox"."status" IN ('pending','sending','delivered','failed','cancelled'))
);
--> statement-breakpoint
CREATE INDEX `alert_outbox_due` ON `alert_outbox` (`status`,`available_at`,`lease_until`);--> statement-breakpoint
CREATE INDEX `alert_outbox_workspace` ON `alert_outbox` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `alerts` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`enabled` integer NOT NULL,
	`webhooks` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `alerts_enabled` ON `alerts` (`enabled`);--> statement-breakpoint
CREATE TABLE `chain_login_challenges` (
	`nonce` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`remark` text NOT NULL,
	`secret_hash` text NOT NULL,
	`expires` integer NOT NULL,
	`claim` text
);
--> statement-breakpoint
CREATE INDEX `chain_login_expiry` ON `chain_login_challenges` (`expires`);--> statement-breakpoint
CREATE TABLE `challenges` (
	`nonce` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`message` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `challenges_expires` ON `challenges` (`expires`);--> statement-breakpoint
CREATE INDEX `challenges_address` ON `challenges` (`address`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`expires` integer NOT NULL,
	`credential` text DEFAULT 'classical' NOT NULL,
	`authority` text DEFAULT 'classical' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_expires` ON `sessions` (`expires`);--> statement-breakpoint
CREATE TABLE `signed_nonces` (
	`nonce` text PRIMARY KEY NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `signed_nonces_expires` ON `signed_nonces` (`expires`);--> statement-breakpoint
CREATE TABLE `watch_cursor` (
	`network` text PRIMARY KEY NOT NULL,
	`height` integer NOT NULL
);
