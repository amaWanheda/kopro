ALTER TABLE `adjustments` DROP CONSTRAINT `adjustments_kind_consistent`;--> statement-breakpoint
ALTER TABLE `adjustments` ADD `reversed_reservation` bigint;--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_kind_consistent` CHECK (case when `adjustments`.`kind` = 'payment_reversal' then
        `adjustments`.`payment_id` is not null and `adjustments`.`fee_id` is null
        and `adjustments`.`reversed_interest` is not null and `adjustments`.`reversed_capital` is not null and `adjustments`.`reversed_credit` is not null
        and `adjustments`.`reversed_interest` >= 0 and `adjustments`.`reversed_capital` >= 0 and `adjustments`.`reversed_credit` >= 0
        and (`adjustments`.`reversed_reservation` is null or `adjustments`.`reversed_reservation` >= 0)
        and `adjustments`.`amount` = `adjustments`.`reversed_interest` + `adjustments`.`reversed_capital` + `adjustments`.`reversed_credit` + coalesce(`adjustments`.`reversed_reservation`, 0)
      else
        `adjustments`.`created_by` is not null and `adjustments`.`reversed_interest` is null
        and `adjustments`.`reversed_capital` is null and `adjustments`.`reversed_credit` is null and `adjustments`.`reversed_reservation` is null
      end);