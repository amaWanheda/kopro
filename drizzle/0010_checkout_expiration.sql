-- Vencimiento del Web Checkout de Wompi (`expiration-time`, va en la firma).
-- Editado a mano: los intentos que ya existan quedan vencidos al crearse
-- (created_at + 1 segundo); no se inventa una ventana que nunca se envió a Wompi.
ALTER TABLE "payment_intents" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_intents" DISABLE TRIGGER "payment_intents_guard";--> statement-breakpoint
UPDATE "payment_intents" SET "expires_at" = "created_at" + interval '1 second';--> statement-breakpoint
ALTER TABLE "payment_intents" ENABLE TRIGGER "payment_intents_guard";--> statement-breakpoint
ALTER TABLE "payment_intents" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "payment_intents_lot_pending_idx" ON "payment_intents" USING btree ("project_id","lot_id","resident_id","expires_at") WHERE "payment_intents"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_expires_after_created" CHECK ("payment_intents"."expires_at" > "payment_intents"."created_at");--> statement-breakpoint
-- El vencimiento tampoco cambia: es parte de lo que se firmó para Wompi.
CREATE OR REPLACE FUNCTION "public"."guard_payment_intent"() RETURNS trigger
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
  IF (NEW.id, NEW.project_id, NEW.lot_id, NEW.resident_id, NEW.provider, NEW.reference, NEW.amount, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM
     (OLD.id, OLD.project_id, OLD.lot_id, OLD.resident_id, OLD.provider, OLD.reference, OLD.amount, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'Del intento de pago solo cambian el estado, la transacción y las fechas de actualización.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_transaction_id IS NOT NULL
     AND NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id THEN
    RAISE EXCEPTION 'La transacción de la pasarela del intento de pago no se cambia.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;
