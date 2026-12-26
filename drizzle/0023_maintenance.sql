CREATE TABLE `maintenance_notes` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`order_id` char(36) NOT NULL,
	`body` text NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `maintenance_notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `maintenance_notes_body_length` CHECK(char_length(trim(`maintenance_notes`.`body`)) between 1 and 3000)
);
--> statement-breakpoint
CREATE TABLE `maintenance_orders` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`number` int NOT NULL,
	`origin` enum('corrective','preventive') NOT NULL,
	`plan_id` char(36),
	`origin_on` date,
	`pqr_id` char(36),
	`title` varchar(120) NOT NULL,
	`description` text NOT NULL,
	`location` varchar(120) NOT NULL,
	`priority` enum('low','medium','high') NOT NULL,
	`assignee` varchar(120),
	`due_on` date,
	`status` enum('pending','in_progress','done','cancelled') NOT NULL DEFAULT 'pending',
	`created_by` char(36),
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`started_at` datetime(3),
	`closed_at` datetime(3),
	`closed_by` char(36),
	`work_done` text,
	`done_on` date,
	`cancel_reason` varchar(500),
	CONSTRAINT `maintenance_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `maintenance_orders_project_number_unique` UNIQUE(`project_id`,`number`),
	CONSTRAINT `maintenance_orders_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `maintenance_orders_plan_origin_unique` UNIQUE(`project_id`,`plan_id`,`origin_on`),
	CONSTRAINT `maintenance_orders_number_positive` CHECK(`maintenance_orders`.`number` > 0),
	CONSTRAINT `maintenance_orders_title_length` CHECK(char_length(trim(`maintenance_orders`.`title`)) between 1 and 120),
	CONSTRAINT `maintenance_orders_description_length` CHECK(char_length(trim(`maintenance_orders`.`description`)) between 1 and 3000),
	CONSTRAINT `maintenance_orders_location_length` CHECK(char_length(trim(`maintenance_orders`.`location`)) between 1 and 120),
	CONSTRAINT `maintenance_orders_assignee_length` CHECK(`maintenance_orders`.`assignee` is null or char_length(trim(`maintenance_orders`.`assignee`)) between 1 and 120),
	CONSTRAINT `maintenance_orders_origin_consistent` CHECK((`maintenance_orders`.`origin` = 'preventive') = (`maintenance_orders`.`plan_id` is not null)
        and (`maintenance_orders`.`plan_id` is null) = (`maintenance_orders`.`origin_on` is null)
        and (`maintenance_orders`.`origin` = 'corrective') = (`maintenance_orders`.`created_by` is not null)
        and (`maintenance_orders`.`origin` = 'corrective' or `maintenance_orders`.`due_on` is not null)
        and (`maintenance_orders`.`origin` = 'corrective' or `maintenance_orders`.`pqr_id` is null)),
	CONSTRAINT `maintenance_orders_closed_consistent` CHECK((`maintenance_orders`.`status` in ('done', 'cancelled')) = (`maintenance_orders`.`closed_at` is not null)
        and (`maintenance_orders`.`closed_at` is null) = (`maintenance_orders`.`closed_by` is null)),
	CONSTRAINT `maintenance_orders_done_consistent` CHECK((`maintenance_orders`.`status` = 'done') = (`maintenance_orders`.`work_done` is not null)
        and (`maintenance_orders`.`status` = 'done') = (`maintenance_orders`.`done_on` is not null)
        and (`maintenance_orders`.`work_done` is null or char_length(trim(`maintenance_orders`.`work_done`)) between 1 and 3000)),
	CONSTRAINT `maintenance_orders_cancel_consistent` CHECK((`maintenance_orders`.`status` = 'cancelled') = (`maintenance_orders`.`cancel_reason` is not null)
        and (`maintenance_orders`.`cancel_reason` is null or char_length(trim(`maintenance_orders`.`cancel_reason`)) between 1 and 500)),
	CONSTRAINT `maintenance_orders_started` CHECK(`maintenance_orders`.`status` <> 'in_progress' or `maintenance_orders`.`started_at` is not null)
);
--> statement-breakpoint
CREATE TABLE `maintenance_photos` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`order_id` char(36) NOT NULL,
	`stage` enum('before','after') NOT NULL,
	`position` tinyint NOT NULL,
	`jpeg` mediumblob NOT NULL,
	`width` smallint NOT NULL,
	`height` smallint NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `maintenance_photos_id` PRIMARY KEY(`id`),
	CONSTRAINT `maintenance_photos_position_unique` UNIQUE(`project_id`,`order_id`,`stage`,`position`),
	CONSTRAINT `maintenance_photos_position` CHECK(`maintenance_photos`.`position` between 1 and 3),
	CONSTRAINT `maintenance_photos_size` CHECK(length(`maintenance_photos`.`jpeg`) between 4 and 307200),
	CONSTRAINT `maintenance_photos_dimensions` CHECK(`maintenance_photos`.`width` between 1 and 1600 and `maintenance_photos`.`height` between 1 and 1600)
);
--> statement-breakpoint
CREATE TABLE `maintenance_plans` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`title` varchar(120) NOT NULL,
	`description` text NOT NULL,
	`location` varchar(120) NOT NULL,
	`priority` enum('low','medium','high') NOT NULL,
	`assignee` varchar(120),
	`start_on` date NOT NULL,
	`frequency_every` smallint NOT NULL,
	`frequency_unit` enum('day','week','month') NOT NULL,
	`lead_days` smallint NOT NULL,
	`status` enum('active','paused','archived') NOT NULL DEFAULT 'active',
	`next_on` date NOT NULL,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `maintenance_plans_id` PRIMARY KEY(`id`),
	CONSTRAINT `maintenance_plans_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `maintenance_plans_title_length` CHECK(char_length(trim(`maintenance_plans`.`title`)) between 1 and 120),
	CONSTRAINT `maintenance_plans_description_length` CHECK(char_length(trim(`maintenance_plans`.`description`)) between 1 and 3000),
	CONSTRAINT `maintenance_plans_location_length` CHECK(char_length(trim(`maintenance_plans`.`location`)) between 1 and 120),
	CONSTRAINT `maintenance_plans_assignee_length` CHECK(`maintenance_plans`.`assignee` is null or char_length(trim(`maintenance_plans`.`assignee`)) between 1 and 120),
	CONSTRAINT `maintenance_plans_frequency` CHECK(`maintenance_plans`.`frequency_every` between 1 and 60),
	CONSTRAINT `maintenance_plans_lead_days` CHECK(`maintenance_plans`.`lead_days` between 0 and 30
        and `maintenance_plans`.`lead_days` < `maintenance_plans`.`frequency_every` * case `maintenance_plans`.`frequency_unit` when 'day' then 1 when 'week' then 7 else 28 end)
);
--> statement-breakpoint
ALTER TABLE `maintenance_notes` ADD CONSTRAINT `maintenance_notes_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_notes` ADD CONSTRAINT `maintenance_notes_order_fk` FOREIGN KEY (`project_id`,`order_id`) REFERENCES `maintenance_orders`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_closed_by_users_id_fk` FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_plan_fk` FOREIGN KEY (`project_id`,`plan_id`) REFERENCES `maintenance_plans`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_pqr_fk` FOREIGN KEY (`project_id`,`pqr_id`) REFERENCES `pqr_requests`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_photos` ADD CONSTRAINT `maintenance_photos_order_fk` FOREIGN KEY (`project_id`,`order_id`) REFERENCES `maintenance_orders`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_plans` ADD CONSTRAINT `maintenance_plans_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `maintenance_plans` ADD CONSTRAINT `maintenance_plans_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `maintenance_notes_order_idx` ON `maintenance_notes` (`project_id`,`order_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `maintenance_orders_queue_idx` ON `maintenance_orders` (`project_id`,`status`,`due_on`);--> statement-breakpoint
CREATE INDEX `maintenance_orders_pqr_idx` ON `maintenance_orders` (`project_id`,`pqr_id`);--> statement-breakpoint
CREATE INDEX `maintenance_plans_status_idx` ON `maintenance_plans` (`status`,`project_id`);--> statement-breakpoint
-- Mantenimiento (escrito a mano). Una orden abierta se edita y cambia de estado
-- (pendiente → en curso; terminar o cancelar desde las dos); el número, el
-- origen, el plan, la fecha de origen, la PQR y el autor nunca cambian. Una
-- terminada o cancelada ya no cambia. Las notas y las fotos solo entran en una
-- orden abierta y no se editan. Nada se borra; un plan archivado no cambia.
CREATE TRIGGER `maintenance_orders_guard_update` BEFORE UPDATE ON `maintenance_orders` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`number` <=> OLD.`number`
       AND NEW.`origin` <=> OLD.`origin`
       AND NEW.`plan_id` <=> OLD.`plan_id`
       AND NEW.`origin_on` <=> OLD.`origin_on`
       AND NEW.`pqr_id` <=> OLD.`pqr_id`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_orders: el número, el origen, el plan, la PQR y el autor no cambian.';
  END IF;
  IF OLD.`status` IN ('done', 'cancelled') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_orders: una orden terminada o cancelada no cambia.';
  END IF;
  IF OLD.`status` = 'in_progress' AND NEW.`status` = 'pending' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_orders: una orden en curso no vuelve a pendiente.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `maintenance_orders_no_delete` BEFORE DELETE ON `maintenance_orders` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_orders: las órdenes no se borran.';
--> statement-breakpoint
CREATE TRIGGER `maintenance_notes_guard_insert` BEFORE INSERT ON `maintenance_notes` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `maintenance_orders` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`order_id` AND `status` IN ('pending', 'in_progress')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_notes: solo se anota una orden abierta.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `maintenance_notes_no_update` BEFORE UPDATE ON `maintenance_notes` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_notes: las notas no se editan.';
--> statement-breakpoint
CREATE TRIGGER `maintenance_notes_no_delete` BEFORE DELETE ON `maintenance_notes` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_notes: las notas no se borran.';
--> statement-breakpoint
CREATE TRIGGER `maintenance_photos_guard_insert` BEFORE INSERT ON `maintenance_photos` FOR EACH ROW
BEGIN
  IF NOT EXISTS (SELECT 1 FROM `maintenance_orders` WHERE `project_id` = NEW.`project_id` AND `id` = NEW.`order_id` AND `status` IN ('pending', 'in_progress')) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_photos: solo se agregan fotos a una orden abierta.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `maintenance_photos_no_update` BEFORE UPDATE ON `maintenance_photos` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_photos: las fotos no se editan.';
--> statement-breakpoint
CREATE TRIGGER `maintenance_photos_no_delete` BEFORE DELETE ON `maintenance_photos` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_photos: las fotos no se borran.';
--> statement-breakpoint
CREATE TRIGGER `maintenance_plans_guard_update` BEFORE UPDATE ON `maintenance_plans` FOR EACH ROW
BEGIN
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`created_by` <=> OLD.`created_by`
       AND NEW.`created_at` <=> OLD.`created_at`) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_plans: el proyecto y el autor no cambian.';
  END IF;
  IF OLD.`status` = 'archived' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_plans: un plan archivado no cambia.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `maintenance_plans_no_delete` BEFORE DELETE ON `maintenance_plans` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'maintenance_plans: los planes no se borran, se archivan.';
