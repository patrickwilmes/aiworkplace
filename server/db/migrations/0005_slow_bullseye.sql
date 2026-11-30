CREATE TABLE `links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`work_item_id` integer NOT NULL,
	`repo_path` text NOT NULL,
	`branch` text NOT NULL,
	`worktree_path` text,
	`mr_ref` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`work_item_id`) REFERENCES `work_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `links_work_item_repo_branch` ON `links` (`work_item_id`,`repo_path`,`branch`);--> statement-breakpoint
CREATE UNIQUE INDEX `links_worktree_path` ON `links` (`worktree_path`);