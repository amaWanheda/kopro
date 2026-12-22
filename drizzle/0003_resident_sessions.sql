-- Paso 3B: sesiones propias de residentes (sin Supabase) y actor de audit_log separado.
-- audit_log es inmutable: si tiene filas de residentes con ids de Supabase Auth en actor_user_id,
-- la llave foránea a users falla (errno 1452). Solo hubo datos de prueba: resetea esa base.
CREATE TABLE `resident_sessions` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`token_hash` char(64) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`expires_at` datetime(3) NOT NULL,
	`last_activity_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `resident_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `resident_sessions_token_hash_unique` UNIQUE(`token_hash`),
	CONSTRAINT `resident_sessions_token_hash_format` CHECK(`resident_sessions`.`token_hash` regexp '(?-i)^[0-9a-f]{64}$'),
	CONSTRAINT `resident_sessions_expiry_after_creation` CHECK(`resident_sessions`.`expires_at` > `resident_sessions`.`created_at`)
);
--> statement-breakpoint
ALTER TABLE `residents` DROP INDEX `residents_auth_user_id_unique`;--> statement-breakpoint
ALTER TABLE `audit_log` DROP CONSTRAINT `audit_log_actor_consistent`;--> statement-breakpoint
ALTER TABLE `audit_log` MODIFY COLUMN `actor_type` enum('user','resident','system') NOT NULL;--> statement-breakpoint
ALTER TABLE `audit_log` ADD `actor_resident_id` char(36);--> statement-breakpoint
ALTER TABLE `resident_sessions` ADD CONSTRAINT `resident_sessions_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `resident_sessions` ADD CONSTRAINT `resident_sessions_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `resident_sessions_resident_idx` ON `resident_sessions` (`project_id`,`resident_id`,`lot_id`);--> statement-breakpoint
CREATE INDEX `resident_sessions_expires_idx` ON `resident_sessions` (`expires_at`);--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_single_actor` CHECK (`audit_log`.`actor_user_id` is null or `audit_log`.`actor_resident_id` is null);--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_actor_consistent` CHECK ((`audit_log`.`actor_type` = 'user') = (`audit_log`.`actor_user_id` is not null)
        and (`audit_log`.`actor_type` = 'resident') = (`audit_log`.`actor_resident_id` is not null));--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_actor_user_id_users_id_fk` FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_actor_resident_fk` FOREIGN KEY (`project_id`,`actor_resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `residents` DROP COLUMN `auth_user_id`;