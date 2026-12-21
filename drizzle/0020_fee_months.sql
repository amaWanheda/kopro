CREATE TABLE "fee_months" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"period" date NOT NULL,
	"amount" bigint NOT NULL,
	"assembly_reference" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_months_project_period_unique" UNIQUE("project_id","period"),
	CONSTRAINT "fee_months_project_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "fee_months_amount_positive" CHECK ("fee_months"."amount" > 0),
	CONSTRAINT "fee_months_period_first_day" CHECK (extract(day from "fee_months"."period") = 1),
	CONSTRAINT "fee_months_assembly_reference_not_empty" CHECK (length(trim("fee_months"."assembly_reference")) > 0)
);
--> statement-breakpoint
ALTER TABLE "fee_months" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "adjustments" ADD COLUMN "fee_month_id" uuid;--> statement-breakpoint
ALTER TABLE "fees" ADD COLUMN "ordinary_period" date GENERATED ALWAYS AS (case when kind = 'ordinary' then period end) STORED;--> statement-breakpoint
ALTER TABLE "fee_months" ADD CONSTRAINT "fee_months_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_months" ADD CONSTRAINT "fee_months_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_fee_month_fk" FOREIGN KEY ("project_id","fee_month_id") REFERENCES "public"."fee_months"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Definición de cada mes que ya tiene cuotas ordinarias: el valor más común entre
-- sus lotes (en empate, el de la cuota más reciente), con su acta.
INSERT INTO "public"."fee_months" ("project_id", "period", "amount", "assembly_reference", "created_by", "created_at", "updated_at")
SELECT DISTINCT ON ("project_id", "period") "project_id", "period", "amount", "assembly_reference", "created_by", "created_at", "created_at"
FROM (
  SELECT "project_id", "period", "amount", count(*) AS "lots", max("created_at") AS "created_at",
    (array_agg("assembly_reference" ORDER BY "created_at" DESC))[1] AS "assembly_reference",
    (array_agg("created_by" ORDER BY "created_at" DESC))[1] AS "created_by"
  FROM "public"."fees"
  WHERE "kind" = 'ordinary'
  GROUP BY "project_id", "period", "amount"
) AS "groups"
ORDER BY "project_id", "period", "lots" DESC, "created_at" DESC;--> statement-breakpoint
-- Toda ordinaria queda enlazada a la definición de su mes. Si se inserta una sin
-- definición (inserción directa), se crea con el valor y el acta de la cuota; si
-- ya existe, no se toca. La generación desde el panel crea la definición antes y
-- falla si el mes ya la tiene.
CREATE FUNCTION "public"."ensure_fee_month"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- Con datos inválidos no se crea: falla la restricción propia de la cuota.
  IF NEW."kind" = 'ordinary' AND NEW."amount" > 0 AND extract(day from NEW."period") = 1
    AND length(trim(NEW."assembly_reference")) > 0 THEN
    INSERT INTO "public"."fee_months" ("project_id", "period", "amount", "assembly_reference", "created_by")
    VALUES (NEW."project_id", NEW."period", NEW."amount", NEW."assembly_reference", NEW."created_by")
    ON CONFLICT ("project_id", "period") DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "fees_ensure_fee_month" BEFORE INSERT ON "public"."fees" FOR EACH ROW EXECUTE FUNCTION "public"."ensure_fee_month"();--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_fee_month_fk" FOREIGN KEY ("project_id","ordinary_period") REFERENCES "public"."fee_months"("project_id","period") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "adjustments" ADD CONSTRAINT "adjustments_fee_month_manual" CHECK ("adjustments"."fee_month_id" is null or ("adjustments"."kind" = 'manual' and "adjustments"."fee_id" is not null));