CREATE TYPE "public"."conjunto_status" AS ENUM('active', 'inactive');--> statement-breakpoint
ALTER TABLE "conjuntos" ADD COLUMN "status" "conjunto_status" DEFAULT 'active' NOT NULL;