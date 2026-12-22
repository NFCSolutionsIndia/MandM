ALTER TABLE "media_assets" ADD COLUMN "encrypted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD COLUMN "encrypted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "ck_media_encrypted" CHECK (NOT "media_assets"."encrypted"
       OR ("media_assets"."purpose" = 'chat' AND "media_assets"."mime" = 'application/octet-stream'
           AND "media_assets"."transcode_status" = 'skipped' AND "media_assets"."file_name" IS NULL
           AND "media_assets"."thumb_key" IS NULL AND "media_assets"."preview_key" IS NULL AND "media_assets"."poster_key" IS NULL
           AND "media_assets"."blurhash" IS NULL));--> statement-breakpoint
ALTER TABLE "upload_sessions" ADD CONSTRAINT "ck_upload_encrypted" CHECK (NOT "upload_sessions"."encrypted" OR "upload_sessions"."intended_chat_id" IS NOT NULL);