CREATE TABLE `archive_records` (
	`work_item_id` integer PRIMARY KEY NOT NULL,
	`archived_at` integer NOT NULL,
	`archive_dir` text NOT NULL,
	`summary_json` text NOT NULL,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
