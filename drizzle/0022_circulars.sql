CREATE TABLE `circular_attachments` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`circular_id` char(36) NOT NULL,
	`file_name` varchar(120) NOT NULL,
	`pdf` mediumblob NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `circular_attachments_id` PRIMARY KEY(`id`),
	CONSTRAINT `circular_attachments_circular_unique` UNIQUE(`project_id`,`circular_id`),
	CONSTRAINT `circular_attachments_size` CHECK(length(`circular_attachments`.`pdf`) between 5 and 4194304),
	CONSTRAINT `circular_attachments_file_name` CHECK(char_length(trim(`circular_attachments`.`file_name`)) between 1 and 120
        and `circular_attachments`.`file_name` not regexp '[[:cntrl:]]'
        and locate('/', `circular_attachments`.`file_name`) = 0 and locate(char(92), `circular_attachments`.`file_name`) = 0)
);
--> statement-breakpoint
CREATE TABLE `circular_blocks` (
	`project_id` char(36) NOT NULL,
	`circular_id` char(36) NOT NULL,
	`block_number` varchar(5) NOT NULL,
	CONSTRAINT `circular_blocks_project_id_circular_id_block_number_pk` PRIMARY KEY(`project_id`,`circular_id`,`block_number`),
	CONSTRAINT `circular_blocks_block_format` CHECK(`circular_blocks`.`block_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$')
);
--> statement-breakpoint
CREATE TABLE `circular_reads` (
	`project_id` char(36) NOT NULL,
	`circular_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`read_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `circular_reads_project_id_circular_id_resident_id_pk` PRIMARY KEY(`project_id`,`circular_id`,`resident_id`)
);
--> statement-breakpoint
CREATE TABLE `circulars` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`status` enum('draft','published','withdrawn') NOT NULL DEFAULT 'draft',
	`number` int,
	`audience` enum('project','blocks') NOT NULL,
	`important` boolean NOT NULL DEFAULT false,
	`title` varchar(120) NOT NULL,
	`body` text NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`published_at` datetime(3),
	`published_by` char(36),
	`withdrawn_at` datetime(3),
	`withdrawn_by` char(36),
	`withdrawal_reason` varchar(500),
	CONSTRAINT `circulars_id` PRIMARY KEY(`id`),
	CONSTRAINT `circulars_project_number_unique` UNIQUE(`project_id`,`number`),
	CONSTRAINT `circulars_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `circulars_number_positive` CHECK(`circulars`.`number` is null or `circulars`.`number` > 0),
	CONSTRAINT `circulars_title_length` CHECK(char_length(trim(`circulars`.`title`)) between 1 and 120),
	CONSTRAINT `circulars_body_length` CHECK(char_length(trim(`circulars`.`body`)) between 1 and 10000),
	CONSTRAINT `circulars_published_consistent` CHECK((`circulars`.`status` = 'draft') = (`circulars`.`number` is null)
        and (`circulars`.`status` = 'draft') = (`circulars`.`published_at` is null)
        and (`circulars`.`status` = 'draft') = (`circulars`.`published_by` is null)),
	CONSTRAINT `circulars_withdrawn_consistent` CHECK((`circulars`.`status` = 'withdrawn') = (`circulars`.`withdrawn_at` is not null)
        and (`circulars`.`status` = 'withdrawn') = (`circulars`.`withdrawn_by` is not null)
        and (`circulars`.`status` = 'withdrawn') = (`circulars`.`withdrawal_reason` is not null)),
	CONSTRAINT `circulars_withdrawal_reason_length` CHECK(`circulars`.`withdrawal_reason` is null or char_length(trim(`circulars`.`withdrawal_reason`)) between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE `circular_attachments` ADD CONSTRAINT `circular_attachments_circular_fk` FOREIGN KEY (`project_id`,`circular_id`) REFERENCES `circulars`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circular_blocks` ADD CONSTRAINT `circular_blocks_circular_fk` FOREIGN KEY (`project_id`,`circular_id`) REFERENCES `circulars`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circular_reads` ADD CONSTRAINT `circular_reads_circular_fk` FOREIGN KEY (`project_id`,`circular_id`) REFERENCES `circulars`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circular_reads` ADD CONSTRAINT `circular_reads_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circulars` ADD CONSTRAINT `circulars_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circulars` ADD CONSTRAINT `circulars_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circulars` ADD CONSTRAINT `circulars_published_by_users_id_fk` FOREIGN KEY (`published_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `circulars` ADD CONSTRAINT `circulars_withdrawn_by_users_id_fk` FOREIGN KEY (`withdrawn_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `circular_reads_resident_idx` ON `circular_reads` (`project_id`,`resident_id`);--> statement-breakpoint
CREATE INDEX `circulars_list_idx` ON `circulars` (`project_id`,`status`,`published_at`);--> statement-breakpoint
-- Circulares (escrito a mano). Un borrador se edita y se borra; al publicarse,
-- solo puede pasar a retirada, una vez; una retirada ya no cambia. Sus manzanas
-- y su PDF solo cambian mientras es borrador. Las lecturas no se editan ni se borran.
CREATE TRIGGER `circulars_guard_update` BEFORE UPDATE ON `circulars` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circulars: el proyecto, el autor y la fecha de creación no cambian.';
  END IF;
  IF OLD.`status` = 'withdrawn' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circulars: una circular retirada no cambia.';
  END IF;
  IF OLD.`status` = 'published' AND NOT (NEW.`status` = 'withdrawn'
       AND NEW.`number` <=> OLD.`number`
       AND NEW.`audience` <=> OLD.`audience`
       AND NEW.`important` <=> OLD.`important`
       AND NEW.`title` <=> OLD.`title`
       AND NEW.`body` <=> OLD.`body`
       AND NEW.`updated_at` <=> OLD.`updated_at`
       AND NEW.`published_at` <=> OLD.`published_at`
       AND NEW.`published_by` <=> OLD.`published_by`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circulars: una circular publicada solo puede pasar a retirada.';
  END IF;
  IF OLD.`status` = 'draft' AND NEW.`status` = 'withdrawn' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circulars: un borrador no se retira, se borra.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circulars_guard_delete` BEFORE DELETE ON `circulars` FOR EACH ROW
BEGIN
  IF OLD.`status` <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circulars: solo se borran los borradores.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_blocks_guard_insert` BEFORE INSERT ON `circular_blocks` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `circulars` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`circular_id` AND `status` = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_blocks: las manzanas solo cambian en un borrador.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_blocks_no_update` BEFORE UPDATE ON `circular_blocks` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_blocks: las manzanas no se editan.';
--> statement-breakpoint
CREATE TRIGGER `circular_blocks_guard_delete` BEFORE DELETE ON `circular_blocks` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `circulars` WHERE `project_id` = OLD.`project_id` AND `id` = OLD.`circular_id` AND `status` = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_blocks: las manzanas solo cambian en un borrador.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_attachments_guard_insert` BEFORE INSERT ON `circular_attachments` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `circulars` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`circular_id` AND `status` = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_attachments: el PDF solo cambia en un borrador.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_attachments_no_update` BEFORE UPDATE ON `circular_attachments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_attachments: el PDF no se edita.';
--> statement-breakpoint
CREATE TRIGGER `circular_attachments_guard_delete` BEFORE DELETE ON `circular_attachments` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `circulars` WHERE `project_id` = OLD.`project_id` AND `id` = OLD.`circular_id` AND `status` = 'draft') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_attachments: el PDF solo cambia en un borrador.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_reads_guard_insert` BEFORE INSERT ON `circular_reads` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `circulars` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`circular_id` AND `status` = 'published') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_reads: solo se leen circulares publicadas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `circular_reads_no_update` BEFORE UPDATE ON `circular_reads` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_reads: las lecturas no se editan.';
--> statement-breakpoint
CREATE TRIGGER `circular_reads_no_delete` BEFORE DELETE ON `circular_reads` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'circular_reads: las lecturas no se borran.';
