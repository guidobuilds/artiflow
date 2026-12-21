import type {
  ShareableBlock,
  ShareableDocument,
  ShareableFrame,
  ShareableScene,
} from "@artiflow/domain/generation-projection";
import { projectMarkdown } from "@artiflow/domain/doc-markdown";
import { withoutPendingBlocks } from "@artiflow/domain/document-export";
import type { SceneAnyDocument } from "@artiflow/domain/scene";
import { validateDocState, type DocDocument } from "@artiflow/domain/doc";
import { parseDocumentFormatVersion } from "@artiflow/domain/doc-readers";
import { pruneShareableDocState } from "./doc.ts";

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
  isShareableDoc,
} from "./model.ts";
import { readGeneration, type GenerationPorts } from "./service.ts";
import { snapshotOf } from "./session-state.ts";

export type GenerationLiveGeneration = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  formatVersion?: 2;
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

export type GenerationLiveDocShareable = {
  kind: "doc";
  formatVersion: 2;
  doc: DocDocument;
  text: string;
  blocks: readonly ShareableBlock[];
};

export type GenerationLiveShareable =
  ({ kind: "doc" } & ShareableDocument) | GenerationLiveDocShareable | ({ kind: "canvas" } & ShareableScene);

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

const shareableOf = (session: GenerationSessionRecord): GenerationLiveShareable | null => {
  if (session.kind === "doc") {
    if (isShareableDoc(session.shareable)) {
      const view = session.shareable;
      const validated = validateDocState({ formatVersion: 2, kind: "doc", doc: view.doc });
      const text = validated.ok ? projectMarkdown(validated.value).markdown : "";
      return { kind: "doc", formatVersion: 2, doc: view.doc, text, blocks: [] };
    }
    const view = session.shareable as ShareableDocument;
    return {
      kind: "doc",
      formatVersion: view.formatVersion,
      text: view.text,
      blocks: view.blocks.map((row: ShareableBlock) => ({ ...row })),
    };
  }
  if (session.kind !== "canvas") return null;
  const view = session.shareable as ShareableScene;
  return {
    kind: "canvas",
    scene: view.scene as SceneAnyDocument,
    frames: view.frames.map((row: ShareableFrame) => ({ ...row })),
  };
};

const publicShareableOf = (session: GenerationSessionRecord): GenerationLiveShareable | null => {
  if (session.kind === "doc") {
    if (isShareableDoc(session.shareable)) {
      const view = session.shareable;
      const validated = validateDocState({ formatVersion: 2, kind: "doc", doc: view.doc });
      const projected = validated.ok ? pruneShareableDocState(view, session.reservations) : view;
      const checked = validateDocState({ formatVersion: 2, kind: "doc", doc: projected.doc });
      const doc = checked.ok ? checked.value.doc : view.doc;
      const text = checked.ok ? projectMarkdown(checked.value).markdown : "";
      return { kind: "doc", formatVersion: 2, doc, text, blocks: [] };
    }
    const view = session.shareable as ShareableDocument;
    const text = withoutPendingBlocks(view.text);
    return {
      kind: "doc",
      formatVersion: view.formatVersion,
      text,
      blocks: view.blocks.filter((row) => row.kind !== "pending").map((row) => ({ ...row })),
    };
  }
  if (session.kind !== "canvas") return null;
  const view = session.shareable as ShareableScene;
  const excluded = new Set(
    session.reservations
      .filter((reservation) => reservation.state !== "completed")
      .map((reservation) => reservation.id),
  );
  const scene = view.scene as SceneAnyDocument;
  const sceneRecord = scene as { frames?: readonly { id?: string }[] };
  const filteredScene =
    excluded.size === 0 || !Array.isArray(sceneRecord.frames)
      ? scene
      : ({
          ...sceneRecord,
          frames: sceneRecord.frames.filter((frame) => frame.id === undefined || !excluded.has(frame.id)),
        } as SceneAnyDocument);
  return {
    kind: "canvas",
    scene: filteredScene,
    frames: view.frames.filter((row) => !excluded.has(row.frameId)).map((row) => ({ ...row })),
  };
};

export const buildGenerationLiveSnapshot = (
  session: GenerationSessionRecord,
  announcement: EditAnnouncementRecord | null = null,
  publicView = false,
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
      ...(snap.formatVersion === undefined ? {} : { formatVersion: snap.formatVersion }),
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
    shareable: publicView ? publicShareableOf(session) : shareableOf(session),
    announcement: announcement === null ? null : liveAnnouncementOf(announcement),
  };
};

export async function readGenerationLiveSnapshot(
  ports: GenerationPorts,
  input: {
    artifactOwnerId: string;
    artifactId: string;
    tabId?: string;
    includeAnnouncement?: boolean;
    publicView?: boolean;
  },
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
  if (session.kind === "doc") {
    if (isShareableDoc(session.shareable)) {
      const view = session.shareable;
      const validated = validateDocState({ formatVersion: 2, kind: "doc", doc: view.doc });
      if (!validated.ok) return generationFailure("error", "generation_shareable_unavailable");
      const snapshot = buildGenerationLiveSnapshot(session, announcement, input.publicView === true);
      if (input.publicView === true) {
        return generationOk({
          ...snapshot,
          generation:
            snapshot.generation === null ? null : { ...snapshot.generation, currentIntent: null, reservations: [] },
        });
      }
      const liveShareable: GenerationLiveDocShareable = {
        kind: "doc",
        formatVersion: 2,
        doc: validated.value.doc,
        text: projectMarkdown(validated.value).markdown,
        blocks: [],
      };
      return generationOk({ ...snapshot, shareable: liveShareable });
    }
    return generationFailure("error", "generation_shareable_unavailable");
  } else {
    if (!("scene" in session.shareable) || !Array.isArray(session.shareable.frames))
      return generationFailure("error", "generation_shareable_unavailable");
    const view = session.shareable;
    if (typeof view.scene !== "object" || view.scene === null)
      return generationFailure("error", "generation_shareable_unavailable");
  }
  const snapshot = buildGenerationLiveSnapshot(session, announcement, input.publicView === true);
  if (input.publicView !== true) return generationOk(snapshot);
  return generationOk({
    ...snapshot,
    generation: snapshot.generation === null ? null : { ...snapshot.generation, currentIntent: null, reservations: [] },
  });
}
