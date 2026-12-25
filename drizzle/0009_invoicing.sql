CREATE TABLE `credit_note_lines` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`credit_note_id` char(36) NOT NULL,
	`line_number` smallint NOT NULL,
	`concept` enum('ordinary_fee','extraordinary_fee','fine','late_interest','advance_payment') NOT NULL,
	`fee_id` char(36),
	`base` bigint NOT NULL,
	`vat_rate_pct` decimal(5,2) NOT NULL,
	`vat` bigint NOT NULL,
	`total` bigint NOT NULL,
	CONSTRAINT `credit_note_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_note_lines_note_line_unique` UNIQUE(`credit_note_id`,`line_number`),
	CONSTRAINT `credit_note_lines_amounts` CHECK(`credit_note_lines`.`base` >= 0 and `credit_note_lines`.`vat` >= 0 and `credit_note_lines`.`total` = `credit_note_lines`.`base` + `credit_note_lines`.`vat`),
	CONSTRAINT `credit_note_lines_rate_range` CHECK(`credit_note_lines`.`vat_rate_pct` >= 0 and `credit_note_lines`.`vat_rate_pct` <= 100),
	CONSTRAINT `credit_note_lines_line_positive` CHECK(`credit_note_lines`.`line_number` > 0),
	CONSTRAINT `credit_note_lines_fee_required` CHECK(`credit_note_lines`.`concept` = 'advance_payment' or `credit_note_lines`.`fee_id` is not null)
);
--> statement-breakpoint
CREATE TABLE `credit_notes` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`adjustment_id` char(36) NOT NULL,
	`prefix` varchar(4) NOT NULL,
	`number` bigint NOT NULL,
	`issue_date` date NOT NULL,
	`subtotal` bigint NOT NULL,
	`vat` bigint NOT NULL,
	`total` bigint NOT NULL,
	`dian_status` enum('draft','signed','sent','accepted','rejected') NOT NULL DEFAULT 'draft',
	`cude` varchar(96),
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `credit_notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_notes_prefix_number_unique` UNIQUE(`prefix`,`number`),
	CONSTRAINT `credit_notes_adjustment_unique` UNIQUE(`adjustment_id`),
	CONSTRAINT `credit_notes_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `credit_notes_amounts` CHECK(`credit_notes`.`subtotal` >= 0 and `credit_notes`.`vat` >= 0 and `credit_notes`.`total` = `credit_notes`.`subtotal` + `credit_notes`.`vat`),
	CONSTRAINT `credit_notes_number_positive` CHECK(`credit_notes`.`number` > 0),
	CONSTRAINT `credit_notes_prefix_format` CHECK(`credit_notes`.`prefix` regexp '(?-i)^[A-Z0-9]{0,4}$'),
	CONSTRAINT `credit_notes_cude_format` CHECK(`credit_notes`.`cude` is null or `credit_notes`.`cude` regexp '(?-i)^[0-9a-f]{96}$'),
	CONSTRAINT `credit_notes_draft_without_cude` CHECK(`credit_notes`.`dian_status` <> 'draft' or `credit_notes`.`cude` is null)
);
--> statement-breakpoint
CREATE TABLE `dian_file_sequences` (
	`issuer_nit` varchar(10) NOT NULL,
	`year` smallint NOT NULL,
	`last_value` int unsigned NOT NULL,
	CONSTRAINT `dian_file_sequences_issuer_nit_year_pk` PRIMARY KEY(`issuer_nit`,`year`),
	CONSTRAINT `dian_file_sequences_range` CHECK(`dian_file_sequences`.`last_value` between 1 and 4294967295)
);
--> statement-breakpoint
CREATE TABLE `dian_submissions` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`invoice_id` char(36),
	`credit_note_id` char(36),
	`operation` enum('SendTestSetAsync','SendBillSync','GetStatusZip','GetStatus') NOT NULL,
	`submitted_at` datetime(3) NOT NULL,
	`file_name` varchar(100),
	`track_id` varchar(100),
	`is_valid` boolean,
	`response_code` varchar(20),
	`status_description` varchar(1000),
	`response_messages` json,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `dian_submissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `dian_submissions_one_document` CHECK((`dian_submissions`.`invoice_id` is not null) + (`dian_submissions`.`credit_note_id` is not null) = 1)
);
--> statement-breakpoint
CREATE TABLE `invoice_documents` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`kind` enum('signed_xml','application_response','attached_document') NOT NULL,
	`content` mediumtext NOT NULL,
	`sha256` char(64) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`signed_marker` tinyint GENERATED ALWAYS AS (case when kind = 'signed_xml' then 1 end) STORED,
	CONSTRAINT `invoice_documents_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoice_documents_signed_unique` UNIQUE(`invoice_id`,`signed_marker`),
	CONSTRAINT `invoice_documents_sha256` CHECK(`invoice_documents`.`sha256` = sha2(`invoice_documents`.`content`, 256))
);
--> statement-breakpoint
CREATE TABLE `invoice_lines` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`line_number` smallint NOT NULL,
	`concept` enum('ordinary_fee','extraordinary_fee','fine','late_interest','advance_payment') NOT NULL,
	`fee_id` char(36),
	`description` varchar(300) NOT NULL,
	`base` bigint NOT NULL,
	`vat_rate_pct` decimal(5,2) NOT NULL,
	`vat` bigint NOT NULL,
	`total` bigint NOT NULL,
	`advance_marker` tinyint GENERATED ALWAYS AS (case when concept = 'advance_payment' then 1 end) STORED,
	CONSTRAINT `invoice_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoice_lines_invoice_line_unique` UNIQUE(`invoice_id`,`line_number`),
	CONSTRAINT `invoice_lines_allocation_unique` UNIQUE(`payment_id`,`fee_id`,`concept`),
	CONSTRAINT `invoice_lines_advance_unique` UNIQUE(`payment_id`,`advance_marker`),
	CONSTRAINT `invoice_lines_amounts` CHECK(`invoice_lines`.`base` >= 0 and `invoice_lines`.`vat` >= 0 and `invoice_lines`.`total` = `invoice_lines`.`base` + `invoice_lines`.`vat` and `invoice_lines`.`total` > 0),
	CONSTRAINT `invoice_lines_rate_range` CHECK(`invoice_lines`.`vat_rate_pct` >= 0 and `invoice_lines`.`vat_rate_pct` <= 100),
	CONSTRAINT `invoice_lines_line_positive` CHECK(`invoice_lines`.`line_number` > 0),
	CONSTRAINT `invoice_lines_advance_without_fee` CHECK((`invoice_lines`.`concept` = 'advance_payment') = (`invoice_lines`.`fee_id` is null)),
	CONSTRAINT `invoice_lines_description_present` CHECK(char_length(trim(`invoice_lines`.`description`)) > 0)
);
--> statement-breakpoint
CREATE TABLE `invoice_numbering_ranges` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`resolution_number` varchar(30) NOT NULL,
	`resolution_date` date NOT NULL,
	`prefix` varchar(4) NOT NULL,
	`range_from` bigint NOT NULL,
	`range_to` bigint NOT NULL,
	`valid_from` date NOT NULL,
	`valid_to` date NOT NULL,
	`next_number` bigint NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `invoice_numbering_ranges_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoice_numbering_ranges_resolution_unique` UNIQUE(`project_id`,`resolution_number`,`prefix`),
	CONSTRAINT `invoice_numbering_ranges_project_id_prefix_unique` UNIQUE(`project_id`,`id`,`prefix`),
	CONSTRAINT `invoice_numbering_ranges_prefix_format` CHECK(`invoice_numbering_ranges`.`prefix` regexp '(?-i)^[A-Z0-9]{0,4}$'),
	CONSTRAINT `invoice_numbering_ranges_resolution_not_empty` CHECK(length(trim(`invoice_numbering_ranges`.`resolution_number`)) > 0),
	CONSTRAINT `invoice_numbering_ranges_bounds` CHECK(`invoice_numbering_ranges`.`range_from` >= 1 and `invoice_numbering_ranges`.`range_to` >= `invoice_numbering_ranges`.`range_from`
        and `invoice_numbering_ranges`.`next_number` between `invoice_numbering_ranges`.`range_from` and `invoice_numbering_ranges`.`range_to` + 1),
	CONSTRAINT `invoice_numbering_ranges_validity` CHECK(`invoice_numbering_ranges`.`valid_to` >= `invoice_numbering_ranges`.`valid_from`)
);
--> statement-breakpoint
CREATE TABLE `invoice_requests` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`status` enum('pending','done') NOT NULL DEFAULT 'pending',
	`invoice_id` char(36),
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`last_error` varchar(1000),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`last_attempt_at` datetime(3),
	`processed_at` datetime(3),
	CONSTRAINT `invoice_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoice_requests_payment_unique` UNIQUE(`payment_id`),
	CONSTRAINT `invoice_requests_invoice_unique` UNIQUE(`invoice_id`),
	CONSTRAINT `invoice_requests_done` CHECK((`invoice_requests`.`status` = 'done') = (`invoice_requests`.`invoice_id` is not null) and (`invoice_requests`.`status` = 'done') = (`invoice_requests`.`processed_at` is not null))
);
--> statement-breakpoint
CREATE TABLE `invoices` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`numbering_range_id` char(36) NOT NULL,
	`prefix` varchar(4) NOT NULL,
	`number` bigint NOT NULL,
	`issue_date` date,
	`issued_at` datetime(3),
	`subtotal` bigint NOT NULL,
	`vat` bigint NOT NULL,
	`total` bigint NOT NULL,
	`dian_status` enum('draft','signed','sent','accepted','rejected') NOT NULL DEFAULT 'draft',
	`cufe` varchar(96),
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `invoices_id` PRIMARY KEY(`id`),
	CONSTRAINT `invoices_prefix_number_unique` UNIQUE(`prefix`,`number`),
	CONSTRAINT `invoices_payment_unique` UNIQUE(`payment_id`),
	CONSTRAINT `invoices_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `invoices_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `invoices_project_id_payment_unique` UNIQUE(`project_id`,`id`,`payment_id`),
	CONSTRAINT `invoices_amounts` CHECK(`invoices`.`subtotal` >= 0 and `invoices`.`vat` >= 0 and `invoices`.`total` = `invoices`.`subtotal` + `invoices`.`vat`),
	CONSTRAINT `invoices_number_positive` CHECK(`invoices`.`number` > 0),
	CONSTRAINT `invoices_issue_consistent` CHECK((`invoices`.`issue_date` is null) = (`invoices`.`issued_at` is null) and (`invoices`.`issued_at` is null or `invoices`.`issue_date` = cast(`invoices`.`issued_at` - interval 5 hour as date))),
	CONSTRAINT `invoices_cufe_format` CHECK(`invoices`.`cufe` is null or `invoices`.`cufe` regexp '(?-i)^[0-9a-f]{96}$'),
	CONSTRAINT `invoices_draft_without_cufe` CHECK((`invoices`.`dian_status` = 'draft') = (`invoices`.`cufe` is null)),
	CONSTRAINT `invoices_signed_issued` CHECK(`invoices`.`dian_status` = 'draft' or `invoices`.`issued_at` is not null)
);
--> statement-breakpoint
CREATE TABLE `vat_rates` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`valid_from` date NOT NULL,
	`rate_pct` decimal(5,2) NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `vat_rates_id` PRIMARY KEY(`id`),
	CONSTRAINT `vat_rates_project_valid_from_unique` UNIQUE(`project_id`,`valid_from`),
	CONSTRAINT `vat_rates_rate_range` CHECK(`vat_rates`.`rate_pct` >= 0 and `vat_rates`.`rate_pct` <= 100)
);
--> statement-breakpoint
ALTER TABLE `payment_alerts` MODIFY COLUMN `kind` enum('credit','mismatch','intent_closed','status_changed','unprocessable','reversal','missing_parameter','invoice_failed') NOT NULL;--> statement-breakpoint
ALTER TABLE `residents` ADD `document_encrypted` varchar(255);--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_project_payment_fee_unique` UNIQUE(`project_id`,`payment_id`,`fee_id`);--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_note_fk` FOREIGN KEY (`project_id`,`credit_note_id`) REFERENCES `credit_notes`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_fee_fk` FOREIGN KEY (`project_id`,`fee_id`) REFERENCES `fees`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_invoice_fk` FOREIGN KEY (`project_id`,`lot_id`,`invoice_id`) REFERENCES `invoices`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_adjustment_fk` FOREIGN KEY (`project_id`,`lot_id`,`adjustment_id`) REFERENCES `adjustments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `dian_submissions` ADD CONSTRAINT `dian_submissions_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`) REFERENCES `invoices`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `dian_submissions` ADD CONSTRAINT `dian_submissions_credit_note_fk` FOREIGN KEY (`project_id`,`credit_note_id`) REFERENCES `credit_notes`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD CONSTRAINT `invoice_documents_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`) REFERENCES `invoices`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`,`payment_id`) REFERENCES `invoices`(`project_id`,`id`,`payment_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_allocation_fk` FOREIGN KEY (`project_id`,`payment_id`,`fee_id`) REFERENCES `payment_allocations`(`project_id`,`payment_id`,`fee_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_numbering_ranges` ADD CONSTRAINT `invoice_numbering_ranges_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_numbering_ranges` ADD CONSTRAINT `invoice_numbering_ranges_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`,`payment_id`) REFERENCES `invoices`(`project_id`,`id`,`payment_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_numbering_range_fk` FOREIGN KEY (`project_id`,`numbering_range_id`,`prefix`) REFERENCES `invoice_numbering_ranges`(`project_id`,`id`,`prefix`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vat_rates` ADD CONSTRAINT `vat_rates_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `vat_rates` ADD CONSTRAINT `vat_rates_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `dian_submissions_invoice_idx` ON `dian_submissions` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `dian_submissions_credit_note_idx` ON `dian_submissions` (`credit_note_id`);--> statement-breakpoint
CREATE INDEX `invoice_numbering_ranges_project_idx` ON `invoice_numbering_ranges` (`project_id`,`valid_from`);--> statement-breakpoint
CREATE INDEX `invoice_requests_project_status_idx` ON `invoice_requests` (`project_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `invoices_project_issue_idx` ON `invoices` (`project_id`,`issue_date`);--> statement-breakpoint
-- Inmutabilidad de la facturación (escrito a mano). Sin DEFINER ni rutinas almacenadas, como en 0001.
--> statement-breakpoint
CREATE TRIGGER `vat_rates_no_update` BEFORE UPDATE ON `vat_rates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla vat_rates es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `vat_rates_no_delete` BEFORE DELETE ON `vat_rates` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla vat_rates es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_numbering_ranges_guard_update` BEFORE UPDATE ON `invoice_numbering_ranges` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`resolution_number` <=> OLD.`resolution_number`
       AND NEW.`resolution_date` <=> OLD.`resolution_date`
       AND NEW.`prefix` <=> OLD.`prefix`
       AND NEW.`range_from` <=> OLD.`range_from`
       AND NEW.`range_to` <=> OLD.`range_to`
       AND NEW.`valid_from` <=> OLD.`valid_from`
       AND NEW.`valid_to` <=> OLD.`valid_to`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`)
     OR NEW.`next_number` <= OLD.`next_number` THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_numbering_ranges: solo cambia next_number, y solo hacia arriba.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `invoice_numbering_ranges_no_delete` BEFORE DELETE ON `invoice_numbering_ranges` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_numbering_ranges es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoices_guard_update` BEFORE UPDATE ON `invoices` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`resident_id` <=> OLD.`resident_id`
       AND NEW.`numbering_range_id` <=> OLD.`numbering_range_id`
       AND NEW.`prefix` <=> OLD.`prefix`
       AND NEW.`number` <=> OLD.`number`
       AND NEW.`subtotal` <=> OLD.`subtotal`
       AND NEW.`vat` <=> OLD.`vat`
       AND NEW.`total` <=> OLD.`total`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`
       -- Fecha y hora de emisión: solo de NULL a un valor, una vez (al firmar).
       AND (NEW.`issue_date` <=> OLD.`issue_date` OR OLD.`issue_date` IS NULL)
       AND (NEW.`issued_at` <=> OLD.`issued_at` OR OLD.`issued_at` IS NULL))
     OR (OLD.`cufe` IS NOT NULL AND NOT (NEW.`cufe` <=> OLD.`cufe`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices: solo cambian el estado DIAN, el CUFE (una vez) y la fecha de emisión (una vez, al firmar).';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `invoices_no_delete` BEFORE DELETE ON `invoices` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoices es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_lines_no_update` BEFORE UPDATE ON `invoice_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_lines es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_lines_no_delete` BEFORE DELETE ON `invoice_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_lines es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_requests_guard_update` BEFORE UPDATE ON `invoice_requests` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`created_at` <=> OLD.`created_at`
       -- Resuelta: ya no cambia nada.
       AND OLD.`status` = 'pending'
       -- La factura y la fecha de proceso, solo al pasar a done.
       AND (NEW.`invoice_id` <=> OLD.`invoice_id` OR NEW.`status` = 'done')
       AND (NEW.`processed_at` <=> OLD.`processed_at` OR NEW.`status` = 'done')
       AND NEW.`attempts` >= OLD.`attempts`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_requests: solo cambian el estado (una vez), la factura, los intentos (hacia arriba), el último error y las fechas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `invoice_requests_no_delete` BEFORE DELETE ON `invoice_requests` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_requests no permite DELETE.';
--> statement-breakpoint
CREATE TRIGGER `credit_notes_guard_update` BEFORE UPDATE ON `credit_notes` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`invoice_id` <=> OLD.`invoice_id`
       AND NEW.`adjustment_id` <=> OLD.`adjustment_id`
       AND NEW.`prefix` <=> OLD.`prefix`
       AND NEW.`number` <=> OLD.`number`
       AND NEW.`issue_date` <=> OLD.`issue_date`
       AND NEW.`subtotal` <=> OLD.`subtotal`
       AND NEW.`vat` <=> OLD.`vat`
       AND NEW.`total` <=> OLD.`total`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`)
     OR (OLD.`cude` IS NOT NULL AND NOT (NEW.`cude` <=> OLD.`cude`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_notes: solo cambian el estado DIAN y el CUDE (una vez fijado, el CUDE no cambia).';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `credit_notes_no_delete` BEFORE DELETE ON `credit_notes` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla credit_notes es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_lines_no_update` BEFORE UPDATE ON `credit_note_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla credit_note_lines es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_lines_no_delete` BEFORE DELETE ON `credit_note_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla credit_note_lines es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `dian_submissions_no_update` BEFORE UPDATE ON `dian_submissions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla dian_submissions es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `dian_submissions_no_delete` BEFORE DELETE ON `dian_submissions` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla dian_submissions es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_documents_no_update` BEFORE UPDATE ON `invoice_documents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_documents es inmutable: UPDATE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `invoice_documents_no_delete` BEFORE DELETE ON `invoice_documents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla invoice_documents es inmutable: DELETE no está permitido.';
--> statement-breakpoint
CREATE TRIGGER `dian_file_sequences_guard_update` BEFORE UPDATE ON `dian_file_sequences` FOR EACH ROW
BEGIN
  IF NOT (NEW.`issuer_nit` <=> OLD.`issuer_nit` AND NEW.`year` <=> OLD.`year` AND NEW.`last_value` > OLD.`last_value`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'dian_file_sequences: solo sube el consecutivo.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `dian_file_sequences_no_delete` BEFORE DELETE ON `dian_file_sequences` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla dian_file_sequences no permite DELETE.';
