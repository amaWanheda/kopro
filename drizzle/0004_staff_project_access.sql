CREATE TABLE `staff_project_access` (
	`user_id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `staff_project_access_pk` PRIMARY KEY(`user_id`,`project_id`)
);
--> statement-breakpoint
ALTER TABLE `staff_project_access` ADD CONSTRAINT `staff_project_access_user_id_staff_members_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `staff_members`(`user_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `staff_project_access` ADD CONSTRAINT `staff_project_access_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `staff_project_access_project_idx` ON `staff_project_access` (`project_id`);--> statement-breakpoint
-- Copia el proyecto fijo de cada usuario como su primer acceso (el superadmin no tiene).
INSERT INTO `staff_project_access` (`user_id`, `project_id`, `created_at`)
	SELECT `user_id`, `project_id`, `created_at` FROM `staff_members` WHERE `project_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `staff_members` DROP CONSTRAINT `staff_members_project_by_role`;--> statement-breakpoint
ALTER TABLE `staff_members` DROP CONSTRAINT `staff_members_active_project_superadmin`;--> statement-breakpoint
-- El proyecto que tenía queda como el último elegido: sigue entrando al mismo.
UPDATE `staff_members` SET `active_project_id` = `project_id` WHERE `project_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `staff_members` DROP FOREIGN KEY `staff_members_project_id_projects_id_fk`;
--> statement-breakpoint
DROP INDEX `staff_members_project_idx` ON `staff_members`;--> statement-breakpoint
ALTER TABLE `staff_members` DROP COLUMN `project_id`;
