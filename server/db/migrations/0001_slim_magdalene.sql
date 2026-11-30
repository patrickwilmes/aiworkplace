CREATE TABLE `work_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`title` text NOT NULL,
	`status` text DEFAULT 'Inbox' NOT NULL,
	`jira_key` text,
	`notes_md` text DEFAULT '' NOT NULL,
	`spec_path` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_activity_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `work_items_key_unique` ON `work_items` (`key`);