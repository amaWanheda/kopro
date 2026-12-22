-- Triggers que sostienen la inmutabilidad del dinero y sus parámetros (escrito a mano).
-- Sin DEFINER ni rutinas almacenadas: los crea el mismo usuario de la migración con el
-- privilegio TRIGGER, sin SUPER. Los nombres de tabla van sin base: el trigger actúa en la suya.
-- MariaDB no tiene triggers de TRUNCATE: el usuario de la app no debe tener el privilegio DROP
-- (TRUNCATE lo exige). Las tablas que otras referencian por llave foránea no se pueden truncar.

-- Pagos, cargos, ajustes, bitácora y demás registros de dinero: no se editan ni se borran.
-- Las correcciones se hacen con un ajuste.
CREATE TRIGGER `fees_no_update` BEFORE UPDATE ON `fees` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fees es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `fees_no_delete` BEFORE DELETE ON `fees` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fees es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payments_no_update` BEFORE UPDATE ON `payments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payments es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payments_no_delete` BEFORE DELETE ON `payments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payments es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `receipts_no_update` BEFORE UPDATE ON `receipts` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla receipts es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `receipts_no_delete` BEFORE DELETE ON `receipts` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla receipts es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `adjustments_no_update` BEFORE UPDATE ON `adjustments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla adjustments es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `adjustments_no_delete` BEFORE DELETE ON `adjustments` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla adjustments es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `audit_log_no_update` BEFORE UPDATE ON `audit_log` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla audit_log es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `audit_log_no_delete` BEFORE DELETE ON `audit_log` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla audit_log es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_intent_allocations_no_update` BEFORE UPDATE ON `payment_intent_allocations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_intent_allocations es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_intent_allocations_no_delete` BEFORE DELETE ON `payment_intent_allocations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_intent_allocations es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_allocations_no_update` BEFORE UPDATE ON `payment_allocations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_allocations es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_allocations_no_delete` BEFORE DELETE ON `payment_allocations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_allocations es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `lot_credits_no_update` BEFORE UPDATE ON `lot_credits` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credits es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `lot_credits_no_delete` BEFORE DELETE ON `lot_credits` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla lot_credits es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_webhook_events_no_update` BEFORE UPDATE ON `payment_webhook_events` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_webhook_events es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `payment_webhook_events_no_delete` BEFORE DELETE ON `payment_webhook_events` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_webhook_events es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `rate_corrections_no_update` BEFORE UPDATE ON `rate_corrections` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla rate_corrections es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `rate_corrections_no_delete` BEFORE DELETE ON `rate_corrections` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla rate_corrections es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `rate_usages_no_update` BEFORE UPDATE ON `rate_usages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla rate_usages es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `rate_usages_no_delete` BEFORE DELETE ON `rate_usages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla rate_usages es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `fee_day_corrections_no_update` BEFORE UPDATE ON `fee_day_corrections` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fee_day_corrections es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint
CREATE TRIGGER `fee_day_corrections_no_delete` BEFORE DELETE ON `fee_day_corrections` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fee_day_corrections es inmutable: DELETE no está permitido. Registra un ajuste.';
--> statement-breakpoint

-- Un intento de pago no se borra. Solo pasa una vez de `pending` a un estado final; monto,
-- referencia, lote, residente, proyecto y vencimiento (firmado para Wompi) nunca cambian, y el
-- id de la transacción de Wompi, una vez puesto, tampoco. Textos comparados en binario: la
-- intercalación de la base no distingue mayúsculas.
CREATE TRIGGER `payment_intents_no_delete` BEFORE DELETE ON `payment_intents` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_intents no permite DELETE: los intentos de pago no se borran.';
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

-- De una alerta de pagos solo cambia su revisión, una sola vez. Nunca se borra.
CREATE TRIGGER `payment_alerts_no_delete` BEFORE DELETE ON `payment_alerts` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla payment_alerts no permite DELETE: las alertas de pagos no se borran.';
--> statement-breakpoint
CREATE TRIGGER `payment_alerts_guard_update` BEFORE UPDATE ON `payment_alerts` FOR EACH ROW
BEGIN
  IF OLD.`reviewed_at` IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La alerta ya fue revisada.';
  END IF;
  IF NOT (BINARY NEW.`id` <=> BINARY OLD.`id`
      AND BINARY NEW.`project_id` <=> BINARY OLD.`project_id`
      AND BINARY NEW.`lot_id` <=> BINARY OLD.`lot_id`
      AND NEW.`kind` <=> OLD.`kind`
      AND BINARY NEW.`intent_id` <=> BINARY OLD.`intent_id`
      AND BINARY NEW.`payment_id` <=> BINARY OLD.`payment_id`
      AND BINARY NEW.`adjustment_id` <=> BINARY OLD.`adjustment_id`
      AND BINARY NEW.`provider_transaction_id` <=> BINARY OLD.`provider_transaction_id`
      AND BINARY NEW.`reason` <=> BINARY OLD.`reason`
      AND BINARY NEW.`dedupe_key` <=> BINARY OLD.`dedupe_key`
      AND NEW.`amount` <=> OLD.`amount`
      AND NEW.`expected_amount` <=> OLD.`expected_amount`
      AND NEW.`created_at` <=> OLD.`created_at`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'De una alerta solo cambia su revisión.';
  END IF;
END;
--> statement-breakpoint

-- Un IBC que ya usó un pago aplicado no se edita ni se borra: se corrige hacia adelante.
CREATE TRIGGER `ibc_rates_guard_update` BEFORE UPDATE ON `ibc_rates` FOR EACH ROW
BEGIN
  DECLARE msg VARCHAR(128);
  IF NOT (NEW.`month` <=> OLD.`month` AND NEW.`rate_pct` <=> OLD.`rate_pct`)
     AND EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`) THEN
    SET msg = CONCAT('El IBC de ', DATE_FORMAT(OLD.`month`, '%Y-%m'), ' ya se usó en un pago aplicado: registra una corrección.');
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `ibc_rates_guard_delete` BEFORE DELETE ON `ibc_rates` FOR EACH ROW
BEGIN
  DECLARE msg VARCHAR(128);
  IF EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'ibc' AND `month` = OLD.`month`) THEN
    SET msg = CONCAT('El IBC de ', DATE_FORMAT(OLD.`month`, '%Y-%m'), ' ya se usó en un pago aplicado: registra una corrección.');
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = msg;
  END IF;
END;
--> statement-breakpoint

-- La tasa de mora y los días de vencimiento y de gracia que ya usó un pago aplicado no
-- cambian: se corrigen hacia adelante.
CREATE TRIGGER `projects_late_rate_guard` BEFORE UPDATE ON `projects` FOR EACH ROW
BEGIN
  IF NOT (NEW.`late_interest_rate_pct` <=> OLD.`late_interest_rate_pct`)
     AND EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'late_rate' AND `project_id` = OLD.`id`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tasa de mora ya se usó en un pago aplicado: registra una corrección.';
  END IF;
  IF NOT (NEW.`fee_due_day` <=> OLD.`fee_due_day` AND NEW.`fee_grace_day` <=> OLD.`fee_grace_day`)
     AND EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'fee_days' AND `project_id` = OLD.`id`) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Los días de vencimiento y de gracia ya se usaron en un pago aplicado: registra una corrección.';
  END IF;
END;
--> statement-breakpoint

-- Una corrección rige solo después del último día que ya liquidó un pago aplicado.
CREATE TRIGGER `rate_corrections_forward_only` BEFORE INSERT ON `rate_corrections` FOR EACH ROW
BEGIN
  IF EXISTS (
    SELECT 1 FROM `rate_usages` u
    WHERE u.`kind` = NEW.`kind`
      AND u.`used_until` >= NEW.`effective_from`
      AND CASE WHEN NEW.`kind` = 'ibc' THEN u.`month` = NEW.`month` ELSE u.`project_id` = NEW.`project_id` END
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'La corrección debe regir después del último día ya liquidado por un pago aplicado.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `fee_day_corrections_forward_only` BEFORE INSERT ON `fee_day_corrections` FOR EACH ROW
BEGIN
  IF EXISTS (
    SELECT 1 FROM `rate_usages` u
    WHERE u.`kind` = 'fee_days' AND u.`project_id` = NEW.`project_id` AND u.`used_until` >= NEW.`effective_from`
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'La corrección debe regir después del último día ya liquidado por un pago aplicado.';
  END IF;
END;
--> statement-breakpoint

-- Toda ordinaria queda enlazada a la definición de su mes. Si se inserta una sin definición
-- (inserción directa), se crea con el valor y el acta de la cuota; si ya existe, no se toca.
-- Con datos inválidos no se crea: falla la restricción propia de la cuota. El panel crea la
-- definición antes con un id de la app; aquí, solo como respaldo, el id lo da UUID().
CREATE TRIGGER `fees_ensure_fee_month` BEFORE INSERT ON `fees` FOR EACH ROW
BEGIN
  IF NEW.`kind` = 'ordinary' AND NEW.`amount` > 0 AND DAYOFMONTH(NEW.`period`) = 1
     AND LENGTH(TRIM(NEW.`assembly_reference`)) > 0
     AND NOT EXISTS (SELECT 1 FROM `fee_months` WHERE `project_id` = NEW.`project_id` AND `period` = NEW.`period`) THEN
    INSERT INTO `fee_months` (`id`, `project_id`, `period`, `amount`, `assembly_reference`, `created_by`)
    VALUES (UUID(), NEW.`project_id`, NEW.`period`, NEW.`amount`, NEW.`assembly_reference`, NEW.`created_by`);
  END IF;
END;
