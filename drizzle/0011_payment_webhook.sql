-- Webhook de Wompi: transacciones procesadas, saldos a favor y alertas.
-- Generado y completado a mano con los triggers de inmutabilidad.
CREATE TYPE "public"."payment_alert_kind" AS ENUM('credit', 'mismatch', 'intent_closed', 'status_changed', 'unprocessable');--> statement-breakpoint
CREATE TYPE "public"."webhook_event_outcome" AS ENUM('applied', 'closed', 'mismatch', 'intent_closed', 'unknown_reference');--> statement-breakpoint
ALTER TYPE "public"."payment_intent_status" ADD VALUE 'mismatch';--> statement-breakpoint
CREATE TABLE "lot_credits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"credited_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_credits_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "lot_credits_amount_positive" CHECK ("lot_credits"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "lot_credits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"kind" "payment_alert_kind" NOT NULL,
	"intent_id" uuid,
	"payment_id" uuid,
	"provider_transaction_id" text NOT NULL,
	"amount" bigint,
	"expected_amount" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid,
	CONSTRAINT "payment_alerts_kind_tx_unique" UNIQUE("kind","provider_transaction_id"),
	CONSTRAINT "payment_alerts_reviewed_consistent" CHECK (("payment_alerts"."reviewed_at" is null) = ("payment_alerts"."reviewed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "payment_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"provider_transaction_id" text NOT NULL,
	"project_id" uuid,
	"intent_id" uuid,
	"status" "payment_intent_status" NOT NULL,
	"outcome" "webhook_event_outcome" NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_webhook_events_provider_tx_unique" UNIQUE("provider","provider_transaction_id"),
	CONSTRAINT "payment_webhook_events_project_known" CHECK (("payment_webhook_events"."project_id" is null) = ("payment_webhook_events"."outcome" = 'unknown_reference') and ("payment_webhook_events"."project_id" is null) = ("payment_webhook_events"."intent_id" is null)),
	CONSTRAINT "payment_webhook_events_final_status" CHECK ("payment_webhook_events"."status" <> 'pending')
);
--> statement-breakpoint
ALTER TABLE "payment_webhook_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "checkout_ttl_minutes" smallint DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "checkout_reuse_margin_minutes" smallint DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "lot_credits" ADD CONSTRAINT "lot_credits_payment_fk" FOREIGN KEY ("project_id","lot_id","payment_id") REFERENCES "public"."payments"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_lot_fk" FOREIGN KEY ("project_id","lot_id") REFERENCES "public"."lots"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_intent_fk" FOREIGN KEY ("project_id","lot_id","intent_id") REFERENCES "public"."payment_intents"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_payment_fk" FOREIGN KEY ("project_id","lot_id","payment_id") REFERENCES "public"."payments"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_webhook_events" ADD CONSTRAINT "payment_webhook_events_intent_fk" FOREIGN KEY ("project_id","intent_id") REFERENCES "public"."payment_intents"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lot_credits_lot_idx" ON "lot_credits" USING btree ("project_id","lot_id");--> statement-breakpoint
CREATE INDEX "payment_alerts_open_idx" ON "payment_alerts" USING btree ("project_id") WHERE "payment_alerts"."reviewed_at" is null;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_checkout_minutes_range" CHECK ("projects"."checkout_ttl_minutes" between 5 and 1440 and "projects"."checkout_reuse_margin_minutes" between 0 and "projects"."checkout_ttl_minutes" - 1);--> statement-breakpoint
CREATE TRIGGER "lot_credits_immutable" BEFORE UPDATE OR DELETE ON "public"."lot_credits" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "lot_credits_no_truncate" BEFORE TRUNCATE ON "public"."lot_credits" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_webhook_events_immutable" BEFORE UPDATE OR DELETE ON "public"."payment_webhook_events" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_webhook_events_no_truncate" BEFORE TRUNCATE ON "public"."payment_webhook_events" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
-- Una alerta no se borra. Solo se marca como revisada, una vez, y nada más cambia.
CREATE FUNCTION "public"."guard_payment_alert"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'La tabla % no permite %: las alertas de pagos no se borran.', TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.reviewed_at IS NOT NULL THEN
    RAISE EXCEPTION 'La alerta ya fue revisada.' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.project_id, NEW.lot_id, NEW.kind, NEW.intent_id, NEW.payment_id, NEW.provider_transaction_id,
      NEW.amount, NEW.expected_amount, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.project_id, OLD.lot_id, OLD.kind, OLD.intent_id, OLD.payment_id, OLD.provider_transaction_id,
      OLD.amount, OLD.expected_amount, OLD.created_at) THEN
    RAISE EXCEPTION 'De una alerta solo cambia su revisión.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "payment_alerts_guard" BEFORE UPDATE OR DELETE ON "public"."payment_alerts" FOR EACH ROW EXECUTE FUNCTION "public"."guard_payment_alert"();--> statement-breakpoint
CREATE TRIGGER "payment_alerts_no_truncate" BEFORE TRUNCATE ON "public"."payment_alerts" FOR EACH STATEMENT EXECUTE FUNCTION "public"."guard_payment_alert"();
