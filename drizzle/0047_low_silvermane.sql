CREATE TABLE "embedSessionCodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"purpose" text NOT NULL,
	"origin" text NOT NULL,
	"codeHash" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedSessionCodes_codeHash_unique" UNIQUE("codeHash"),
	CONSTRAINT "embedSessionCodes_codeHash_hex_check" CHECK ("codeHash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "embedSessionCodes_purpose_check" CHECK ("purpose" in ('embed'))
);
--> statement-breakpoint
CREATE TABLE "embedSessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"userId" text NOT NULL,
	"purpose" text NOT NULL,
	"origin" text NOT NULL,
	"tokenHash" text NOT NULL,
	"expiresAt" timestamp with time zone NOT NULL,
	"createdAt" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedSessions_tokenHash_unique" UNIQUE("tokenHash"),
	CONSTRAINT "embedSessions_tokenHash_hex_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "embedSessions_purpose_check" CHECK ("purpose" in ('embed'))
);
--> statement-breakpoint
ALTER TABLE "embedSessionCodes" ADD CONSTRAINT "embedSessionCodes_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedSessions" ADD CONSTRAINT "embedSessions_userId_user_id_fk" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "embedSessionCodes_userId_idx" ON "embedSessionCodes" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "embedSessionCodes_expiresAt_idx" ON "embedSessionCodes" USING btree ("expiresAt");--> statement-breakpoint
CREATE INDEX "embedSessions_userId_idx" ON "embedSessions" USING btree ("userId");--> statement-breakpoint
CREATE INDEX "embedSessions_expiresAt_idx" ON "embedSessions" USING btree ("expiresAt");