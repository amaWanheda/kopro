CREATE TYPE "public"."adjustment_kind" AS ENUM('manual', 'payment_reversal');--> statement-breakpoint
CREATE TYPE "public"."rate_kind" AS ENUM('ibc', 'late_rate');--> statement-breakpoint
ALTER TYPE "public"."payment_alert_kind" ADD VALUE 'reversal';--> statement-breakpoint
ALTER TYPE "public"."payment_alert_kind" ADD VALUE 'missing_parameter';--> statement-breakpoint
ALTER TYPE "public"."webhook_event_outcome" ADD VALUE 'unapplied';--> statement-breakpoint
CREATE TABLE "rate_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "rate_kind" NOT NULL,
	"project_id" uuid,
	"month" date,
	"rate_pct" numeric(7, 4) NOT NULL,
	"effective_from" date NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rate_corrections_kind_consistent" CHECK (case when "rate_corrections"."kind" = 'ibc' then
        "rate_corrections"."project_id" is null and "rate_corrections"."month" is not null and extract(day from "rate_corrections"."month") = 1
        and date_trunc('month', "rate_corrections"."effective_from") = "rate_corrections"."month" and "rate_corrections"."rate_pct" > 0
      else "rate_corrections"."project_id" is not null and "rate_corrections"."month" is null and "rate_corrections"."rate_pct" >= 0 end),
	CONSTRAINT "rate_corrections_rate_range" CHECK ("rate_corrections"."rate_pct" <= 100),
	CONSTRAINT "rate_corrections_reason_not_empty" CHECK (length(trim("rate_corrections"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "rate_corrections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rate_usages" (
	"payment_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" "rate_kind" NOT NULL,
	"month" date NOT NULL,
	"used_until" date NOT NULL,
	CONSTRAINT "rate_usages_payment_id_kind_month_pk" PRIMARY KEY("payment_id","kind","month")
);
--> statement-breakpoint
ALTER TABLE "rate_usages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "adjustments" ALTER COLUMN "created_by" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_alerts" ALTER COLUMN "provider_transaction_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "adjustments" ADD COLUMN "kind" "adjustment_kind" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "adjustments" ADD COLUMN "reversed_interest" bigint;--> statement-breakpoint
ALTER TABLE "adjustments" ADD COLUMN "reversed_capital" bigint;--> statement-breakpoint
ALTER TABLE "adjustments" ADD COLUMN "reversed_credit" bigint;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "payment_webhook_events" ADD COLUMN "event_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rate_corrections" ADD CONSTRAINT "rate_corrections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_corrections" ADD CONSTRAINT "rate_corrections_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rate_usages" ADD CONSTRAINT "rate_usages_payment_fk" FOREIGN KEY ("project_id","payment_id") REFERENCES "public"."payments"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_corrections_lookup_idx" ON "rate_corrections" USING btree ("kind","project_id","month","effective_from");--> statement-breakpoint
CREATE INDEX "rate_usages_ibc_idx" ON "rate_usages" USING btree ("kind","month");--> statement-breakpoint
CREATE INDEX "rate_usages_project_idx" ON "rate_usages" USING btree ("project_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "adjustments_payment_reversal_unique" ON "adjustments" USING btree ("payment_id") WHERE "adjustments"."kind" = 'payment_reversal';--> statement-breakpoint
CREATE UNIQUE INDEX "payment_alerts_open_dedupe_unique" ON "payment_alerts" USING btree ("dedupe_key") WHERE "payment_alerts"."reviewed_at" is null and "payment_alerts"."dedupe_key" is not null;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_kind_consistent" CHECK (case when "adjustments"."kind" = 'payment_reversal' then
        "adjustments"."payment_id" is not null and "adjustments"."fee_id" is null
        and "adjustments"."reversed_interest" is not null and "adjustments"."reversed_capital" is not null and "adjustments"."reversed_credit" is not null
        and "adjustments"."reversed_interest" >= 0 and "adjustments"."reversed_capital" >= 0 and "adjustments"."reversed_credit" >= 0
        and "adjustments"."amount" = "adjustments"."reversed_interest" + "adjustments"."reversed_capital" + "adjustments"."reversed_credit"
      else
        "adjustments"."created_by" is not null and "adjustments"."reversed_interest" is null
        and "adjustments"."reversed_capital" is null and "adjustments"."reversed_credit" is null
      end);--> statement-breakpoint
ALTER TABLE "payment_alerts" ADD CONSTRAINT "payment_alerts_subject" CHECK (("payment_alerts"."provider_transaction_id" is not null) <> ("payment_alerts"."dedupe_key" is not null));--> statement-breakpoint
-- De una alerta solo cambia su revisión (ahora también son inmutables el motivo y la clave).
CREATE OR REPLACE FUNCTION "public"."guard_payment_alert"() RETURNS trigger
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
      NEW.reason, NEW.dedupe_key, NEW.amount, NEW.expected_amount, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.project_id, OLD.lot_id, OLD.kind, OLD.intent_id, OLD.payment_id, OLD.provider_transaction_id,
      OLD.reason, OLD.dedupe_key, OLD.amount, OLD.expected_amount, OLD.created_at) THEN
    RAISE EXCEPTION 'De una alerta solo cambia su revisión.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "rate_corrections_immutable" BEFORE UPDATE OR DELETE ON "public"."rate_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "rate_corrections_no_truncate" BEFORE TRUNCATE ON "public"."rate_corrections" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "rate_usages_immutable" BEFORE UPDATE OR DELETE ON "public"."rate_usages" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "rate_usages_no_truncate" BEFORE TRUNCATE ON "public"."rate_usages" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
-- Un IBC que ya usó un pago aplicado no se edita ni se borra: se corrige hacia adelante.
CREATE FUNCTION "public"."guard_ibc_rate"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF EXISTS (SELECT 1 FROM "public"."rate_usages" WHERE kind = 'ibc') THEN
      RAISE EXCEPTION 'Hay IBC en uso por pagos aplicados.' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.month = OLD.month AND NEW.rate_pct = OLD.rate_pct THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM "public"."rate_usages" WHERE kind = 'ibc' AND month = OLD.month) THEN
    RAISE EXCEPTION 'El IBC de % ya se usó en un pago aplicado: registra una corrección.', to_char(OLD.month, 'YYYY-MM')
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "ibc_rates_guard" BEFORE UPDATE OR DELETE ON "public"."ibc_rates" FOR EACH ROW EXECUTE FUNCTION "public"."guard_ibc_rate"();--> statement-breakpoint
CREATE TRIGGER "ibc_rates_no_truncate" BEFORE TRUNCATE ON "public"."ibc_rates" FOR EACH STATEMENT EXECUTE FUNCTION "public"."guard_ibc_rate"();--> statement-breakpoint
-- La tasa de mora de un proyecto que ya usó un pago aplicado no cambia: se corrige hacia adelante.
CREATE FUNCTION "public"."guard_project_late_rate"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.late_interest_rate_pct IS DISTINCT FROM OLD.late_interest_rate_pct
     AND EXISTS (SELECT 1 FROM "public"."rate_usages" WHERE kind = 'late_rate' AND project_id = OLD.id) THEN
    RAISE EXCEPTION 'La tasa de mora ya se usó en un pago aplicado: registra una corrección.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "projects_late_rate_guard" BEFORE UPDATE OF "late_interest_rate_pct" ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "public"."guard_project_late_rate"();--> statement-breakpoint
-- Una corrección rige solo después del último día que ya liquidó un pago aplicado.
CREATE FUNCTION "public"."guard_rate_correction"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."rate_usages" u
    WHERE u.kind = NEW.kind
      AND u.used_until >= NEW.effective_from
      AND CASE WHEN NEW.kind = 'ibc' THEN u.month = NEW.month ELSE u.project_id = NEW.project_id END
  ) THEN
    RAISE EXCEPTION 'La corrección debe regir después del último día ya liquidado por un pago aplicado.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "rate_corrections_forward_only" BEFORE INSERT ON "public"."rate_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."guard_rate_correction"();
