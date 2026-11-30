CREATE TABLE `inbox_tickets` (
	`key` text PRIMARY KEY NOT NULL,
	`summary` text NOT NULL,
	`status` text NOT NULL,
	`url` text NOT NULL,
	`dismissed` integer DEFAULT false NOT NULL,
	`seen` integer DEFAULT true NOT NULL,
	`fetched_at` integer NOT NULL
);
