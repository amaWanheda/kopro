CREATE TABLE `certificate_signers` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`name` varchar(120) NOT NULL,
	`title` varchar(120) NOT NULL,
	`signature_png` mediumblob NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `certificate_signers_id` PRIMARY KEY(`id`),
	CONSTRAINT `certificate_signers_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `certificate_signers_name_not_empty` CHECK(length(trim(`certificate_signers`.`name`)) > 0),
	CONSTRAINT `certificate_signers_title_not_empty` CHECK(length(trim(`certificate_signers`.`title`)) > 0),
	CONSTRAINT `certificate_signers_png_size` CHECK(length(`certificate_signers`.`signature_png`) between 8 and 204800)
);
--> statement-breakpoint
CREATE TABLE `peace_certificates` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`number` int NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`signer_id` char(36) NOT NULL,
	`issued_on` date NOT NULL,
	`valid_until` date NOT NULL,
	`resident_name` text NOT NULL,
	`block_number` varchar(5) NOT NULL,
	`lot_number` varchar(5) NOT NULL,
	`issued_by_user_id` char(36),
	`issued_by_resident_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `peace_certificates_id` PRIMARY KEY(`id`),
	CONSTRAINT `peace_certificates_project_number_unique` UNIQUE(`project_id`,`number`),
	CONSTRAINT `peace_certificates_number_positive` CHECK(`peace_certificates`.`number` > 0),
	CONSTRAINT `peace_certificates_validity` CHECK(`peace_certificates`.`valid_until` > `peace_certificates`.`issued_on`),
	CONSTRAINT `peace_certificates_single_issuer` CHECK((`peace_certificates`.`issued_by_user_id` is null) <> (`peace_certificates`.`issued_by_resident_id` is null)),
	CONSTRAINT `peace_certificates_resident_name_not_empty` CHECK(length(trim(`peace_certificates`.`resident_name`)) > 0),
	CONSTRAINT `peace_certificates_block_number_format` CHECK(`peace_certificates`.`block_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'),
	CONSTRAINT `peace_certificates_lot_number_format` CHECK(`peace_certificates`.`lot_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$')
);
--> statement-breakpoint
ALTER TABLE `certificate_signers` ADD CONSTRAINT `certificate_signers_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `certificate_signers` ADD CONSTRAINT `certificate_signers_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_issued_by_user_id_users_id_fk` FOREIGN KEY (`issued_by_user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_signer_fk` FOREIGN KEY (`project_id`,`signer_id`) REFERENCES `certificate_signers`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `peace_certificates` ADD CONSTRAINT `peace_certificates_issuer_resident_fk` FOREIGN KEY (`project_id`,`issued_by_resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `certificate_signers_project_created_idx` ON `certificate_signers` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `peace_certificates_lot_idx` ON `peace_certificates` (`project_id`,`lot_id`,`resident_id`,`valid_until`);--> statement-breakpoint
-- Firmantes y certificados de paz y salvo: no se editan ni se borran (escrito a mano).
-- Un cambio de firmante es una fila nueva; los certificados conservan la firma con que salieron.
CREATE TRIGGER `certificate_signers_no_update` BEFORE UPDATE ON `certificate_signers` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla certificate_signers es inmutable: UPDATE no está permitido. Registra un firmante nuevo.';
--> statement-breakpoint
CREATE TRIGGER `certificate_signers_no_delete` BEFORE DELETE ON `certificate_signers` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla certificate_signers es inmutable: DELETE no está permitido. Registra un firmante nuevo.';
--> statement-breakpoint
CREATE TRIGGER `peace_certificates_no_update` BEFORE UPDATE ON `peace_certificates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla peace_certificates es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `peace_certificates_no_delete` BEFORE DELETE ON `peace_certificates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla peace_certificates es inmutable: DELETE no está permitido.';
