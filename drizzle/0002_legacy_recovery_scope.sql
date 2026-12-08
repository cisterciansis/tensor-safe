CREATE TABLE `legacy_workspaces` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
-- Capture only records that predate wallet-owned Sites workspaces. Never add to this table at runtime.
INSERT INTO legacy_workspaces(workspace_id, owner) SELECT id, owner FROM workspaces;
