ALTER TABLE "residents" DROP CONSTRAINT "residents_auth_user_id_unique";--> statement-breakpoint
ALTER TABLE "residents" DROP CONSTRAINT "residents_project_document_unique";--> statement-breakpoint
ALTER TABLE "residents" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "residents" ADD COLUMN "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "auth"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "residents_project_document_unique" ON "residents" USING btree ("project_id","document_hash") WHERE "residents"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "residents_auth_user_id_unique" ON "residents" USING btree ("auth_user_id") WHERE "residents"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "residents" ADD CONSTRAINT "residents_deleted_complete" CHECK (("residents"."deleted_at" is null) = ("residents"."deleted_by" is null));