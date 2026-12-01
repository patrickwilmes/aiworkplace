CREATE TABLE `skip_acknowledgements` (
	`work_item_id` integer NOT NULL,
	`status` text NOT NULL,
	`acknowledged_at` integer NOT NULL,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skip_acknowledgements_pk` ON `skip_acknowledgements` (`work_item_id`,`status`);