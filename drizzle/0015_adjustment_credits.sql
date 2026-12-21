-- Saldo a favor por ajuste: la mora pagada de más tras un ajuste negativo queda a favor del lote.
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_project_lot_id_unique" UNIQUE("project_id","lot_id","id");--> statement-breakpoint
ALTER TABLE "payment_alerts" DROP CONSTRAINT "payment_alerts_subject";--> statement-breakpoint
ALTER TABLE "lot_credits" ALTER COLUMN "payment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "lot_credits" ADD COLUMN "adjustment_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD COLUMN "adjustment_id" uuid;--> statement-breakpoint
ALTER TABLE "lot_credits" ADD CONSTRAINT "lot_credits_adjustment_fk" FOREIGN KEY ("project_id","lot_id","adjustment_id") REFERENCES "public"."adjustments"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_adjustment_fk" FOREIGN KEY ("project_id","lot_id","adjustment_id") REFERENCES "public"."adjustments"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_alerts_adjustment_unique" ON "payment_alerts" USING btree ("adjustment_id") WHERE "payment_alerts"."adjustment_id" is not null;--> statement-breakpoint
ALTER TABLE "lot_credits" ADD CONSTRAINT "lot_credits_adjustment_id_unique" UNIQUE("adjustment_id");--> statement-breakpoint
ALTER TABLE "lot_credits" ADD CONSTRAINT "lot_credits_one_source" CHECK (num_nonnulls("lot_credits"."payment_id", "lot_credits"."adjustment_id") = 1);--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_adjustment_kind" CHECK ("payment_alerts"."adjustment_id" is null or "payment_alerts"."kind" = 'credit');--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_subject" CHECK (num_nonnulls("payment_alerts"."provider_transaction_id", "payment_alerts"."dedupe_key", "payment_alerts"."adjustment_id") = 1);
