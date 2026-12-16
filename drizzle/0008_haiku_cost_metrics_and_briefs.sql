CREATE TABLE `haiku_briefs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`slot` text NOT NULL,
	`state` text NOT NULL,
	`hold_id` integer NOT NULL,
	`provider_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `haiku_brief_owner_slot_unq` ON `haiku_briefs` (`user_id`,`slot`);--> statement-breakpoint
ALTER TABLE `usage` ADD `cost_micros` integer;--> statement-breakpoint
ALTER TABLE `usage` ADD `transport` text;