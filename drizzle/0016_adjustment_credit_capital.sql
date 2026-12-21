-- Saldo a favor por ajuste: desglose de capital y mora pagados de más que devuelve.
ALTER TABLE "lot_credits" ADD COLUMN "refunded_capital" bigint;--> statement-breakpoint
ALTER TABLE "lot_credits" ADD COLUMN "refunded_interest" bigint;--> statement-breakpoint
-- Los saldos a favor por ajuste ya creados (0015) solo devolvían mora. Es un relleno único de columnas
-- nuevas, no una edición de montos: se suspende la inmutabilidad solo para él.
ALTER TABLE "lot_credits" DISABLE TRIGGER "lot_credits_immutable";--> statement-breakpoint
UPDATE "lot_credits" SET "refunded_capital" = 0, "refunded_interest" = "amount" WHERE "adjustment_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "lot_credits" ENABLE TRIGGER "lot_credits_immutable";--> statement-breakpoint
ALTER TABLE "lot_credits" ADD CONSTRAINT "lot_credits_refund_breakdown" CHECK (case when "lot_credits"."adjustment_id" is null then "lot_credits"."refunded_capital" is null and "lot_credits"."refunded_interest" is null
        else "lot_credits"."refunded_capital" is not null and "lot_credits"."refunded_interest" is not null
          and "lot_credits"."refunded_capital" >= 0 and "lot_credits"."refunded_interest" >= 0
          and "lot_credits"."refunded_capital" + "lot_credits"."refunded_interest" = "lot_credits"."amount" end);
