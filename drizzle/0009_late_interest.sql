-- Mora: tipo de cuota, parámetros de cobro por proyecto, IBC mensual (nacional)
-- e imputación por cuota (prevista en el intento y real en el pago).
-- Editado a mano: orden de las restricciones, valor de `kind` para las cuotas
-- existentes (todas eran ordinarias), guarda antes de borrar y tablas inmutables.
-- `payment_intent_fees` se reemplaza por `payment_intent_allocations`; si tiene
-- filas, la migración falla sin cambiar nada (no se pierden datos en silencio).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "payment_intent_fees") THEN
    RAISE EXCEPTION 'payment_intent_fees tiene filas: revísalas antes de migrar.';
  END IF;
END;
$$;--> statement-breakpoint
CREATE TYPE "public"."fee_kind" AS ENUM('ordinary', 'extraordinary');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_project_lot_id_unique" UNIQUE("project_id","lot_id","id");--> statement-breakpoint
DROP TABLE "payment_intent_fees" CASCADE;--> statement-breakpoint
ALTER TABLE "fees" ADD COLUMN "kind" "fee_kind" DEFAULT 'ordinary' NOT NULL;--> statement-breakpoint
ALTER TABLE "fees" ALTER COLUMN "kind" DROP DEFAULT;--> statement-breakpoint
CREATE TABLE "payment_allocations" (
	"project_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"fee_id" uuid NOT NULL,
	"interest" bigint NOT NULL,
	"capital" bigint NOT NULL,
	CONSTRAINT "payment_allocations_payment_id_fee_id_pk" PRIMARY KEY("payment_id","fee_id"),
	CONSTRAINT "payment_allocations_amounts" CHECK ("payment_allocations"."interest" >= 0 and "payment_allocations"."capital" >= 0 and "payment_allocations"."interest" + "payment_allocations"."capital" > 0)
);--> statement-breakpoint
ALTER TABLE "payment_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_intent_allocations" (
	"project_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"fee_id" uuid NOT NULL,
	"interest" bigint NOT NULL,
	"capital" bigint NOT NULL,
	CONSTRAINT "payment_intent_allocations_intent_id_fee_id_pk" PRIMARY KEY("intent_id","fee_id"),
	CONSTRAINT "payment_intent_allocations_amounts" CHECK ("payment_intent_allocations"."interest" >= 0 and "payment_intent_allocations"."capital" >= 0 and "payment_intent_allocations"."interest" + "payment_intent_allocations"."capital" > 0)
);--> statement-breakpoint
ALTER TABLE "payment_intent_allocations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "ibc_rates" (
	"month" date PRIMARY KEY NOT NULL,
	"rate_pct" numeric(7, 4) NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ibc_rates_month_first_day" CHECK (extract(day from "ibc_rates"."month") = 1),
	CONSTRAINT "ibc_rates_rate_range" CHECK ("ibc_rates"."rate_pct" > 0 and "ibc_rates"."rate_pct" <= 100)
);--> statement-breakpoint
ALTER TABLE "ibc_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fees" DROP CONSTRAINT "fees_lot_period_unique";--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_project_required";--> statement-breakpoint
ALTER TABLE "fees" DROP CONSTRAINT "fees_due_date_in_or_after_period";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "late_interest_rate_pct" numeric(7, 4);--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "fee_due_day" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "fee_grace_day" smallint DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "min_partial_payment" bigint;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_fk" FOREIGN KEY ("project_id","lot_id","payment_id") REFERENCES "public"."payments"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_fee_fk" FOREIGN KEY ("project_id","lot_id","fee_id") REFERENCES "public"."fees"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intent_allocations" ADD CONSTRAINT "payment_intent_allocations_intent_fk" FOREIGN KEY ("project_id","lot_id","intent_id") REFERENCES "public"."payment_intents"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intent_allocations" ADD CONSTRAINT "payment_intent_allocations_fee_fk" FOREIGN KEY ("project_id","lot_id","fee_id") REFERENCES "public"."fees"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ibc_rates" ADD CONSTRAINT "ibc_rates_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_allocations_fee_idx" ON "payment_allocations" USING btree ("fee_id");--> statement-breakpoint
CREATE INDEX "payment_intent_allocations_fee_idx" ON "payment_intent_allocations" USING btree ("fee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fees_ordinary_lot_period_unique" ON "fees" USING btree ("project_id","lot_id","period") WHERE "fees"."kind" = 'ordinary';--> statement-breakpoint
ALTER TABLE "fees" DROP COLUMN "due_date";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_project_required" CHECK ("audit_log"."project_id" is not null or "audit_log"."entity_type" in ('staff', 'ibc_rate'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_late_interest_rate_range" CHECK ("projects"."late_interest_rate_pct" >= 0 and "projects"."late_interest_rate_pct" <= 100);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_fee_days_range" CHECK ("projects"."fee_due_day" between 1 and 28 and "projects"."fee_grace_day" between "projects"."fee_due_day" and 28);--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_min_partial_payment_positive" CHECK ("projects"."min_partial_payment" > 0);--> statement-breakpoint
CREATE TRIGGER "payment_intent_allocations_immutable" BEFORE UPDATE OR DELETE ON "public"."payment_intent_allocations" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_intent_allocations_no_truncate" BEFORE TRUNCATE ON "public"."payment_intent_allocations" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_allocations_immutable" BEFORE UPDATE OR DELETE ON "public"."payment_allocations" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_allocations_no_truncate" BEFORE TRUNCATE ON "public"."payment_allocations" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();
