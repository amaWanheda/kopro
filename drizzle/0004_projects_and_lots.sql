-- conjuntos → projects y units → lots, con RENAME para conservar datos, llaves
-- foráneas y los triggers de inmutabilidad. Editado a mano: el SQL generado
-- borraba y recreaba las restricciones en un orden que Postgres rechaza.
-- Si la tabla "units" ya tiene filas, la migración falla sin cambiar nada: un
-- apartamento no tiene área ni ubicación de lote, y no se inventan.
CREATE TYPE "public"."lot_location" AS ENUM('corner', 'middle');--> statement-breakpoint
CREATE TYPE "public"."lot_status" AS ENUM('available', 'sold');--> statement-breakpoint
ALTER TYPE "public"."conjunto_status" RENAME TO "project_status";--> statement-breakpoint
ALTER TABLE "units" RENAME TO "lots";--> statement-breakpoint
ALTER TABLE "conjunto_modules" RENAME TO "project_modules";--> statement-breakpoint
ALTER TABLE "conjuntos" RENAME TO "projects";--> statement-breakpoint
ALTER TABLE "unit_residents" RENAME TO "lot_residents";--> statement-breakpoint
ALTER TABLE "adjustments" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "adjustments" RENAME COLUMN "unit_id" TO "lot_id";--> statement-breakpoint
ALTER TABLE "audit_log" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "project_modules" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "fees" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "fees" RENAME COLUMN "unit_id" TO "lot_id";--> statement-breakpoint
ALTER TABLE "payment_attempts" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "payment_attempts" RENAME COLUMN "unit_id" TO "lot_id";--> statement-breakpoint
ALTER TABLE "payments" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "payments" RENAME COLUMN "unit_id" TO "lot_id";--> statement-breakpoint
ALTER TABLE "receipts" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "residents" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "lot_residents" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "lot_residents" RENAME COLUMN "unit_id" TO "lot_id";--> statement-breakpoint
ALTER TABLE "lots" RENAME COLUMN "conjunto_id" TO "project_id";--> statement-breakpoint
ALTER TABLE "lots" RENAME COLUMN "tower" TO "block_number";--> statement-breakpoint
ALTER TABLE "lots" RENAME COLUMN "number" TO "lot_number";--> statement-breakpoint
ALTER TABLE "projects" RENAME CONSTRAINT "conjuntos_pkey" TO "projects_pkey";--> statement-breakpoint
ALTER TABLE "projects" RENAME CONSTRAINT "conjuntos_nit_unique" TO "projects_nit_unique";--> statement-breakpoint
ALTER TABLE "projects" RENAME CONSTRAINT "conjuntos_name_not_empty" TO "projects_name_not_empty";--> statement-breakpoint
ALTER TABLE "projects" RENAME CONSTRAINT "conjuntos_nit_format" TO "projects_nit_format";--> statement-breakpoint
ALTER TABLE "project_modules" RENAME CONSTRAINT "conjunto_modules_conjunto_id_module_pk" TO "project_modules_project_id_module_pk";--> statement-breakpoint
ALTER TABLE "project_modules" RENAME CONSTRAINT "conjunto_modules_conjunto_id_conjuntos_id_fk" TO "project_modules_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "lots" RENAME CONSTRAINT "units_pkey" TO "lots_pkey";--> statement-breakpoint
ALTER TABLE "lots" RENAME CONSTRAINT "units_conjunto_id_unique" TO "lots_project_id_unique";--> statement-breakpoint
ALTER TABLE "lots" RENAME CONSTRAINT "units_conjunto_id_conjuntos_id_fk" TO "lots_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "lot_residents" RENAME CONSTRAINT "unit_residents_unit_id_resident_id_pk" TO "lot_residents_lot_id_resident_id_pk";--> statement-breakpoint
ALTER TABLE "lot_residents" RENAME CONSTRAINT "unit_residents_unit_fk" TO "lot_residents_lot_fk";--> statement-breakpoint
ALTER TABLE "lot_residents" RENAME CONSTRAINT "unit_residents_resident_fk" TO "lot_residents_resident_fk";--> statement-breakpoint
ALTER TABLE "residents" RENAME CONSTRAINT "residents_conjunto_document_unique" TO "residents_project_document_unique";--> statement-breakpoint
ALTER TABLE "residents" RENAME CONSTRAINT "residents_conjunto_id_unique" TO "residents_project_id_unique";--> statement-breakpoint
ALTER TABLE "residents" RENAME CONSTRAINT "residents_conjunto_id_conjuntos_id_fk" TO "residents_project_id_projects_id_fk";--> statement-breakpoint
ALTER TABLE "fees" RENAME CONSTRAINT "fees_unit_period_unique" TO "fees_lot_period_unique";--> statement-breakpoint
ALTER TABLE "fees" RENAME CONSTRAINT "fees_conjunto_id_unique" TO "fees_project_id_unique";--> statement-breakpoint
ALTER TABLE "fees" RENAME CONSTRAINT "fees_unit_fk" TO "fees_lot_fk";--> statement-breakpoint
ALTER TABLE "payment_attempts" RENAME CONSTRAINT "payment_attempts_conjunto_id_unique" TO "payment_attempts_project_id_unique";--> statement-breakpoint
ALTER TABLE "payment_attempts" RENAME CONSTRAINT "payment_attempts_unit_fk" TO "payment_attempts_lot_fk";--> statement-breakpoint
ALTER TABLE "payments" RENAME CONSTRAINT "payments_conjunto_id_unique" TO "payments_project_id_unique";--> statement-breakpoint
ALTER TABLE "payments" RENAME CONSTRAINT "payments_unit_fk" TO "payments_lot_fk";--> statement-breakpoint
ALTER TABLE "receipts" RENAME CONSTRAINT "receipts_conjunto_number_unique" TO "receipts_project_number_unique";--> statement-breakpoint
ALTER TABLE "adjustments" RENAME CONSTRAINT "adjustments_unit_fk" TO "adjustments_lot_fk";--> statement-breakpoint
ALTER TABLE "audit_log" RENAME CONSTRAINT "audit_log_conjunto_id_conjuntos_id_fk" TO "audit_log_project_id_projects_id_fk";--> statement-breakpoint
ALTER INDEX "adjustments_unit_idx" RENAME TO "adjustments_lot_idx";--> statement-breakpoint
ALTER INDEX "audit_log_conjunto_created_idx" RENAME TO "audit_log_project_created_idx";--> statement-breakpoint
ALTER INDEX "fees_conjunto_period_idx" RENAME TO "fees_project_period_idx";--> statement-breakpoint
ALTER INDEX "payment_attempts_conjunto_created_idx" RENAME TO "payment_attempts_project_created_idx";--> statement-breakpoint
ALTER INDEX "payments_conjunto_paid_idx" RENAME TO "payments_project_paid_idx";--> statement-breakpoint
ALTER INDEX "payments_unit_idx" RENAME TO "payments_lot_idx";--> statement-breakpoint
ALTER INDEX "unit_residents_resident_idx" RENAME TO "lot_residents_resident_idx";--> statement-breakpoint
ALTER INDEX "units_conjunto_idx" RENAME TO "lots_project_idx";--> statement-breakpoint
ALTER TABLE "lots" DROP CONSTRAINT "units_conjunto_tower_number_unique";--> statement-breakpoint
ALTER TABLE "lots" DROP CONSTRAINT "units_number_not_empty";--> statement-breakpoint
ALTER TABLE "lots" DROP CONSTRAINT "units_tower_not_empty";--> statement-breakpoint
ALTER TABLE "lots" ALTER COLUMN "block_number" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN "area_m2" numeric(10, 2) NOT NULL;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN "location" "lot_location" NOT NULL;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN "status" "lot_status" DEFAULT 'available' NOT NULL;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_project_block_lot_unique" UNIQUE("project_id","block_number","lot_number");--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_block_number_format" CHECK ("lots"."block_number" ~ '^[1-9A-Z][0-9A-Z]{0,4}$');--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_lot_number_format" CHECK ("lots"."lot_number" ~ '^[1-9A-Z][0-9A-Z]{0,4}$');--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_area_m2_positive" CHECK ("lots"."area_m2" > 0);