DROP TRIGGER IF EXISTS `invoices_guard_update`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `invoice_requests_guard_update`;--> statement-breakpoint
ALTER TABLE `invoice_lines` MODIFY COLUMN `payment_id` char(36);--> statement-breakpoint
ALTER TABLE `invoice_requests` MODIFY COLUMN `payment_id` char(36);--> statement-breakpoint
ALTER TABLE `invoices` MODIFY COLUMN `payment_id` char(36);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `credit_application_id` char(36);--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD `credit_application_id` char(36);--> statement-breakpoint
ALTER TABLE `invoices` ADD `credit_application_id` char(36);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_application_unique` UNIQUE(`credit_application_id`,`fee_id`,`concept`);--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_credit_application_unique` UNIQUE(`credit_application_id`);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_credit_application_unique` UNIQUE(`credit_application_id`);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_project_id_application_unique` UNIQUE(`project_id`,`id`,`credit_application_id`);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_one_source` CHECK ((`invoice_lines`.`payment_id` is not null) + (`invoice_lines`.`credit_application_id` is not null) = 1);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_advance_from_payment` CHECK (`invoice_lines`.`concept` <> 'advance_payment' or `invoice_lines`.`payment_id` is not null);--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_one_source` CHECK ((`invoice_requests`.`payment_id` is not null) + (`invoice_requests`.`credit_application_id` is not null) = 1);--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_one_source` CHECK ((`invoices`.`payment_id` is not null) + (`invoices`.`credit_application_id` is not null) = 1);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_application_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`,`credit_application_id`) REFERENCES `invoices`(`project_id`,`id`,`credit_application_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_credit_application_fk` FOREIGN KEY (`credit_application_id`,`fee_id`) REFERENCES `lot_credit_applications`(`movement_id`,`fee_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_credit_application_fk` FOREIGN KEY (`project_id`,`lot_id`,`credit_application_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_requests` ADD CONSTRAINT `invoice_requests_application_invoice_fk` FOREIGN KEY (`project_id`,`invoice_id`,`credit_application_id`) REFERENCES `invoices`(`project_id`,`id`,`credit_application_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_credit_application_fk` FOREIGN KEY (`project_id`,`lot_id`,`credit_application_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE TRIGGER `invoices_guard_update` BEFORE UPDATE ON `invoices` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`credit_application_id` <=> OLD.`credit_application_id`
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
CREATE TRIGGER `invoice_requests_guard_update` BEFORE UPDATE ON `invoice_requests` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`credit_application_id` <=> OLD.`credit_application_id`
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
CREATE TRIGGER `invoice_requests_application_source` BEFORE INSERT ON `invoice_requests` FOR EACH ROW
BEGIN
  -- Solo se factura la aplicación (no una devolución ni una anulación) de un saldo a favor de origen rebaja.
  IF NEW.`credit_application_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `lot_credit_movements` m
      JOIN `lot_credits` c ON c.`project_id` = m.`project_id` AND c.`id` = m.`lot_credit_id`
      JOIN `adjustments` a ON a.`project_id` = c.`project_id` AND a.`id` = c.`adjustment_id`
     WHERE m.`project_id` = NEW.`project_id` AND m.`id` = NEW.`credit_application_id`
       AND m.`kind` = 'application' AND a.`kind` = 'credit_note') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoice_requests: solo se factura la aplicación de un saldo a favor de origen rebaja.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `invoices_application_source` BEFORE INSERT ON `invoices` FOR EACH ROW
BEGIN
  IF NEW.`credit_application_id` IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM `lot_credit_movements` m
      JOIN `lot_credits` c ON c.`project_id` = m.`project_id` AND c.`id` = m.`lot_credit_id`
      JOIN `adjustments` a ON a.`project_id` = c.`project_id` AND a.`id` = c.`adjustment_id`
     WHERE m.`project_id` = NEW.`project_id` AND m.`id` = NEW.`credit_application_id`
       AND m.`kind` = 'application' AND a.`kind` = 'credit_note') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'invoices: solo se factura la aplicación de un saldo a favor de origen rebaja.';
  END IF;
END;
