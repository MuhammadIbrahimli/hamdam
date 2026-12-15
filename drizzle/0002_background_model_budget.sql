CREATE TABLE `model_budget_holds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`day` text NOT NULL,
	`reserved_micros` integer NOT NULL,
	`actual_micros` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `model_budget_owner_day_idx` ON `model_budget_holds` (`user_id`,`day`);