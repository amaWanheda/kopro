CREATE TABLE `reservation_closures` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`zone_id` char(36) NOT NULL,
	`starts_at` datetime(3) NOT NULL,
	`ends_at` datetime(3) NOT NULL,
	`reason` text NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`ended_early_at` datetime(3),
	`ended_by` char(36),
	CONSTRAINT `reservation_closures_id` PRIMARY KEY(`id`),
	CONSTRAINT `reservation_closures_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `reservation_closures_range` CHECK(`reservation_closures`.`ends_at` > `reservation_closures`.`starts_at`),
	CONSTRAINT `reservation_closures_reason_not_empty` CHECK(length(trim(`reservation_closures`.`reason`)) > 0),
	CONSTRAINT `reservation_closures_ended_early` CHECK(`reservation_closures`.`ended_early_at` is null or (`reservation_closures`.`ended_early_at` >= `reservation_closures`.`starts_at` and `reservation_closures`.`ended_early_at` < `reservation_closures`.`ends_at`)),
	CONSTRAINT `reservation_closures_ended_by` CHECK((`reservation_closures`.`ended_early_at` is null) = (`reservation_closures`.`ended_by` is null))
);
--> statement-breakpoint
CREATE TABLE `reservation_zone_hours` (
	`project_id` char(36) NOT NULL,
	`zone_id` char(36) NOT NULL,
	`weekday` tinyint NOT NULL,
	`opens_minute` smallint NOT NULL,
	`closes_minute` smallint NOT NULL,
	CONSTRAINT `reservation_zone_hours_zone_id_weekday_pk` PRIMARY KEY(`zone_id`,`weekday`),
	CONSTRAINT `reservation_zone_hours_weekday` CHECK(`reservation_zone_hours`.`weekday` between 0 and 6),
	CONSTRAINT `reservation_zone_hours_opens` CHECK(`reservation_zone_hours`.`opens_minute` between 0 and 1439),
	CONSTRAINT `reservation_zone_hours_closes` CHECK(`reservation_zone_hours`.`closes_minute` between 0 and 1439),
	CONSTRAINT `reservation_zone_hours_not_empty` CHECK(`reservation_zone_hours`.`opens_minute` <> `reservation_zone_hours`.`closes_minute`)
);
--> statement-breakpoint
CREATE TABLE `reservation_zones` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`name` varchar(80) NOT NULL,
	`description` text NOT NULL,
	`rules` text NOT NULL,
	`capacity` int NOT NULL,
	`status` enum('active','inactive') NOT NULL DEFAULT 'active',
	`min_duration_minutes` int NOT NULL,
	`max_duration_minutes` int NOT NULL,
	`buffer_minutes` int NOT NULL,
	`min_advance_hours` int NOT NULL,
	`max_advance_days` int NOT NULL,
	`max_future_per_lot` int NOT NULL,
	`cancel_hours_before` int NOT NULL,
	`requires_approval` boolean NOT NULL,
	`allow_delinquent` boolean NOT NULL,
	`price` bigint NOT NULL DEFAULT 0,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `reservation_zones_id` PRIMARY KEY(`id`),
	CONSTRAINT `reservation_zones_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `reservation_zones_project_name_unique` UNIQUE(`project_id`,`name`),
	CONSTRAINT `reservation_zones_name_not_empty` CHECK(length(trim(`reservation_zones`.`name`)) > 0),
	CONSTRAINT `reservation_zones_capacity` CHECK(`reservation_zones`.`capacity` between 1 and 10000),
	CONSTRAINT `reservation_zones_min_duration` CHECK(`reservation_zones`.`min_duration_minutes` between 15 and 1440),
	CONSTRAINT `reservation_zones_max_duration` CHECK(`reservation_zones`.`max_duration_minutes` between `reservation_zones`.`min_duration_minutes` and 1440),
	CONSTRAINT `reservation_zones_buffer` CHECK(`reservation_zones`.`buffer_minutes` between 0 and 1440),
	CONSTRAINT `reservation_zones_min_advance` CHECK(`reservation_zones`.`min_advance_hours` between 0 and 720),
	CONSTRAINT `reservation_zones_max_advance` CHECK(`reservation_zones`.`max_advance_days` between 1 and 365),
	CONSTRAINT `reservation_zones_advance_order` CHECK(`reservation_zones`.`min_advance_hours` < `reservation_zones`.`max_advance_days` * 24),
	CONSTRAINT `reservation_zones_max_future` CHECK(`reservation_zones`.`max_future_per_lot` between 1 and 100),
	CONSTRAINT `reservation_zones_cancel_hours` CHECK(`reservation_zones`.`cancel_hours_before` between 0 and 720),
	CONSTRAINT `reservation_zones_price` CHECK(`reservation_zones`.`price` between 0 and 100000000)
);
--> statement-breakpoint
CREATE TABLE `reservations` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`zone_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`starts_at` datetime(3) NOT NULL,
	`ends_at` datetime(3) NOT NULL,
	`attendees` int NOT NULL,
	`buffer_minutes` int NOT NULL,
	`cancel_until` datetime(3) NOT NULL,
	`status` enum('pending','confirmed','rejected','cancelled') NOT NULL,
	`status_reason` text,
	`status_changed_at` datetime(3),
	`status_changed_by_user_id` char(36),
	`status_changed_by_resident_id` char(36),
	`closure_id` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `reservations_id` PRIMARY KEY(`id`),
	CONSTRAINT `reservations_range` CHECK(`reservations`.`ends_at` > `reservations`.`starts_at`),
	CONSTRAINT `reservations_attendees` CHECK(`reservations`.`attendees` between 1 and 10000),
	CONSTRAINT `reservations_buffer` CHECK(`reservations`.`buffer_minutes` between 0 and 1440),
	CONSTRAINT `reservations_cancel_until` CHECK(`reservations`.`cancel_until` <= `reservations`.`starts_at`),
	CONSTRAINT `reservations_changed_by` CHECK(not (`reservations`.`status_changed_by_user_id` is not null and `reservations`.`status_changed_by_resident_id` is not null)),
	CONSTRAINT `reservations_changed_at` CHECK((`reservations`.`status_changed_at` is null) = (`reservations`.`status_changed_by_user_id` is null and `reservations`.`status_changed_by_resident_id` is null)),
	CONSTRAINT `reservations_staff_reason` CHECK(`reservations`.`status` not in ('rejected', 'cancelled') or `reservations`.`status_changed_by_user_id` is null or length(trim(`reservations`.`status_reason`)) > 0),
	CONSTRAINT `reservations_rejected_by_staff` CHECK(`reservations`.`status` <> 'rejected' or `reservations`.`status_changed_by_user_id` is not null),
	CONSTRAINT `reservations_closure_cancelled` CHECK(`reservations`.`closure_id` is null or `reservations`.`status` = 'cancelled')
);
--> statement-breakpoint
ALTER TABLE `reservation_closures` ADD CONSTRAINT `reservation_closures_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_closures` ADD CONSTRAINT `reservation_closures_ended_by_users_id_fk` FOREIGN KEY (`ended_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_closures` ADD CONSTRAINT `reservation_closures_zone_fk` FOREIGN KEY (`project_id`,`zone_id`) REFERENCES `reservation_zones`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_zone_hours` ADD CONSTRAINT `reservation_zone_hours_zone_fk` FOREIGN KEY (`project_id`,`zone_id`) REFERENCES `reservation_zones`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_zones` ADD CONSTRAINT `reservation_zones_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservation_zones` ADD CONSTRAINT `reservation_zones_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_status_changed_by_user_id_users_id_fk` FOREIGN KEY (`status_changed_by_user_id`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_zone_fk` FOREIGN KEY (`project_id`,`zone_id`) REFERENCES `reservation_zones`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_changed_by_resident_fk` FOREIGN KEY (`project_id`,`status_changed_by_resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_closure_fk` FOREIGN KEY (`project_id`,`closure_id`) REFERENCES `reservation_closures`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `reservation_closures_zone_idx` ON `reservation_closures` (`project_id`,`zone_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `reservations_zone_time_idx` ON `reservations` (`project_id`,`zone_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `reservations_lot_idx` ON `reservations` (`project_id`,`lot_id`,`zone_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `reservations_status_idx` ON `reservations` (`project_id`,`status`,`starts_at`);--> statement-breakpoint
-- Reservas y cierres por mantenimiento no se borran (escrito a mano): los cambios de estado quedan en la fila.
CREATE TRIGGER `reservations_no_delete` BEFORE DELETE ON `reservations` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Las reservas no se borran: cambia su estado.';
--> statement-breakpoint
CREATE TRIGGER `reservation_closures_no_delete` BEFORE DELETE ON `reservation_closures` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Los cierres por mantenimiento no se borran: termínalos antes.';
