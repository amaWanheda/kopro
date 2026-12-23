-- Cada comprobante guarda la manzana y el lote que tenía el lote al emitirse (editado a mano).
-- En MariaDB el DDL no se revierte: cada paso se puede repetir si la migración falla a mitad.
-- Solo se toca el trigger receipts_no_update, el tiempo justo para rellenar las columnas.

-- a) Columnas nuevas, primero sin NOT NULL para poder rellenarlas.
ALTER TABLE `receipts` ADD COLUMN IF NOT EXISTS `block_number` varchar(5) NULL;--> statement-breakpoint
ALTER TABLE `receipts` ADD COLUMN IF NOT EXISTS `lot_number` varchar(5) NULL;--> statement-breakpoint

-- b) receipts es inmutable: se quita solo el trigger de UPDATE (receipts_no_delete se queda).
DROP TRIGGER IF EXISTS `receipts_no_update`;--> statement-breakpoint

-- c) Relleno: el `before` del primer `lot.updated` del lote (y del proyecto) posterior a la
-- emisión guarda la manzana y el lote que tenía al emitirse. Sin cambios posteriores, los actuales.
UPDATE `receipts` r
  JOIN `payments` p ON p.`project_id` = r.`project_id` AND p.`id` = r.`payment_id`
  JOIN `lots` l ON l.`project_id` = p.`project_id` AND l.`id` = p.`lot_id`
  LEFT JOIN `audit_log` a ON a.`id` = (
    SELECT a2.`id` FROM `audit_log` a2
    WHERE a2.`project_id` = r.`project_id`
      AND a2.`entity_type` = 'lot'
      AND a2.`entity_id` = p.`lot_id`
      AND a2.`action` = 'lot.updated'
      AND a2.`created_at` > r.`issued_at`
    ORDER BY a2.`created_at`, a2.`id`
    LIMIT 1
  )
SET r.`block_number` = COALESCE(JSON_VALUE(a.`before`, '$.blockNumber'), l.`block_number`),
    r.`lot_number` = COALESCE(JSON_VALUE(a.`before`, '$.lotNumber'), l.`lot_number`)
WHERE r.`block_number` IS NULL OR r.`lot_number` IS NULL;--> statement-breakpoint

-- d) Ya rellenas: NOT NULL y el mismo formato que en `lots`.
ALTER TABLE `receipts` MODIFY COLUMN `block_number` varchar(5) NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` MODIFY COLUMN `lot_number` varchar(5) NOT NULL;--> statement-breakpoint
ALTER TABLE `receipts` DROP CONSTRAINT IF EXISTS `receipts_block_number_format`;--> statement-breakpoint
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_block_number_format` CHECK (`receipts`.`block_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$');--> statement-breakpoint
ALTER TABLE `receipts` DROP CONSTRAINT IF EXISTS `receipts_lot_number_format`;--> statement-breakpoint
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_lot_number_format` CHECK (`receipts`.`lot_number` regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$');--> statement-breakpoint

-- e) El mismo trigger de 0001_ledger_triggers.
CREATE OR REPLACE TRIGGER `receipts_no_update` BEFORE UPDATE ON `receipts` FOR EACH ROW
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla receipts es inmutable: UPDATE no está permitido. Registra un ajuste.';
