ALTER TYPE "public"."fee_kind" ADD VALUE 'fine';--> statement-breakpoint
ALTER TABLE "fees" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_fine_reason" CHECK (case when "fees"."kind"::text = 'fine'
        then "fees"."reason" is not null and length(trim("fees"."reason")) between 1 and 300
        else "fees"."reason" is null end);