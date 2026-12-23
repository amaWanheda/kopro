CREATE TABLE `lot_credit_rate_usages` (
	`movement_id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`kind` enum('ibc','late_rate','fee_days') NOT NULL,
	`month` date NOT NULL,
	`used_until` date NOT NULL,
	CONSTRAINT `lot_credit_rate_usages_movement_id_kind_month_pk` PRIMARY KEY(`movement_id`,`kind`,`month`)
);
--> statement-breakpoint
ALTER TABLE `lot_credit_rate_usages` ADD CONSTRAINT `lot_credit_rate_usages_movement_fk` FOREIGN KEY (`project_id`,`lot_id`,`movement_id`) REFERENCES `lot_credit_movements`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `lot_credit_rate_usages_ibc_idx` ON `lot_credit_rate_usages` (`kind`,`month`);--> statement-breakpoint
CREATE INDEX `lot_credit_rate_usages_project_idx` ON `lot_credit_rate_usages` (`project_id`,`kind`);--> statement-breakpoint
-- Escrito a mano. Los parámetros que usó una aplicación de saldo a favor son inmutables.
CREATE TRIGGER `lot_credit_rate_usages_no_update` BEFORE UPDATE ON `lot_credit_rate_usages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_rate_usages es inmutable: UPDATE no está permitido. Registra una anulación.';
--> statement-breakpoint
CREATE TRIGGER `lot_credit_rate_usages_no_delete` BEFORE DELETE ON `lot_credit_rate_usages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credit_rate_usages es inmutable: DELETE no está permitido. Registra una anulación.';
--> statement-breakpoint
-- Las protecciones de `0001_ledger_triggers.sql` miran también lo que usaron las aplicaciones de
-- saldo a favor: un parámetro usado por un pago o por una aplicación solo se corrige hacia adelante.
DROP TRIGGER `ibc_rates_guard_update`;
--> statement-breakpoint
CREATE TRIGGER `ibc_rates_guard_update` BEFORE UPDATE ON `ibc_rates` FOR EACH ROW
BEGIN
  DECLARE msg VARCHAR(128);
  IF NOT (NEW.`month` <=> OLD.`month` AND NEW.`rate_pct` <=> OLD.`rate_pct`)
     AND (EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`)
       OR EXISTS (SELECT 1 FROM `lot_credit_rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`)) THEN
    SET msg = CONCAT('El IBC de ', DATE_FORMAT(OLD.`month`, '%Y-%m'), ' ya se usó en un pago o saldo a favor aplicado: registra una corrección.');
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
  END IF;
END;
--> statement-breakpoint
DROP TRIGGER `ibc_rates_guard_delete`;
--> statement-breakpoint
CREATE TRIGGER `ibc_rates_guard_delete` BEFORE DELETE ON `ibc_rates` FOR EACH ROW
BEGIN
  DECLARE msg VARCHAR(128);
  IF EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`)
     OR EXISTS (SELECT 1 FROM `lot_credit_rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`) THEN
    SET msg = CONCAT('El IBC de ', DATE_FORMAT(OLD.`month`, '%Y-%m'), ' ya se usó en un pago o saldo a favor aplicado: registra una corrección.');
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
  END IF;
END;
--> statement-breakpoint
DROP TRIGGER `projects_late_rate_guard`;
--> statement-breakpoint
CREATE TRIGGER `projects_late_rate_guard` BEFORE UPDATE ON `projects` FOR EACH ROW
BEGIN
  IF NOT (NEW.`late_interest_rate_pct` <=> OLD.`late_interest_rate_pct`)
     AND (EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'late_rate' AND `project_id` = OLD.`id`)
       OR EXISTS (SELECT 1 FROM `lot_credit_rate_usages` WHERE `kind` = 'late_rate' AND `project_id` = OLD.`id`)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tasa de mora ya se usó en un pago o saldo a favor aplicado: registra una corrección.';
  END IF;
  IF NOT (NEW.`fee_due_day` <=> OLD.`fee_due_day` AND NEW.`fee_grace_day` <=> OLD.`fee_grace_day`)
     AND (EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'fee_days' AND `project_id` = OLD.`id`)
       OR EXISTS (SELECT 1 FROM `lot_credit_rate_usages` WHERE `kind` = 'fee_days' AND `project_id` = OLD.`id`)) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Los días de vencimiento y de gracia ya se usaron en un pago o saldo a favor aplicado: registra una corrección.';
  END IF;
END;
--> statement-breakpoint
DROP TRIGGER `rate_corrections_forward_only`;
--> statement-breakpoint
CREATE TRIGGER `rate_corrections_forward_only` BEFORE INSERT ON `rate_corrections` FOR EACH ROW
BEGIN
  IF EXISTS (
    SELECT 1 FROM `rate_usages` u
    WHERE u.`kind` = NEW.`kind`
      AND u.`used_until` >= NEW.`effective_from`
      AND CASE WHEN NEW.`kind` = 'ibc' THEN u.`month` = NEW.`month` ELSE u.`project_id` = NEW.`project_id` END
  ) OR EXISTS (
    SELECT 1 FROM `lot_credit_rate_usages` u
    WHERE u.`kind` = NEW.`kind`
      AND u.`used_until` >= NEW.`effective_from`
      AND CASE WHEN NEW.`kind` = 'ibc' THEN u.`month` = NEW.`month` ELSE u.`project_id` = NEW.`project_id` END
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'La corrección debe regir después del último día ya liquidado por un pago o saldo a favor aplicado.';
  END IF;
END;
--> statement-breakpoint
DROP TRIGGER `fee_day_corrections_forward_only`;
--> statement-breakpoint
CREATE TRIGGER `fee_day_corrections_forward_only` BEFORE INSERT ON `fee_day_corrections` FOR EACH ROW
BEGIN
  IF EXISTS (
    SELECT 1 FROM `rate_usages` u
    WHERE u.`kind` = 'fee_days' AND u.`project_id` = NEW.`project_id` AND u.`used_until` >= NEW.`effective_from`
  ) OR EXISTS (
    SELECT 1 FROM `lot_credit_rate_usages` u
    WHERE u.`kind` = 'fee_days' AND u.`project_id` = NEW.`project_id` AND u.`used_until` >= NEW.`effective_from`
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'La corrección debe regir después del último día ya liquidado por un pago o saldo a favor aplicado.';
  END IF;
END;
