import type { SceneArtboardState } from "@artiflow/domain/scene-handlers";
import type { ArtboardOpRejection } from "@artiflow/domain/artboard-edits";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";

import type {
  DocumentAuthorKind,
  DocumentNotice,
  DocumentStore,
  FrameHtmlChange,
  PublishState,
} from "../documents/service.ts";
import type { GenerationDeliveryBlock } from "../generation/batch-protocol.ts";
import type { GenerationDeliveryGeneration } from "../generation/scene-delivery.ts";
import type { EditAnnouncementStore, GenerationStore } from "../generation/store.ts";
import type { ArtifactStore } from "../storage/artifact-store.ts";

export type SceneFailure = {
  ok: false;
  kind: string;
  reason: string;
  artifactKind?: string;
  currentSeq?: number;
  opIndex?: number;
  currentHtmlDigest?: string;
  artboard?: ArtboardOpRejection;
  reservationId?: string;
  unavailable?: readonly { reservationId: string; reason: string }[];
  remaining?: readonly string[];
  generation?: unknown;
  replayed?: boolean;
  retryable?: boolean;
  currentProgressSeq?: number;
  status?: string;
  projection?: unknown;
};
export type SceneResult<T> = { ok: true; value: T } | SceneFailure;

export type SceneRevisionQuery = { ownerId: string; artifactId: string; revisionId?: string };
export type SceneRevision = {
  id: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  deletedAt: Date | null;
  kind: string;
  title: string | null;
};

export type SceneArtifactQuery = { ownerId: string; artifactId: string };
export type SceneOwnedArtifact = { kind: string; deletedAt: Date | null };

export type SceneSharedSourceQuery = { viewerId: string; artifactId: string; revisionId: string };
export type SceneSharedSource = {
  artifactId: string;
  kind: string;
  deletedAt: Date | null;
  revisionId: string | null;
  revisionNumber: number | null;
};

export type SceneSharedRevision = { revisionId: string; revisionNumber: number; kind: string };

export type SceneDraft = {
  artifactId: string;
  kind: string;
  seq: number;
  publishedSeq: number;
  text: string;
};

export type SceneApplyInput = {
  artifactId: string;
  ownerId: string;
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
  generation?: GenerationDeliveryBlock;
};
export type SceneApplied = {
  artifactId: string;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: PublishState;
  publishFailure: string | null;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames: FrameHtmlChange[];
  notices?: readonly DocumentNotice[];
  stored?: boolean;
  generation?: GenerationDeliveryGeneration;
};

export type SceneArtboardRef = { artifactId: string; revisionId: string };

export type SceneAssetInput = { artifactId: string; contentType: string; bytes: Uint8Array };
export type SceneAssetStored = { sha256: string; sizeBytes: number; contentType: string };
export type SceneAssetFailure = { ok: false; kind: string; reason: string; maxBytes?: number };
export type SceneAssetOutcome = { ok: true; value: SceneAssetStored } | SceneAssetFailure;

export type ScenePorts = {
  readRevision: (query: SceneRevisionQuery) => Promise<SceneRevision | null>;
  ownedArtifact: (query: SceneArtifactQuery) => Promise<SceneResult<SceneOwnedArtifact>>;
  sharedSource: (query: SceneSharedSourceQuery) => Promise<SceneSharedSource | null>;
  currentSharedRevision: (query: { viewerId: string; artifactId: string }) => Promise<SceneSharedRevision | null>;
  storeAsset: (input: SceneAssetInput) => Promise<SceneAssetOutcome>;
  documents: DocumentStore;
  artifactStore: ArtifactStore;
  generation?: GenerationStore;
  announcements?: EditAnnouncementStore;
};

export type SceneUseCase = {
  selectReadRevision: (ownerId: string, artifactId: string, revisionId?: string) => Promise<SceneRevision | null>;
  readDraft: (ownerId: string, artifactId: string, tabId?: string) => Promise<SceneResult<SceneDraft>>;
  deliverScene: (input: SceneApplyInput) => Promise<SceneResult<SceneApplied>>;
  artboardStates: (viewerId: string, refs: readonly SceneArtboardRef[]) => Promise<SceneArtboardState[]>;
  uploadAsset: (input: SceneAssetInput & { ownerId: string }) => Promise<SceneAssetOutcome>;
};

export type SceneReadPorts = Pick<SceneUseCase, "selectReadRevision" | "readDraft" | "artboardStates">;
