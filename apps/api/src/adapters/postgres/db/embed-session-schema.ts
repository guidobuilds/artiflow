import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { user } from "./schema.ts";

const date = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const hexSha256 = (column: string) => sql`${sql.identifier(column)} ~ '^[0-9a-f]{64}$'`;

export const EMBED_SESSION_PURPOSES = ["embed"] as const;
export const EMBED_SESSION_PURPOSE = EMBED_SESSION_PURPOSES[0];

export const embedSessionCodes = pgTable(
  "embedSessionCodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    origin: text("origin").notNull(),
    codeHash: text("codeHash").notNull().unique(),
    expiresAt: date("expiresAt").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("embedSessionCodes_userId_idx").on(table.userId),
    index("embedSessionCodes_expiresAt_idx").on(table.expiresAt),
    check("embedSessionCodes_codeHash_hex_check", hexSha256("codeHash")),
    check(
      "embedSessionCodes_purpose_check",
      sql`${sql.identifier("purpose")} in (${sql.raw(EMBED_SESSION_PURPOSES.map((purpose) => `'${purpose}'`).join(", "))})`,
    ),
  ],
);

export const embedSessions = pgTable(
  "embedSessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("userId")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(),
    origin: text("origin").notNull(),
    tokenHash: text("tokenHash").notNull().unique(),
    expiresAt: date("expiresAt").notNull(),
    createdAt: date("createdAt").notNull().defaultNow(),
  },
  (table) => [
    index("embedSessions_userId_idx").on(table.userId),
    index("embedSessions_expiresAt_idx").on(table.expiresAt),
    check("embedSessions_tokenHash_hex_check", hexSha256("tokenHash")),
    check(
      "embedSessions_purpose_check",
      sql`${sql.identifier("purpose")} in (${sql.raw(EMBED_SESSION_PURPOSES.map((purpose) => `'${purpose}'`).join(", "))})`,
    ),
  ],
);
