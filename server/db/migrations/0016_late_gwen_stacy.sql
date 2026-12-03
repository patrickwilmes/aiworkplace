CREATE TABLE `sprint_members` (
	`sprint_id` integer NOT NULL,
	`work_item_id` integer NOT NULL,
	PRIMARY KEY(`sprint_id`, `work_item_id`),
	FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
