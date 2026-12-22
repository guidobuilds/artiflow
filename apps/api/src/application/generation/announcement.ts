import { randomUUID } from "node:crypto";

import { acceptsTextOperations, rendersScene } from "@artiflow/domain/kinds";

import { openDraft, type DocumentNotice, type DocumentStore } from "../documents/service.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";
import {
  EDIT_ANNOUNCEMENT_TTL_MS,
  editAnnouncementTargetIsBlock,
  generationFailure,
  generationOk,
  isGenerationKind,
  normalizeGenerationTabId,
  parseEditAnnouncementTarget,
  type EditAnnouncementRecord,
  type EditAnnouncementTarget,
  type GenerationErrorKind,
  type GenerationFailure,
  type GenerationKind,
  type GenerationResult,
} from "./model.ts";
import type { EditAnnouncementStore } from "./store.ts";

export type EditAnnouncementPorts = {
  announcements: EditAnnouncementStore;
  documents: DocumentStore;
  artifactStore: ArtifactStore;
  now?: () => Date;
  newId?: () => string;
};

export type AnnounceArtifactEditInput = {
  ownerId: string;
  artifactId: string;
  tabId?: string;
  kind: string;
  target: unknown;
};

export type AnnounceArtifactEditValue = {
  announcementId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  target: EditAnnouncementTarget;
  createdAt: string;
  expiresAt: string;
};

export const EDIT_UNANNOUNCED_NOTICE: DocumentNotice = { code: "edit_unannounced" };

const documentFailureOf = (failure: { kind: string; reason: string }): GenerationFailure =>
  generationFailure(
    (["validation", "not_found", "conflict", "wrong_kind"].includes(failure.kind)
      ? failure.kind
      : "error") as GenerationErrorKind,
    failure.reason,
  );

const sceneTargetFailure = (
  target: EditAnnouncementTarget,
  scene: { frames?: readonly { id: string }[]; pages?: readonly { id?: string }[] },
): GenerationFailure | null => {
  if (target.kind === "add-frame") {
    if (target.pageId !== undefined) {
      const pages = (scene.pages ?? []).map((page) => page.id).filter((id): id is string => typeof id === "string");
      if (pages.length > 0 && !pages.includes(target.pageId)) return generationFailure("not_found", "unknown_page");
    }
    return null;
  }
  if (target.kind === "edit-frame" || target.kind === "move-frame") {
    const frames = scene.frames ?? [];
    if (!frames.some((frame) => frame.id === target.frameId)) return generationFailure("not_found", "unknown_frame");
  }
  return null;
};

const nodeIdsIn = (node: unknown, into: Set<string>): void => {
  if (typeof node !== "object" || node === null) return;
  const record = node as { attrs?: unknown; content?: unknown };
  if (typeof record.attrs === "object" && record.attrs !== null) {
    const nodeId = (record.attrs as { nodeId?: unknown }).nodeId;
    if (typeof nodeId === "string") into.add(nodeId);
  }
  if (Array.isArray(record.content)) for (const child of record.content) nodeIdsIn(child, into);
};

const blockTargetFailure = async (
  ports: EditAnnouncementPorts,
  artifactId: string,
  tabId: string,
  target: EditAnnouncementTarget,
): Promise<GenerationFailure | null> => {
  if (target.kind !== "replace-block" && target.kind !== "insert-block") return null;
  const opened = await openDraft({
    store: ports.documents,
    artifactStore: ports.artifactStore,
    artifactId,
    tabId,
    ...(ports.now === undefined ? {} : { now: ports.now() }),
  });
  if (!opened.ok) return documentFailureOf(opened);
  if (!("doc" in opened.value)) return generationFailure("validation", "version_mismatch");
  const doc = (opened.value.doc as { doc?: unknown }).doc;
  const live = new Set<string>();
  nodeIdsIn(doc, live);
  if (target.kind === "replace-block" && !live.has(target.blockId))
    return generationFailure("not_found", "unknown_block");
  if (target.kind === "insert-block" && target.afterBlockId !== undefined && !live.has(target.afterBlockId))
    return generationFailure("not_found", "unknown_block");
  return null;
};

export const announcementViewOf = (record: EditAnnouncementRecord): AnnounceArtifactEditValue => ({
  announcementId: record.announcementId,
  artifactId: record.artifactId,
  tabId: record.tabId,
  kind: record.kind,
  target: record.target,
  createdAt: record.createdAt.toISOString(),
  expiresAt: record.expiresAt.toISOString(),
});

export async function readActiveEditAnnouncement(
  store: EditAnnouncementStore,
  input: { ownerId: string; artifactId: string; tabId: string; now: Date },
): Promise<EditAnnouncementRecord | null> {
  const record = await store.read({
    ownerId: input.ownerId,
    artifactId: input.artifactId,
    tabId: input.tabId,
  });
  if (record === null) return null;
  if (!isGenerationKind(record.kind)) return null;
  if (record.expiresAt.getTime() <= input.now.getTime()) {
    await store.clear({
      ownerId: input.ownerId,
      artifactId: input.artifactId,
      tabId: input.tabId,
      announcementId: record.announcementId,
    });
    return null;
  }
  return record;
}

export async function clearEditAnnouncement(
  store: EditAnnouncementStore,
  input: { ownerId: string; artifactId: string; tabId: string; announcementId?: string },
): Promise<void> {
  await store.clear({
    ownerId: input.ownerId,
    artifactId: input.artifactId,
    tabId: input.tabId,
    ...(input.announcementId === undefined ? {} : { announcementId: input.announcementId }),
  });
}

export async function announceArtifactEdit(
  ports: EditAnnouncementPorts,
  input: AnnounceArtifactEditInput,
): Promise<GenerationResult<EditAnnouncementRecord>> {
  if (typeof input?.ownerId !== "string" || input.ownerId.length === 0)
    return generationFailure("validation", "owner_id_required");
  if (typeof input.artifactId !== "string" || input.artifactId.length === 0)
    return generationFailure("validation", "artifact_id_required");
  const tabId = normalizeGenerationTabId(input.tabId);
  if (!tabId.ok) return tabId;
  const target = parseEditAnnouncementTarget(input.target);
  if (!target.ok) return target;
  const blockTarget = editAnnouncementTargetIsBlock(target.value);
  if (blockTarget && !acceptsTextOperations(input.kind))
    return generationFailure("wrong_kind", "artifact_kind_cannot_announce_block_edit");
  if (!blockTarget && !rendersScene(input.kind))
    return generationFailure("wrong_kind", "artifact_kind_cannot_announce_frame_edit");
  const genKind: GenerationKind = blockTarget ? "doc" : "canvas";
  if (blockTarget) {
    const failure = await blockTargetFailure(ports, input.artifactId, tabId.value, target.value);
    if (failure !== null) return failure;
  } else {
    const opened = await openDraft({
      store: ports.documents,
      artifactStore: ports.artifactStore,
      artifactId: input.artifactId,
      tabId: tabId.value,
      ...(ports.now === undefined ? {} : { now: ports.now() }),
    });
    if (!opened.ok) return documentFailureOf(opened);
    if ("doc" in opened.value) return generationFailure("validation", "version_mismatch");
    const scene = opened.value.scene;
    if (scene === null) return generationFailure("error", "draft_state_invalid");
    const failure = sceneTargetFailure(
      target.value,
      scene as { frames?: readonly { id: string }[]; pages?: readonly { id?: string }[] },
    );
    if (failure !== null) return failure;
  }
  const now = ports.now?.() ?? new Date();
  const newId = ports.newId ?? randomUUID;
  const record: EditAnnouncementRecord = {
    announcementId: `ann_${newId().replaceAll("-", "").slice(0, 16)}`,
    artifactId: input.artifactId,
    ownerId: input.ownerId,
    tabId: tabId.value,
    kind: genKind,
    target: target.value,
    createdAt: now,
    expiresAt: new Date(now.getTime() + EDIT_ANNOUNCEMENT_TTL_MS),
  };
  const stored = await ports.announcements.write({ record, now });
  return generationOk(stored);
}
