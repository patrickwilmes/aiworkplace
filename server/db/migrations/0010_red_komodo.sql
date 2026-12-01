CREATE TABLE `dismissed_merge_requests` (
	`repo_path` text NOT NULL,
	`forge` text NOT NULL,
	`number` integer NOT NULL,
	`dismissed_at` integer NOT NULL,
	PRIMARY KEY(`repo_path`, `forge`, `number`)
);
