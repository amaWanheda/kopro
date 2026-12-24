CREATE TABLE `ibc_notices` (
	`id` char(36) NOT NULL,
	`kind` enum('recorded','mismatch') NOT NULL,
	`month` date NOT NULL,
	`official_pct` decimal(7,4) NOT NULL,
	`recorded_pct` decimal(7,4),
	`resolution` varchar(20) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`reviewed_at` datetime(3),
	`reviewed_by` char(36),
	CONSTRAINT `ibc_notices_id` PRIMARY KEY(`id`),
	CONSTRAINT `ibc_notices_kind_month_unique` UNIQUE(`kind`,`month`),
	CONSTRAINT `ibc_notices_month_first_day` CHECK(dayofmonth(`ibc_notices`.`month`) = 1),
	CONSTRAINT `ibc_notices_kind_consistent` CHECK((`ibc_notices`.`kind` = 'mismatch') = (`ibc_notices`.`recorded_pct` is not null)),
	CONSTRAINT `ibc_notices_reviewed_consistent` CHECK((`ibc_notices`.`reviewed_at` is null) = (`ibc_notices`.`reviewed_by` is null))
);
--> statement-breakpoint
ALTER TABLE `projects` DROP CONSTRAINT `projects_late_interest_rate_range`;--> statement-breakpoint
ALTER TABLE `ibc_rates` MODIFY COLUMN `recorded_by` char(36);--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD `source` enum('manual','automatic') DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD `resolution` varchar(20);--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD `valid_from` date;--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD `valid_to` date;--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD `fetched_at` datetime(3);--> statement-breakpoint
ALTER TABLE `ibc_notices` ADD CONSTRAINT `ibc_notices_reviewed_by_users_id_fk` FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `ibc_rates` ADD CONSTRAINT `ibc_rates_source_consistent` CHECK (case when `ibc_rates`.`source` = 'manual' then `ibc_rates`.`recorded_by` is not null
        else `ibc_rates`.`recorded_by` is null and `ibc_rates`.`resolution` is not null and `ibc_rates`.`fetched_at` is not null
          and `ibc_rates`.`valid_from` = `ibc_rates`.`month` and `ibc_rates`.`valid_to` = last_day(`ibc_rates`.`month`) end);--> statement-breakpoint
-- La tasa de mora ya no es del proyecto (es siempre 1,5 × IBC del mes): el guardia de `projects`
-- deja de mirar `late_interest_rate_pct` antes de borrarla y solo protege los días ya usados.
-- Las filas `late_rate` de `rate_usages`, `lot_credit_rate_usages` y `rate_corrections` se conservan.
DROP TRIGGER `projects_late_rate_guard`;
--> statement-breakpoint
CREATE TRIGGER `projects_fee_days_guard` BEFORE UPDATE ON `projects` FOR EACH ROW
BEGIN
  IF NOT (NEW.`fee_due_day` <=> OLD.`fee_due_day` AND NEW.`fee_grace_day` <=> OLD.`fee_grace_day`)
     AND (EXISTS (SELECT 1 FROM `rate_usages` WHERE `kind` = 'fee_days' AND `project_id` = OLD.`id`)
       OR EXISTS (SELECT 1 FROM `lot_credit_rate_usages` WHERE `kind` = 'fee_days' AND `project_id` = OLD.`id`)) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Los días de vencimiento y de gracia ya se usaron en un pago o saldo a favor aplicado: registra una corrección.';
  END IF;
END;
--> statement-breakpoint
ALTER TABLE `projects` DROP COLUMN `late_interest_rate_pct`;