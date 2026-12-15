ALTER TABLE `usage` ADD `cache_write_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `usage` ADD `metered_request` integer DEFAULT false NOT NULL;
