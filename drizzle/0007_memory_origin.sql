ALTER TABLE `memories` ADD `shared` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `owner_confirmed` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memories` ADD `source_message_id` integer REFERENCES messages(id) ON DELETE SET NULL;