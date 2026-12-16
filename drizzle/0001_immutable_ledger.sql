-- Cuotas, pagos, comprobantes, ajustes y bitácora son inmutables:
-- no se editan ni se borran. Las correcciones se hacen con un ajuste.
CREATE FUNCTION "public"."prevent_ledger_mutation"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'La tabla % es inmutable: % no está permitido. Registra un ajuste.', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "fees_immutable" BEFORE UPDATE OR DELETE ON "public"."fees" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "fees_no_truncate" BEFORE TRUNCATE ON "public"."fees" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payments_immutable" BEFORE UPDATE OR DELETE ON "public"."payments" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payments_no_truncate" BEFORE TRUNCATE ON "public"."payments" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "receipts_immutable" BEFORE UPDATE OR DELETE ON "public"."receipts" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "receipts_no_truncate" BEFORE TRUNCATE ON "public"."receipts" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "adjustments_immutable" BEFORE UPDATE OR DELETE ON "public"."adjustments" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "adjustments_no_truncate" BEFORE TRUNCATE ON "public"."adjustments" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "audit_log_immutable" BEFORE UPDATE OR DELETE ON "public"."audit_log" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "public"."audit_log" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();
