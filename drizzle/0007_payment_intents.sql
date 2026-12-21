-- payment_attempts → payment_intents con RENAME, para conservar filas, llaves
-- foráneas y nombres coherentes. Editado a mano: el SQL generado borraba y
-- recreaba las restricciones en un orden que Postgres rechaza.
-- Si hay intentos sin residente, la migración falla sin cambiar nada: no se
-- inventa quién inició un intento de pago.
ALTER TYPE "public"."payment_attempt_status" RENAME TO "payment_intent_status";--> statement-breakpoint
ALTER TABLE "payment_attempts" RENAME TO "payment_intents";--> statement-breakpoint
ALTER TABLE "payments" RENAME COLUMN "attempt_id" TO "intent_id";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_pkey" TO "payment_intents_pkey";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_reference_unique" TO "payment_intents_reference_unique";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_project_id_unique" TO "payment_intents_project_id_unique";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_provider_tx_unique" TO "payment_intents_provider_tx_unique";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_amount_positive" TO "payment_intents_amount_positive";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_approved_has_tx" TO "payment_intents_approved_has_tx";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_lot_fk" TO "payment_intents_lot_fk";--> statement-breakpoint
ALTER TABLE "payment_intents" RENAME CONSTRAINT "payment_attempts_resident_fk" TO "payment_intents_resident_fk";--> statement-breakpoint
ALTER TABLE "payments" RENAME CONSTRAINT "payments_attempt_id_unique" TO "payments_intent_id_unique";--> statement-breakpoint
ALTER TABLE "payments" RENAME CONSTRAINT "payments_attempt_fk" TO "payments_intent_fk";--> statement-breakpoint
ALTER INDEX "payment_attempts_project_created_idx" RENAME TO "payment_intents_project_created_idx";--> statement-breakpoint
ALTER TABLE "payment_intents" ALTER COLUMN "resident_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD COLUMN "finalized_at" timestamp with time zone;--> statement-breakpoint
UPDATE "payment_intents" SET "finalized_at" = "updated_at" WHERE "status" <> 'pending';--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_amount_max" CHECK ("payment_intents"."amount" <= 90071992547409);--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_reference_format" CHECK ("payment_intents"."reference" ~ '^[A-Za-z0-9_-]{1,255}$');--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_finalized_consistent" CHECK (("payment_intents"."status" = 'pending') = ("payment_intents"."finalized_at" is null));--> statement-breakpoint
-- Un intento no se borra. Solo pasa una vez de `pending` a un estado final;
-- monto, referencia, lote, residente y proyecto nunca cambian, y el id de la
-- transacción de Wompi, una vez puesto, tampoco.
CREATE FUNCTION "public"."guard_payment_intent"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'La tabla % no permite %: los intentos de pago no se borran.', TG_TABLE_NAME, TG_OP
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'El intento de pago ya está en estado final (%).', OLD.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.id, NEW.project_id, NEW.lot_id, NEW.resident_id, NEW.provider, NEW.reference, NEW.amount, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.project_id, OLD.lot_id, OLD.resident_id, OLD.provider, OLD.reference, OLD.amount, OLD.created_at) THEN
    RAISE EXCEPTION 'Del intento de pago solo cambian el estado, la transacción y las fechas.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_transaction_id IS NOT NULL
     AND NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id THEN
    RAISE EXCEPTION 'La transacción de la pasarela del intento de pago no se cambia.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "payment_intents_guard" BEFORE UPDATE OR DELETE ON "public"."payment_intents" FOR EACH ROW EXECUTE FUNCTION "public"."guard_payment_intent"();--> statement-breakpoint
CREATE TRIGGER "payment_intents_no_truncate" BEFORE TRUNCATE ON "public"."payment_intents" FOR EACH STATEMENT EXECUTE FUNCTION "public"."guard_payment_intent"();
