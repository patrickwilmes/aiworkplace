CREATE TABLE `checklist_ticks` (
	`work_item_id` integer NOT NULL,
	`item_id` text NOT NULL,
	`ticked_at` integer NOT NULL,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `checklist_ticks_pk` ON `checklist_ticks` (`work_item_id`,`item_id`);