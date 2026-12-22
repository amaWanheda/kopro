CREATE TABLE `adjustments` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`kind` enum('manual','payment_reversal') NOT NULL DEFAULT 'manual',
	`amount` bigint NOT NULL,
	`reason` text NOT NULL,
	`fee_id` char(36),
	`payment_id` char(36),
	`fee_month_id` char(36),
	`reversed_interest` bigint,
	`reversed_capital` bigint,
	`reversed_credit` bigint,
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`reversal_marker` tinyint GENERATED ALWAYS AS (case when kind = 'payment_reversal' then 1 end) STORED,
	CONSTRAINT `adjustments_id` PRIMARY KEY(`id`),
	CONSTRAINT `adjustments_payment_reversal_unique` UNIQUE(`payment_id`,`reversal_marker`),
	CONSTRAINT `adjustments_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `adjustments_fee_month_manual` CHECK(`adjustments`.`fee_month_id` is null or (`adjustments`.`kind` = 'manual' and `adjustments`.`fee_id` is not null)),
	CONSTRAINT `adjustments_amount_not_zero` CHECK(`adjustments`.`amount` <> 0),
	CONSTRAINT `adjustments_reason_not_empty` CHECK(length(trim(`adjustments`.`reason`)) > 0),
	CONSTRAINT `adjustments_kind_consistent` CHECK(case when `adjustments`.`kind` = 'payment_reversal' then
        `adjustments`.`payment_id` is not null and `adjustments`.`fee_id` is null
        and `adjustments`.`reversed_interest` is not null and `adjustments`.`reversed_capital` is not null and `adjustments`.`reversed_credit` is not null
        and `adjustments`.`reversed_interest` >= 0 and `adjustments`.`reversed_capital` >= 0 and `adjustments`.`reversed_credit` >= 0
        and `adjustments`.`amount` = `adjustments`.`reversed_interest` + `adjustments`.`reversed_capital` + `adjustments`.`reversed_credit`
      else
        `adjustments`.`created_by` is not null and `adjustments`.`reversed_interest` is null
        and `adjustments`.`reversed_capital` is null and `adjustments`.`reversed_credit` is null
      end)
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` char(36) NOT NULL,
	`project_id` char(36),
	`actor_type` enum('user','system') NOT NULL,
	`actor_user_id` char(36),
	`action` varchar(100) NOT NULL,
	`entity_type` varchar(100) NOT NULL,
	`entity_id` varchar(255) NOT NULL,
	`before` json,
	`after` json,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `audit_log_id` PRIMARY KEY(`id`),
	CONSTRAINT `audit_log_actor_consistent` CHECK((`audit_log`.`actor_type` = 'user') = (`audit_log`.`actor_user_id` is not null)),
	CONSTRAINT `audit_log_project_required` CHECK(`audit_log`.`project_id` is not null or `audit_log`.`entity_type` in ('staff', 'ibc_rate')),
	CONSTRAINT `audit_log_action_not_empty` CHECK(length(trim(`audit_log`.`action`)) > 0)
);
--> statement-breakpoint
CREATE TABLE `fee_months` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`period` date NOT NULL,
	`amount` bigint NOT NULL,
	`assembly_reference` text NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `fee_months_id` PRIMARY KEY(`id`),
	CONSTRAINT `fee_months_project_period_unique` UNIQUE(`project_id`,`period`),
	CONSTRAINT `fee_months_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `fee_months_amount_positive` CHECK(`fee_months`.`amount` > 0),
	CONSTRAINT `fee_months_period_first_day` CHECK(dayofmonth(`fee_months`.`period`) = 1),
	CONSTRAINT `fee_months_assembly_reference_not_empty` CHECK(length(trim(`fee_months`.`assembly_reference`)) > 0)
);
--> statement-breakpoint
CREATE TABLE `fees` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`period` date NOT NULL,
	`kind` enum('ordinary','extraordinary','fine') NOT NULL,
	`amount` bigint NOT NULL,
	`assembly_reference` text NOT NULL,
	`reason` text,
	`assigned_on` date,
	`ordinary_period` date GENERATED ALWAYS AS (case when kind = 'ordinary' then period end) STORED,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `fees_id` PRIMARY KEY(`id`),
	CONSTRAINT `fees_ordinary_lot_period_unique` UNIQUE(`project_id`,`lot_id`,`ordinary_period`),
	CONSTRAINT `fees_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `fees_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `fees_amount_positive` CHECK(`fees`.`amount` > 0),
	CONSTRAINT `fees_period_first_day` CHECK(dayofmonth(`fees`.`period`) = 1),
	CONSTRAINT `fees_assembly_reference_not_empty` CHECK(length(trim(`fees`.`assembly_reference`)) > 0),
	CONSTRAINT `fees_fine_reason` CHECK(case when `fees`.`kind` = 'fine'
        then `fees`.`reason` is not null and char_length(trim(`fees`.`reason`)) between 1 and 300
        else `fees`.`reason` is null end),
	CONSTRAINT `fees_assigned_on_in_period` CHECK(`fees`.`assigned_on` is null or (`fees`.`kind` = 'ordinary'
        and `fees`.`assigned_on` >= `fees`.`period` and `fees`.`assigned_on` < `fees`.`period` + interval 1 month))
);
--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` char(36) NOT NULL,
	`scope` enum('resident_ip','resident_lot','staff_ip','staff_user','reset_ip','reset_user') NOT NULL,
	`key_hash` char(64) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `login_attempts_id` PRIMARY KEY(`id`),
	CONSTRAINT `login_attempts_key_hash_format` CHECK(`login_attempts`.`key_hash` regexp '(?-i)^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE `lots` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`block_number` varchar(5) NOT NULL,
	`lot_number` varchar(5) NOT NULL,
	`area_m2` decimal(10,2) NOT NULL,
	`location` enum('corner','middle') NOT NULL,
	`status` enum('available','sold') NOT NULL DEFAULT 'available',
	`balance` bigint NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `lots_id` PRIMARY KEY(`id`),
	CONSTRAINT `lots_project_block_lot_unique` UNIQUE(`project_id`,`block_number`,`lot_number`),
	CONSTRAINT `lots_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `lots_block_number_format` CHECK(`lots`.`block_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'),
	CONSTRAINT `lots_lot_number_format` CHECK(`lots`.`lot_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'),
	CONSTRAINT `lots_area_m2_positive` CHECK(`lots`.`area_m2` > 0)
);
--> statement-breakpoint
CREATE TABLE `lot_credits` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`payment_id` char(36),
	`adjustment_id` char(36),
	`amount` bigint NOT NULL,
	`refunded_capital` bigint,
	`refunded_interest` bigint,
	`credited_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `lot_credits_id` PRIMARY KEY(`id`),
	CONSTRAINT `lot_credits_payment_id_unique` UNIQUE(`payment_id`),
	CONSTRAINT `lot_credits_adjustment_id_unique` UNIQUE(`adjustment_id`),
	CONSTRAINT `lot_credits_amount_positive` CHECK(`lot_credits`.`amount` > 0),
	CONSTRAINT `lot_credits_one_source` CHECK((`lot_credits`.`payment_id` is not null) + (`lot_credits`.`adjustment_id` is not null) = 1),
	CONSTRAINT `lot_credits_refund_breakdown` CHECK(case when `lot_credits`.`adjustment_id` is null then `lot_credits`.`refunded_capital` is null and `lot_credits`.`refunded_interest` is null
        else `lot_credits`.`refunded_capital` is not null and `lot_credits`.`refunded_interest` is not null
          and `lot_credits`.`refunded_capital` >= 0 and `lot_credits`.`refunded_interest` >= 0
          and `lot_credits`.`refunded_capital` + `lot_credits`.`refunded_interest` = `lot_credits`.`amount` end)
);
--> statement-breakpoint
CREATE TABLE `payment_alerts` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`kind` enum('credit','mismatch','intent_closed','status_changed','unprocessable','reversal','missing_parameter') NOT NULL,
	`intent_id` char(36),
	`payment_id` char(36),
	`adjustment_id` char(36),
	`provider_transaction_id` varchar(255),
	`reason` text,
	`dedupe_key` varchar(255),
	`amount` bigint,
	`expected_amount` bigint,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`reviewed_at` datetime(3),
	`reviewed_by` char(36),
	`open_marker` tinyint GENERATED ALWAYS AS (case when reviewed_at is null then 1 end) STORED,
	CONSTRAINT `payment_alerts_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_alerts_kind_tx_unique` UNIQUE(`kind`,`provider_transaction_id`),
	CONSTRAINT `payment_alerts_adjustment_unique` UNIQUE(`adjustment_id`),
	CONSTRAINT `payment_alerts_open_dedupe_unique` UNIQUE(`dedupe_key`,`open_marker`),
	CONSTRAINT `payment_alerts_reviewed_consistent` CHECK((`payment_alerts`.`reviewed_at` is null) = (`payment_alerts`.`reviewed_by` is null)),
	CONSTRAINT `payment_alerts_subject` CHECK((`payment_alerts`.`provider_transaction_id` is not null) + (`payment_alerts`.`dedupe_key` is not null) + (`payment_alerts`.`adjustment_id` is not null) = 1),
	CONSTRAINT `payment_alerts_adjustment_kind` CHECK(`payment_alerts`.`adjustment_id` is null or `payment_alerts`.`kind` = 'credit')
);
--> statement-breakpoint
CREATE TABLE `payment_allocations` (
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`fee_id` char(36) NOT NULL,
	`interest` bigint NOT NULL,
	`capital` bigint NOT NULL,
	CONSTRAINT `payment_allocations_payment_id_fee_id_pk` PRIMARY KEY(`payment_id`,`fee_id`),
	CONSTRAINT `payment_allocations_amounts` CHECK(`payment_allocations`.`interest` >= 0 and `payment_allocations`.`capital` >= 0 and `payment_allocations`.`interest` + `payment_allocations`.`capital` > 0)
);
--> statement-breakpoint
CREATE TABLE `payment_intent_allocations` (
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`intent_id` char(36) NOT NULL,
	`fee_id` char(36) NOT NULL,
	`interest` bigint NOT NULL,
	`capital` bigint NOT NULL,
	CONSTRAINT `payment_intent_allocations_intent_id_fee_id_pk` PRIMARY KEY(`intent_id`,`fee_id`),
	CONSTRAINT `payment_intent_allocations_amounts` CHECK(`payment_intent_allocations`.`interest` >= 0 and `payment_intent_allocations`.`capital` >= 0 and `payment_intent_allocations`.`interest` + `payment_intent_allocations`.`capital` > 0)
);
--> statement-breakpoint
CREATE TABLE `payment_intents` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`provider` enum('wompi') NOT NULL,
	`reference` varchar(255) NOT NULL,
	`amount` bigint NOT NULL,
	`status` enum('pending','approved','declined','voided','error','mismatch') NOT NULL DEFAULT 'pending',
	`provider_transaction_id` varchar(255),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`expires_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`finalized_at` datetime(3),
	CONSTRAINT `payment_intents_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_intents_reference_unique` UNIQUE(`reference`),
	CONSTRAINT `payment_intents_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `payment_intents_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `payment_intents_provider_tx_unique` UNIQUE(`provider`,`provider_transaction_id`),
	CONSTRAINT `payment_intents_amount_positive` CHECK(`payment_intents`.`amount` > 0),
	CONSTRAINT `payment_intents_amount_max` CHECK(`payment_intents`.`amount` <= 90071992547409),
	CONSTRAINT `payment_intents_reference_format` CHECK(`payment_intents`.`reference` regexp '^[A-Za-z0-9_-]{1,255}$'),
	CONSTRAINT `payment_intents_approved_has_tx` CHECK(`payment_intents`.`status` <> 'approved' or `payment_intents`.`provider_transaction_id` is not null),
	CONSTRAINT `payment_intents_finalized_consistent` CHECK((`payment_intents`.`status` = 'pending') = (`payment_intents`.`finalized_at` is null)),
	CONSTRAINT `payment_intents_expires_after_created` CHECK(`payment_intents`.`expires_at` > `payment_intents`.`created_at`)
);
--> statement-breakpoint
CREATE TABLE `payment_webhook_events` (
	`id` char(36) NOT NULL,
	`provider` enum('wompi') NOT NULL,
	`provider_transaction_id` varchar(255) NOT NULL,
	`project_id` char(36),
	`intent_id` char(36),
	`status` enum('pending','approved','declined','voided','error','mismatch') NOT NULL,
	`outcome` enum('applied','closed','mismatch','intent_closed','unknown_reference','unapplied') NOT NULL,
	`event_at` datetime(3),
	`processed_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `payment_webhook_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_webhook_events_provider_tx_unique` UNIQUE(`provider`,`provider_transaction_id`),
	CONSTRAINT `payment_webhook_events_project_known` CHECK((`payment_webhook_events`.`project_id` is null) = (`payment_webhook_events`.`outcome` = 'unknown_reference') and (`payment_webhook_events`.`project_id` is null) = (`payment_webhook_events`.`intent_id` is null)),
	CONSTRAINT `payment_webhook_events_final_status` CHECK(`payment_webhook_events`.`status` <> 'pending')
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`intent_id` char(36) NOT NULL,
	`provider` enum('wompi') NOT NULL,
	`provider_transaction_id` varchar(255) NOT NULL,
	`payment_method` text NOT NULL,
	`amount` bigint NOT NULL,
	`paid_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `payments_intent_id_unique` UNIQUE(`intent_id`),
	CONSTRAINT `payments_provider_tx_unique` UNIQUE(`provider`,`provider_transaction_id`),
	CONSTRAINT `payments_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `payments_project_lot_id_unique` UNIQUE(`project_id`,`lot_id`,`id`),
	CONSTRAINT `payments_amount_positive` CHECK(`payments`.`amount` > 0)
);
--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`payment_id` char(36) NOT NULL,
	`number` int NOT NULL,
	`issued_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `receipts_payment_id_unique` UNIQUE(`payment_id`),
	CONSTRAINT `receipts_project_number_unique` UNIQUE(`project_id`,`number`),
	CONSTRAINT `receipts_number_positive` CHECK(`receipts`.`number` > 0)
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` char(36) NOT NULL,
	`name` text NOT NULL,
	`nit` varchar(15) NOT NULL,
	`status` enum('active','inactive') NOT NULL DEFAULT 'active',
	`late_interest_rate_pct` decimal(7,4),
	`fee_due_day` smallint NOT NULL DEFAULT 1,
	`fee_grace_day` smallint NOT NULL DEFAULT 5,
	`fee_visibility_days` smallint NOT NULL DEFAULT 5,
	`min_partial_payment` bigint,
	`checkout_ttl_minutes` smallint NOT NULL DEFAULT 30,
	`checkout_reuse_margin_minutes` smallint NOT NULL DEFAULT 10,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `projects_id` PRIMARY KEY(`id`),
	CONSTRAINT `projects_nit_unique` UNIQUE(`nit`),
	CONSTRAINT `projects_name_not_empty` CHECK(length(trim(`projects`.`name`)) > 0),
	CONSTRAINT `projects_nit_format` CHECK(`projects`.`nit` regexp '^[0-9]{6,15}$'),
	CONSTRAINT `projects_late_interest_rate_range` CHECK(`projects`.`late_interest_rate_pct` >= 0 and `projects`.`late_interest_rate_pct` <= 100),
	CONSTRAINT `projects_fee_days_range` CHECK(`projects`.`fee_due_day` between 1 and 28 and `projects`.`fee_grace_day` between `projects`.`fee_due_day` and 28),
	CONSTRAINT `projects_fee_visibility_days_range` CHECK(`projects`.`fee_visibility_days` between 0 and 28),
	CONSTRAINT `projects_min_partial_payment_positive` CHECK(`projects`.`min_partial_payment` > 0),
	CONSTRAINT `projects_checkout_minutes_range` CHECK(`projects`.`checkout_ttl_minutes` between 5 and 1440 and `projects`.`checkout_reuse_margin_minutes` between 0 and `projects`.`checkout_ttl_minutes` - 1)
);
--> statement-breakpoint
CREATE TABLE `fee_day_corrections` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`effective_from` date NOT NULL,
	`due_day` smallint NOT NULL,
	`grace_day` smallint NOT NULL,
	`reason` text NOT NULL,
	`recorded_by` char(36) NOT NULL,
	`recorded_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `fee_day_corrections_id` PRIMARY KEY(`id`),
	CONSTRAINT `fee_day_corrections_first_day` CHECK(dayofmonth(`fee_day_corrections`.`effective_from`) = 1),
	CONSTRAINT `fee_day_corrections_days_range` CHECK(`fee_day_corrections`.`due_day` between 1 and 28 and `fee_day_corrections`.`grace_day` between `fee_day_corrections`.`due_day` and 28),
	CONSTRAINT `fee_day_corrections_reason_not_empty` CHECK(length(trim(`fee_day_corrections`.`reason`)) > 0)
);
--> statement-breakpoint
CREATE TABLE `ibc_rates` (
	`month` date NOT NULL,
	`rate_pct` decimal(7,4) NOT NULL,
	`recorded_by` char(36) NOT NULL,
	`recorded_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `ibc_rates_month` PRIMARY KEY(`month`),
	CONSTRAINT `ibc_rates_month_first_day` CHECK(dayofmonth(`ibc_rates`.`month`) = 1),
	CONSTRAINT `ibc_rates_rate_range` CHECK(`ibc_rates`.`rate_pct` > 0 and `ibc_rates`.`rate_pct` <= 100)
);
--> statement-breakpoint
CREATE TABLE `rate_corrections` (
	`id` char(36) NOT NULL,
	`kind` enum('ibc','late_rate','fee_days') NOT NULL,
	`project_id` char(36),
	`month` date,
	`rate_pct` decimal(7,4) NOT NULL,
	`effective_from` date NOT NULL,
	`reason` text NOT NULL,
	`recorded_by` char(36) NOT NULL,
	`recorded_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `rate_corrections_id` PRIMARY KEY(`id`),
	CONSTRAINT `rate_corrections_kind_consistent` CHECK(case when `rate_corrections`.`kind` = 'ibc' then
        `rate_corrections`.`project_id` is null and `rate_corrections`.`month` is not null and dayofmonth(`rate_corrections`.`month`) = 1
        and `rate_corrections`.`effective_from` between `rate_corrections`.`month` and last_day(`rate_corrections`.`month`) and `rate_corrections`.`rate_pct` > 0
      else `rate_corrections`.`project_id` is not null and `rate_corrections`.`month` is null and `rate_corrections`.`rate_pct` >= 0 end),
	CONSTRAINT `rate_corrections_rate_range` CHECK(`rate_corrections`.`rate_pct` <= 100),
	CONSTRAINT `rate_corrections_reason_not_empty` CHECK(length(trim(`rate_corrections`.`reason`)) > 0)
);
--> statement-breakpoint
CREATE TABLE `rate_usages` (
	`payment_id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`kind` enum('ibc','late_rate','fee_days') NOT NULL,
	`month` date NOT NULL,
	`used_until` date NOT NULL,
	CONSTRAINT `rate_usages_payment_id_kind_month_pk` PRIMARY KEY(`payment_id`,`kind`,`month`)
);
--> statement-breakpoint
CREATE TABLE `lot_residents` (
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`relation` enum('owner','tenant') NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `lot_residents_lot_id_resident_id_pk` PRIMARY KEY(`lot_id`,`resident_id`),
	CONSTRAINT `lot_residents_project_lot_unique` UNIQUE(`project_id`,`lot_id`)
);
--> statement-breakpoint
CREATE TABLE `residents` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`auth_user_id` char(36),
	`full_name` text NOT NULL,
	`document_hash` char(64) NOT NULL,
	`document_last4` char(4) NOT NULL,
	`phone` varchar(16),
	`email` text,
	`data_consent_at` datetime(3),
	`data_consent_version` text,
	`data_consent_channel` enum('portal','paper','email','whatsapp','phone'),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`deleted_at` datetime(3),
	`deleted_by` char(36),
	`active_marker` tinyint GENERATED ALWAYS AS (case when deleted_at is null then 1 end) STORED,
	CONSTRAINT `residents_id` PRIMARY KEY(`id`),
	CONSTRAINT `residents_project_document_unique` UNIQUE(`project_id`,`document_hash`,`active_marker`),
	CONSTRAINT `residents_auth_user_id_unique` UNIQUE(`auth_user_id`,`active_marker`),
	CONSTRAINT `residents_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `residents_deleted_complete` CHECK((`residents`.`deleted_at` is null) = (`residents`.`deleted_by` is null)),
	CONSTRAINT `residents_full_name_not_empty` CHECK(length(trim(`residents`.`full_name`)) > 0),
	CONSTRAINT `residents_document_hash_format` CHECK(`residents`.`document_hash` regexp '(?-i)^[0-9a-f]{64}$'),
	CONSTRAINT `residents_document_last4_format` CHECK(`residents`.`document_last4` regexp '^[0-9]{4}$'),
	CONSTRAINT `residents_phone_e164` CHECK(`residents`.`phone` regexp '^[+][1-9][0-9]{7,14}$'),
	CONSTRAINT `residents_consent_complete` CHECK((`residents`.`data_consent_at` is null) = (`residents`.`data_consent_version` is null)
        and (`residents`.`data_consent_at` is null) = (`residents`.`data_consent_channel` is null))
);
--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_fee_fk` FOREIGN KEY (`project_id`,`fee_id`) REFERENCES `fees`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_payment_fk` FOREIGN KEY (`project_id`,`payment_id`) REFERENCES `payments`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_fee_month_fk` FOREIGN KEY (`project_id`,`fee_month_id`) REFERENCES `fee_months`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `audit_log` ADD CONSTRAINT `audit_log_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_months` ADD CONSTRAINT `fee_months_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT `fees_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT `fees_fee_month_fk` FOREIGN KEY (`project_id`,`ordinary_period`) REFERENCES `fee_months`(`project_id`,`period`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lots` ADD CONSTRAINT `lots_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credits` ADD CONSTRAINT `lot_credits_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_credits` ADD CONSTRAINT `lot_credits_adjustment_fk` FOREIGN KEY (`project_id`,`lot_id`,`adjustment_id`) REFERENCES `adjustments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_alerts` ADD CONSTRAINT `payment_alerts_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_alerts` ADD CONSTRAINT `payment_alerts_intent_fk` FOREIGN KEY (`project_id`,`lot_id`,`intent_id`) REFERENCES `payment_intents`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_alerts` ADD CONSTRAINT `payment_alerts_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_alerts` ADD CONSTRAINT `payment_alerts_adjustment_fk` FOREIGN KEY (`project_id`,`lot_id`,`adjustment_id`) REFERENCES `adjustments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_payment_fk` FOREIGN KEY (`project_id`,`lot_id`,`payment_id`) REFERENCES `payments`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_allocations` ADD CONSTRAINT `payment_allocations_fee_fk` FOREIGN KEY (`project_id`,`lot_id`,`fee_id`) REFERENCES `fees`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_intent_allocations` ADD CONSTRAINT `payment_intent_allocations_intent_fk` FOREIGN KEY (`project_id`,`lot_id`,`intent_id`) REFERENCES `payment_intents`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_intent_allocations` ADD CONSTRAINT `payment_intent_allocations_fee_fk` FOREIGN KEY (`project_id`,`lot_id`,`fee_id`) REFERENCES `fees`(`project_id`,`lot_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_intents` ADD CONSTRAINT `payment_intents_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_intents` ADD CONSTRAINT `payment_intents_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payment_webhook_events` ADD CONSTRAINT `payment_webhook_events_intent_fk` FOREIGN KEY (`project_id`,`intent_id`) REFERENCES `payment_intents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `payments` ADD CONSTRAINT `payments_intent_fk` FOREIGN KEY (`project_id`,`intent_id`) REFERENCES `payment_intents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_payment_fk` FOREIGN KEY (`project_id`,`payment_id`) REFERENCES `payments`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fee_day_corrections` ADD CONSTRAINT `fee_day_corrections_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rate_corrections` ADD CONSTRAINT `rate_corrections_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `rate_usages` ADD CONSTRAINT `rate_usages_payment_fk` FOREIGN KEY (`project_id`,`payment_id`) REFERENCES `payments`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_residents` ADD CONSTRAINT `lot_residents_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lot_residents` ADD CONSTRAINT `lot_residents_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `residents` ADD CONSTRAINT `residents_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `adjustments_lot_idx` ON `adjustments` (`lot_id`);--> statement-breakpoint
CREATE INDEX `audit_log_project_created_idx` ON `audit_log` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_log_entity_idx` ON `audit_log` (`project_id`,`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `fees_project_period_idx` ON `fees` (`project_id`,`period`);--> statement-breakpoint
CREATE INDEX `login_attempts_key_created_idx` ON `login_attempts` (`scope`,`key_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `login_attempts_created_idx` ON `login_attempts` (`created_at`);--> statement-breakpoint
CREATE INDEX `lots_project_idx` ON `lots` (`project_id`);--> statement-breakpoint
CREATE INDEX `lot_credits_lot_idx` ON `lot_credits` (`project_id`,`lot_id`);--> statement-breakpoint
CREATE INDEX `payment_alerts_open_idx` ON `payment_alerts` (`project_id`,`reviewed_at`);--> statement-breakpoint
CREATE INDEX `payment_allocations_fee_idx` ON `payment_allocations` (`fee_id`);--> statement-breakpoint
CREATE INDEX `payment_intent_allocations_fee_idx` ON `payment_intent_allocations` (`fee_id`);--> statement-breakpoint
CREATE INDEX `payment_intents_project_created_idx` ON `payment_intents` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `payment_intents_lot_pending_idx` ON `payment_intents` (`project_id`,`lot_id`,`resident_id`,`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `payments_project_paid_idx` ON `payments` (`project_id`,`paid_at`);--> statement-breakpoint
CREATE INDEX `payments_lot_idx` ON `payments` (`lot_id`);--> statement-breakpoint
CREATE INDEX `fee_day_corrections_project_idx` ON `fee_day_corrections` (`project_id`,`effective_from`);--> statement-breakpoint
CREATE INDEX `rate_corrections_lookup_idx` ON `rate_corrections` (`kind`,`project_id`,`month`,`effective_from`);--> statement-breakpoint
CREATE INDEX `rate_usages_ibc_idx` ON `rate_usages` (`kind`,`month`);--> statement-breakpoint
CREATE INDEX `rate_usages_project_idx` ON `rate_usages` (`project_id`,`kind`);--> statement-breakpoint
CREATE INDEX `lot_residents_resident_idx` ON `lot_residents` (`resident_id`);