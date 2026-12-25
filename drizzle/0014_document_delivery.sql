CREATE TABLE `document_deliveries` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`document_kind` enum('invoice','credit_note') NOT NULL,
	`invoice_id` char(36),
	`credit_note_id` char(36),
	`status` enum('pending_delivery','delivered') NOT NULL DEFAULT 'pending_delivery',
	`channel` varchar(40),
	`attempts` int unsigned NOT NULL DEFAULT 0,
	`last_error` varchar(1000),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`last_attempt_at` datetime(3),
	`delivered_at` datetime(3),
	CONSTRAINT `document_deliveries_id` PRIMARY KEY(`id`),
	CONSTRAINT `document_deliveries_invoice_unique` UNIQUE(`invoice_id`),
	CONSTRAINT `document_deliveries_credit_note_unique` UNIQUE(`credit_note_id`),
	CONSTRAINT `document_deliveries_document` CHECK(case `document_deliveries`.`document_kind` when 'invoice' then `document_deliveries`.`invoice_id` is not null and `document_deliveries`.`credit_note_id` is null
        else `document_deliveries`.`credit_note_id` is not null and `document_deliveries`.`invoice_id` is null end),
	CONSTRAINT `document_deliveries_delivered` CHECK((`document_deliveries`.`status` = 'delivered') = (`document_deliveries`.`delivered_at` is not null) and (`document_deliveries`.`status` = 'delivered') = (`document_deliveries`.`channel` is not null))
);
--> statement-breakpoint
ALTER TABLE `credit_note_documents` MODIFY COLUMN `kind` enum('signed_xml','application_response','attached_document') NOT NULL;--> statement-breakpoint
ALTER TABLE `dian_file_sequences` MODIFY COLUMN `document_type` enum('fv','nc','ad') NOT NULL DEFAULT 'fv';--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD `file_name` varchar(40);--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD `attached_marker` tinyint GENERATED ALWAYS AS (case when kind = 'attached_document' then 1 end) STORED;--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD `file_name` varchar(40);--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD `attached_marker` tinyint GENERATED ALWAYS AS (case when kind = 'attached_document' then 1 end) STORED;--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD CONSTRAINT `credit_note_documents_attached_unique` UNIQUE(`credit_note_id`,`attached_marker`);--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD CONSTRAINT `credit_note_documents_file_name_unique` UNIQUE(`file_name`);--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD CONSTRAINT `invoice_documents_attached_unique` UNIQUE(`invoice_id`,`attached_marker`);--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD CONSTRAINT `invoice_documents_file_name_unique` UNIQUE(`file_name`);--> statement-breakpoint
ALTER TABLE `document_deliveries` ADD CONSTRAINT `document_deliveries_invoice_fk` FOREIGN KEY (`project_id`,`lot_id`,`invoice_id`) REFERENCES `invoices`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `document_deliveries` ADD CONSTRAINT `document_deliveries_credit_note_fk` FOREIGN KEY (`project_id`,`credit_note_id`) REFERENCES `credit_notes`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `document_deliveries_status_idx` ON `document_deliveries` (`status`,`created_at`);--> statement-breakpoint
ALTER TABLE `credit_note_documents` ADD CONSTRAINT `credit_note_documents_file_name` CHECK ((`credit_note_documents`.`kind` = 'attached_document') = (`credit_note_documents`.`file_name` is not null) and (`credit_note_documents`.`file_name` is null or `credit_note_documents`.`file_name` regexp '(?-i)^ad[0-9]{15}[0-9A-F]{8}[.]xml$'));--> statement-breakpoint
ALTER TABLE `invoice_documents` ADD CONSTRAINT `invoice_documents_file_name` CHECK ((`invoice_documents`.`kind` = 'attached_document') = (`invoice_documents`.`file_name` is not null) and (`invoice_documents`.`file_name` is null or `invoice_documents`.`file_name` regexp '(?-i)^ad[0-9]{15}[0-9A-F]{8}[.]xml$'));--> statement-breakpoint
CREATE TRIGGER `document_deliveries_guard_update` BEFORE UPDATE ON `document_deliveries` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`document_kind` <=> OLD.`document_kind`
       AND NEW.`invoice_id` <=> OLD.`invoice_id`
       AND NEW.`credit_note_id` <=> OLD.`credit_note_id`
       AND NEW.`created_at` <=> OLD.`created_at`
       -- Entregada: ya no cambia nada.
       AND OLD.`status` = 'pending_delivery'
       AND NEW.`attempts` >= OLD.`attempts`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'document_deliveries: solo cambian el estado (una vez), el canal, los intentos (hacia arriba), el último error y las fechas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `document_deliveries_no_delete` BEFORE DELETE ON `document_deliveries` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla document_deliveries no permite DELETE.';
