CREATE TYPE "public"."audit_actor_type" AS ENUM('user', 'system');--> statement-breakpoint
CREATE TYPE "public"."otp_channel" AS ENUM('whatsapp', 'sms');--> statement-breakpoint
CREATE TYPE "public"."module_key" AS ENUM('payments', 'portfolio', 'reservations', 'pqr', 'announcements', 'gatehouse', 'assemblies', 'maintenance');--> statement-breakpoint
CREATE TYPE "public"."payment_attempt_status" AS ENUM('pending', 'approved', 'declined', 'voided', 'error');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('wompi');--> statement-breakpoint
CREATE TYPE "public"."resident_relation" AS ENUM('owner', 'tenant');--> statement-breakpoint
CREATE TABLE "adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"reason" text NOT NULL,
	"fee_id" uuid,
	"payment_id" uuid,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "adjustments_amount_not_zero" CHECK ("adjustments"."amount" <> 0),
	CONSTRAINT "adjustments_reason_not_empty" CHECK (length(trim("adjustments"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "adjustments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"actor_type" "audit_actor_type" NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor_consistent" CHECK (("audit_log"."actor_type" = 'user') = ("audit_log"."actor_user_id" is not null)),
	CONSTRAINT "audit_log_action_not_empty" CHECK (length(trim("audit_log"."action")) > 0)
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "otp_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"channel" "otp_channel" NOT NULL,
	"code_hash" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "otp_challenges_code_hash_format" CHECK ("otp_challenges"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "otp_challenges_attempts_non_negative" CHECK ("otp_challenges"."attempts" >= 0),
	CONSTRAINT "otp_challenges_expires_after_created" CHECK ("otp_challenges"."expires_at" > "otp_challenges"."created_at")
);
--> statement-breakpoint
ALTER TABLE "otp_challenges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conjunto_modules" (
	"conjunto_id" uuid NOT NULL,
	"module" "module_key" NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conjunto_modules_conjunto_id_module_pk" PRIMARY KEY("conjunto_id","module")
);
--> statement-breakpoint
ALTER TABLE "conjunto_modules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "conjuntos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"nit" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conjuntos_nit_unique" UNIQUE("nit"),
	CONSTRAINT "conjuntos_name_not_empty" CHECK (length(trim("conjuntos"."name")) > 0),
	CONSTRAINT "conjuntos_nit_format" CHECK ("conjuntos"."nit" ~ '^[0-9]{6,15}$')
);
--> statement-breakpoint
ALTER TABLE "conjuntos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "fees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"period" date NOT NULL,
	"amount" bigint NOT NULL,
	"due_date" date NOT NULL,
	"assembly_reference" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fees_unit_period_unique" UNIQUE("conjunto_id","unit_id","period"),
	CONSTRAINT "fees_conjunto_id_unique" UNIQUE("conjunto_id","id"),
	CONSTRAINT "fees_amount_positive" CHECK ("fees"."amount" > 0),
	CONSTRAINT "fees_period_first_day" CHECK (extract(day from "fees"."period") = 1),
	CONSTRAINT "fees_due_date_in_or_after_period" CHECK ("fees"."due_date" >= "fees"."period"),
	CONSTRAINT "fees_assembly_reference_not_empty" CHECK (length(trim("fees"."assembly_reference")) > 0)
);
--> statement-breakpoint
ALTER TABLE "fees" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payment_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"resident_id" uuid,
	"provider" "payment_provider" NOT NULL,
	"reference" text NOT NULL,
	"amount" bigint NOT NULL,
	"status" "payment_attempt_status" DEFAULT 'pending' NOT NULL,
	"provider_transaction_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_attempts_reference_unique" UNIQUE("reference"),
	CONSTRAINT "payment_attempts_conjunto_id_unique" UNIQUE("conjunto_id","id"),
	CONSTRAINT "payment_attempts_provider_tx_unique" UNIQUE("provider","provider_transaction_id"),
	CONSTRAINT "payment_attempts_amount_positive" CHECK ("payment_attempts"."amount" > 0),
	CONSTRAINT "payment_attempts_approved_has_tx" CHECK ("payment_attempts"."status" <> 'approved' or "payment_attempts"."provider_transaction_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "payment_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"provider_transaction_id" text NOT NULL,
	"payment_method" text NOT NULL,
	"amount" bigint NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_attempt_id_unique" UNIQUE("attempt_id"),
	CONSTRAINT "payments_provider_tx_unique" UNIQUE("provider","provider_transaction_id"),
	CONSTRAINT "payments_conjunto_id_unique" UNIQUE("conjunto_id","id"),
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "receipts_conjunto_number_unique" UNIQUE("conjunto_id","number"),
	CONSTRAINT "receipts_number_positive" CHECK ("receipts"."number" > 0)
);
--> statement-breakpoint
ALTER TABLE "receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "residents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"auth_user_id" uuid,
	"full_name" text NOT NULL,
	"document_hash" text NOT NULL,
	"document_last4" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"data_consent_at" timestamp with time zone,
	"data_consent_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "residents_auth_user_id_unique" UNIQUE("auth_user_id"),
	CONSTRAINT "residents_conjunto_document_unique" UNIQUE("conjunto_id","document_hash"),
	CONSTRAINT "residents_conjunto_id_unique" UNIQUE("conjunto_id","id"),
	CONSTRAINT "residents_full_name_not_empty" CHECK (length(trim("residents"."full_name")) > 0),
	CONSTRAINT "residents_document_hash_format" CHECK ("residents"."document_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "residents_document_last4_format" CHECK ("residents"."document_last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "residents_phone_e164" CHECK ("residents"."phone" ~ '^\+[1-9][0-9]{7,14}$'),
	CONSTRAINT "residents_consent_complete" CHECK (("residents"."data_consent_at" is null) = ("residents"."data_consent_version" is null))
);
--> statement-breakpoint
ALTER TABLE "residents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "unit_residents" (
	"conjunto_id" uuid NOT NULL,
	"unit_id" uuid NOT NULL,
	"resident_id" uuid NOT NULL,
	"relation" "resident_relation" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_residents_unit_id_resident_id_pk" PRIMARY KEY("unit_id","resident_id")
);
--> statement-breakpoint
ALTER TABLE "unit_residents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conjunto_id" uuid NOT NULL,
	"tower" text,
	"number" text NOT NULL,
	"balance" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_conjunto_tower_number_unique" UNIQUE NULLS NOT DISTINCT("conjunto_id","tower","number"),
	CONSTRAINT "units_conjunto_id_unique" UNIQUE("conjunto_id","id"),
	CONSTRAINT "units_number_not_empty" CHECK (length(trim("units"."number")) > 0),
	CONSTRAINT "units_tower_not_empty" CHECK ("units"."tower" is null or length(trim("units"."tower")) > 0)
);
--> statement-breakpoint
ALTER TABLE "units" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_fee_fk" FOREIGN KEY ("conjunto_id","fee_id") REFERENCES "public"."fees"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_payment_fk" FOREIGN KEY ("conjunto_id","payment_id") REFERENCES "public"."payments"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_conjunto_id_conjuntos_id_fk" FOREIGN KEY ("conjunto_id") REFERENCES "public"."conjuntos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_resident_fk" FOREIGN KEY ("conjunto_id","resident_id") REFERENCES "public"."residents"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conjunto_modules" ADD CONSTRAINT "conjunto_modules_conjunto_id_conjuntos_id_fk" FOREIGN KEY ("conjunto_id") REFERENCES "public"."conjuntos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD CONSTRAINT "payment_attempts_resident_fk" FOREIGN KEY ("conjunto_id","resident_id") REFERENCES "public"."residents"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_attempt_fk" FOREIGN KEY ("conjunto_id","attempt_id") REFERENCES "public"."payment_attempts"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_payment_fk" FOREIGN KEY ("conjunto_id","payment_id") REFERENCES "public"."payments"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_conjunto_id_conjuntos_id_fk" FOREIGN KEY ("conjunto_id") REFERENCES "public"."conjuntos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_auth_user_id_users_id_fk" FOREIGN KEY ("auth_user_id") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_residents" ADD CONSTRAINT "unit_residents_unit_fk" FOREIGN KEY ("conjunto_id","unit_id") REFERENCES "public"."units"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unit_residents" ADD CONSTRAINT "unit_residents_resident_fk" FOREIGN KEY ("conjunto_id","resident_id") REFERENCES "public"."residents"("conjunto_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_conjunto_id_conjuntos_id_fk" FOREIGN KEY ("conjunto_id") REFERENCES "public"."conjuntos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "adjustments_unit_idx" ON "adjustments" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "audit_log_conjunto_created_idx" ON "audit_log" USING btree ("conjunto_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("conjunto_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "otp_challenges_resident_created_idx" ON "otp_challenges" USING btree ("resident_id","created_at");--> statement-breakpoint
CREATE INDEX "fees_conjunto_period_idx" ON "fees" USING btree ("conjunto_id","period");--> statement-breakpoint
CREATE INDEX "payment_attempts_conjunto_created_idx" ON "payment_attempts" USING btree ("conjunto_id","created_at");--> statement-breakpoint
CREATE INDEX "payments_conjunto_paid_idx" ON "payments" USING btree ("conjunto_id","paid_at");--> statement-breakpoint
CREATE INDEX "payments_unit_idx" ON "payments" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "unit_residents_resident_idx" ON "unit_residents" USING btree ("resident_id");--> statement-breakpoint
CREATE INDEX "units_conjunto_idx" ON "units" USING btree ("conjunto_id");