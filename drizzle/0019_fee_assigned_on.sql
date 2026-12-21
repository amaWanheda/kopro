ALTER TABLE "fees" ADD COLUMN "assigned_on" date;--> statement-breakpoint
ALTER TABLE "fees" ADD CONSTRAINT "fees_assigned_on_in_period" CHECK ("fees"."assigned_on" is null or ("fees"."kind"::text = 'ordinary'
        and "fees"."assigned_on" >= "fees"."period" and "fees"."assigned_on" < "fees"."period" + interval '1 month'));