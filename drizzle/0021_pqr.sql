CREATE TABLE `pqr_attachments` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`request_id` char(36) NOT NULL,
	`position` tinyint NOT NULL,
	`jpeg` mediumblob NOT NULL,
	`width` smallint NOT NULL,
	`height` smallint NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `pqr_attachments_id` PRIMARY KEY(`id`),
	CONSTRAINT `pqr_attachments_position_unique` UNIQUE(`project_id`,`request_id`,`position`),
	CONSTRAINT `pqr_attachments_position` CHECK(`pqr_attachments`.`position` between 1 and 3),
	CONSTRAINT `pqr_attachments_size` CHECK(length(`pqr_attachments`.`jpeg`) between 4 and 307200),
	CONSTRAINT `pqr_attachments_dimensions` CHECK(`pqr_attachments`.`width` between 1 and 1600 and `pqr_attachments`.`height` between 1 and 1600)
);
--> statement-breakpoint
CREATE TABLE `pqr_messages` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`request_id` char(36) NOT NULL,
	`author` enum('resident','staff') NOT NULL,
	`resident_id` char(36),
	`user_id` char(36),
	`visibility` enum('public','internal') NOT NULL,
	`body` text NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `pqr_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `pqr_messages_single_author` CHECK((`pqr_messages`.`author` = 'resident') = (`pqr_messages`.`resident_id` is not null)
        and (`pqr_messages`.`author` = 'staff') = (`pqr_messages`.`user_id` is not null)),
	CONSTRAINT `pqr_messages_internal_staff_only` CHECK(`pqr_messages`.`visibility` = 'public' or `pqr_messages`.`author` = 'staff'),
	CONSTRAINT `pqr_messages_body_length` CHECK(char_length(trim(`pqr_messages`.`body`)) between 1 and 3000)
);
--> statement-breakpoint
CREATE TABLE `pqr_requests` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`number` int NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`type` enum('petition','complaint','claim') NOT NULL,
	`subject` varchar(120) NOT NULL,
	`status` enum('received','in_progress','answered','closed') NOT NULL DEFAULT 'received',
	`response_days` smallint NOT NULL,
	`due_on` date NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`status_changed_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`answered_at` datetime(3),
	`closed_at` datetime(3),
	`closed_by` char(36),
	CONSTRAINT `pqr_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `pqr_requests_project_number_unique` UNIQUE(`project_id`,`number`),
	CONSTRAINT `pqr_requests_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `pqr_requests_number_positive` CHECK(`pqr_requests`.`number` > 0),
	CONSTRAINT `pqr_requests_subject_length` CHECK(char_length(trim(`pqr_requests`.`subject`)) between 1 and 120),
	CONSTRAINT `pqr_requests_response_days` CHECK(`pqr_requests`.`response_days` between 1 and 60),
	CONSTRAINT `pqr_requests_closed_consistent` CHECK((`pqr_requests`.`status` = 'closed') = (`pqr_requests`.`closed_at` is not null)
        and (`pqr_requests`.`closed_at` is null) = (`pqr_requests`.`closed_by` is null)
        and (`pqr_requests`.`status` <> 'closed' or `pqr_requests`.`answered_at` is not null)),
	CONSTRAINT `pqr_requests_answered_status` CHECK(`pqr_requests`.`status` <> 'answered' or `pqr_requests`.`answered_at` is not null)
);
--> statement-breakpoint
CREATE TABLE `pqr_settings` (
	`project_id` char(36) NOT NULL,
	`response_days` smallint NOT NULL,
	`updated_by` char(36) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `pqr_settings_project_id` PRIMARY KEY(`project_id`),
	CONSTRAINT `pqr_settings_response_days` CHECK(`pqr_settings`.`response_days` between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE `pqr_attachments` ADD CONSTRAINT `pqr_attachments_request_fk` FOREIGN KEY (`project_id`,`request_id`) REFERENCES `pqr_requests`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_messages` ADD CONSTRAINT `pqr_messages_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_messages` ADD CONSTRAINT `pqr_messages_request_fk` FOREIGN KEY (`project_id`,`request_id`) REFERENCES `pqr_requests`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_messages` ADD CONSTRAINT `pqr_messages_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_requests` ADD CONSTRAINT `pqr_requests_closed_by_users_id_fk` FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_requests` ADD CONSTRAINT `pqr_requests_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_requests` ADD CONSTRAINT `pqr_requests_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_settings` ADD CONSTRAINT `pqr_settings_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pqr_settings` ADD CONSTRAINT `pqr_settings_updated_by_users_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `pqr_messages_request_idx` ON `pqr_messages` (`project_id`,`request_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `pqr_messages_resident_idx` ON `pqr_messages` (`project_id`,`resident_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `pqr_requests_resident_idx` ON `pqr_requests` (`project_id`,`resident_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `pqr_requests_queue_idx` ON `pqr_requests` (`project_id`,`status`,`due_on`);--> statement-breakpoint
-- PQR (escrito a mano): mensajes y fotos no se editan ni se borran; de la PQR solo
-- cambian el estado y sus fechas, nunca se borra y una cerrada no vuelve atrás.
CREATE TRIGGER `pqr_requests_guard_update` BEFORE UPDATE ON `pqr_requests` FOR EACH ROW
BEGIN
  IF OLD.`status` = 'closed' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_requests: una PQR cerrada no cambia.';
  END IF;
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`number` <=> OLD.`number`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`resident_id` <=> OLD.`resident_id`
       AND NEW.`type` <=> OLD.`type`
       AND NEW.`subject` <=> OLD.`subject`
       AND NEW.`response_days` <=> OLD.`response_days`
       AND NEW.`due_on` <=> OLD.`due_on`
       AND NEW.`created_at` <=> OLD.`created_at`
       -- Ninguna vuelve a «Recibida».
       AND (NEW.`status` <> 'received' OR OLD.`status` = 'received')
       AND NEW.`status_changed_at` >= OLD.`status_changed_at`
       -- Primera respuesta: solo de NULL a un valor, una vez.
       AND (NEW.`answered_at` <=> OLD.`answered_at` OR OLD.`answered_at` IS NULL)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_requests: solo cambian el estado y sus fechas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `pqr_requests_no_delete` BEFORE DELETE ON `pqr_requests` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_requests: las PQR no se borran.';
--> statement-breakpoint
-- Ningún mensaje entra en una PQR cerrada, y el residente solo escribe en las suyas.
CREATE TRIGGER `pqr_messages_guard_insert` BEFORE INSERT ON `pqr_messages` FOR EACH ROW
BEGIN
  DECLARE request_status VARCHAR(20);
  DECLARE request_resident CHAR(36);
  SELECT `status`, `resident_id` INTO request_status, request_resident
    FROM `pqr_requests` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`request_id`;
  IF request_status = 'closed' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_messages: una PQR cerrada no admite mensajes.';
  END IF;
  IF NEW.`author` = 'resident' AND NOT (NEW.`resident_id` <=> request_resident) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_messages: el residente solo escribe en sus PQR.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `pqr_messages_no_update` BEFORE UPDATE ON `pqr_messages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_messages: los mensajes no se editan.';
--> statement-breakpoint
CREATE TRIGGER `pqr_messages_no_delete` BEFORE DELETE ON `pqr_messages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_messages: los mensajes no se borran.';
--> statement-breakpoint
-- Las fotos solo se adjuntan al crear la PQR: mientras está recibida y sin respuesta.
CREATE TRIGGER `pqr_attachments_guard_insert` BEFORE INSERT ON `pqr_attachments` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `pqr_requests`
                  WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`request_id`
                    AND `status` = 'received' AND `answered_at` IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_attachments: las fotos solo se adjuntan al crear la PQR.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `pqr_attachments_no_update` BEFORE UPDATE ON `pqr_attachments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_attachments: las fotos no se editan.';
--> statement-breakpoint
CREATE TRIGGER `pqr_attachments_no_delete` BEFORE DELETE ON `pqr_attachments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'pqr_attachments: las fotos no se borran.';
