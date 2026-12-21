ALTER TYPE "public"."rate_kind" ADD VALUE 'fee_days';--> statement-breakpoint
CREATE TABLE "fee_day_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"due_day" smallint NOT NULL,
	"grace_day" smallint NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_day_corrections_first_day" CHECK (extract(day from "fee_day_corrections"."effective_from") = 1),
	CONSTRAINT "fee_day_corrections_days_range" CHECK ("fee_day_corrections"."due_day" between 1 and 28 and "fee_day_corrections"."grace_day" between "fee_day_corrections"."due_day" and 28),
	CONSTRAINT "fee_day_corrections_reason_not_empty" CHECK (length(trim("fee_day_corrections"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "fee_day_corrections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fee_day_corrections" ADD CONSTRAINT "fee_day_corrections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_day_corrections" ADD CONSTRAINT "fee_day_corrections_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fee_day_corrections_project_idx" ON "fee_day_corrections" USING btree ("project_id","effective_from");--> statement-breakpoint
CREATE TRIGGER "fee_day_corrections_immutable" BEFORE UPDATE OR DELETE ON "public"."fee_day_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "fee_day_corrections_no_truncate" BEFORE TRUNCATE ON "public"."fee_day_corrections" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
-- La tasa y los días de vencimiento y de gracia que ya usó un pago aplicado no cambian: se corrigen hacia adelante.
CREATE OR REPLACE FUNCTION "public"."guard_project_late_rate"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.late_interest_rate_pct IS DISTINCT FROM OLD.late_interest_rate_pct
     AND EXISTS (SELECT 1 FROM "public"."rate_usages" WHERE kind = 'late_rate' AND project_id = OLD.id) THEN
    RAISE EXCEPTION 'La tasa de mora ya se usó en un pago aplicado: registra una corrección.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.fee_due_day, NEW.fee_grace_day) IS DISTINCT FROM (OLD.fee_due_day, OLD.fee_grace_day)
     AND EXISTS (SELECT 1 FROM "public"."rate_usages" WHERE kind::text = 'fee_days' AND project_id = OLD.id) THEN
    RAISE EXCEPTION 'Los días de vencimiento y de gracia ya se usaron en un pago aplicado: registra una corrección.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER "projects_late_rate_guard" ON "public"."projects";--> statement-breakpoint
CREATE TRIGGER "projects_late_rate_guard" BEFORE UPDATE OF "late_interest_rate_pct", "fee_due_day", "fee_grace_day" ON "public"."projects" FOR EACH ROW EXECUTE FUNCTION "public"."guard_project_late_rate"();--> statement-breakpoint
-- Una corrección de días rige solo para periodos posteriores al último día ya liquidado.
CREATE FUNCTION "public"."guard_fee_day_correction"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "public"."rate_usages" u
    WHERE u.kind::text = 'fee_days' AND u.project_id = NEW.project_id AND u.used_until >= NEW.effective_from
  ) THEN
    RAISE EXCEPTION 'La corrección debe regir después del último día ya liquidado por un pago aplicado.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "fee_day_corrections_forward_only" BEFORE INSERT ON "public"."fee_day_corrections" FOR EACH ROW EXECUTE FUNCTION "public"."guard_fee_day_correction"();
