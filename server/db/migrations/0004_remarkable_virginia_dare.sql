CREATE TABLE `checkout_decisions` (
	`path` text PRIMARY KEY NOT NULL,
	`decision` text NOT NULL,
	`worktree_of` text,
	`decided_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `managed_repos` (
	`path` text PRIMARY KEY NOT NULL,
	`branch_prefix` text DEFAULT '' NOT NULL,
	`base_branch` text,
	`forge_override` text,
	`created_at` integer NOT NULL
);
