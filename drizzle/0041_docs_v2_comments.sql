ALTER TABLE "artifactComments" DROP CONSTRAINT "artifactComments_anchor_kind_check";--> statement-breakpoint
ALTER TABLE "artifactComments" ADD COLUMN "assigneeId" text;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD COLUMN "mentions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD COLUMN "reactions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD COLUMN "readBy" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD COLUMN "editedAt" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_assigneeId_user_id_fk" FOREIGN KEY ("assigneeId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_mentions_array_check" CHECK (jsonb_typeof("mentions") = 'array');--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_reactions_array_check" CHECK (jsonb_typeof("reactions") = 'array');--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_readBy_array_check" CHECK (jsonb_typeof("readBy") = 'array');--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_reply_assignee_check" CHECK ("parentId" is null or "assigneeId" is null);--> statement-breakpoint
ALTER TABLE "artifactComments" ADD CONSTRAINT "artifactComments_anchor_kind_check" CHECK ("anchor" is null or "anchor" ->> 'kind' in ('text-range', 'doc-v2', 'block', 'element', 'page-point', 'board-point', 'slide-point', 'artboard-point', 'interior-point'));