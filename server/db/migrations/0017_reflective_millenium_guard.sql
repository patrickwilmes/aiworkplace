CREATE TABLE `work_item_descriptions` (
	`work_item_id` integer PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`truncated` integer NOT NULL,
	`generated_at` integer NOT NULL,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
