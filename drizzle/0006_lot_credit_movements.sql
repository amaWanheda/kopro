CREATE TABLE `lot_credit_applications` (
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`movement_id` char(36) NOT NULL,
	`fee_id` char(36) NOT NULL,
	`interest` bigint NOT NULL,
	`capital` bigint NOT NULL,
	CONSTRAINT `lot_credit_applications_movement_id_fee_id_pk` PRIMARY KEY(`movement_id`,`fee_id`),
	CONSTRAINT `lot_credit_applications_amounts` CHECK(`lot_credit_applications`.`interest` >= 0 and `lot_credit_applications`.`capital` >= 0 and `lot_credit_applications`.`interest` + `lot_credit_applications`.`capital` > 0)
);
--> statement-breakpoint
CREATE TABLE `lot_credit_movements` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`lot_credit_id` char(36) NOT NULL,
	`kind` enum('application','refund','cancellation') NOT NULL,
	`amount` bigint NOT NULL,
	`refunded_on` date,
	`refund_method` enum('bank_transfer','other'),
	`refund_reference` varchar(100),
	`note` varchar(300),
	`cancelled_movement_id` char(36),
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `lot_credit_movements_id` PRIMARY KEY(`id`),
	CONSTRAINT `lot_credit_movements_cancelled_movement_id_unique` UNIQUE(`cancelled_movement_id`),
	CONSTRAINT `lot_credit_movements_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `lot_credit_movements_credit_id_unique` UNIQUE(`project_id`,`lot_id`,`lot_credit_id`,`id`),
	CONSTRAINT `lot_credit_movements_amount_positive` CHECK(`lot_credit_movements`.`amount` > 0),
	CONSTRAINT `lot_credit_movements_kind_fields` CHECK(case `lot_credit_movements`.`kind`
        when 'refund' then `lot_credit_movements`.`refunded_on` is not null and `lot_credit_movements`.`refund_method` is not null
          and `lot_credit_movements`.`refund_reference` is not null and `lot_credit_movements`.`cancelled_movement_id` is null
        when 'cancellation' then `lot_credit_movements`.`cancelled_movement_id` is not null and `lot_credit_movements`.`note` is not null
          and `lot_credit_movements`.`refunded_on` is null and `lot_credit_movements`.`refund_method` is null and `lot_credit_movements`.`refund_reference` is null
        else `lot_credit_movements`.`refunded_on` is null and `lot_credit_movements`.`refund_method` is null and `lot_credit_movements`.`refund_reference` is null
          and `lot_credit_movements`.`cancelled_movement_id` is null and `lot_credit_movements`.`note` is null end)
);
--> statement-breakpoint
ALTER TABLE `lot_credits` ADD CONSTRAINT `lot_credits_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`);--> statement-breakpoint
ALTER TABLE `lot_credit_applications` ADD CONSTRAINT `lot_credit_applications_movement_fk` FOREIGN KEY (`project_id`,`lot_id`,`movement_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credit_applications` ADD CONSTRAINT `lot_credit_applications_fee_fk` FOREIGN KEY (`project_id`,`lot_id`,`fee_id`) REFERENCES `fees`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credit_movements` ADD CONSTRAINT `lot_credit_movements_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credit_movements` ADD CONSTRAINT `lot_credit_movements_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credit_movements` ADD CONSTRAINT `lot_credit_movements_credit_fk` FOREIGN KEY (`project_id`,`lot_id`,`lot_credit_id`) REFERENCES `lot_credits`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credit_movements` ADD CONSTRAINT `lot_credit_movements_cancelled_fk` FOREIGN KEY (`project_id`,`lot_id`,`lot_credit_id`,`cancelled_movement_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`lot_credit_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `lot_credit_applications_fee_idx` ON `lot_credit_applications` (`fee_id`);--> statement-breakpoint
CREATE INDEX `lot_credit_movements_credit_idx` ON `lot_credit_movements` (`project_id`,`lot_credit_id`);--> statement-breakpoint
-- Escrito a mano, como `0001_ledger_triggers.sql`: las decisiones sobre saldos a favor son
-- inmutables. Un error se corrige con una anulación (otro movimiento), nunca con UPDATE o DELETE.
CREATE TRIGGER `lot_credit_movements_no_update` BEFORE UPDATE ON `lot_credit_movements` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_movements es inmutable: UPDATE no está permitido. Registra una anulación.';
--> statement-breakpoint
CREATE TRIGGER `lot_credit_movements_no_delete` BEFORE DELETE ON `lot_credit_movements` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_movements es inmutable: DELETE no está permitido. Registra una anulación.';
--> statement-breakpoint
CREATE TRIGGER `lot_credit_applications_no_update` BEFORE UPDATE ON `lot_credit_applications` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_applications es inmutable: UPDATE no está permitido. Registra una anulación.';
--> statement-breakpoint
CREATE TRIGGER `lot_credit_applications_no_delete` BEFORE DELETE ON `lot_credit_applications` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_applications es inmutable: DELETE no está permitido. Registra una anulación.';
--> statement-breakpoint
-- Una anulación es de una aplicación o una devolución (nunca de otra anulación) y por su mismo importe.
CREATE TRIGGER `lot_credit_movements_guard_insert` BEFORE INSERT ON `lot_credit_movements` FOR EACH ROW
BEGIN
  IF NEW.`kind` = 'cancellation' AND NOT EXISTS (
      SELECT 1 FROM `lot_credit_movements` m
      WHERE m.`id` = NEW.`cancelled_movement_id` AND m.`kind` <> 'cancellation' AND m.`amount` = NEW.`amount`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Solo se anula una aplicación o una devolución, por su mismo importe.';
  END IF;
END;
--> statement-breakpoint
-- El detalle por cuota es solo de movimientos de aplicación.
CREATE TRIGGER `lot_credit_applications_guard_insert` BEFORE INSERT ON `lot_credit_applications` FOR EACH ROW
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM `lot_credit_movements` m WHERE m.`id` = NEW.`movement_id` AND m.`kind` = 'application') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'El detalle por cuota es solo de una aplicación de saldo a favor.';
  END IF;
END;
