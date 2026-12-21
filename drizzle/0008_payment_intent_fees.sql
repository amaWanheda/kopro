-- Qué cuotas cubre cada intento de pago. Editado a mano: las restricciones
-- únicas van antes que las llaves foráneas que las usan, y la tabla es inmutable.
ALTER TABLE "fees" ADD CONSTRAINT "fees_project_lot_id_unique" UNIQUE("project_id","lot_id","id");--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_project_lot_id_unique" UNIQUE("project_id","lot_id","id");--> statement-breakpoint
CREATE TABLE "payment_intent_fees" (
	"project_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"intent_id" uuid NOT NULL,
	"fee_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	CONSTRAINT "payment_intent_fees_intent_id_fee_id_pk" PRIMARY KEY("intent_id","fee_id"),
	CONSTRAINT "payment_intent_fees_amount_positive" CHECK ("payment_intent_fees"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payment_intent_fees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_intent_fees" ADD CONSTRAINT "payment_intent_fees_intent_fk" FOREIGN KEY ("project_id","lot_id","intent_id") REFERENCES "public"."payment_intents"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intent_fees" ADD CONSTRAINT "payment_intent_fees_fee_fk" FOREIGN KEY ("project_id","lot_id","fee_id") REFERENCES "public"."fees"("project_id","lot_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_intent_fees_fee_idx" ON "payment_intent_fees" USING btree ("fee_id");--> statement-breakpoint
CREATE TRIGGER "payment_intent_fees_immutable" BEFORE UPDATE OR DELETE ON "public"."payment_intent_fees" FOR EACH ROW EXECUTE FUNCTION "public"."prevent_ledger_mutation"();--> statement-breakpoint
CREATE TRIGGER "payment_intent_fees_no_truncate" BEFORE TRUNCATE ON "public"."payment_intent_fees" FOR EACH STATEMENT EXECUTE FUNCTION "public"."prevent_ledger_mutation"();
