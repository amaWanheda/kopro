CREATE TABLE `gate_announcements` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`resident_id` char(36) NOT NULL,
	`kind` enum('visit','delivery','service') NOT NULL,
	`visitor_name` varchar(80),
	`plate` varchar(10),
	`starts_on` date NOT NULL,
	`ends_on` date NOT NULL,
	`status` enum('active','cancelled') NOT NULL DEFAULT 'active',
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`cancelled_at` datetime(3),
	`purged_at` datetime(3),
	CONSTRAINT `gate_announcements_id` PRIMARY KEY(`id`),
	CONSTRAINT `gate_announcements_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `gate_announcements_project_id_lot_unique` UNIQUE(`project_id`,`id`,`lot_id`),
	CONSTRAINT `gate_announcements_name` CHECK((`gate_announcements`.`purged_at` is not null or `gate_announcements`.`visitor_name` is not null)
        and (`gate_announcements`.`visitor_name` is null or char_length(trim(`gate_announcements`.`visitor_name`)) between 1 and 80)),
	CONSTRAINT `gate_announcements_plate` CHECK(`gate_announcements`.`plate` is null or `gate_announcements`.`plate` regexp '(?-i)^[A-Z0-9]{2,10}$'),
	CONSTRAINT `gate_announcements_purged` CHECK(`gate_announcements`.`purged_at` is null or (`gate_announcements`.`visitor_name` is null and `gate_announcements`.`plate` is null)),
	CONSTRAINT `gate_announcements_dates` CHECK(`gate_announcements`.`ends_on` >= `gate_announcements`.`starts_on`
        and `gate_announcements`.`ends_on` <= `gate_announcements`.`starts_on` + interval 29 day
        and `gate_announcements`.`starts_on` >= cast(`gate_announcements`.`created_at` - interval 5 hour as date)
        and `gate_announcements`.`starts_on` <= cast(`gate_announcements`.`created_at` - interval 5 hour as date) + interval 60 day),
	CONSTRAINT `gate_announcements_cancelled` CHECK((`gate_announcements`.`status` = 'cancelled') = (`gate_announcements`.`cancelled_at` is not null)
        and (`gate_announcements`.`cancelled_at` is null or `gate_announcements`.`cancelled_at` >= `gate_announcements`.`created_at`))
);
--> statement-breakpoint
CREATE TABLE `gate_packages` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`description` varchar(120),
	`carrier` varchar(60),
	`status` enum('pending','delivered','returned') NOT NULL DEFAULT 'pending',
	`received_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`received_by` char(36) NOT NULL,
	`closed_at` datetime(3),
	`closed_by` char(36),
	`recipient_name` varchar(80),
	`return_reason` varchar(300),
	`purged_at` datetime(3),
	CONSTRAINT `gate_packages_id` PRIMARY KEY(`id`),
	CONSTRAINT `gate_packages_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `gate_packages_description` CHECK((`gate_packages`.`purged_at` is not null or `gate_packages`.`description` is not null)
        and (`gate_packages`.`description` is null or char_length(trim(`gate_packages`.`description`)) between 1 and 120)),
	CONSTRAINT `gate_packages_carrier` CHECK(`gate_packages`.`carrier` is null or char_length(trim(`gate_packages`.`carrier`)) between 1 and 60),
	CONSTRAINT `gate_packages_closed` CHECK((`gate_packages`.`status` = 'pending') = (`gate_packages`.`closed_at` is null)
        and (`gate_packages`.`closed_at` is null) = (`gate_packages`.`closed_by` is null)
        and (`gate_packages`.`closed_at` is null or `gate_packages`.`closed_at` >= `gate_packages`.`received_at`)),
	CONSTRAINT `gate_packages_recipient` CHECK((`gate_packages`.`status` = 'delivered' or `gate_packages`.`recipient_name` is null)
        and (`gate_packages`.`status` <> 'delivered' or `gate_packages`.`purged_at` is not null or `gate_packages`.`recipient_name` is not null)
        and (`gate_packages`.`recipient_name` is null or char_length(trim(`gate_packages`.`recipient_name`)) between 1 and 80)),
	CONSTRAINT `gate_packages_return` CHECK((`gate_packages`.`status` = 'returned' or `gate_packages`.`return_reason` is null)
        and (`gate_packages`.`status` <> 'returned' or `gate_packages`.`purged_at` is not null or `gate_packages`.`return_reason` is not null)
        and (`gate_packages`.`return_reason` is null or char_length(trim(`gate_packages`.`return_reason`)) between 1 and 300)),
	CONSTRAINT `gate_packages_purged` CHECK(`gate_packages`.`purged_at` is null
        or (`gate_packages`.`status` <> 'pending' and `gate_packages`.`description` is null and `gate_packages`.`carrier` is null
            and `gate_packages`.`recipient_name` is null and `gate_packages`.`return_reason` is null))
);
--> statement-breakpoint
CREATE TABLE `gate_visits` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`lot_id` char(36) NOT NULL,
	`announcement_id` char(36),
	`kind` enum('visit','delivery','service') NOT NULL,
	`visitor_name` varchar(80),
	`plate` varchar(10),
	`outcome` enum('entered','denied') NOT NULL,
	`authorized_by` enum('resident','administration'),
	`denied_reason` varchar(300),
	`recorded_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`recorded_by` char(36) NOT NULL,
	`exited_at` datetime(3),
	`exited_by` char(36),
	`voided_at` datetime(3),
	`voided_by` char(36),
	`void_reason` varchar(300),
	`purged_at` datetime(3),
	`inside_marker` tinyint GENERATED ALWAYS AS (case when outcome = 'entered' and exited_at is null and voided_at is null then 1 end) STORED,
	CONSTRAINT `gate_visits_id` PRIMARY KEY(`id`),
	CONSTRAINT `gate_visits_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `gate_visits_open_announcement_unique` UNIQUE(`project_id`,`announcement_id`,`inside_marker`),
	CONSTRAINT `gate_visits_name` CHECK((`gate_visits`.`purged_at` is not null or `gate_visits`.`visitor_name` is not null)
        and (`gate_visits`.`visitor_name` is null or char_length(trim(`gate_visits`.`visitor_name`)) between 1 and 80)),
	CONSTRAINT `gate_visits_plate` CHECK(`gate_visits`.`plate` is null or `gate_visits`.`plate` regexp '(?-i)^[A-Z0-9]{2,10}$'),
	CONSTRAINT `gate_visits_authorizer` CHECK((`gate_visits`.`announcement_id` is null and `gate_visits`.`outcome` = 'entered') = (`gate_visits`.`authorized_by` is not null)),
	CONSTRAINT `gate_visits_denied` CHECK((`gate_visits`.`outcome` = 'denied' or `gate_visits`.`denied_reason` is null)
        and (`gate_visits`.`outcome` = 'entered' or `gate_visits`.`purged_at` is not null or `gate_visits`.`denied_reason` is not null)
        and (`gate_visits`.`denied_reason` is null or char_length(trim(`gate_visits`.`denied_reason`)) between 1 and 300)),
	CONSTRAINT `gate_visits_exit` CHECK((`gate_visits`.`exited_at` is null) = (`gate_visits`.`exited_by` is null)
        and (`gate_visits`.`exited_at` is null or (`gate_visits`.`outcome` = 'entered' and `gate_visits`.`exited_at` > `gate_visits`.`recorded_at`))),
	CONSTRAINT `gate_visits_void` CHECK((`gate_visits`.`voided_at` is null) = (`gate_visits`.`voided_by` is null)
        and (`gate_visits`.`voided_at` is null or `gate_visits`.`voided_at` >= `gate_visits`.`recorded_at`)
        and (`gate_visits`.`voided_at` is not null or `gate_visits`.`void_reason` is null)
        and (`gate_visits`.`voided_at` is null or `gate_visits`.`purged_at` is not null or `gate_visits`.`void_reason` is not null)
        and (`gate_visits`.`void_reason` is null or char_length(trim(`gate_visits`.`void_reason`)) between 1 and 300)),
	CONSTRAINT `gate_visits_purged` CHECK(`gate_visits`.`purged_at` is null
        or (`gate_visits`.`visitor_name` is null and `gate_visits`.`plate` is null and `gate_visits`.`denied_reason` is null and `gate_visits`.`void_reason` is null
            and not (`gate_visits`.`outcome` = 'entered' and `gate_visits`.`exited_at` is null and `gate_visits`.`voided_at` is null)))
);
--> statement-breakpoint
ALTER TABLE `staff_members` MODIFY COLUMN `role` enum('superadmin','admin','consejo','contador','portero') NOT NULL;--> statement-breakpoint
ALTER TABLE `gate_announcements` ADD CONSTRAINT `gate_announcements_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_announcements` ADD CONSTRAINT `gate_announcements_resident_fk` FOREIGN KEY (`project_id`,`resident_id`) REFERENCES `residents`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_packages` ADD CONSTRAINT `gate_packages_received_by_users_id_fk` FOREIGN KEY (`received_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_packages` ADD CONSTRAINT `gate_packages_closed_by_users_id_fk` FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_packages` ADD CONSTRAINT `gate_packages_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_visits` ADD CONSTRAINT `gate_visits_recorded_by_users_id_fk` FOREIGN KEY (`recorded_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_visits` ADD CONSTRAINT `gate_visits_exited_by_users_id_fk` FOREIGN KEY (`exited_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_visits` ADD CONSTRAINT `gate_visits_voided_by_users_id_fk` FOREIGN KEY (`voided_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_visits` ADD CONSTRAINT `gate_visits_lot_fk` FOREIGN KEY (`project_id`,`lot_id`) REFERENCES `lots`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `gate_visits` ADD CONSTRAINT `gate_visits_announcement_fk` FOREIGN KEY (`project_id`,`announcement_id`,`lot_id`) REFERENCES `gate_announcements`(`project_id`,`id`,`lot_id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `gate_announcements_lot_idx` ON `gate_announcements` (`project_id`,`lot_id`,`ends_on`);--> statement-breakpoint
CREATE INDEX `gate_announcements_today_idx` ON `gate_announcements` (`project_id`,`status`,`starts_on`,`ends_on`);--> statement-breakpoint
CREATE INDEX `gate_packages_status_idx` ON `gate_packages` (`project_id`,`status`,`received_at`);--> statement-breakpoint
CREATE INDEX `gate_packages_lot_idx` ON `gate_packages` (`project_id`,`lot_id`,`received_at`);--> statement-breakpoint
CREATE INDEX `gate_visits_recorded_idx` ON `gate_visits` (`project_id`,`recorded_at`);--> statement-breakpoint
CREATE INDEX `gate_visits_lot_idx` ON `gate_visits` (`project_id`,`lot_id`,`recorded_at`);--> statement-breakpoint
CREATE INDEX `gate_visits_inside_idx` ON `gate_visits` (`project_id`,`inside_marker`);--> statement-breakpoint
-- Portería (escrito a mano): las filas nunca se borran y solo cambian como dice
-- cada trigger. El borrado de datos personales a los 90 días solo puede vaciar
-- el nombre, la placa y los textos libres (y marcar `purged_at`); después la fila
-- ya no cambia.
CREATE TRIGGER `gate_announcements_guard_update` BEFORE UPDATE ON `gate_announcements` FOR EACH ROW
BEGIN
  IF OLD.`purged_at` IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_announcements: un anuncio ya depurado no cambia.';
  END IF;
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`resident_id` <=> OLD.`resident_id`
       AND NEW.`kind` <=> OLD.`kind`
       AND NEW.`starts_on` <=> OLD.`starts_on`
       AND NEW.`ends_on` <=> OLD.`ends_on`
       AND NEW.`created_at` <=> OLD.`created_at`
       AND (
         -- Cancelar: de vigente a cancelado, una vez.
         (OLD.`status` = 'active' AND NEW.`status` = 'cancelled' AND NEW.`cancelled_at` IS NOT NULL
          AND OLD.`cancelled_at` IS NULL AND NEW.`purged_at` IS NULL
          AND NEW.`visitor_name` <=> OLD.`visitor_name` AND NEW.`plate` <=> OLD.`plate`)
         -- Depurar: solo vacía el nombre y la placa.
         OR (NEW.`purged_at` IS NOT NULL AND NEW.`visitor_name` IS NULL AND NEW.`plate` IS NULL
          AND NEW.`status` <=> OLD.`status` AND NEW.`cancelled_at` <=> OLD.`cancelled_at`))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_announcements: solo se cancela o se depura.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `gate_announcements_no_delete` BEFORE DELETE ON `gate_announcements` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_announcements: los anuncios no se borran.';
--> statement-breakpoint
CREATE TRIGGER `gate_visits_guard_update` BEFORE UPDATE ON `gate_visits` FOR EACH ROW
BEGIN
  IF OLD.`purged_at` IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_visits: una visita ya depurada no cambia.';
  END IF;
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`announcement_id` <=> OLD.`announcement_id`
       AND NEW.`kind` <=> OLD.`kind`
       AND NEW.`outcome` <=> OLD.`outcome`
       AND NEW.`authorized_by` <=> OLD.`authorized_by`
       AND NEW.`recorded_at` <=> OLD.`recorded_at`
       AND NEW.`recorded_by` <=> OLD.`recorded_by`
       AND (
         -- Salida: una sola vez, de una visita que entró y no está anulada.
         (OLD.`exited_at` IS NULL AND NEW.`exited_at` IS NOT NULL AND OLD.`voided_at` IS NULL
          AND NEW.`voided_at` IS NULL AND NEW.`void_reason` IS NULL AND NEW.`purged_at` IS NULL
          AND NEW.`visitor_name` <=> OLD.`visitor_name` AND NEW.`plate` <=> OLD.`plate`
          AND NEW.`denied_reason` <=> OLD.`denied_reason`)
         -- Anulación: una sola vez, con su motivo.
         OR (OLD.`voided_at` IS NULL AND NEW.`voided_at` IS NOT NULL AND NEW.`purged_at` IS NULL
          AND NEW.`exited_at` <=> OLD.`exited_at` AND NEW.`exited_by` <=> OLD.`exited_by`
          AND NEW.`visitor_name` <=> OLD.`visitor_name` AND NEW.`plate` <=> OLD.`plate`
          AND NEW.`denied_reason` <=> OLD.`denied_reason`)
         -- Depurar: solo vacía el nombre, la placa y los motivos.
         OR (NEW.`purged_at` IS NOT NULL AND NEW.`visitor_name` IS NULL AND NEW.`plate` IS NULL
          AND NEW.`denied_reason` IS NULL AND NEW.`void_reason` IS NULL
          AND NEW.`exited_at` <=> OLD.`exited_at` AND NEW.`exited_by` <=> OLD.`exited_by`
          AND NEW.`voided_at` <=> OLD.`voided_at` AND NEW.`voided_by` <=> OLD.`voided_by`))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_visits: solo se registra la salida, se anula o se depura.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `gate_visits_no_delete` BEFORE DELETE ON `gate_visits` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_visits: las visitas no se borran.';
--> statement-breakpoint
CREATE TRIGGER `gate_packages_guard_update` BEFORE UPDATE ON `gate_packages` FOR EACH ROW
BEGIN
  IF OLD.`purged_at` IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_packages: un paquete ya depurado no cambia.';
  END IF;
  IF NOT (NEW.`id` <=> OLD.`id`
       AND NEW.`project_id` <=> OLD.`project_id`
       AND NEW.`lot_id` <=> OLD.`lot_id`
       AND NEW.`received_at` <=> OLD.`received_at`
       AND NEW.`received_by` <=> OLD.`received_by`
       AND (
         -- Entregar o devolver: una sola vez, desde «Por entregar».
         (OLD.`status` = 'pending' AND NEW.`status` IN ('delivered', 'returned') AND NEW.`purged_at` IS NULL
          AND NEW.`description` <=> OLD.`description` AND NEW.`carrier` <=> OLD.`carrier`)
         -- Depurar: solo vacía los textos.
         OR (NEW.`purged_at` IS NOT NULL AND NEW.`description` IS NULL AND NEW.`carrier` IS NULL
          AND NEW.`recipient_name` IS NULL AND NEW.`return_reason` IS NULL
          AND NEW.`status` <=> OLD.`status` AND NEW.`closed_at` <=> OLD.`closed_at`
          AND NEW.`closed_by` <=> OLD.`closed_by`))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_packages: solo se entrega, se devuelve o se depura.';
  END IF;
END;
--> statement-breakpoint
CREATE TRIGGER `gate_packages_no_delete` BEFORE DELETE ON `gate_packages` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'gate_packages: los paquetes no se borran.';
