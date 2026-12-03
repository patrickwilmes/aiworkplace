CREATE TABLE `daily_agenda` (
	`id` integer PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`generated_at` integer NOT NULL,
	`window_start` integer NOT NULL,
	`model` text NOT NULL
);
