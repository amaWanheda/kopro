-- Definición propia de cada cuota extraordinaria (`extraordinary_fees`), con nota obligatoria,
-- y el acta de asamblea opcional en ordinarias y extraordinarias (escrita a mano).
--
-- Repetible: MariaDB no revierte el DDL, así que si falla a mitad, `drizzle-kit migrate` (que no
-- la marca como aplicada) la vuelve a correr completa. Cada sentencia se puede repetir sin efecto:
-- `if not exists` / `if exists`, y el relleno solo toca lo que falta.

CREATE TABLE IF NOT EXISTS `extraordinary_fees` (
	`id` char(36) NOT NULL,
	`project_id` char(36) NOT NULL,
	`period` date NOT NULL,
	`amount` bigint NOT NULL,
	`note` text NOT NULL,
	`assembly_reference` text,
	`created_by` char(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	`updated_at` datetime(3) NOT NULL DEFAULT (utc_timestamp(3)),
	CONSTRAINT `extraordinary_fees_id` PRIMARY KEY(`id`),
	CONSTRAINT `extraordinary_fees_project_id_unique` UNIQUE(`project_id`,`id`),
	CONSTRAINT `extraordinary_fees_project_id_period_unique` UNIQUE(`project_id`,`id`,`period`),
	CONSTRAINT `extraordinary_fees_amount_positive` CHECK(`extraordinary_fees`.`amount` > 0),
	CONSTRAINT `extraordinary_fees_period_first_day` CHECK(dayofmonth(`extraordinary_fees`.`period`) = 1),
	CONSTRAINT `extraordinary_fees_note_length` CHECK(char_length(trim(`extraordinary_fees`.`note`)) between 10 and 500),
	CONSTRAINT `extraordinary_fees_assembly_reference_not_empty` CHECK(`extraordinary_fees`.`assembly_reference` is null or length(trim(`extraordinary_fees`.`assembly_reference`)) > 0)
);
--> statement-breakpoint
ALTER TABLE `extraordinary_fees` ADD CONSTRAINT `extraordinary_fees_project_id_projects_id_fk` FOREIGN KEY IF NOT EXISTS (`project_id`) REFERENCES `projects`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `extraordinary_fees` ADD CONSTRAINT `extraordinary_fees_created_by_users_id_fk` FOREIGN KEY IF NOT EXISTS (`created_by`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `extraordinary_fees_project_period_idx` ON `extraordinary_fees` (`project_id`,`period`);--> statement-breakpoint

-- El acta de asamblea pasa a ser opcional (la asamblea aún no existe); la multa sigue exigiendo la suya.
ALTER TABLE `fee_months` DROP CONSTRAINT IF EXISTS `fee_months_assembly_reference_not_empty`;--> statement-breakpoint
ALTER TABLE `fees` DROP CONSTRAINT IF EXISTS `fees_assembly_reference_not_empty`;--> statement-breakpoint
ALTER TABLE `fee_months` MODIFY COLUMN `assembly_reference` text;--> statement-breakpoint
ALTER TABLE `fees` MODIFY COLUMN `assembly_reference` text;--> statement-breakpoint
ALTER TABLE `fee_months` ADD CONSTRAINT IF NOT EXISTS `fee_months_assembly_reference_not_empty` CHECK (`fee_months`.`assembly_reference` is null or length(trim(`fee_months`.`assembly_reference`)) > 0);--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT IF NOT EXISTS `fees_assembly_reference_not_empty` CHECK (`fees`.`assembly_reference` is null or length(trim(`fees`.`assembly_reference`)) > 0);--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT IF NOT EXISTS `fees_fine_reference` CHECK (`fees`.`kind` <> 'fine' or `fees`.`assembly_reference` is not null);--> statement-breakpoint

-- El respaldo que crea la definición del mes de una ordinaria insertada directamente acepta el acta
-- vacía (null). Fuera de eso es el mismo de la migración 0001.
DROP TRIGGER IF EXISTS `fees_ensure_fee_month`;
--> statement-breakpoint
CREATE TRIGGER `fees_ensure_fee_month` BEFORE INSERT ON `fees` FOR EACH ROW
BEGIN
  IF NEW.`kind` = 'ordinary' AND NEW.`amount` > 0 AND DAYOFMONTH(NEW.`period`) = 1
     AND (NEW.`assembly_reference` IS NULL OR LENGTH(TRIM(NEW.`assembly_reference`)) > 0)
     AND NOT EXISTS (SELECT 1 FROM `fee_months` WHERE `project_id` = NEW.`project_id` AND `period` = NEW.`period`) THEN
    INSERT INTO `fee_months` (`id`, `project_id`, `period`, `amount`, `assembly_reference`, `created_by`)
    VALUES (UUID(), NEW.`project_id`, NEW.`period`, NEW.`amount`, NEW.`assembly_reference`, NEW.`created_by`);
  END IF;
END;
--> statement-breakpoint

ALTER TABLE `adjustments` ADD COLUMN IF NOT EXISTS `extraordinary_fee_id` char(36);--> statement-breakpoint
ALTER TABLE `fees` ADD COLUMN IF NOT EXISTS `extraordinary_fee_id` char(36);--> statement-breakpoint

-- Relleno: las extraordinarias existentes se agrupan por proyecto, periodo, valor y acta, con la
-- nota «Acta de asamblea: <referencia>». Si un lote tiene varias iguales (mismo grupo), la n.ª de
-- cada lote va a la n.ª definición del grupo, para que siga habiendo una por lote y definición.
-- El id de cada definición sale del grupo y de n (forma de UUID v4): al repetir la migración, la
-- misma cuota va a la misma definición y nada se duplica.
INSERT INTO `extraordinary_fees` (`id`, `project_id`, `period`, `amount`, `note`, `assembly_reference`, `created_by`, `created_at`, `updated_at`)
SELECT g.`id`, g.`project_id`, g.`period`, g.`amount`,
       LEFT(CONCAT('Acta de asamblea: ', TRIM(g.`assembly_reference`)), 500), g.`assembly_reference`,
       g.`created_by`, g.`created_at`, g.`created_at`
FROM (
  SELECT r.`def_id` AS `id`, r.`project_id`, r.`period`, r.`amount`, r.`assembly_reference`,
         MIN(r.`created_by`) AS `created_by`, MIN(r.`created_at`) AS `created_at`
  FROM (
    SELECT n.*, CONCAT(SUBSTR(n.`h`, 1, 8), '-', SUBSTR(n.`h`, 9, 4), '-4', SUBSTR(n.`h`, 14, 3), '-8',
                       SUBSTR(n.`h`, 18, 3), '-', SUBSTR(n.`h`, 21, 12)) AS `def_id`
    FROM (
      SELECT f.`project_id`, f.`period`, f.`amount`, f.`assembly_reference`, f.`created_by`, f.`created_at`,
             MD5(CONCAT_WS('|', f.`project_id`, f.`period`, f.`amount`, IFNULL(f.`assembly_reference`, ''),
               ROW_NUMBER() OVER (PARTITION BY f.`project_id`, f.`lot_id`, f.`period`, f.`amount`, f.`assembly_reference`
                                  ORDER BY f.`created_at`, f.`id`))) AS `h`
      FROM `fees` f
      WHERE f.`kind` = 'extraordinary'
    ) n
  ) r
  GROUP BY r.`def_id`, r.`project_id`, r.`period`, r.`amount`, r.`assembly_reference`
) g
WHERE NOT EXISTS (SELECT 1 FROM `extraordinary_fees` d WHERE d.`id` = g.`id`);
--> statement-breakpoint

-- `fees` es inmutable: se quita su trigger de UPDATE solo para enlazar cada extraordinaria con su
-- definición y se vuelve a crear idéntico (el de la migración 0001) en las sentencias siguientes.
DROP TRIGGER IF EXISTS `fees_no_update`;
--> statement-breakpoint
UPDATE `fees` f
JOIN (
  SELECT n.`id`, CONCAT(SUBSTR(n.`h`, 1, 8), '-', SUBSTR(n.`h`, 9, 4), '-4', SUBSTR(n.`h`, 14, 3), '-8',
                        SUBSTR(n.`h`, 18, 3), '-', SUBSTR(n.`h`, 21, 12)) AS `def_id`
  FROM (
    SELECT x.`id`,
           MD5(CONCAT_WS('|', x.`project_id`, x.`period`, x.`amount`, IFNULL(x.`assembly_reference`, ''),
             ROW_NUMBER() OVER (PARTITION BY x.`project_id`, x.`lot_id`, x.`period`, x.`amount`, x.`assembly_reference`
                                ORDER BY x.`created_at`, x.`id`))) AS `h`
    FROM `fees` x
    WHERE x.`kind` = 'extraordinary'
  ) n
) m ON m.`id` = f.`id`
SET f.`extraordinary_fee_id` = m.`def_id`
WHERE f.`extraordinary_fee_id` IS NULL;
--> statement-breakpoint
CREATE TRIGGER `fees_no_update` BEFORE UPDATE ON `fees` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fees es inmutable: UPDATE no está permitido. Registra un ajuste.';
--> statement-breakpoint

-- Con todo enlazado: cada extraordinaria con su definición (mismo proyecto y periodo), una por lote.
ALTER TABLE `fees` ADD CONSTRAINT `fees_extraordinary_lot_unique` UNIQUE KEY IF NOT EXISTS (`project_id`,`lot_id`,`extraordinary_fee_id`);--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT `fees_extraordinary_fee_fk` FOREIGN KEY IF NOT EXISTS (`project_id`,`extraordinary_fee_id`,`period`) REFERENCES `extraordinary_fees`(`project_id`,`id`,`period`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `fees` ADD CONSTRAINT IF NOT EXISTS `fees_extraordinary_definition` CHECK ((`fees`.`kind` = 'extraordinary') = (`fees`.`extraordinary_fee_id` is not null));--> statement-breakpoint

-- Un ajuste puede venir de corregir una extraordinaria: manual, a una cuota y no de un cambio de mes.
ALTER TABLE `adjustments` ADD CONSTRAINT `adjustments_extraordinary_fee_fk` FOREIGN KEY IF NOT EXISTS (`project_id`,`extraordinary_fee_id`) REFERENCES `extraordinary_fees`(`project_id`,`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `adjustments` ADD CONSTRAINT IF NOT EXISTS `adjustments_extraordinary_fee_manual` CHECK (`adjustments`.`extraordinary_fee_id` is null or (`adjustments`.`kind` = 'manual' and `adjustments`.`fee_id` is not null and `adjustments`.`fee_month_id` is null));
