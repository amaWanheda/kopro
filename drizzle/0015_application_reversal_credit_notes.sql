ALTER TABLE `credit_note_requests` DROP CONSTRAINT `credit_note_requests_origin_fields`;--> statement-breakpoint
ALTER TABLE `credit_note_requests` MODIFY COLUMN `origin` enum('payment_reversal','credit_refund','manual_adjustment','application_reversal') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` MODIFY COLUMN `origin` enum('payment_reversal','credit_refund','manual_adjustment','application_reversal') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD `credit_application_id` char(36);--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_application_unique` UNIQUE(`credit_application_id`);--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_origin_fields` CHECK (case `credit_note_requests`.`origin`
        when 'payment_reversal' then `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`credit_application_id` is null
        when 'credit_refund' then `credit_note_requests`.`refund_movement_id` is not null and `credit_note_requests`.`adjustment_id` is null and `credit_note_requests`.`credit_application_id` is null
        when 'application_reversal' then `credit_note_requests`.`credit_application_id` is not null and `credit_note_requests`.`adjustment_id` is null
          and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`invoice_id` is null
        else `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`invoice_id` is not null
          and `credit_note_requests`.`reason` is not null and `credit_note_requests`.`created_by` is not null and `credit_note_requests`.`credit_application_id` is null end);--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_application_fk` FOREIGN KEY (`project_id`,`lot_id`,`credit_application_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
DROP TRIGGER IF EXISTS `credit_note_requests_guard_update`;--> statement-breakpoint
CREATE TRIGGER `credit_note_requests_guard_update` BEFORE UPDATE ON `credit_note_requests` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`origin` <=> OLD.`origin`
       AND NEW.`payment_id` <=> OLD.`payment_id`
       AND NEW.`adjustment_id` <=> OLD.`adjustment_id`
       AND NEW.`refund_movement_id` <=> OLD.`refund_movement_id`
       AND NEW.`credit_application_id` <=> OLD.`credit_application_id`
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
CREATE TRIGGER `credit_note_requests_application_source` BEFORE INSERT ON `credit_note_requests` FOR EACH ROW
BEGIN
  -- La anulación de una factura de aplicación: la aplicación es de un saldo a favor
  -- de una rebaja (ajuste `credit_note`) del mismo pago que se revierte.
  IF NEW.`credit_application_id` IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM `lot_credit_movements` m
         JOIN `lot_credits` c ON c.`project_id` = m.`project_id` AND c.`id` = m.`lot_credit_id`
         JOIN `adjustments` a ON a.`project_id` = c.`project_id` AND a.`id` = c.`adjustment_id`
        WHERE m.`project_id` = NEW.`project_id` AND m.`id` = NEW.`credit_application_id`
          AND m.`kind` = 'application' AND a.`kind` = 'credit_note' AND a.`payment_id` = NEW.`payment_id`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_requests: la aplicación no es de un saldo a favor de rebaja de este pago.';
  END IF;
END;
