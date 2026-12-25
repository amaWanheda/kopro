DROP TRIGGER IF EXISTS `credit_notes_guard_update`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `dian_file_sequences_guard_update`;--> statement-breakpoint
CREATE TABLE `credit_note_documents` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`credit_note_id` char(36) NOT NULL,
	`kind` enum('signed_xml','application_response') NOT NULL,
	`content` mediumtext NOT NULL,
	`sha256` char(64) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`signed_marker` tinyint GENERATED ALWAYS AS (case when kind = 'signed_xml' then 1 end) STORED,
	CONSTRAINT `credit_note_documents_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_note_documents_signed_unique` UNIQUE(`credit_note_id`,`signed_marker`),
	CONSTRAINT `credit_note_documents_sha256` CHECK(`credit_note_documents`.`sha256` = sha2(`credit_note_documents`.`content`, 256))
);
--> statement-breakpoint
CREATE TABLE `credit_note_numbering` (
	`prefix` varchar(4) NOT NULL,
	`last_value` bigint NOT NULL,
	CONSTRAINT `credit_note_numbering_prefix` PRIMARY KEY(`prefix`),
	CONSTRAINT `credit_note_numbering_prefix_format` CHECK(`credit_note_numbering`.`prefix` regexp '(?-i)^[A-Z0-9]{1,4}$'),
	CONSTRAINT `credit_note_numbering_positive` CHECK(`credit_note_numbering`.`last_value` >= 1)
);
--> statement-breakpoint
CREATE TABLE `credit_note_request_lines` (
	`project_id` char(36) NOT NULL,
	`request_id` char(36) NOT NULL,
	`invoice_id` char(36) NOT NULL,
	`invoice_line_id` char(36) NOT NULL,
	`amount` bigint NOT NULL,
	CONSTRAINT `credit_note_request_lines_request_id_invoice_line_id_pk` PRIMARY KEY(`request_id`,`invoice_line_id`),
	CONSTRAINT `credit_note_request_lines_amount_positive` CHECK(`credit_note_request_lines`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `credit_note_requests` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`origin` enum('payment_reversal','credit_refund','manual_adjustment') NOT NULL,
	`payment_id` char(36) NOT NULL,
	`adjustment_id` char(36),
	`refund_movement_id` char(36),
	`invoice_id` char(36),
	`reason` varchar(500),
	`status` enum('pending','done','not_needed') NOT NULL DEFAULT 'pending',
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`last_error` varchar(1000),
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`last_attempt_at` datetime(3),
	`processed_at` datetime(3),
	CONSTRAINT `credit_note_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `credit_note_requests_adjustment_unique` UNIQUE(`adjustment_id`),
	CONSTRAINT `credit_note_requests_refund_unique` UNIQUE(`refund_movement_id`),
	CONSTRAINT `credit_note_requests_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `credit_note_requests_origin_fields` CHECK(case `credit_note_requests`.`origin`
        when 'payment_reversal' then `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null
        when 'credit_refund' then `credit_note_requests`.`refund_movement_id` is not null and `credit_note_requests`.`adjustment_id` is null
        else `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`invoice_id` is not null
          and `credit_note_requests`.`reason` is not null and `credit_note_requests`.`created_by` is not null end),
	CONSTRAINT `credit_note_requests_reason_present` CHECK(`credit_note_requests`.`reason` is null or char_length(trim(`credit_note_requests`.`reason`)) > 0),
	CONSTRAINT `credit_note_requests_processed` CHECK((`credit_note_requests`.`status` = 'pending') = (`credit_note_requests`.`processed_at` is null))
);
--> statement-breakpoint
ALTER TABLE `credit_notes` DROP INDEX `credit_notes_adjustment_unique`;--> statement-breakpoint
ALTER TABLE `credit_note_lines` DROP CONSTRAINT `credit_note_lines_fee_required`;--> statement-breakpoint
ALTER TABLE `credit_note_lines` DROP CONSTRAINT `credit_note_lines_amounts`;--> statement-breakpoint
ALTER TABLE `credit_notes` DROP CONSTRAINT `credit_notes_amounts`;--> statement-breakpoint
ALTER TABLE `credit_notes` DROP CONSTRAINT `credit_notes_prefix_format`;--> statement-breakpoint
ALTER TABLE `credit_notes` DROP CONSTRAINT `credit_notes_draft_without_cude`;--> statement-breakpoint
ALTER TABLE `credit_note_lines` DROP FOREIGN KEY `credit_note_lines_fee_fk`;
--> statement-breakpoint
ALTER TABLE `credit_note_lines` DROP FOREIGN KEY `credit_note_lines_note_fk`;
--> statement-breakpoint
ALTER TABLE `credit_notes` DROP FOREIGN KEY `credit_notes_adjustment_fk`;
--> statement-breakpoint
ALTER TABLE `dian_file_sequences` DROP PRIMARY KEY;--> statement-breakpoint
ALTER TABLE `adjustments` MODIFY COLUMN `kind` enum('manual','payment_reversal','credit_note') NOT NULL DEFAULT 'manual';--> statement-breakpoint
ALTER TABLE `credit_notes` MODIFY COLUMN `issue_date` date;--> statement-breakpoint
ALTER TABLE `payment_alerts` MODIFY COLUMN `kind` enum('credit','mismatch','intent_closed','status_changed','unprocessable','reversal','missing_parameter','invoice_failed','dian_stale') NOT NULL;--> statement-breakpoint
ALTER TABLE `dian_file_sequences` ADD `document_type` enum('fv','nc') DEFAULT 'fv' NOT NULL;--> statement-breakpoint
ALTER TABLE `dian_file_sequences` ADD PRIMARY KEY(`issuer_nit`,`document_type`,`year`);--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD `invoice_id` char(36) NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD `invoice_line_id` char(36) NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD `description` varchar(300) NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `request_id` char(36) NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `origin` enum('payment_reversal','credit_refund','manual_adjustment') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `correction_code` enum('1','2','3','4','5','6') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `note` varchar(500) NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD `issued_at` datetime(3);--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_note_invoice_line_unique` UNIQUE(`credit_note_id`,`invoice_line_id`);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_request_invoice_unique` UNIQUE(`request_id`,`invoice_id`);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_project_id_invoice_unique` UNIQUE(`project_id`,`id`,`invoice_id`);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_project_invoice_id_unique` UNIQUE(`project_id`,`invoice_id`,`id`);--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD CONSTRAINT `credit_note_documents_note_fk` FOREIGN KEY (`project_id`,`credit_note_id`) REFERENCES `credit_notes`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_request_lines` ADD CONSTRAINT `credit_note_request_lines_request_fk` FOREIGN KEY (`project_id`,`request_id`) REFERENCES `credit_note_requests`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_request_lines` ADD CONSTRAINT `credit_note_request_lines_invoice_line_fk` FOREIGN KEY (`project_id`,`invoice_id`,`invoice_line_id`) REFERENCES `invoice_lines`(`project_id`,`invoice_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_adjustment_fk` FOREIGN KEY (`project_id`,`lot_id`,`adjustment_id`) REFERENCES `adjustments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_refund_fk` FOREIGN KEY (`project_id`,`lot_id`,`refund_movement_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`,`payment_id`) REFERENCES `invoices`(`project_id`,`id`,`payment_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `credit_note_requests_status_idx` ON `credit_note_requests` (`status`,`created_at`);--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_credit_note_fields` CHECK (`adjustments`.`kind` <> 'credit_note' or (`adjustments`.`payment_id` is not null and `adjustments`.`fee_id` is null and `adjustments`.`amount` < 0
        and `adjustments`.`fee_month_id` is null and `adjustments`.`extraordinary_fee_id` is null));--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_description_present` CHECK (char_length(trim(`credit_note_lines`.`description`)) > 0);--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_amounts` CHECK (`credit_note_lines`.`base` >= 0 and `credit_note_lines`.`vat` >= 0 and `credit_note_lines`.`total` = `credit_note_lines`.`base` + `credit_note_lines`.`vat` and `credit_note_lines`.`total` > 0);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_note_present` CHECK (char_length(trim(`credit_notes`.`note`)) > 0);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_issue_consistent` CHECK ((`credit_notes`.`issue_date` is null) = (`credit_notes`.`issued_at` is null) and (`credit_notes`.`issued_at` is null or `credit_notes`.`issue_date` = cast(`credit_notes`.`issued_at` - interval 5 hour as date)));--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_signed_issued` CHECK (`credit_notes`.`dian_status` = 'draft' or `credit_notes`.`issued_at` is not null);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_amounts` CHECK (`credit_notes`.`subtotal` >= 0 and `credit_notes`.`vat` >= 0 and `credit_notes`.`total` = `credit_notes`.`subtotal` + `credit_notes`.`vat` and `credit_notes`.`total` > 0);--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_prefix_format` CHECK (`credit_notes`.`prefix` regexp '(?-i)^[A-Z0-9]{1,4}$');--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_draft_without_cude` CHECK ((`credit_notes`.`dian_status` = 'draft') = (`credit_notes`.`cude` is null));--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_invoice_line_fk` FOREIGN KEY (`project_id`,`invoice_id`,`invoice_line_id`) REFERENCES `invoice_lines`(`project_id`,`invoice_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_note_lines` ADD CONSTRAINT `credit_note_lines_note_fk` FOREIGN KEY (`project_id`,`credit_note_id`,`invoice_id`) REFERENCES `credit_notes`(`project_id`,`id`,`invoice_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `credit_notes` ADD CONSTRAINT `credit_notes_request_fk` FOREIGN KEY (`project_id`,`request_id`) REFERENCES `credit_note_requests`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `credit_note_lines_invoice_line_idx` ON `credit_note_lines` (`project_id`,`invoice_line_id`);--> statement-breakpoint
CREATE INDEX `credit_notes_dian_status_idx` ON `credit_notes` (`dian_status`,`created_at`);--> statement-breakpoint
ALTER TABLE `credit_note_lines` DROP COLUMN `fee_id`;--> statement-breakpoint
ALTER TABLE `credit_notes` DROP COLUMN `adjustment_id`;--> statement-breakpoint
CREATE TRIGGER `credit_notes_guard_update` BEFORE UPDATE ON `credit_notes` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`invoice_id` <=> OLD.`invoice_id`
       AND NEW.`request_id` <=> OLD.`request_id`
       AND NEW.`origin` <=> OLD.`origin`
       AND NEW.`correction_code` <=> OLD.`correction_code`
       AND NEW.`note` <=> OLD.`note`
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
     OR (OLD.`cude` IS NOT NULL AND NOT (NEW.`cude` <=> OLD.`cude`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_notes: solo cambian el estado DIAN, el CUDE (una vez) y la fecha de emisión (una vez, al firmar).';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `credit_note_requests_guard_update` BEFORE UPDATE ON `credit_note_requests` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`origin` <=> OLD.`origin`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`adjustment_id` <=> OLD.`adjustment_id`
       AND NEW.`refund_movement_id` <=> OLD.`refund_movement_id`
       AND NEW.`reason` <=> OLD.`reason`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`
       -- Resuelta: ya no cambia nada.
       AND OLD.`status` = 'pending'
       -- La factura: solo de NULL a un valor.
       AND (NEW.`invoice_id` <=> OLD.`invoice_id` OR OLD.`invoice_id` IS NULL)
       AND (NEW.`processed_at` <=> OLD.`processed_at` OR NEW.`status` <> 'pending')
       AND NEW.`attempts` >= OLD.`attempts`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_requests: solo cambian el estado (una vez), la factura (una vez), los intentos (hacia arriba), el último error y las fechas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `credit_note_requests_no_delete` BEFORE DELETE ON `credit_note_requests` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_requests: no se borran.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_request_lines_no_update` BEFORE UPDATE ON `credit_note_request_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_request_lines: son inmutables.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_request_lines_no_delete` BEFORE DELETE ON `credit_note_request_lines` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_request_lines: no se borran.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_numbering_guard_update` BEFORE UPDATE ON `credit_note_numbering` FOR EACH ROW
BEGIN
  IF NOT (NEW.`prefix` <=> OLD.`prefix` AND NEW.`last_value` > OLD.`last_value`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_numbering: solo sube el consecutivo.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `credit_note_numbering_no_delete` BEFORE DELETE ON `credit_note_numbering` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_numbering: no se borra.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_documents_no_update` BEFORE UPDATE ON `credit_note_documents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_documents: son inmutables.';
--> statement-breakpoint
CREATE TRIGGER `credit_note_documents_no_delete` BEFORE DELETE ON `credit_note_documents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_documents: no se borran.';
--> statement-breakpoint
CREATE TRIGGER `dian_file_sequences_guard_update` BEFORE UPDATE ON `dian_file_sequences` FOR EACH ROW
BEGIN
  IF NOT (NEW.`issuer_nit` <=> OLD.`issuer_nit` AND NEW.`document_type` <=> OLD.`document_type`
       AND NEW.`year` <=> OLD.`year` AND NEW.`last_value` > OLD.`last_value`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'dian_file_sequences: solo sube el consecutivo.';
  END IF;
END;
