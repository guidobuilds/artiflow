import { and, eq } from "drizzle-orm";

import type {
  EditAnnouncementRecord,
  EditAnnouncementTarget,
  GenerationKind,
} from "../../application/generation/model.ts";
import type { EditAnnouncementStore } from "../../application/generation/store.ts";
import { artifactEditAnnouncements } from "./db/artifact-schema.ts";
import type { Database } from "./db/client.ts";

const COLUMNS = {
  id: artifactEditAnnouncements.id,
  artifactId: artifactEditAnnouncements.artifactId,
  ownerId: artifactEditAnnouncements.ownerId,
  tabId: artifactEditAnnouncements.tabId,
  kind: artifactEditAnnouncements.kind,
  target: artifactEditAnnouncements.target,
  createdAt: artifactEditAnnouncements.createdAt,
  expiresAt: artifactEditAnnouncements.expiresAt,
};

type AnnouncementRow = {
  id: string;
  artifactId: string;
  ownerId: string;
  tabId: string;
  kind: string;
  target: unknown;
  createdAt: Date;
  expiresAt: Date;
};

const recordOf = (row: AnnouncementRow): EditAnnouncementRecord => ({
  announcementId: row.id,
  artifactId: row.artifactId,
  ownerId: row.ownerId,
  tabId: row.tabId,
  kind: row.kind as GenerationKind,
  target: row.target as EditAnnouncementTarget,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
});

export function drizzleEditAnnouncementStore(database: Database): EditAnnouncementStore {
  const db = database.db;
  return {
    async write(input) {
      const record = input.record;
      const rows = await db
        .insert(artifactEditAnnouncements)
        .values({
          id: record.announcementId,
          artifactId: record.artifactId,
          ownerId: record.ownerId,
          tabId: record.tabId,
          kind: record.kind,
          target: record.target,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
        })
        .onConflictDoUpdate({
          target: [artifactEditAnnouncements.artifactId, artifactEditAnnouncements.tabId],
          set: {
            id: record.announcementId,
            ownerId: record.ownerId,
            kind: record.kind,
            target: record.target,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
          },
        })
        .returning(COLUMNS);
      const row = rows[0];
      return row === undefined ? record : recordOf(row as AnnouncementRow);
    },
    async read(input) {
      const rows = await db
        .select(COLUMNS)
        .from(artifactEditAnnouncements)
        .where(
          and(
            eq(artifactEditAnnouncements.artifactId, input.artifactId),
            eq(artifactEditAnnouncements.tabId, input.tabId),
            eq(artifactEditAnnouncements.ownerId, input.ownerId),
          ),
        )
        .limit(1);
      const row = rows[0];
      return row === undefined ? null : recordOf(row as AnnouncementRow);
    },
    async clear(input) {
      await db
        .delete(artifactEditAnnouncements)
        .where(
          and(
            eq(artifactEditAnnouncements.artifactId, input.artifactId),
            eq(artifactEditAnnouncements.tabId, input.tabId),
            eq(artifactEditAnnouncements.ownerId, input.ownerId),
            ...(input.announcementId === undefined ? [] : [eq(artifactEditAnnouncements.id, input.announcementId)]),
          ),
        );
    },
  };
}
