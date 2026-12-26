CREATE TABLE `reservation_refunds` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`reservation_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`amount` bigint NOT NULL,
	`origin` enum('resident_cancelled','staff_cancelled','maintenance','late_payment','extra_payment') NOT NULL,
	`status` enum('pending','done','not_needed') NOT NULL DEFAULT 'pending',
	`refunded_on` date,
	`method` enum('bank_transfer','other'),
	`reference` varchar(100),
	`recorded_by` char(36),
	`note` varchar(300),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`resolved_at` datetime(3),
	CONSTRAINT `reservation_refunds_id` PRIMARY KEY(`id`),
	CONSTRAINT `reservation_refunds_payment_id_unique` UNIQUE(`payment_id`),
	CONSTRAINT `reservation_refunds_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `reservation_refunds_amount_positive` CHECK(`reservation_refunds`.`amount` > 0),
	CONSTRAINT `reservation_refunds_resolved` CHECK((`reservation_refunds`.`status` = 'pending') = (`reservation_refunds`.`resolved_at` is null)),
	CONSTRAINT `reservation_refunds_done` CHECK((`reservation_refunds`.`status` = 'done') = (`reservation_refunds`.`refunded_on` is not null and `reservation_refunds`.`method` is not null and `reservation_refunds`.`recorded_by` is not null)),
	CONSTRAINT `reservation_refunds_reference` CHECK(`reservation_refunds`.`reference` is null or (`reservation_refunds`.`status` = 'done' and length(trim(`reservation_refunds`.`reference`)) > 0)),
	CONSTRAINT `reservation_refunds_note` CHECK(`reservation_refunds`.`status` <> 'not_needed' or `reservation_refunds`.`note` is not null)
);
--> statement-breakpoint
ALTER TABLE `credit_note_requests` DROP CONSTRAINT `credit_note_requests_origin_fields`;--> statement-breakpoint
ALTER TABLE `invoice_lines` DROP CONSTRAINT `invoice_lines_advance_without_fee`;--> statement-breakpoint
ALTER TABLE `reservations` DROP CONSTRAINT `reservations_changed_by`;--> statement-breakpoint
ALTER TABLE `reservations` DROP CONSTRAINT `reservations_changed_at`;--> statement-breakpoint
ALTER TABLE `credit_note_lines` MODIFY COLUMN `concept` enum('ordinary_fee','extraordinary_fee','fine','late_interest','advance_payment','reservation') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_requests` MODIFY COLUMN `origin` enum('payment_reversal','credit_refund','manual_adjustment','application_reversal','reservation_refund') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_notes` MODIFY COLUMN `origin` enum('payment_reversal','credit_refund','manual_adjustment','application_reversal','reservation_refund') NOT NULL;--> statement-breakpoint
ALTER TABLE `invoice_lines` MODIFY COLUMN `concept` enum('ordinary_fee','extraordinary_fee','fine','late_interest','advance_payment','reservation') NOT NULL;--> statement-breakpoint
ALTER TABLE `payment_alerts` MODIFY COLUMN `kind` enum('credit','mismatch','intent_closed','status_changed','unprocessable','reversal','missing_parameter','invoice_failed','dian_stale','reservation_refund') NOT NULL;--> statement-breakpoint
ALTER TABLE `reservations` MODIFY COLUMN `status` enum('pending','awaiting_payment','confirmed','rejected','cancelled') NOT NULL;--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD `reservation_refund_id` char(36);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `reservation_marker` tinyint GENERATED ALWAYS AS (case when concept = 'reservation' then 1 end) STORED;--> statement-breakpoint
ALTER TABLE `payment_intents` ADD `purpose` enum('fees','reservation') DEFAULT 'fees' NOT NULL;--> statement-breakpoint
ALTER TABLE `payment_intents` ADD `reservation_id` char(36);--> statement-breakpoint
ALTER TABLE `reservations` ADD `status_changed_by_system` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `reservations` ADD `price` bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `reservations` ADD `hold_until` datetime(3);--> statement-breakpoint
ALTER TABLE `reservations` ADD `payment_id` char(36);--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_reservation_refund_unique` UNIQUE(`reservation_refund_id`);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_reservation_unique` UNIQUE(`payment_id`,`reservation_marker`);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_payment_unique` UNIQUE(`payment_id`);--> statement-breakpoint
ALTER TABLE `reservation_refunds` ADD CONSTRAINT `reservation_refunds_recorded_by_users_id_fk` FOREIGN KEY (`recorded_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_refunds` ADD CONSTRAINT `reservation_refunds_reservation_fk` FOREIGN KEY (`project_id`,`lot_id`,`reservation_id`) REFERENCES `reservations`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_refunds` ADD CONSTRAINT `reservation_refunds_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `reservation_refunds_status_idx` ON `reservation_refunds` (`project_id`,`status`,`created_at`);--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_origin_fields` CHECK (case `credit_note_requests`.`origin`
        when 'payment_reversal' then `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`credit_application_id` is null
          and `credit_note_requests`.`reservation_refund_id` is null
        when 'credit_refund' then `credit_note_requests`.`refund_movement_id` is not null and `credit_note_requests`.`adjustment_id` is null and `credit_note_requests`.`credit_application_id` is null
          and `credit_note_requests`.`reservation_refund_id` is null
        when 'application_reversal' then `credit_note_requests`.`credit_application_id` is not null and `credit_note_requests`.`adjustment_id` is null
          and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`invoice_id` is null and `credit_note_requests`.`reservation_refund_id` is null
        when 'reservation_refund' then `credit_note_requests`.`reservation_refund_id` is not null and `credit_note_requests`.`adjustment_id` is null
          and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`credit_application_id` is null and `credit_note_requests`.`created_by` is not null
        else `credit_note_requests`.`adjustment_id` is not null and `credit_note_requests`.`refund_movement_id` is null and `credit_note_requests`.`invoice_id` is not null
          and `credit_note_requests`.`reason` is not null and `credit_note_requests`.`created_by` is not null and `credit_note_requests`.`credit_application_id` is null
          and `credit_note_requests`.`reservation_refund_id` is null end);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_reservation_from_payment` CHECK (`invoice_lines`.`concept` <> 'reservation' or `invoice_lines`.`payment_id` is not null);--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_advance_without_fee` CHECK ((`invoice_lines`.`concept` in ('advance_payment', 'reservation')) = (`invoice_lines`.`fee_id` is null));--> statement-breakpoint
ALTER TABLE `payment_intents` ADD CONSTRAINT `payment_intents_purpose_reservation` CHECK ((`payment_intents`.`purpose` = 'reservation') = (`payment_intents`.`reservation_id` is not null));--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_price` CHECK (`reservations`.`price` between 0 and 100000000);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_hold_awaiting` CHECK (`reservations`.`status` <> 'awaiting_payment' or `reservations`.`hold_until` is not null);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_hold_paid` CHECK (`reservations`.`hold_until` is null or (`reservations`.`price` > 0 and `reservations`.`hold_until` <= `reservations`.`starts_at`));--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_paid_confirmed` CHECK (`reservations`.`status` <> 'confirmed' or `reservations`.`price` = 0 or `reservations`.`payment_id` is not null);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_payment_paid` CHECK (`reservations`.`payment_id` is null or (`reservations`.`price` > 0 and `reservations`.`status` in ('confirmed', 'cancelled')));--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_changed_by` CHECK ((`reservations`.`status_changed_by_user_id` is not null) + (`reservations`.`status_changed_by_resident_id` is not null) + (`reservations`.`status_changed_by_system` <> 0) <= 1);--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_changed_at` CHECK ((`reservations`.`status_changed_at` is null) = (`reservations`.`status_changed_by_user_id` is null and `reservations`.`status_changed_by_resident_id` is null and `reservations`.`status_changed_by_system` = 0));--> statement-breakpoint
ALTER TABLE `credit_note_requests` ADD CONSTRAINT `credit_note_requests_reservation_refund_fk` FOREIGN KEY (`project_id`,`lot_id`,`reservation_refund_id`) REFERENCES `reservation_refunds`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_intents` ADD CONSTRAINT `payment_intents_reservation_fk` FOREIGN KEY (`project_id`,`lot_id`,`reservation_id`) REFERENCES `reservations`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `payment_intents_reservation_idx` ON `payment_intents` (`project_id`,`reservation_id`,`status`);--> statement-breakpoint

-- Escrito a mano (no lo genera Drizzle): el pago que confirmó la reserva es de su
-- proyecto y de su lote. No se declara en el esquema para no crear un ciclo de
-- tipos entre `reservations` y `payment_intents`.
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

-- Del intento de pago tampoco cambian su propósito ni su reserva.
DROP TRIGGER IF EXISTS `payment_intents_guard_update`;
--> statement-breakpoint
CREATE TRIGGER `payment_intents_guard_update` BEFORE UPDATE ON `payment_intents` FOR EACH ROW
BEGIN
  DECLARE msg VARCHAR(128);
  IF OLD.`status` <> 'pending' THEN
    SET msg = CONCAT('El intento de pago ya está en estado final (', OLD.`status`, ').');
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
  END IF;
  IF NOT (BINARY NEW.`id` <=> BINARY OLD.`id`
      AND BINARY NEW.`project_id` <=> BINARY OLD.`project_id`
      AND BINARY NEW.`lot_id` <=> BINARY OLD.`lot_id`
      AND BINARY NEW.`resident_id` <=> BINARY OLD.`resident_id`
      AND NEW.`provider` <=> OLD.`provider`
      AND BINARY NEW.`reference` <=> BINARY OLD.`reference`
      AND NEW.`amount` <=> OLD.`amount`
      AND NEW.`purpose` <=> OLD.`purpose`
      AND BINARY NEW.`reservation_id` <=> BINARY OLD.`reservation_id`
      AND NEW.`created_at` <=> OLD.`created_at`
      AND NEW.`expires_at` <=> OLD.`expires_at`) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Del intento de pago solo cambian el estado, la transacción y las fechas de actualización.';
  END IF;
  IF OLD.`provider_transaction_id` IS NOT NULL
     AND NOT (BINARY NEW.`provider_transaction_id` <=> BINARY OLD.`provider_transaction_id`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La transacción de la pasarela del intento de pago no se cambia.';
  END IF;
END;
--> statement-breakpoint

-- El intento de una reserva cobra exactamente el valor guardado en ella.
CREATE TRIGGER `payment_intents_reservation_amount` BEFORE INSERT ON `payment_intents` FOR EACH ROW
BEGIN
  IF NEW.`reservation_id` IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM `reservations` r
        WHERE r.`project_id` = NEW.`project_id` AND r.`id` = NEW.`reservation_id` AND r.`price` = NEW.`amount`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_intents: el monto no es el valor de la reserva.';
  END IF;
END;
--> statement-breakpoint

-- El dinero de una reserva nunca se imputa a cuotas ni queda como saldo a favor.
CREATE TRIGGER `payment_intent_allocations_fees_only` BEFORE INSERT ON `payment_intent_allocations` FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM `payment_intents` i WHERE i.`project_id` = NEW.`project_id` AND i.`id` = NEW.`intent_id` AND i.`purpose` <> 'fees') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_intent_allocations: el intento de una reserva no se imputa a cuotas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `payment_allocations_fees_only` BEFORE INSERT ON `payment_allocations` FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM `payments` p JOIN `payment_intents` i ON i.`project_id` = p.`project_id` AND i.`id` = p.`intent_id`
              WHERE p.`project_id` = NEW.`project_id` AND p.`id` = NEW.`payment_id` AND i.`purpose` <> 'fees') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'payment_allocations: el pago de una reserva no se imputa a cuotas.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `lot_credits_fees_only` BEFORE INSERT ON `lot_credits` FOR EACH ROW
BEGIN
  IF NEW.`payment_id` IS NOT NULL AND EXISTS (
       SELECT 1 FROM `payments` p JOIN `payment_intents` i ON i.`project_id` = p.`project_id` AND i.`id` = p.`intent_id`
        WHERE p.`project_id` = NEW.`project_id` AND p.`id` = NEW.`payment_id` AND i.`purpose` <> 'fees') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'lot_credits: el pago de una reserva no deja saldo a favor.';
  END IF;
END;
--> statement-breakpoint

-- Devoluciones de reservas: nunca se borran; solo cambian una vez, de pendiente a
-- registrada (`done`) o innecesaria (`not_needed`), con sus datos de registro.
CREATE TRIGGER `reservation_refunds_no_delete` BEFORE DELETE ON `reservation_refunds` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Las devoluciones de reservas no se borran.';
--> statement-breakpoint
CREATE TRIGGER `reservation_refunds_guard_update` BEFORE UPDATE ON `reservation_refunds` FOR EACH ROW
BEGIN
  IF OLD.`status` <> 'pending' OR NEW.`status` = 'pending' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'reservation_refunds: la devolución solo cambia una vez, desde pendiente.';
  END IF;
  IF NOT (BINARY NEW.`id` <=> BINARY OLD.`id`
      AND BINARY NEW.`project_id` <=> BINARY OLD.`project_id`
      AND BINARY NEW.`lot_id` <=> BINARY OLD.`lot_id`
      AND BINARY NEW.`reservation_id` <=> BINARY OLD.`reservation_id`
      AND BINARY NEW.`payment_id` <=> BINARY OLD.`payment_id`
      AND NEW.`amount` <=> OLD.`amount`
      AND NEW.`origin` <=> OLD.`origin`
      AND NEW.`created_at` <=> OLD.`created_at`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'reservation_refunds: solo cambian el estado y los datos de la devolución.';
  END IF;
END;
--> statement-breakpoint

-- Solicitudes de nota crédito: tampoco cambia la devolución de reserva de origen.
DROP TRIGGER IF EXISTS `credit_note_requests_guard_update`;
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
       AND NEW.`credit_application_id` <=> OLD.`credit_application_id`
       AND NEW.`reservation_refund_id` <=> OLD.`reservation_refund_id`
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

-- La nota de una devolución de reserva: la devolución está registrada y es de ese pago.
CREATE TRIGGER `credit_note_requests_reservation_refund_source` BEFORE INSERT ON `credit_note_requests` FOR EACH ROW
BEGIN
  IF NEW.`reservation_refund_id` IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM `reservation_refunds` r
        WHERE r.`project_id` = NEW.`project_id` AND r.`id` = NEW.`reservation_refund_id`
          AND r.`payment_id` = NEW.`payment_id` AND r.`status` = 'done') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'credit_note_requests: la devolución de la reserva no está registrada o no es de este pago.';
  END IF;
END;
