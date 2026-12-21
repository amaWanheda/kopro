CREATE TYPE "public"."data_consent_channel" AS ENUM('portal', 'paper', 'email', 'whatsapp', 'phone');--> statement-breakpoint
ALTER TABLE "residents" DROP CONSTRAINT "residents_consent_complete";--> statement-breakpoint
ALTER TABLE "residents" ALTER COLUMN "phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "residents" ADD COLUMN "data_consent_channel" "data_consent_channel";--> statement-breakpoint
-- Las autorizaciones existentes se dieron al ingresar al portal.
UPDATE "residents" SET "data_consent_channel" = 'portal' WHERE "data_consent_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_consent_complete" CHECK (("residents"."data_consent_at" is null) = ("residents"."data_consent_version" is null)
        and ("residents"."data_consent_at" is null) = ("residents"."data_consent_channel" is null));