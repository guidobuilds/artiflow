import type {
  ShareableBlock,
  ShareableDocument,
  ShareableFrame,
  ShareableScene,
} from "@artiflow/domain/generation-projection";
import type { SceneAnyDocument } from "@artiflow/domain/scene";
import { parseDocumentFormatVersion } from "@artiflow/domain/doc-readers";

import { readActiveEditAnnouncement } from "./announcement.ts";
import {
  generationFailure,
  generationOk,
  normalizeGenerationTabId,
  type EditAnnouncementRecord,
  type EditAnnouncementTarget,
  type GenerationActivity,
  type GenerationCurrentIntent,
  type GenerationKind,
  type GenerationReservation,
  type GenerationResult,
  type GenerationSessionRecord,
  type GenerationStatus,
} from "./model.ts";
import { readGeneration, type GenerationPorts } from "./service.ts";
import { snapshotOf } from "./session-state.ts";

export type GenerationLiveGeneration = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  title: string | null;
  status: GenerationStatus;
  activity: GenerationActivity;
  currentIntent: GenerationCurrentIntent | null;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly GenerationReservation[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
};

export type GenerationLiveAnnouncement = {
  announcementId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  target: EditAnnouncementTarget;
  createdAt: string;
  expiresAt: string;
};

export type GenerationLiveShareable =
  ({ kind: "markdown" } & ShareableDocument) | ({ kind: "canvas" } & ShareableScene);

export type GenerationLiveSnapshot = {
  progressSeq: number;
  shareableSeq: number;
  generation: GenerationLiveGeneration | null;
  shareable: GenerationLiveShareable | null;
  announcement?: GenerationLiveAnnouncement | null;
};

export const liveAnnouncementOf = (record: EditAnnouncementRecord): GenerationLiveAnnouncement => ({
  announcementId: record.announcementId,
  artifactId: record.artifactId,
  tabId: record.tabId,
  kind: record.kind,
  target: record.target,
  createdAt: record.createdAt.toISOString(),
  expiresAt: record.expiresAt.toISOString(),
});

export const emptyGenerationLiveSnapshot = (): GenerationLiveSnapshot => ({
  progressSeq: 0,
  shareableSeq: 0,
  generation: null,
  shareable: null,
  announcement: null,
});

const shareableOf = (session: GenerationSessionRecord): GenerationLiveShareable => {
  if (session.kind === "markdown") {
    const view = session.shareable as ShareableDocument;
    return {
      kind: "markdown",
      formatVersion: view.formatVersion,
      text: view.text,
      blocks: view.blocks.map((row: ShareableBlock) => ({ ...row })),
    };
  }
  const view = session.shareable as ShareableScene;
  return {
    kind: "canvas",
    scene: view.scene as SceneAnyDocument,
    frames: view.frames.map((row: ShareableFrame) => ({ ...row })),
  };
};

export const buildGenerationLiveSnapshot = (
  session: GenerationSessionRecord,
  announcement: EditAnnouncementRecord | null = null,
): GenerationLiveSnapshot => {
  const snap = snapshotOf(session);
  return {
    progressSeq: snap.progressSeq,
    shareableSeq: snap.shareableSeq,
    generation: {
      sessionId: snap.sessionId,
      artifactId: snap.artifactId,
      tabId: snap.tabId,
      kind: snap.kind,
      title: snap.title,
      status: snap.status,
      activity: snap.activity,
      currentIntent: snap.currentIntent,
      progressSeq: snap.progressSeq,
      shareableSeq: snap.shareableSeq,
      reservations: snap.reservations,
      createdAt: snap.createdAt,
      updatedAt: snap.updatedAt,
      lastActivityAt: snap.lastActivityAt,
      closedAt: snap.closedAt,
    },
    shareable: shareableOf(session),
    announcement: announcement === null ? null : liveAnnouncementOf(announcement),
  };
};

export async function readGenerationLiveSnapshot(
  ports: GenerationPorts,
  input: { artifactOwnerId: string; artifactId: string; tabId?: string; includeAnnouncement?: boolean },
): Promise<GenerationResult<GenerationLiveSnapshot>> {
  const tabId = normalizeGenerationTabId(input.tabId);
  if (!tabId.ok) return tabId;
  const now = ports.now?.() ?? new Date();
  const announcement =
    input.includeAnnouncement === true && ports.announcements !== undefined
      ? await readActiveEditAnnouncement(ports.announcements, {
          ownerId: input.artifactOwnerId,
          artifactId: input.artifactId,
          tabId: tabId.value,
          now,
        })
      : null;
  const read = await readGeneration(ports, {
    ownerId: input.artifactOwnerId,
    target: { artifactId: input.artifactId, tabId: tabId.value },
  });
  if (!read.ok) {
    if (read.kind === "not_found" && announcement !== null)
      return generationOk({
        progressSeq: 0,
        shareableSeq: 0,
        generation: null,
        shareable: null,
        announcement: liveAnnouncementOf(announcement),
      });
    return read;
  }
  const session = await ports.store.readSession({
    lookup: { artifactId: input.artifactId, tabId: tabId.value },
    ownerId: input.artifactOwnerId,
  });
  if (session === null) {
    if (announcement !== null)
      return generationOk({
        progressSeq: 0,
        shareableSeq: 0,
        generation: null,
        shareable: null,
        announcement: liveAnnouncementOf(announcement),
      });
    return generationFailure("not_found", "generation_not_found");
  }
  if (session.kind === "markdown") {
    if (!("text" in session.shareable) || !Array.isArray(session.shareable.blocks))
      return generationFailure("error", "generation_shareable_unavailable");
    const view = session.shareable;
    if (typeof view.formatVersion !== "number" || typeof view.text !== "string")
      return generationFailure("error", "generation_shareable_unavailable");
    const parsedVersion = parseDocumentFormatVersion(view.formatVersion);
    if (!parsedVersion.ok) return generationFailure("validation", "unsupported_document_version");
    if (parsedVersion.value !== 1) return generationFailure("validation", "version_mismatch");
  } else {
    if (!("scene" in session.shareable) || !Array.isArray(session.shareable.frames))
      return generationFailure("error", "generation_shareable_unavailable");
    const view = session.shareable;
    if (typeof view.scene !== "object" || view.scene === null)
      return generationFailure("error", "generation_shareable_unavailable");
  }
  return generationOk(buildGenerationLiveSnapshot(session, announcement));
}
