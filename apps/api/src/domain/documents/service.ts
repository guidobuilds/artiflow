import { createHash, randomBytes, randomUUID } from "node:crypto";

import { eq, and, desc, gt, inArray, isNull, lte, sql } from "drizzle-orm";

import type { AppDb, Database } from "../../adapters/postgres/db/client.ts";
import {
  DOCUMENT_AUTHOR_KINDS,
  DOCUMENT_FORMAT_VERSION,
  DOCUMENT_SUGGESTION_STATUSES,
  artifacts,
  artifactRevisions,
  documentBlocks as documentBlockRows,
  documentDrafts,
  documentOperations,
  documentSuggestionOps as documentSuggestionRows,
  documentSuggestions,
  documentTabs,
} from "../../adapters/postgres/db/artifact-schema.ts";
import type { Storage } from "../../adapters/storage/client.ts";
import {
  deleteRevisionBytes,
  getRevisionBytes,
  newRevisionStorageKey,
  putRevisionBytes,
  type StorageErrorKind,
} from "../../adapters/storage/s3.ts";
import {
  applyDocumentOperations,
  canonicalBytes,
  documentBlocks as documentBlocksFromText,
  documentOperationEdits,
  indexBlocks,
  type DocumentOperation,
  type NearestBlock,
  type OperationRefusal,
  type ResolvedBlockEdit,
} from "@artiflow/domain/document-operations";
import {
  PENDING_KIND,
  reconcileBlocks,
  type BlockHints,
  type IndexedBlockKind,
  type StableBlock,
} from "@artiflow/domain/document-blocks";
import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  readScene,
  sceneBlockIndex,
  sceneBytes,
  validateScene,
  validateSceneV2,
  type Scene,
  type SceneV2,
} from "@artiflow/domain/scene";
import {
  applySceneOperations,
  type SceneNodeBox,
  type SceneOperation,
  type SceneViolation,
} from "@artiflow/domain/scene-operations";
import { COMMENT_MAIN_TAB } from "@artiflow/domain/comment-tabs";
import { decodeMarkdownText } from "@artiflow/domain/markdown";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import type { ArtboardOpRejection } from "@artiflow/domain/artboard-edits";
import { rendersScene } from "@artiflow/domain/kinds";
import { anchoredComments, setCommentAnchor } from "../../adapters/postgres/comments-repo.ts";
import { blockAnchorUpgradesOf } from "../comments/block-anchors.ts";

export const FREEZE_OPERATION_THRESHOLD = 100;
export const FREEZE_INTERVAL_MS = 600_000;
export const MAIN_TAB_ID = COMMENT_MAIN_TAB;
const TAB_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export const isTabId = (value: unknown): value is string => typeof value === "string" && TAB_ID.test(value);

export type DocumentAuthorKind = (typeof DOCUMENT_AUTHOR_KINDS)[number];

export type DocumentErrorKind =
  | "validation"
  | "not_found"
  | "concurrent_edit"
  | "operation_rejected"
  | "nothing_to_publish"
  | "migration"
  | "storage"
  | "error";

export type DocumentFailure = {
  ok: false;
  kind: DocumentErrorKind;
  reason: string;
  currentSeq?: number;
  opIndex?: number;
  frameId?: string;
  blockId?: string;
  currentHash?: string;
  currentRev?: number;
  nearest?: NearestBlock[];
  currentHtmlDigest?: string;
  artboard?: ArtboardOpRejection;
};
export type DocumentResult<T> = { ok: true; value: T } | DocumentFailure;

export type DocumentOperationsBatch = DocumentOperation[] | SceneOperation[];
export type DraftTextContent = { formatVersion: number; text: string };
export type DraftSceneContent = { formatVersion: number; scene: Scene | SceneV2 };
export type DocumentDraftContent = DraftTextContent | DraftSceneContent;

export type ArtifactDocumentState = {
  artifactId: string;
  kind?: string;
  publishedSeq: number;
  currentRevisionId: string | null;
  revisionCount: number;
  latestSnapshot: {
    storageKey: string;
    sha256: string;
    formatVersion: number;
    createdAt: Date;
  } | null;
};

export type DraftRecord = {
  artifactId: string;
  tabId?: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  updatedByUserId: string | null;
  updatedAt: Date;
};

export type OperationRecord = {
  artifactId: string;
  tabId?: string;
  seq: number;
  baseSeq: number;
  authorKind: DocumentAuthorKind;
  authorId: string;
  ops: DocumentOperationsBatch;
  result: "applied" | "rejected";
  idempotencyKey: string;
  payloadDigest?: string | null;
  createdAt: Date;
};

export type SnapshotRecord = {
  artifactId: string;
  tabId?: string;
  formatVersion: number;
  seqFrom: number;
  seqTo: number;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  blockIndex: unknown;
  createdAt: Date;
};

export type CommitSnapshotOutcome = {
  committed: boolean;
  revisionId: string | null;
  revisionNumber: number | null;
};

export type TabRecord = {
  artifactId: string;
  tabId: string;
  name: string;
  position: number;
  publishedSeq: number;
  currentRevisionId: string | null;
};

export type InsertTabInput = { tab: TabRecord };

export type BlockRecord = {
  artifactId: string;
  tabId?: string;
  blockId: string;
  kind: IndexedBlockKind;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
  seq: number;
  rev: number;
  meta?: BlockMeta | null;
  deletedAt: Date | null;
};

export type BlockMeta = { intent: string };

export type DocumentNotice = { code: string; ids?: string[] };

export type InsertBlocksInput = {
  artifactId: string;
  tabId?: string;
  blocks: readonly BlockRecord[];
  expectedSeq: number;
};

export type DocumentStore = {
  readArtifact(artifactId: string): Promise<ArtifactDocumentState | null>;
  readTabs?(artifactId: string): Promise<TabRecord[]>;
  insertTab?(input: InsertTabInput): Promise<{ inserted: boolean }>;
  renameTab?(input: { artifactId: string; tabId: string; name: string }): Promise<boolean>;
  reorderTabs?(input: { artifactId: string; tabs: readonly { tabId: string; position: number }[] }): Promise<boolean>;
  deleteTab?(input: { artifactId: string; tabId: string }): Promise<{ deleted: boolean; storageKeys: string[] }>;
  readDraft(artifactId: string, tabId?: string): Promise<DraftRecord | null>;
  insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord>;
  readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null>;
  readBlocks?(artifactId: string, tabId?: string): Promise<BlockRecord[]>;
  insertBlocks?(input: InsertBlocksInput): Promise<{ inserted: boolean }>;
  reanchorComments?(input: {
    artifactId: string;
    tabId: string;
    text: string;
    blocks: readonly BlockRecord[];
  }): Promise<void>;
  readSnapshotAtOrBefore(artifactId: string, seq: number, tabId?: string): Promise<SnapshotAtSeq | null>;
  readAppliedOperations(
    artifactId: string,
    afterSeq: number,
    toSeq: number,
    tabId?: string,
  ): Promise<OperationRecord[]>;
  commitOperation(input: {
    operation: OperationRecord;
    draft: DraftRecord | null;
    blocks?: readonly BlockRecord[];
  }): Promise<{ committed: boolean }>;
  commitSnapshot(input: {
    revision: SnapshotRecord;
    expectedPublishedSeq: number;
    expectedDraftSeq: number;
    operation?: OperationRecord;
    draft?: DraftRecord;
  }): Promise<CommitSnapshotOutcome>;
  readSuggestions?(artifactId: string, status?: SuggestionStatus, tabId?: string): Promise<ListedSuggestion[]>;
  readSuggestion?(suggestionId: string): Promise<ListedSuggestion | null>;
  insertSuggestion?(input: {
    suggestion: SuggestionRecord;
    ops: readonly SuggestionOpRecord[];
  }): Promise<{ inserted: boolean }>;
  decideSuggestion?(input: {
    suggestionId: string;
    status: SuggestionStatus;
    decidedBy: string;
    decidedAt: Date;
  }): Promise<boolean>;
};

export type OpenedDraft = {
  artifactId: string;
  seq: number;
  publishedSeq: number;
  formatVersion: number;
  kind: string;
  text: string;
  scene: Scene | SceneV2 | null;
};

export type SnapshotAtSeq = {
  seqTo: number;
  storageKey: string;
  sha256: string;
  formatVersion: number;
  createdAt?: Date;
};
export type AppliedOperations = {
  artifactId: string;
  seq: number;
  applied: number;
  replayed: boolean;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  blocks: ChangedBlock[];
  deletedBlocks: string[];
  notices: DocumentNotice[];
};
export type PublishState = "published" | "pending" | "failed";

export type SuggestionStatus = (typeof DOCUMENT_SUGGESTION_STATUSES)[number];

export type SuggestionRecord = {
  id: string;
  artifactId: string;
  tabId?: string;
  baseSeq: number;
  baseRev: number;
  authorKind: DocumentAuthorKind;
  authorId: string;
  status: SuggestionStatus;
  asOf: string;
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
};

export type SuggestionOpRecord = {
  suggestionId: string;
  opIndex: number;
  blockId: string;
  ifHash: string;
  op: SuggestionOperation;
};

export type ListedSuggestion = SuggestionRecord & { ops: SuggestionOpRecord[] };

export type Suggested = {
  suggestionId: string;
  status: SuggestionStatus;
  members: string[];
  asOf: string;
  createdAt: Date;
};

export type SuggestionVerdict = "accept" | "reject" | "withdraw";

export type DecidedSuggestion = {
  suggestionId: string;
  status: SuggestionStatus;
  applied: AppliedOperations | null;
};

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null) ?? "null";
};

export const operationDigest = (ops: unknown): string =>
  createHash("sha256").update(stableJson(ops), "utf8").digest("hex");
export type AppliedAndFrozen = AppliedOperations & {
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: PublishState;
  publishFailure: string | null;
};
export type FreezeOutcome = {
  artifactId: string;
  frozen: boolean;
  publishedSeq: number;
  seq: number;
  seqFrom: number | null;
  revisionId: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  publish: PublishState;
};

export type OpenDraftInput = {
  store: DocumentStore;
  storage: Storage;
  artifactId: string;
  tabId?: string;
  now?: Date;
};

export type ApplyOperationsInput = OpenDraftInput & {
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: DocumentOperationsBatch;
  payloadFingerprint?: string;
  notify?: boolean;
};

export type AppliedOperationsEvent = {
  artifactId: string;
  tabId: string;
  seq: number;
  baseSeq: number;
  authorKind: DocumentAuthorKind;
  authorId: string;
};

const appliedListeners = new Set<(event: AppliedOperationsEvent) => void>();

export function onOperationsApplied(listener: (event: AppliedOperationsEvent) => void): () => void {
  appliedListeners.add(listener);
  return () => {
    appliedListeners.delete(listener);
  };
}

function announceApplied(event: AppliedOperationsEvent): void {
  for (const listener of Array.from(appliedListeners)) {
    try {
      listener(event);
    } catch (error) {
      console.error(`[documents] applied listener failed: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  }
}

export type FreezeInput = OpenDraftInput & { force?: boolean };

export type ApplyOperationsAndFreezeInput = ApplyOperationsInput & { publishNow?: boolean };

export type TextAtInput = OpenDraftInput & { seq: number };

export type RestoreDocumentInput = OpenDraftInput & {
  authorKind: DocumentAuthorKind;
  authorId: string;
  idempotencyKey: string;
  text?: string;
  scene?: Scene | SceneV2;
};

export type RestoredDocument = {
  artifactId: string;
  seq: number;
  publishedSeq: number;
  seqFrom: number;
  seqTo: number;
  revisionId: string;
  revisionNumber: number;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
};

const ok = <T>(value: T): DocumentResult<T> => ({ ok: true, value });
const fail = (
  kind: DocumentErrorKind,
  reason: string,
  extra: {
    currentSeq?: number;
    opIndex?: number;
    blockId?: string;
    currentHash?: string;
    currentRev?: number;
    nearest?: NearestBlock[];
  } = {},
): DocumentFailure => ({ ok: false, kind, reason, ...extra });
const isIdentifier = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const storageKind = (kind: StorageErrorKind): DocumentErrorKind =>
  kind === "not_found" ? "not_found" : kind === "validation" ? "validation" : "storage";

const isSceneContent = (content: DocumentDraftContent): content is DraftSceneContent => "scene" in content;
const kindOf = (artifact: ArtifactDocumentState): string => artifact.kind ?? "markdown";

const tabIdOf = (input: { tabId?: string }): string => input.tabId ?? MAIN_TAB_ID;

type TabDocumentState = {
  tabId: string;
  publishedSeq: number;
  currentRevisionId: string | null;
  latestSnapshot: ArtifactDocumentState["latestSnapshot"];
};

const UNKNOWN_REVISION_CREATED_AT = new Date(0);

const artifactTabState = (artifact: ArtifactDocumentState, tabId: string): TabDocumentState => ({
  tabId,
  publishedSeq: artifact.publishedSeq,
  currentRevisionId: artifact.currentRevisionId,
  latestSnapshot: artifact.latestSnapshot,
});

async function tabStateFrom(input: {
  store: DocumentStore;
  artifact: ArtifactDocumentState;
  tab: TabRecord;
}): Promise<TabDocumentState> {
  const { store, artifact, tab } = input;
  if (tab.tabId === MAIN_TAB_ID) return artifactTabState(artifact, tab.tabId);
  const snapshot =
    tab.publishedSeq > 0 ? await store.readSnapshotAtOrBefore(artifact.artifactId, tab.publishedSeq, tab.tabId) : null;
  return {
    tabId: tab.tabId,
    publishedSeq: tab.publishedSeq,
    currentRevisionId: tab.currentRevisionId,
    latestSnapshot:
      snapshot === null
        ? null
        : {
            storageKey: snapshot.storageKey,
            sha256: snapshot.sha256,
            formatVersion: snapshot.formatVersion,
            createdAt: snapshot.createdAt ?? artifact.latestSnapshot?.createdAt ?? UNKNOWN_REVISION_CREATED_AT,
          },
  };
}

async function ensureTab(input: {
  store: DocumentStore;
  artifact: ArtifactDocumentState;
  tabId: string;
}): Promise<DocumentResult<TabDocumentState>> {
  const { store, artifact, tabId } = input;
  if (!isTabId(tabId)) return fail("validation", "tab_id_invalid");
  const known = ((await store.readTabs?.(artifact.artifactId)) ?? []).find((tab) => tab.tabId === tabId);
  if (known !== undefined) return ok(await tabStateFrom({ store, artifact, tab: known }));
  if (tabId !== MAIN_TAB_ID) return fail("validation", "unknown_tab");
  if (store.insertTab === undefined) return ok(artifactTabState(artifact, tabId));
  const inserted = await store.insertTab({
    tab: {
      artifactId: artifact.artifactId,
      tabId: MAIN_TAB_ID,
      name: "Main",
      position: 0,
      publishedSeq: artifact.publishedSeq,
      currentRevisionId: artifact.currentRevisionId,
    },
  });
  if (inserted.inserted) return ok(artifactTabState(artifact, tabId));
  const raced = ((await store.readTabs?.(artifact.artifactId)) ?? []).find((tab) => tab.tabId === tabId);
  return raced === undefined
    ? fail("concurrent_edit", "tab_insert_raced")
    : ok(await tabStateFrom({ store, artifact, tab: raced }));
}

async function publishedSeqOf(input: { store: DocumentStore; artifactId: string; tabId: string }): Promise<number> {
  const { store, artifactId, tabId } = input;
  if (tabId !== MAIN_TAB_ID) {
    const tab = ((await store.readTabs?.(artifactId)) ?? []).find((row) => row.tabId === tabId);
    if (tab !== undefined) return tab.publishedSeq;
  }
  const artifact = await store.readArtifact(artifactId);
  return artifact?.publishedSeq ?? 0;
}

export const TAB_NAME_MAX = 120;

export type CreateTabInput = {
  store: DocumentStore;
  artifactId: string;
  tabId: string;
  name: string;
  position?: number;
  now?: Date;
};

export type RenameTabInput = { store: DocumentStore; artifactId: string; tabId: string; name: string };

export type ReorderTabsInput = { store: DocumentStore; artifactId: string; tabIds: readonly string[] };

export type DeleteTabInput = {
  store: DocumentStore;
  storage: Storage;
  artifactId: string;
  tabId: string;
};

export type DeletedTab = { artifactId: string; tabId: string; droppedRevisions: string[] };

const tabsOf = async (store: DocumentStore, artifactId: string): Promise<TabRecord[]> =>
  [...((await store.readTabs?.(artifactId)) ?? [])].sort(
    (left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId),
  );

const tabNameOf = (value: unknown): DocumentResult<string> => {
  const name = typeof value === "string" ? value.trim() : "";
  return name.length === 0 || name.length > TAB_NAME_MAX ? fail("validation", "tab_name_invalid") : ok(name);
};

export async function createTab(input: CreateTabInput): Promise<DocumentResult<TabRecord>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isTabId(input.tabId)) return fail("validation", "tab_id_invalid");
  const name = tabNameOf(input.name);
  if (!name.ok) return name;
  if (store.insertTab === undefined) return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  if (kindOf(artifact) !== "markdown") return fail("validation", "wrong_kind");
  const tabs = await tabsOf(store, artifactId);
  if (tabs.some((tab) => tab.tabId === input.tabId)) return fail("validation", "tab_exists");
  const position = input.position ?? (tabs.at(-1)?.position ?? -1) + 1;
  if (!Number.isSafeInteger(position) || position < 0) return fail("validation", "tab_position_invalid");
  const tab: TabRecord = {
    artifactId,
    tabId: input.tabId,
    name: name.value,
    position,
    publishedSeq: 0,
    currentRevisionId: null,
  };
  const inserted = await store.insertTab({ tab });
  if (!inserted.inserted) return fail("concurrent_edit", "tab_insert_raced");
  await store.insertDraftIfAbsent({
    artifactId,
    tabId: tab.tabId,
    seq: 0,
    formatVersion: DOCUMENT_FORMAT_VERSION,
    state: { formatVersion: DOCUMENT_FORMAT_VERSION, text: "" },
    updatedByUserId: null,
    updatedAt: input.now ?? new Date(),
  });
  return ok(tab);
}

export async function renameTab(input: RenameTabInput): Promise<DocumentResult<TabRecord>> {
  const { store, artifactId, tabId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isTabId(tabId)) return fail("validation", "tab_id_invalid");
  const name = tabNameOf(input.name);
  if (!name.ok) return name;
  if (store.renameTab === undefined) return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  const tab = (await tabsOf(store, artifactId)).find((row) => row.tabId === tabId);
  if (tab === undefined) return fail("validation", "unknown_tab");
  if (!(await store.renameTab({ artifactId, tabId, name: name.value })))
    return fail("concurrent_edit", "tab_update_raced");
  return ok({ ...tab, name: name.value });
}

export async function reorderTabs(input: ReorderTabsInput): Promise<DocumentResult<TabRecord[]>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (store.reorderTabs === undefined) return fail("error", "tab_store_unavailable");
  if (!Array.isArray(input.tabIds)) return fail("validation", "tab_list_mismatch");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  const tabs = await tabsOf(store, artifactId);
  const live = new Set(tabs.map((tab) => tab.tabId));
  const named = new Set(input.tabIds);
  if (input.tabIds.length !== tabs.length || named.size !== tabs.length || [...named].some((id) => !live.has(id)))
    return fail("validation", "tab_list_mismatch");
  const positions = input.tabIds.map((tabId, position) => ({ tabId, position }));
  if (!(await store.reorderTabs({ artifactId, tabs: positions }))) return fail("concurrent_edit", "tab_update_raced");
  return ok(
    positions.map((entry) => ({
      ...(tabs.find((row) => row.tabId === entry.tabId) as TabRecord),
      position: entry.position,
    })),
  );
}

export async function deleteTab(input: DeleteTabInput): Promise<DocumentResult<DeletedTab>> {
  const { store, storage, artifactId, tabId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isTabId(tabId)) return fail("validation", "tab_id_invalid");
  if (tabId === MAIN_TAB_ID) return fail("validation", "main_tab_is_fixed");
  if (store.deleteTab === undefined) return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  const tabs = await tabsOf(store, artifactId);
  if (!tabs.some((tab) => tab.tabId === tabId)) return fail("validation", "unknown_tab");
  if (tabs.length <= 1) return fail("validation", "last_tab_is_fixed");
  const removed = await store.deleteTab({ artifactId, tabId });
  if (!removed.deleted) return fail("concurrent_edit", "tab_delete_raced");
  for (const storageKey of removed.storageKeys) await deleteRevisionBytes({ storage, storageKey });
  return ok({ artifactId, tabId, droppedRevisions: removed.storageKeys });
}

const contentMatchesKind = (kind: string, content: DocumentDraftContent): boolean =>
  rendersScene(kind) === isSceneContent(content);

const openedOf = (
  artifactId: string,
  seq: number,
  publishedSeq: number,
  kind: string,
  content: DocumentDraftContent,
): OpenedDraft =>
  isSceneContent(content)
    ? {
        artifactId,
        seq,
        publishedSeq,
        formatVersion: content.formatVersion,
        kind,
        text: canonicalScene(content.scene),
        scene: content.scene,
      }
    : { artifactId, seq, publishedSeq, formatVersion: content.formatVersion, kind, text: content.text, scene: null };

const RETIRED_SCENE_REASONS = new Set(["unsupported_format_version", "unsupported_artboard_source"]);

const sceneContentOf = (value: unknown): DocumentResult<Scene> => {
  const checked = validateScene(value);
  if (checked.ok) return ok(checked.value);
  return fail("error", RETIRED_SCENE_REASONS.has(checked.reason) ? "unsupported_scene_format" : "draft_state_invalid");
};

const draftContentOf = (record: DraftRecord): DocumentResult<DocumentDraftContent> => {
  const state = record.state;
  if (!isRecord(state)) return fail("error", "draft_state_invalid");
  if ("scene" in state) {
    const scene = sceneContentOf(state.scene);
    if (!scene.ok) return scene;
    return ok({ formatVersion: record.formatVersion, scene: scene.value });
  }
  if (typeof state.text !== "string") return fail("error", "draft_state_invalid");
  return ok({ formatVersion: record.formatVersion, text: state.text });
};

async function materialise(input: {
  store: DocumentStore;
  storage: Storage;
  artifact: ArtifactDocumentState;
  tab: TabDocumentState;
  now: Date;
}): Promise<DocumentResult<OpenedDraft>> {
  const { store, storage, artifact, tab, now } = input;
  const kind = kindOf(artifact);
  let content: DocumentDraftContent = { formatVersion: DOCUMENT_FORMAT_VERSION, text: "" };
  if (tab.latestSnapshot) {
    const read = await getRevisionBytes({
      storage,
      storageKey: tab.latestSnapshot.storageKey,
      sha256: tab.latestSnapshot.sha256,
    });
    if (!read.ok) return fail(storageKind(read.kind), read.reason);
    const decoded = decodeMarkdownText(read.value.bytes);
    if (!decoded.ok) return fail("error", "snapshot_is_not_valid_utf8");
    const formatVersion = tab.latestSnapshot.formatVersion;
    if (rendersScene(kind)) {
      const parsed = readScene(decoded.text);
      if (!parsed.ok) return fail("error", "snapshot_is_not_valid_scene");
      content = { formatVersion, scene: parsed.value };
    } else {
      content = { formatVersion, text: decoded.text };
    }
  } else if (rendersScene(kind)) {
    content = {
      formatVersion: SCENE_FORMAT_VERSION,
      scene: { formatVersion: SCENE_FORMAT_VERSION, pages: [{ id: "page-1", name: "Page 1" }], frames: [] } as SceneV2,
    };
  }
  const record: DraftRecord = {
    artifactId: artifact.artifactId,
    tabId: tab.tabId,
    seq: tab.publishedSeq,
    formatVersion: content.formatVersion,
    state: content,
    updatedByUserId: null,
    updatedAt: now,
  };
  const stored = await store.insertDraftIfAbsent(record);
  const draft = draftContentOf(stored);
  if (!draft.ok) return draft;
  return ok(openedOf(stored.artifactId, stored.seq, tab.publishedSeq, kind, draft.value));
}

const contentOfOpened = (opened: OpenedDraft): DocumentDraftContent =>
  opened.scene === null
    ? { formatVersion: opened.formatVersion, text: opened.text }
    : { formatVersion: opened.formatVersion, scene: opened.scene };

export async function openDraft(input: OpenDraftInput): Promise<DocumentResult<OpenedDraft>> {
  const { store, storage, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const now = input.now ?? new Date();
  const tab = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!tab.ok) return tab;
  const draft = await store.readDraft(artifactId, tab.value.tabId);
  if (!draft) {
    const materialised = await materialise({ store, storage, artifact, tab: tab.value, now });
    if (!materialised.ok) return materialised;
    return ok(
      openedOf(
        artifactId,
        materialised.value.seq,
        tab.value.publishedSeq,
        materialised.value.kind,
        contentOfOpened(materialised.value),
      ),
    );
  }
  const content = draftContentOf(draft);
  if (!content.ok) return content;
  return ok(openedOf(artifactId, draft.seq, tab.value.publishedSeq, kindOf(artifact), content.value));
}

export async function textAt(input: TextAtInput): Promise<DocumentResult<OpenedDraft>> {
  const { store, storage, artifactId, seq } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!Number.isSafeInteger(seq) || seq < 0) return fail("validation", "sequence_out_of_range");
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const tab = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!tab.ok) return tab;
  const kind = kindOf(artifact);
  const publishedSeq = tab.value.publishedSeq;
  const draft = await store.readDraft(artifactId, tab.value.tabId);
  const current = draft?.seq ?? publishedSeq;
  if (seq > current) return fail("validation", "sequence_ahead_of_the_draft", { currentSeq: current });
  if (draft && draft.seq === seq) {
    const content = draftContentOf(draft);
    if (!content.ok) return content;
    return ok(openedOf(artifactId, seq, publishedSeq, kind, content.value));
  }
  const snapshot = await store.readSnapshotAtOrBefore(artifactId, seq, tab.value.tabId);
  let text = "";
  let formatVersion = DOCUMENT_FORMAT_VERSION;
  if (snapshot) {
    const read = await getRevisionBytes({ storage, storageKey: snapshot.storageKey, sha256: snapshot.sha256 });
    if (!read.ok) return fail(storageKind(read.kind), read.reason);
    const decoded = decodeMarkdownText(read.value.bytes);
    if (!decoded.ok) return fail("error", "snapshot_is_not_valid_utf8");
    text = decoded.text;
    formatVersion = snapshot.formatVersion;
  }
  let cursor = snapshot?.seqTo ?? 0;
  if (cursor === seq) return ok(openedOf(artifactId, seq, publishedSeq, kind, { formatVersion, text }));
  for (const row of await store.readAppliedOperations(artifactId, cursor, seq, tab.value.tabId)) {
    if (row.seq !== cursor + 1) return fail("validation", "sequence_not_recorded", { currentSeq: current });
    const applied = applyDocumentOperations({ formatVersion, text }, row.ops as DocumentOperation[]);
    if (!applied.ok) return fail("error", "recorded_operation_no_longer_applies");
    text = applied.value.text;
    cursor = row.seq;
  }
  if (cursor !== seq) return fail("validation", "sequence_not_recorded", { currentSeq: current });
  return ok(openedOf(artifactId, seq, publishedSeq, kind, { formatVersion, text }));
}

const replayOf = (record: OperationRecord): AppliedOperations => ({
  artifactId: record.artifactId,
  seq: record.seq,
  applied: Array.isArray(record.ops) ? record.ops.length : 0,
  replayed: true,
  boxes: [],
  violations: [],
  blocks: [],
  deletedBlocks: [],
  notices: [],
});

type BlockAnchor = { blockId: string; start: number; end: number; hash: string; rev: number };
export type ChangedBlock = { id: string; line: number; endLine: number; hash: string; rev: number };
type BlockIndexResult = { rows: BlockRecord[]; changed: ChangedBlock[]; deleted: string[]; notices: DocumentNotice[] };
type ResolvedDocumentBatch = { ops: DocumentOperation[]; hints: BlockHints };

const BLOCK_OPERATIONS = ["replace_block", "insert_blocks", "delete_block", "move_block"] as const;

const isBlockOperation = (value: unknown): boolean =>
  isRecord(value) && typeof value.op === "string" && (BLOCK_OPERATIONS as readonly string[]).includes(value.op);

const documentNeedsBlockLedger = (ops: readonly unknown[]): boolean => Array.isArray(ops) && ops.some(isBlockOperation);

const isGuardedBlockOperation = (value: unknown): boolean => {
  if (!isBlockOperation(value)) return false;
  const ifHash = (value as Record<string, unknown>).ifHash;
  return typeof ifHash === "string" && ifHash.length > 0;
};

const fullyGuardedBatch = (ops: readonly unknown[]): boolean =>
  Array.isArray(ops) && ops.length > 0 && ops.every(isGuardedBlockOperation);

const lineOffsetsOf = (text: string): number[] => {
  const offsets = [0];
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) offsets.push(index + 1);
  return offsets;
};

const lineOfOffset = (text: string, offset: number): number => {
  const limit = Math.min(Math.max(offset, 0), text.length);
  let line = 1;
  for (let index = 0; index < limit; index += 1) if (text.charCodeAt(index) === 10) line += 1;
  return line;
};

const blockMarkdown = (markdown: string): string => markdown.replace(/^\n+/, "").replace(/\n+$/, "");

function nextBlockStart(text: string, end: number): number {
  let at = end;
  while (at < text.length) {
    const newline = text.indexOf("\n", at);
    if (newline < 0) return text.length;
    if (text.slice(at, newline).trim() !== "") return at;
    at = newline + 1;
  }
  return text.length;
}

const endSeparator = (text: string): string => {
  if (text.length === 0 || text.endsWith("\n\n")) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
};

const blockChunk = (text: string, anchor: BlockAnchor): string => {
  const body = text.slice(anchor.start, anchor.end);
  return body.endsWith("\n") ? body : `${body}\n`;
};

function blockRemoval(text: string, anchor: BlockAnchor): { start: number; remove: number } {
  let start = anchor.start;
  let end = anchor.end;
  if (end < text.length && text[end] === "\n") end += 1;
  else if (end >= text.length && start >= 1 && text[start - 1] === "\n" && (start === 1 || text[start - 2] === "\n"))
    start -= 1;
  return { start, remove: end - start };
}

const shiftedOffset = (offset: number, edit: ResolvedBlockEdit): number => {
  const tail = edit.at + edit.remove;
  if (offset >= tail) return offset + edit.text.length - edit.remove;
  return edit.at;
};

const shiftedStart = (start: number, edit: ResolvedBlockEdit): number =>
  start < edit.at ? start : shiftedOffset(start, edit);

const shiftedEnd = (end: number, edit: ResolvedBlockEdit): number => (end <= edit.at ? end : shiftedOffset(end, edit));

function reshapeAnchors(anchors: Map<string, BlockAnchor>, edit: ResolvedBlockEdit): void {
  for (const anchor of anchors.values()) {
    const start = shiftedStart(anchor.start, edit);
    anchor.start = start;
    anchor.end = Math.max(start, shiftedEnd(anchor.end, edit));
  }
}

function resolveDocumentBatch(input: {
  text: string;
  blocks: readonly BlockRecord[];
  ops: readonly DocumentOperation[];
}): { ok: true; value: ResolvedDocumentBatch } | OperationRefusal {
  let text = input.text;
  const anchors = new Map<string, BlockAnchor>();
  for (const row of liveBlocks(input.blocks)) {
    const offsets = lineOffsetsOf(text);
    const start = offsets[row.line - 1] ?? text.length;
    anchors.set(row.blockId, {
      blockId: row.blockId,
      start,
      end: Math.max(start, offsets[row.endLine] ?? text.length),
      hash: row.hash,
      rev: row.rev,
    });
  }
  const keep = new Set<string>();
  const removed = new Set<string>();
  const resolved: DocumentOperation[] = [];
  let referenceLine = 1;

  const invalidAt = (index: number): OperationRefusal => ({
    ok: false,
    reason: "invalid_arguments",
    opIndex: index,
    detail: {},
  });

  const nearestFor = (line: number): NearestBlock[] =>
    [...anchors.values()]
      .map((anchor) => ({ anchor, line: lineOfOffset(text, anchor.start) }))
      .sort((left, right) => Math.abs(left.line - line) - Math.abs(right.line - line) || left.line - right.line)
      .slice(0, 3)
      .map((entry) => ({
        blockId: entry.anchor.blockId,
        line: entry.line,
        hash: entry.anchor.hash,
        rev: entry.anchor.rev,
      }));

  const anchorOf = (
    index: number,
    blockId: unknown,
    line: number,
  ): { ok: true; anchor: BlockAnchor } | { ok: false; refusal: OperationRefusal } => {
    if (typeof blockId !== "string" || blockId.length === 0) return { ok: false, refusal: invalidAt(index) };
    const anchor = anchors.get(blockId);
    if (anchor === undefined)
      return {
        ok: false,
        refusal: { ok: false, reason: "unknown_block", opIndex: index, detail: { blockId, nearest: nearestFor(line) } },
      };
    return { ok: true, anchor };
  };

  const guardOf = (index: number, anchor: BlockAnchor, raw: Record<string, unknown>): OperationRefusal | null => {
    const ifHash = raw.ifHash;
    if (ifHash !== undefined) {
      if (typeof ifHash !== "string" || ifHash.length === 0) return invalidAt(index);
      if (ifHash !== anchor.hash)
        return {
          ok: false,
          reason: "stale_block",
          opIndex: index,
          detail: { blockId: anchor.blockId, currentHash: anchor.hash, currentRev: anchor.rev },
        };
    }
    const ifRev = raw.ifRev;
    if (ifRev !== undefined) {
      if (!Number.isSafeInteger(ifRev) || (ifRev as number) < 0) return invalidAt(index);
      if (ifRev !== anchor.rev)
        return {
          ok: false,
          reason: "stale_block",
          opIndex: index,
          detail: { blockId: anchor.blockId, currentHash: anchor.hash, currentRev: anchor.rev },
        };
    }
    return null;
  };

  const apply = (edit: ResolvedBlockEdit): void => {
    reshapeAnchors(anchors, edit);
    text = text.slice(0, edit.at) + edit.text + text.slice(edit.at + edit.remove);
  };

  for (const [index, operation] of input.ops.entries()) {
    if (!isBlockOperation(operation)) {
      const applied = documentOperationEdits(text, operation, index);
      if (!applied.ok) return applied;
      for (const edit of applied.value.edits) apply(edit);
      if (operation.op === "replace_document") anchors.clear();
      resolved.push(operation);
      continue;
    }
    const raw = operation as unknown as Record<string, unknown>;
    switch (raw.op) {
      case "replace_block": {
        if (typeof raw.markdown !== "string") return invalidAt(index);
        const markdown = blockMarkdown(raw.markdown);
        if (markdown.length === 0) return invalidAt(index);
        const found = anchorOf(index, raw.blockId, referenceLine);
        if (!found.ok) return found.refusal;
        const anchor = found.anchor;
        referenceLine = lineOfOffset(text, anchor.start);
        const stale = guardOf(index, anchor, raw);
        if (stale !== null) return stale;
        const removedRange = text.slice(anchor.start, anchor.end);
        const trailing = removedRange.endsWith("\n") ? "\n" : "";
        const edit = { at: anchor.start, remove: anchor.end - anchor.start, text: `${markdown}${trailing}` };
        apply(edit);
        anchor.start = edit.at;
        anchor.end = edit.at + edit.text.length;
        keep.add(anchor.blockId);
        resolved.push({ ...operation, resolved: [edit] } as DocumentOperation);
        continue;
      }
      case "insert_blocks": {
        if (typeof raw.markdown !== "string") return invalidAt(index);
        const markdown = blockMarkdown(raw.markdown);
        if (markdown.length === 0) return invalidAt(index);
        const hasBefore = raw.beforeBlockId !== undefined;
        const hasAfter = raw.afterBlockId !== undefined;
        if (hasBefore === hasAfter) return invalidAt(index);
        const found = anchorOf(index, hasBefore ? raw.beforeBlockId : raw.afterBlockId, referenceLine);
        if (!found.ok) return found.refusal;
        const anchor = found.anchor;
        referenceLine = lineOfOffset(text, anchor.start);
        const at = hasBefore ? anchor.start : nextBlockStart(text, anchor.end);
        const insert = at >= text.length ? `${endSeparator(text)}${markdown}\n` : `${markdown}\n\n`;
        const edit = { at, remove: 0, text: insert };
        apply(edit);
        resolved.push({ ...operation, resolved: [edit] } as DocumentOperation);
        continue;
      }
      case "delete_block": {
        const found = anchorOf(index, raw.blockId, referenceLine);
        if (!found.ok) return found.refusal;
        const anchor = found.anchor;
        referenceLine = lineOfOffset(text, anchor.start);
        const stale = guardOf(index, anchor, raw);
        if (stale !== null) return stale;
        const range = blockRemoval(text, anchor);
        const edit = { at: range.start, remove: range.remove, text: "" };
        apply(edit);
        anchors.delete(anchor.blockId);
        removed.add(anchor.blockId);
        resolved.push({ ...operation, resolved: [edit] } as DocumentOperation);
        continue;
      }
      case "move_block": {
        const hasBefore = raw.beforeBlockId !== undefined;
        const hasAfter = raw.afterBlockId !== undefined;
        if (hasBefore === hasAfter) return invalidAt(index);
        const found = anchorOf(index, raw.blockId, referenceLine);
        if (!found.ok) return found.refusal;
        const moving = found.anchor;
        const destination = anchorOf(index, hasBefore ? raw.beforeBlockId : raw.afterBlockId, referenceLine);
        if (!destination.ok) return destination.refusal;
        if (destination.anchor.blockId === moving.blockId) return invalidAt(index);
        const stale = guardOf(index, moving, raw);
        if (stale !== null) return stale;
        referenceLine = lineOfOffset(text, moving.start);
        const chunk = blockChunk(text, moving);
        const range = blockRemoval(text, moving);
        const removal = { at: range.start, remove: range.remove, text: "" };
        const destinationOffset = hasBefore ? destination.anchor.start : nextBlockStart(text, destination.anchor.end);
        const afterRemoval =
          destinationOffset >= removal.at + removal.remove ? destinationOffset - removal.remove : destinationOffset;
        apply(removal);
        const atEnd = afterRemoval >= text.length;
        const lead = atEnd ? endSeparator(text) : "";
        const placement = { at: afterRemoval, remove: 0, text: atEnd ? `${lead}${chunk}` : `${chunk}\n` };
        apply(placement);
        moving.start = placement.at + lead.length;
        moving.end = moving.start + chunk.length;
        keep.add(moving.blockId);
        resolved.push({ ...operation, resolved: [removal, placement] } as DocumentOperation);
        continue;
      }
      default:
        return invalidAt(index);
    }
  }

  const keepAtLine = new Map<string, number>();
  for (const blockId of keep) {
    const anchor = anchors.get(blockId);
    if (anchor === undefined) continue;
    keepAtLine.set(blockId, lineOfOffset(text, anchor.start));
  }
  return { ok: true, value: { ops: resolved, hints: { keepAtLine, removed } } };
}

type AttemptedBatch =
  | {
      ok: true;
      content: DocumentDraftContent;
      applied: number;
      boxes: SceneNodeBox[];
      violations: SceneViolation[];
      hints?: BlockHints;
      ops?: DocumentOperation[];
    }
  | {
      ok: false;
      reason: string;
      opIndex: number;
      detail?: OperationRefusal["detail"];
      currentHtmlDigest?: string;
      artboard?: ArtboardOpRejection;
    };

function attemptBatch(
  draft: OpenedDraft,
  ops: DocumentOperationsBatch,
  anchors: readonly BlockRecord[],
): AttemptedBatch {
  if (draft.scene === null) {
    const batch = ops as DocumentOperation[];
    const resolved = documentNeedsBlockLedger(batch)
      ? resolveDocumentBatch({ text: draft.text, blocks: anchors, ops: batch })
      : null;
    if (resolved !== null && !resolved.ok)
      return { ok: false, reason: resolved.reason, opIndex: resolved.opIndex, detail: resolved.detail };
    const applied = applyDocumentOperations(
      { formatVersion: draft.formatVersion, text: draft.text },
      resolved === null ? batch : resolved.value.ops,
    );
    if (!applied.ok) return { ok: false, reason: applied.reason, opIndex: applied.opIndex, detail: applied.detail };
    return {
      ok: true,
      content: { formatVersion: applied.value.formatVersion, text: applied.value.text },
      applied: applied.value.applied,
      boxes: [],
      violations: [],
      ...(resolved === null ? {} : { hints: resolved.value.hints, ops: resolved.value.ops }),
    };
  }
  const applied = applySceneOperations(draft.scene, ops as SceneOperation[], { htmlDigest: sceneArtboardDigest });
  if (!applied.ok)
    return {
      ok: false,
      reason: applied.reason,
      opIndex: applied.opIndex,
      ...(applied.detail.currentHtmlDigest === undefined
        ? {}
        : { currentHtmlDigest: applied.detail.currentHtmlDigest }),
      ...(applied.detail.artboard === undefined ? {} : { artboard: applied.detail.artboard }),
    };
  return {
    ok: true,
    content: { formatVersion: applied.value.formatVersion, scene: applied.value.scene },
    applied: applied.value.applied,
    boxes: applied.value.boxes,
    violations: applied.value.violations,
  };
}

function previousIndex(ledger: readonly BlockRecord[], text: string): StableBlock[] {
  const scanned = documentBlocksFromText(text);
  const live = ledger.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal);
  const aligned = live.length === scanned.length && live.every((row, index) => row.ordinal === index);
  return live.map((row, index) => ({
    id: row.blockId,
    kind: row.kind,
    ordinal: index,
    line: row.line,
    endLine: row.endLine,
    hash: row.hash,
    content: aligned ? (scanned[index]?.content ?? "") : "",
  }));
}

async function blockIndexFor(input: {
  store: DocumentStore;
  artifactId: string;
  tabId: string;
  previousText: string;
  nextText: string;
  seq: number;
  rev: number;
  now: Date;
  hints?: BlockHints;
}): Promise<BlockIndexResult> {
  const ledger = (await input.store.readBlocks?.(input.artifactId, input.tabId)) ?? [];
  const previous = previousIndex(ledger, input.previousText);
  const pendingBefore = ledger
    .filter((row) => row.deletedAt === null && row.kind === PENDING_KIND)
    .map((row) => row.blockId);
  const reconciled = reconcileBlocks(previous, documentBlocksFromText(input.nextText), input.hints);
  const known = new Map(ledger.filter((row) => row.deletedAt === null).map((row) => [row.blockId, row] as const));
  const preserved = new Map(previous.map((block) => [block.id, block] as const));
  const live: BlockRecord[] = reconciled.blocks.map((block) => {
    const row = known.get(block.id);
    const unchanged = row !== undefined && row.hash === block.hash;
    return {
      artifactId: input.artifactId,
      tabId: input.tabId,
      blockId: block.id,
      kind: block.kind,
      ordinal: block.ordinal,
      line: block.line,
      endLine: block.endLine,
      hash: block.hash,
      seq: unchanged ? row.seq : input.seq,
      rev: unchanged ? row.rev : input.rev,
      meta: block.intent === undefined ? null : { intent: block.intent },
      deletedAt: null,
    };
  });
  const changed: ChangedBlock[] = live
    .filter((row) => known.get(row.blockId)?.hash !== row.hash)
    .map((row) => ({ id: row.blockId, line: row.line, endLine: row.endLine, hash: row.hash, rev: row.rev }));
  const gone: BlockRecord[] = [];
  for (const id of reconciled.deleted) {
    const block = preserved.get(id);
    if (block === undefined) continue;
    gone.push({
      artifactId: input.artifactId,
      tabId: input.tabId,
      blockId: block.id,
      kind: block.kind,
      ordinal: block.ordinal,
      line: block.line,
      endLine: block.endLine,
      hash: block.hash,
      seq: input.seq,
      rev: input.rev,
      meta: block.intent === undefined ? null : { intent: block.intent },
      deletedAt: input.now,
    });
  }
  const ended = pendingBefore.filter((id) => live.find((row) => row.blockId === id)?.kind !== PENDING_KIND);
  return {
    rows: [...live, ...gone],
    changed,
    deleted: gone.map((row) => row.blockId),
    notices: ended.length === 0 ? [] : [{ code: "pending_ended", ids: ended }],
  };
}

export type EnsureBlocksInput = { store: DocumentStore; artifactId: string; tabId?: string };

async function liveBlockLedger(input: EnsureBlocksInput): Promise<DocumentResult<BlockRecord[]>> {
  if (input.store.readBlocks === undefined) return fail("error", "block_index_unavailable");
  const ensured = await ensureBlocks(input);
  if (!ensured.ok) return ensured;
  return ok(liveBlocks(ensured.value));
}

const liveBlocks = (rows: readonly BlockRecord[]): BlockRecord[] =>
  rows.filter((row) => row.deletedAt === null).sort((left, right) => left.ordinal - right.ordinal);

function freshBlockRows(input: {
  artifactId: string;
  tabId: string;
  text: string;
  seq: number;
  rev: number;
}): BlockRecord[] {
  return reconcileBlocks([], documentBlocksFromText(input.text)).blocks.map((block) => ({
    artifactId: input.artifactId,
    tabId: input.tabId,
    blockId: block.id,
    kind: block.kind,
    ordinal: block.ordinal,
    line: block.line,
    endLine: block.endLine,
    hash: block.hash,
    seq: input.seq,
    rev: input.rev,
    meta: block.intent === undefined ? null : { intent: block.intent },
    deletedAt: null,
  }));
}

export async function ensureBlocks(input: EnsureBlocksInput): Promise<DocumentResult<BlockRecord[]>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const tab = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!tab.ok) return tab;
  const readLedger = async (): Promise<BlockRecord[]> => (await store.readBlocks?.(artifactId, tab.value.tabId)) ?? [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ledger = await readLedger();
    if (liveBlocks(ledger).length > 0) return ok(ledger);
    const draft = await store.readDraft(artifactId, tab.value.tabId);
    if (!draft) return fail("not_found", "draft_not_found");
    const content = draftContentOf(draft);
    if (!content.ok) return content;
    if (isSceneContent(content.value)) return ok(ledger);
    if (store.insertBlocks === undefined) return fail("error", "block_index_unavailable");
    const seq = draft.seq;
    const rows = freshBlockRows({
      artifactId,
      tabId: tab.value.tabId,
      text: content.value.text,
      seq,
      rev: tab.value.publishedSeq > 0 ? tab.value.publishedSeq : seq,
    });
    if (rows.length === 0) return ok(ledger);
    const { inserted } = await store.insertBlocks({
      artifactId,
      tabId: tab.value.tabId,
      blocks: rows,
      expectedSeq: seq,
    });
    if (!inserted) continue;
    const stored = await readLedger();
    if (liveBlocks(stored).length > 0) return ok(stored);
  }
  const current = await readLedger();
  if (liveBlocks(current).length > 0) return ok(current);
  return fail("concurrent_edit", "block_index_insert_raced");
}

export async function applyOperations(input: ApplyOperationsInput): Promise<DocumentResult<AppliedOperations>> {
  const { store, storage, artifactId, authorKind, authorId, baseSeq, idempotencyKey, ops } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isIdentifier(authorId)) return fail("validation", "author_id_required");
  if (!(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (!Number.isSafeInteger(baseSeq) || baseSeq < 0) return fail("validation", "base_sequence_out_of_range");
  if (!isIdentifier(idempotencyKey)) return fail("validation", "idempotency_key_required");
  if (!Array.isArray(ops) || ops.length === 0) return fail("validation", "operations_required");
  const tabId = tabIdOf(input);
  const fingerprint = input.payloadFingerprint ?? operationDigest(ops);
  const liveSeqOr = async (fallback: number): Promise<number> =>
    (await store.readDraft(artifactId, tabId))?.seq ?? fallback;
  const existing = await store.readOperation(artifactId, idempotencyKey);
  if (existing) {
    if (existing.result !== "applied")
      return fail("operation_rejected", "replayed_rejection", { currentSeq: await liveSeqOr(existing.seq) });
    const recorded = existing.payloadDigest ?? null;
    const matches =
      recorded === null ? operationDigest(existing.ops) === operationDigest(ops) : recorded === fingerprint;
    return matches
      ? ok(replayOf(existing))
      : fail("operation_rejected", "request_payload_mismatch", { currentSeq: await liveSeqOr(existing.seq) });
  }
  const opened = await openDraft({ store, storage, artifactId, tabId, now: input.now });
  if (!opened.ok) return opened;
  const draft = opened.value;
  if (rendersScene(draft.kind) !== (draft.scene !== null)) return fail("error", "draft_state_invalid");
  const guarded = draft.scene === null && fullyGuardedBatch(ops);
  if (!guarded && baseSeq !== draft.seq)
    return fail("concurrent_edit", "base_sequence_is_stale", { currentSeq: draft.seq });
  let anchors: BlockRecord[] = [];
  if (documentNeedsBlockLedger(ops) && draft.scene === null) {
    const ledger = await liveBlockLedger({ store, artifactId, tabId });
    if (!ledger.ok) return ledger;
    anchors = ledger.value;
  }
  const applied = attemptBatch(draft, ops, anchors);
  const now = input.now ?? new Date();
  const seq = draft.seq + 1;
  const operation: OperationRecord = {
    artifactId,
    tabId,
    seq,
    baseSeq,
    authorKind,
    authorId,
    ops: applied.ok && applied.ops !== undefined ? applied.ops : ops,
    result: applied.ok ? "applied" : "rejected",
    idempotencyKey,
    payloadDigest: fingerprint,
    createdAt: now,
  };
  const nextDraft: DraftRecord | null = applied.ok
    ? {
        artifactId,
        tabId,
        seq,
        formatVersion: applied.content.formatVersion,
        state: applied.content,
        updatedByUserId: authorKind === "person" ? authorId : null,
        updatedAt: now,
      }
    : null;
  const nextText = applied.ok && !isSceneContent(applied.content) && draft.scene === null ? applied.content.text : null;
  const index: BlockIndexResult =
    nextText === null
      ? { rows: [], changed: [], deleted: [], notices: [] }
      : await blockIndexFor({
          store,
          artifactId,
          tabId,
          previousText: draft.text,
          nextText,
          seq,
          rev: draft.publishedSeq > 0 ? draft.publishedSeq : seq,
          now,
          hints: applied.ok ? applied.hints : undefined,
        });
  const committed = await store.commitOperation({ operation, draft: nextDraft, blocks: index.rows });
  if (!committed.committed) {
    const raced = await store.readOperation(artifactId, idempotencyKey);
    if (raced)
      return raced.result === "applied"
        ? ok(replayOf(raced))
        : fail("operation_rejected", "replayed_rejection", { currentSeq: await liveSeqOr(raced.seq) });
    const current = await store.readDraft(artifactId, tabId);
    return fail("concurrent_edit", "sequence_taken", { currentSeq: current?.seq ?? draft.seq });
  }
  if (!applied.ok) {
    const failure = applied.opIndex >= 0 ? ops[applied.opIndex] : undefined;
    const blockFailure = isBlockOperation(failure);
    return fail("operation_rejected", applied.reason, {
      currentSeq: draft.seq,
      opIndex: applied.opIndex,
      ...(blockFailure
        ? {
            blockId: applied.detail?.blockId,
            currentHash: applied.detail?.currentHash,
            currentRev: applied.detail?.currentRev,
            nearest: applied.detail?.nearest,
          }
        : {}),
      ...(applied.currentHtmlDigest === undefined ? {} : { currentHtmlDigest: applied.currentHtmlDigest }),
      ...(applied.artboard === undefined ? {} : { artboard: applied.artboard }),
    });
  }
  if (nextText !== null && store.reanchorComments !== undefined) {
    try {
      await store.reanchorComments({
        artifactId,
        tabId,
        text: nextText,
        blocks: index.rows.filter((row) => row.deletedAt === null),
      });
    } catch (error) {
      console.error(`comment reanchor failed for ${artifactId}`, error);
    }
  }
  if (input.notify !== false) announceApplied({ artifactId, tabId, seq, baseSeq, authorKind, authorId });
  return ok({
    artifactId,
    seq,
    applied: applied.applied,
    replayed: false,
    boxes: applied.boxes,
    violations: applied.violations,
    blocks: index.changed,
    deletedBlocks: index.deleted,
    notices: index.notices,
  });
}

async function publishedStateOf(input: {
  store: DocumentStore;
  artifactId: string;
  tabId: string;
}): Promise<{ publishedSeq: number; revisionId: string | null }> {
  const { store, artifactId, tabId } = input;
  if (tabId !== MAIN_TAB_ID) {
    const tab = ((await store.readTabs?.(artifactId)) ?? []).find((row) => row.tabId === tabId);
    if (tab !== undefined) return { publishedSeq: tab.publishedSeq, revisionId: tab.currentRevisionId };
  }
  const artifact = await store.readArtifact(artifactId);
  return { publishedSeq: artifact?.publishedSeq ?? 0, revisionId: artifact?.currentRevisionId ?? null };
}

export async function applyOperationsAndFreeze(
  input: ApplyOperationsAndFreezeInput,
): Promise<DocumentResult<AppliedAndFrozen>> {
  const tabId = tabIdOf(input);
  const applied = await applyOperations(input);
  if (!applied.ok) return applied;
  const answered = async (): Promise<DocumentResult<AppliedAndFrozen>> => {
    const state = await publishedStateOf({ store: input.store, artifactId: input.artifactId, tabId });
    const live = state.revisionId !== null && state.publishedSeq >= applied.value.seq;
    return ok({
      ...applied.value,
      published: false,
      revisionId: live ? state.revisionId : null,
      publishedSeq: state.publishedSeq,
      publish: live ? "published" : "pending",
      publishFailure: null,
    });
  };
  if (input.publishNow === true && applied.value.replayed) return answered();
  const freezing = { store: input.store, storage: input.storage, artifactId: input.artifactId, tabId, now: input.now };
  const frozen = input.publishNow === true ? await publish(freezing) : await freezeIfDue(freezing);
  if (!frozen.ok) {
    if (input.publishNow === true && frozen.kind === "nothing_to_publish") return answered();
    return ok({
      ...applied.value,
      published: false,
      revisionId: null,
      publishedSeq: await publishedSeqOf({ store: input.store, artifactId: input.artifactId, tabId }),
      publish: "failed",
      publishFailure: frozen.reason,
    });
  }
  return ok({
    ...applied.value,
    published: frozen.value.frozen,
    revisionId: frozen.value.revisionId,
    publishedSeq: frozen.value.publishedSeq,
    publish: frozen.value.frozen ? "published" : frozen.value.publish,
    publishFailure: null,
  });
}

const SUGGESTION_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const SUGGESTION_ID_LIMIT = 252;
const SUGGESTION_ID_STRIDE = 7;
const SUGGESTION_OPS = ["replace_block", "insert_blocks", "delete_block", "move_block"] as const;

export type SuggestionOperation = DocumentOperation & { ifHash?: string };

const suggestionIdOf = (): string => {
  let id = "sg_";
  while (id.length < 15) {
    for (const byte of randomBytes(16)) {
      if (byte >= SUGGESTION_ID_LIMIT) continue;
      id += SUGGESTION_ID_ALPHABET[Math.floor(byte / SUGGESTION_ID_STRIDE)] as string;
      if (id.length === 15) break;
    }
  }
  return id;
};

export const suggestionBasis = (blocks: readonly { blockId: string; hash: string }[]): string =>
  operationDigest(
    [...blocks]
      .sort((left, right) => (left.blockId < right.blockId ? -1 : left.blockId > right.blockId ? 1 : 0))
      .map((block) => [block.blockId, block.hash]),
  );

export type SuggestOperationsInput = OpenDraftInput & {
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq?: number;
  ops: readonly SuggestionOperation[];
};

export async function suggestOperations(input: SuggestOperationsInput): Promise<DocumentResult<Suggested>> {
  const { store, artifactId, authorKind, authorId, baseSeq, ops } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isIdentifier(authorId)) return fail("validation", "author_id_required");
  if (!(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (baseSeq !== undefined && (!Number.isSafeInteger(baseSeq) || baseSeq < 0))
    return fail("validation", "base_sequence_out_of_range");
  if (!Array.isArray(ops) || ops.length === 0) return fail("validation", "operations_required");
  if (store.insertSuggestion === undefined) return fail("error", "suggestion_store_unavailable");
  const tabId = tabIdOf(input);
  const proposed: { opIndex: number; blockId: string; ifHash: string; op: SuggestionOperation }[] = [];
  for (const [opIndex, operation] of ops.entries()) {
    const raw = operation as unknown as Record<string, unknown>;
    const named = raw.op;
    if (typeof named !== "string" || !(SUGGESTION_OPS as readonly string[]).includes(named))
      return fail("validation", "suggestion_op_is_not_a_block_operation", { opIndex });
    if (typeof raw.ifHash !== "string" || raw.ifHash.length === 0)
      return fail("validation", "suggestion_op_needs_if_hash", { opIndex });
    const anchor =
      named === "insert_blocks"
        ? typeof raw.afterBlockId === "string"
          ? raw.afterBlockId
          : raw.beforeBlockId
        : raw.blockId;
    if (typeof anchor !== "string" || anchor.length === 0)
      return fail(
        "validation",
        named === "insert_blocks" ? "suggestion_insert_needs_an_anchor" : "suggestion_op_needs_block_id",
        { opIndex },
      );
    proposed.push({ opIndex, blockId: anchor, ifHash: raw.ifHash, op: operation });
  }
  const opened = await openDraft({ store, storage: input.storage, artifactId, tabId, now: input.now });
  if (!opened.ok) return opened;
  if (opened.value.scene !== null) return fail("validation", "suggestions_need_a_markdown_document");
  const ledger = await liveBlockLedger({ store, artifactId, tabId });
  if (!ledger.ok) return ledger;
  const live = new Map(liveBlocks(ledger.value).map((row) => [row.blockId, row]));
  const targets: { blockId: string; hash: string }[] = [];
  for (const entry of proposed) {
    const row = live.get(entry.blockId);
    if (row === undefined)
      return fail("operation_rejected", "unknown_block", { opIndex: entry.opIndex, blockId: entry.blockId });
    if (row.hash !== entry.ifHash)
      return fail("operation_rejected", "stale_block", {
        opIndex: entry.opIndex,
        blockId: entry.blockId,
        currentHash: row.hash,
        currentRev: row.rev,
      });
    targets.push({ blockId: row.blockId, hash: row.hash });
  }
  const suggestion: SuggestionRecord = {
    id: suggestionIdOf(),
    artifactId,
    tabId,
    baseSeq: opened.value.seq,
    baseRev: opened.value.publishedSeq,
    authorKind,
    authorId,
    status: "open",
    asOf: suggestionBasis(targets),
    createdAt: input.now ?? new Date(),
    decidedAt: null,
    decidedBy: null,
  };
  const stored = await store.insertSuggestion({
    suggestion,
    ops: proposed.map((entry) => ({ suggestionId: suggestion.id, ...entry })),
  });
  if (!stored.inserted) return fail("concurrent_edit", "suggestion_not_stored");
  return ok({
    suggestionId: suggestion.id,
    status: suggestion.status,
    members: [...new Set(proposed.map((entry) => entry.blockId))],
    asOf: suggestion.asOf,
    createdAt: suggestion.createdAt,
  });
}

export type ListSuggestionsInput = {
  store: DocumentStore;
  artifactId: string;
  tabId?: string;
  status?: SuggestionStatus;
};

export async function listSuggestions(input: ListSuggestionsInput): Promise<DocumentResult<ListedSuggestion[]>> {
  if (!isIdentifier(input.artifactId)) return fail("validation", "artifact_id_required");
  if (input.store.readSuggestions === undefined) return fail("error", "suggestion_store_unavailable");
  if (input.tabId !== undefined && !isTabId(input.tabId)) return fail("validation", "tab_id_invalid");
  if (input.status !== undefined && !(DOCUMENT_SUGGESTION_STATUSES as readonly string[]).includes(input.status))
    return fail("validation", "unknown_suggestion_status");
  return ok(await input.store.readSuggestions(input.artifactId, input.status, tabIdOf(input)));
}

export type DecideSuggestionInput = {
  store: DocumentStore;
  storage: Storage;
  suggestionId: string;
  verdict: SuggestionVerdict;
  asOf?: string;
  authorKind: DocumentAuthorKind;
  authorId: string;
  now?: Date;
};

const SUGGESTION_VERDICTS = ["accept", "reject", "withdraw"] as const;

const blocksOfTab = async (
  store: DocumentStore,
  artifactId: string,
  tabId: string,
): Promise<ReadonlySet<string> | null> => {
  const ledger = await liveBlockLedger({ store, artifactId, tabId });
  return ledger.ok ? new Set(liveBlocks(ledger.value).map((row) => row.blockId)) : null;
};

const statusOfVerdict = (verdict: SuggestionVerdict): SuggestionStatus =>
  verdict === "accept" ? "accepted" : verdict === "reject" ? "rejected" : "withdrawn";

export async function decideSuggestion(input: DecideSuggestionInput): Promise<DocumentResult<DecidedSuggestion>> {
  const { store, suggestionId, verdict, authorKind, authorId } = input;
  if (!isIdentifier(suggestionId)) return fail("validation", "suggestion_id_required");
  if (!(SUGGESTION_VERDICTS as readonly string[]).includes(verdict)) return fail("validation", "unknown_verdict");
  if (!isIdentifier(authorId)) return fail("validation", "author_id_required");
  if (!(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (store.readSuggestion === undefined || store.decideSuggestion === undefined)
    return fail("error", "suggestion_store_unavailable");
  const found = await store.readSuggestion(suggestionId);
  if (found === null) return fail("not_found", "suggestion_not_found");
  if (found.status !== "open") return fail("validation", "suggestion_is_not_open");
  if (input.asOf !== undefined && input.asOf !== found.asOf) return fail("concurrent_edit", "stale_suggestion");
  const status = statusOfVerdict(verdict);
  const decision = () =>
    store.decideSuggestion === undefined
      ? Promise.resolve(false)
      : store.decideSuggestion({
          suggestionId: found.id,
          status,
          decidedBy: authorId,
          decidedAt: input.now ?? new Date(),
        });
  if (verdict !== "accept") {
    if (!(await decision())) return fail("concurrent_edit", "suggestion_already_decided");
    return ok({ suggestionId: found.id, status, applied: null });
  }
  const tabId = found.tabId ?? MAIN_TAB_ID;
  const inTab = await blocksOfTab(store, found.artifactId, tabId);
  const stray = found.ops.find((entry) => inTab?.has(entry.blockId) !== true);
  if (stray !== undefined)
    for (const other of await tabsOf(store, found.artifactId))
      if (
        other.tabId !== tabId &&
        (await blocksOfTab(store, found.artifactId, other.tabId))?.has(stray.blockId) === true
      )
        return fail("validation", "suggestion_block_is_in_another_tab", { blockId: stray.blockId });
  const applied = await applyOperations({
    store,
    storage: input.storage,
    artifactId: found.artifactId,
    tabId,
    authorKind,
    authorId,
    baseSeq: found.baseSeq,
    idempotencyKey: `suggestion-accept-${found.id}-${randomUUID()}`,
    ops: [...found.ops].sort((left, right) => left.opIndex - right.opIndex).map((entry) => entry.op),
    now: input.now,
  });
  if (!applied.ok) return applied;
  if (!(await decision())) return fail("concurrent_edit", "suggestion_already_decided");
  return ok({ suggestionId: found.id, status, applied: applied.value });
}

const unfrozen = (artifactId: string, publishedSeq: number, seq: number): DocumentResult<FreezeOutcome> =>
  ok({
    artifactId,
    frozen: false,
    publishedSeq,
    seq,
    seqFrom: null,
    revisionId: null,
    revisionNumber: null,
    storageKey: null,
    sha256: null,
    sizeBytes: null,
    publish: "pending",
  });

const dropUnreferencedBytes = async (input: {
  store: DocumentStore;
  storage: Storage;
  artifactId: string;
  storageKey: string;
}): Promise<void> => {
  const artifact = await input.store.readArtifact(input.artifactId);
  if (artifact?.latestSnapshot?.storageKey === input.storageKey) return;
  await deleteRevisionBytes({ storage: input.storage, storageKey: input.storageKey });
};

async function freeze(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  const { store, storage, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  const now = input.now ?? new Date();
  const tabId = tabIdOf(input);
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const resolved = await ensureTab({ store, artifact, tabId });
  if (!resolved.ok) return resolved;
  const tab = resolved.value;
  const publishedSeq = tab.publishedSeq;
  const draft = await store.readDraft(artifactId, tabId);
  const draftSeq = draft?.seq ?? publishedSeq;
  if (!draft || draftSeq <= publishedSeq) {
    if (input.force === true) return fail("nothing_to_publish", "no_pending_operations");
    return unfrozen(artifactId, publishedSeq, draftSeq);
  }
  const elapsed = tab.latestSnapshot ? now.getTime() - tab.latestSnapshot.createdAt.getTime() : 0;
  const pending = draftSeq - publishedSeq;
  if (input.force !== true && pending < FREEZE_OPERATION_THRESHOLD && elapsed < FREEZE_INTERVAL_MS)
    return unfrozen(artifactId, publishedSeq, draftSeq);
  const state = draftContentOf(draft);
  if (!state.ok) return state;
  if (!contentMatchesKind(kindOf(artifact), state.value)) return fail("error", "draft_state_invalid");
  const bytes = isSceneContent(state.value)
    ? sceneBytes(state.value.scene)
    : canonicalBytes({ formatVersion: state.value.formatVersion, text: state.value.text });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await putRevisionBytes({ storage, storageKey, sha256, bytes });
  if (!stored.ok) {
    await dropUnreferencedBytes({ store, storage, artifactId, storageKey });
    return fail(storageKind(stored.kind), stored.reason);
  }
  const revision: SnapshotRecord = {
    artifactId,
    tabId,
    formatVersion: state.value.formatVersion,
    seqFrom: publishedSeq + 1,
    seqTo: draftSeq,
    sizeBytes: stored.value.sizeBytes,
    sha256,
    storageKey: stored.value.storageKey,
    blockIndex: isSceneContent(state.value) ? sceneBlockIndex(state.value.scene) : indexBlocks(state.value.text),
    createdAt: now,
  };
  const committed = await store.commitSnapshot({
    revision,
    expectedPublishedSeq: publishedSeq,
    expectedDraftSeq: draftSeq,
  });
  if (!committed.committed) {
    const latest = await store.readArtifact(artifactId);
    const after = latest === null ? null : await ensureTab({ store, artifact: latest, tabId });
    await dropUnreferencedBytes({ store, storage, artifactId, storageKey });
    if (after !== null && after.ok && after.value.publishedSeq >= draftSeq)
      return ok({
        artifactId,
        frozen: true,
        publishedSeq: after.value.publishedSeq,
        seq: draftSeq,
        seqFrom: null,
        revisionId: after.value.currentRevisionId,
        revisionNumber: null,
        storageKey: null,
        sha256: null,
        sizeBytes: null,
        publish: "published",
      });
    if (input.force === true) return fail("nothing_to_publish", "no_pending_operations");
    return fail("storage", "snapshot_not_committed");
  }
  return ok({
    artifactId,
    frozen: true,
    publishedSeq: revision.seqTo,
    seq: revision.seqTo,
    seqFrom: revision.seqFrom,
    revisionId: committed.revisionId,
    revisionNumber: committed.revisionNumber,
    storageKey: revision.storageKey,
    sha256,
    sizeBytes: revision.sizeBytes,
    publish: "published",
  });
}

const replaceWholeDocument = (formatVersion: number, text: string) =>
  applyDocumentOperations({ formatVersion, text: "" }, [{ op: "replace_document", text }]);

const replaceWholeScene = (scene: Scene | SceneV2, replacement: Scene | SceneV2) =>
  applySceneOperations(scene, [{ op: "replace_scene", scene: replacement }]);

const restored = (input: {
  artifactId: string;
  seq: number;
  revision: SnapshotRecord;
  revisionId: string;
  revisionNumber: number;
  sha256: string;
}): RestoredDocument => ({
  artifactId: input.artifactId,
  seq: input.seq,
  publishedSeq: input.seq,
  seqFrom: input.revision.seqFrom,
  seqTo: input.revision.seqTo,
  revisionId: input.revisionId,
  revisionNumber: input.revisionNumber,
  storageKey: input.revision.storageKey,
  sha256: input.sha256,
  sizeBytes: input.revision.sizeBytes,
});

const pendingChanges = (baseSeq: number, publishedSeq: number): DocumentFailure | null =>
  baseSeq > publishedSeq ? fail("concurrent_edit", "pending_changes", { currentSeq: baseSeq }) : null;

async function restoreText(
  input: RestoreDocumentInput,
  tab: TabDocumentState,
): Promise<DocumentResult<RestoredDocument>> {
  const { store, storage, artifactId, authorKind, authorId, idempotencyKey, text } = input;
  if (typeof text !== "string") return fail("validation", "text_required");
  const draft = await store.readDraft(artifactId, tab.tabId);
  const publishedSeq = tab.publishedSeq;
  const pending = pendingChanges(draft?.seq ?? publishedSeq, publishedSeq);
  if (pending) return pending;
  const baseSeq = draft?.seq ?? publishedSeq;
  const seq = baseSeq + 1;
  const formatVersion = draft?.formatVersion ?? tab.latestSnapshot?.formatVersion ?? DOCUMENT_FORMAT_VERSION;
  const applied = replaceWholeDocument(formatVersion, text);
  if (!applied.ok) return fail("operation_rejected", applied.reason, { currentSeq: baseSeq, opIndex: applied.opIndex });
  const document = { formatVersion: applied.value.formatVersion, text: applied.value.text };
  const bytes = canonicalBytes(document);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await putRevisionBytes({ storage, storageKey, sha256, bytes });
  if (!stored.ok) return fail(storageKind(stored.kind), stored.reason);
  const now = input.now ?? new Date();
  const revision: SnapshotRecord = {
    artifactId,
    tabId: tab.tabId,
    formatVersion: document.formatVersion,
    seqFrom: seq,
    seqTo: seq,
    sizeBytes: stored.value.sizeBytes,
    sha256,
    storageKey: stored.value.storageKey,
    blockIndex: indexBlocks(document.text),
    createdAt: now,
  };
  const operation: OperationRecord = {
    artifactId,
    tabId: tab.tabId,
    seq,
    baseSeq,
    authorKind,
    authorId,
    ops: [{ op: "replace_document", text }],
    result: "applied",
    idempotencyKey,
    createdAt: now,
  };
  const nextDraft: DraftRecord = {
    artifactId,
    tabId: tab.tabId,
    seq,
    formatVersion: document.formatVersion,
    state: { formatVersion: document.formatVersion, text: document.text },
    updatedByUserId: authorKind === "person" ? authorId : null,
    updatedAt: now,
  };
  const committed = await store.commitSnapshot({
    revision,
    expectedPublishedSeq: publishedSeq,
    expectedDraftSeq: baseSeq,
    operation,
    draft: nextDraft,
  });
  if (!committed.committed || committed.revisionId === null || committed.revisionNumber === null) {
    const current = await store.readDraft(artifactId, tab.tabId);
    return fail("concurrent_edit", "snapshot_raced", { currentSeq: current?.seq ?? baseSeq });
  }
  return ok(
    restored({
      artifactId,
      seq,
      revision,
      revisionId: committed.revisionId,
      revisionNumber: committed.revisionNumber,
      sha256,
    }),
  );
}

async function restoreScene(
  input: RestoreDocumentInput,
  tab: TabDocumentState,
): Promise<DocumentResult<RestoredDocument>> {
  const { store, storage, artifactId, authorKind, authorId, idempotencyKey } = input;
  const pinned = input.scene;
  if (pinned === undefined) return fail("validation", "scene_required");
  const checked = isRecord(pinned) && pinned.formatVersion === 2 ? validateSceneV2(pinned) : validateScene(pinned);
  if (!checked.ok) return fail("validation", "scene_invalid");
  const now = input.now ?? new Date();
  const opened = await openDraft({ store, storage, artifactId, tabId: tab.tabId, now });
  if (!opened.ok) return opened;
  const current = opened.value;
  if (current.scene === null) return fail("error", "draft_state_invalid");
  const publishedSeq = tab.publishedSeq;
  const pending = pendingChanges(current.seq, publishedSeq);
  if (pending) return pending;
  const baseSeq = current.seq;
  const seq = baseSeq + 1;
  const applied = replaceWholeScene(current.scene, checked.value);
  if (!applied.ok) return fail("operation_rejected", applied.reason, { currentSeq: baseSeq, opIndex: applied.opIndex });
  const scene = { formatVersion: applied.value.formatVersion, scene: applied.value.scene };
  const bytes = sceneBytes(scene.scene);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await putRevisionBytes({ storage, storageKey, sha256, bytes });
  if (!stored.ok) return fail(storageKind(stored.kind), stored.reason);
  const revision: SnapshotRecord = {
    artifactId,
    tabId: tab.tabId,
    formatVersion: scene.formatVersion,
    seqFrom: seq,
    seqTo: seq,
    sizeBytes: stored.value.sizeBytes,
    sha256,
    storageKey: stored.value.storageKey,
    blockIndex: sceneBlockIndex(scene.scene),
    createdAt: now,
  };
  const operations: SceneOperation[] = [{ op: "replace_scene", scene: checked.value }];
  const operation: OperationRecord = {
    artifactId,
    tabId: tab.tabId,
    seq,
    baseSeq,
    authorKind,
    authorId,
    ops: operations,
    result: "applied",
    idempotencyKey,
    createdAt: now,
  };
  const nextDraft: DraftRecord = {
    artifactId,
    tabId: tab.tabId,
    seq,
    formatVersion: scene.formatVersion,
    state: { formatVersion: scene.formatVersion, scene: scene.scene },
    updatedByUserId: authorKind === "person" ? authorId : null,
    updatedAt: now,
  };
  const committed = await store.commitSnapshot({
    revision,
    expectedPublishedSeq: publishedSeq,
    expectedDraftSeq: baseSeq,
    operation,
    draft: nextDraft,
  });
  if (!committed.committed || committed.revisionId === null || committed.revisionNumber === null) {
    const latest = await store.readDraft(artifactId, tab.tabId);
    return fail("concurrent_edit", "snapshot_raced", { currentSeq: latest?.seq ?? baseSeq });
  }
  return ok(
    restored({
      artifactId,
      seq,
      revision,
      revisionId: committed.revisionId,
      revisionNumber: committed.revisionNumber,
      sha256,
    }),
  );
}

export async function restoreDocument(input: RestoreDocumentInput): Promise<DocumentResult<RestoredDocument>> {
  const { store, artifactId, authorId, authorKind, idempotencyKey } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isIdentifier(authorId)) return fail("validation", "author_id_required");
  if (!(DOCUMENT_AUTHOR_KINDS as readonly string[]).includes(authorKind))
    return fail("validation", "unknown_author_kind");
  if (!isIdentifier(idempotencyKey)) return fail("validation", "idempotency_key_required");
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const resolved = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!resolved.ok) return resolved;
  return rendersScene(kindOf(artifact)) ? restoreScene(input, resolved.value) : restoreText(input, resolved.value);
}

export async function freezeIfDue(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  return freeze({ ...input, force: false });
}

export async function publish(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  return freeze({ ...input, force: true });
}

export function drizzleDocumentStore(database: Database): DocumentStore {
  const db: AppDb = database.db;
  const withSuggestionOps = async (rows: readonly SuggestionRecord[]): Promise<ListedSuggestion[]> => {
    if (rows.length === 0) return [];
    const ops = await db
      .select({
        suggestionId: documentSuggestionRows.suggestionId,
        opIndex: documentSuggestionRows.opIndex,
        blockId: documentSuggestionRows.blockId,
        ifHash: documentSuggestionRows.ifHash,
        op: documentSuggestionRows.op,
      })
      .from(documentSuggestionRows)
      .where(
        inArray(
          documentSuggestionRows.suggestionId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(documentSuggestionRows.suggestionId, documentSuggestionRows.opIndex);
    const grouped = new Map<string, SuggestionOpRecord[]>();
    for (const row of ops) {
      const list = grouped.get(row.suggestionId) ?? [];
      list.push({ ...row, op: row.op as DocumentOperation });
      grouped.set(row.suggestionId, list);
    }
    return rows.map((row) => ({ ...row, ops: grouped.get(row.id) ?? [] }));
  };
  const suggestionRowOf = (row: {
    id: string;
    artifactId: string;
    tabId?: string;
    baseSeq: number;
    baseRev: number;
    authorKind: string;
    authorId: string;
    status: string;
    asOf: string;
    createdAt: Date;
    decidedAt: Date | null;
    decidedBy: string | null;
  }): SuggestionRecord => ({
    ...row,
    authorKind: row.authorKind as DocumentAuthorKind,
    status: row.status as SuggestionStatus,
  });
  return {
    async readArtifact(artifactId) {
      const rows = await db
        .select({
          kind: artifacts.kind,
          publishedSeq: artifacts.publishedSeq,
          currentRevisionId: artifacts.currentRevisionId,
        })
        .from(artifacts)
        .where(eq(artifacts.id, artifactId))
        .limit(1);
      const artifact = rows[0];
      if (!artifact) return null;
      const counts = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(artifactRevisions)
        .where(eq(artifactRevisions.artifactId, artifactId));
      const snapshot = artifact.currentRevisionId
        ? ((
            await db
              .select({
                storageKey: artifactRevisions.storageKey,
                sha256: artifactRevisions.sha256,
                formatVersion: artifactRevisions.formatVersion,
                createdAt: artifactRevisions.createdAt,
              })
              .from(artifactRevisions)
              .where(eq(artifactRevisions.id, artifact.currentRevisionId))
              .limit(1)
          )[0] ?? null)
        : null;
      return {
        artifactId,
        kind: artifact.kind,
        publishedSeq: artifact.publishedSeq,
        currentRevisionId: artifact.currentRevisionId,
        revisionCount: counts[0]?.count ?? 0,
        latestSnapshot: snapshot,
      };
    },
    async readTabs(artifactId) {
      const rows = await db
        .select({
          artifactId: documentTabs.artifactId,
          tabId: documentTabs.tabId,
          name: documentTabs.name,
          position: documentTabs.position,
          publishedSeq: documentTabs.publishedSeq,
          currentRevisionId: documentTabs.currentRevisionId,
        })
        .from(documentTabs)
        .where(eq(documentTabs.artifactId, artifactId))
        .orderBy(documentTabs.position, documentTabs.tabId);
      return rows;
    },
    insertTab: async ({ tab }) => {
      const inserted = await db
        .insert(documentTabs)
        .values({
          artifactId: tab.artifactId,
          tabId: tab.tabId,
          name: tab.name,
          position: tab.position,
          publishedSeq: tab.publishedSeq,
          currentRevisionId: tab.currentRevisionId,
        })
        .onConflictDoNothing({ target: [documentTabs.artifactId, documentTabs.tabId] })
        .returning({ tabId: documentTabs.tabId });
      return { inserted: inserted.length > 0 };
    },
    renameTab: async ({ artifactId, tabId, name }) => {
      const renamed = await db
        .update(documentTabs)
        .set({ name })
        .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
        .returning({ tabId: documentTabs.tabId });
      return renamed.length > 0;
    },
    reorderTabs: ({ artifactId, tabs }) =>
      db.transaction(async (tx) => {
        const rows = await tx
          .select({ tabId: documentTabs.tabId })
          .from(documentTabs)
          .where(eq(documentTabs.artifactId, artifactId))
          .for("update");
        const live = new Set(rows.map((row) => row.tabId));
        if (live.size !== tabs.length || tabs.some((tab) => !live.has(tab.tabId))) return false;
        for (const tab of tabs)
          await tx
            .update(documentTabs)
            .set({ position: tab.position })
            .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tab.tabId)));
        return true;
      }),
    deleteTab: ({ artifactId, tabId }) =>
      db.transaction(async (tx) => {
        const tabRows = await tx
          .select({ tabId: documentTabs.tabId })
          .from(documentTabs)
          .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)))
          .for("update");
        if (tabRows.length === 0) return { deleted: false, storageKeys: [] };
        const revisions = await tx
          .select({ storageKey: artifactRevisions.storageKey })
          .from(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, tabId)));
        await tx
          .delete(documentSuggestions)
          .where(and(eq(documentSuggestions.artifactId, artifactId), eq(documentSuggestions.tabId, tabId)));
        await tx
          .delete(documentBlockRows)
          .where(and(eq(documentBlockRows.artifactId, artifactId), eq(documentBlockRows.tabId, tabId)));
        await tx
          .delete(documentOperations)
          .where(and(eq(documentOperations.artifactId, artifactId), eq(documentOperations.tabId, tabId)));
        await tx
          .delete(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)));
        await tx
          .delete(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, tabId)));
        await tx
          .delete(documentTabs)
          .where(and(eq(documentTabs.artifactId, artifactId), eq(documentTabs.tabId, tabId)));
        return { deleted: true, storageKeys: revisions.map((row) => row.storageKey) };
      }),
    async readDraft(artifactId, tabId) {
      const rows = await db
        .select({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        })
        .from(documentDrafts)
        .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId ?? MAIN_TAB_ID)))
        .limit(1);
      return rows[0] ?? null;
    },
    async insertDraftIfAbsent(record) {
      const tabId = record.tabId ?? MAIN_TAB_ID;
      const inserted = await db
        .insert(documentDrafts)
        .values({
          artifactId: record.artifactId,
          tabId,
          seq: record.seq,
          formatVersion: record.formatVersion,
          state: record.state,
          updatedByUserId: record.updatedByUserId,
          updatedAt: record.updatedAt,
        })
        .onConflictDoNothing({ target: [documentDrafts.artifactId, documentDrafts.tabId] })
        .returning({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        });
      if (inserted[0]) return inserted[0];
      const existing = await db
        .select({
          artifactId: documentDrafts.artifactId,
          tabId: documentDrafts.tabId,
          seq: documentDrafts.seq,
          formatVersion: documentDrafts.formatVersion,
          state: documentDrafts.state,
          updatedByUserId: documentDrafts.updatedByUserId,
          updatedAt: documentDrafts.updatedAt,
        })
        .from(documentDrafts)
        .where(and(eq(documentDrafts.artifactId, record.artifactId), eq(documentDrafts.tabId, tabId)))
        .limit(1);
      return existing[0] ?? record;
    },
    async readBlocks(artifactId, tabId) {
      const rows = await db
        .select({
          tabId: documentBlockRows.tabId,
          blockId: documentBlockRows.blockId,
          kind: documentBlockRows.kind,
          ordinal: documentBlockRows.ordinal,
          line: documentBlockRows.line,
          endLine: documentBlockRows.endLine,
          hash: documentBlockRows.hash,
          seq: documentBlockRows.seq,
          rev: documentBlockRows.rev,
          meta: documentBlockRows.meta,
          deletedAt: documentBlockRows.deletedAt,
        })
        .from(documentBlockRows)
        .where(and(eq(documentBlockRows.artifactId, artifactId), eq(documentBlockRows.tabId, tabId ?? MAIN_TAB_ID)))
        .orderBy(documentBlockRows.ordinal, documentBlockRows.blockId);
      return rows.map((row) => ({
        artifactId,
        ...row,
        kind: row.kind as IndexedBlockKind,
        meta: (row.meta ?? null) as BlockMeta | null,
      }));
    },
    insertBlocks: ({ artifactId, tabId = MAIN_TAB_ID, blocks, expectedSeq }) =>
      db.transaction(async (tx) => {
        const locked = await tx
          .select({ id: artifacts.id })
          .from(artifacts)
          .where(eq(artifacts.id, artifactId))
          .for("update");
        if (locked.length === 0) return { inserted: false };
        const draftRows = await tx
          .select({ seq: documentDrafts.seq })
          .from(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, artifactId), eq(documentDrafts.tabId, tabId)))
          .limit(1);
        if (draftRows[0]?.seq !== expectedSeq) return { inserted: false };
        const live = await tx
          .select({ blockId: documentBlockRows.blockId })
          .from(documentBlockRows)
          .where(
            and(
              eq(documentBlockRows.artifactId, artifactId),
              eq(documentBlockRows.tabId, tabId),
              isNull(documentBlockRows.deletedAt),
            ),
          )
          .limit(1);
        if (live.length > 0) return { inserted: false };
        await tx
          .insert(documentBlockRows)
          .values(
            blocks.map((block) => ({
              artifactId: block.artifactId,
              tabId: block.tabId ?? tabId,
              blockId: block.blockId,
              kind: block.kind,
              ordinal: block.ordinal,
              line: block.line,
              endLine: block.endLine,
              hash: block.hash,
              seq: block.seq,
              rev: block.rev,
              meta: block.meta ?? null,
              deletedAt: block.deletedAt,
            })),
          )
          .onConflictDoNothing();
        return { inserted: true };
      }),
    async readOperation(artifactId, idempotencyKey) {
      const rows = await db
        .select({
          artifactId: documentOperations.artifactId,
          tabId: documentOperations.tabId,
          seq: documentOperations.seq,
          baseSeq: documentOperations.baseSeq,
          authorKind: documentOperations.authorKind,
          authorId: documentOperations.authorId,
          ops: documentOperations.ops,
          result: documentOperations.result,
          idempotencyKey: documentOperations.idempotencyKey,
          payloadDigest: documentOperations.payloadDigest,
          createdAt: documentOperations.createdAt,
        })
        .from(documentOperations)
        .where(
          sql`${documentOperations.artifactId} = ${artifactId} and ${documentOperations.idempotencyKey} = ${idempotencyKey}`,
        )
        .limit(1);
      const row = rows[0];
      if (!row) return null;
      return {
        ...row,
        authorKind: row.authorKind as DocumentAuthorKind,
        result: row.result as "applied" | "rejected",
        ops: Array.isArray(row.ops) ? (row.ops as DocumentOperation[]) : [],
      };
    },
    async readSnapshotAtOrBefore(artifactId, seq, tabId) {
      const rows = await db
        .select({
          seqTo: artifactRevisions.seqTo,
          storageKey: artifactRevisions.storageKey,
          sha256: artifactRevisions.sha256,
          formatVersion: artifactRevisions.formatVersion,
          createdAt: artifactRevisions.createdAt,
        })
        .from(artifactRevisions)
        .where(
          and(
            eq(artifactRevisions.artifactId, artifactId),
            eq(artifactRevisions.tabId, tabId ?? MAIN_TAB_ID),
            lte(artifactRevisions.seqTo, seq),
          ),
        )
        .orderBy(desc(artifactRevisions.seqTo), desc(artifactRevisions.revision))
        .limit(1);
      return rows[0] ?? null;
    },
    async readAppliedOperations(artifactId, afterSeq, toSeq, tabId) {
      const rows = await db
        .select({
          artifactId: documentOperations.artifactId,
          tabId: documentOperations.tabId,
          seq: documentOperations.seq,
          baseSeq: documentOperations.baseSeq,
          authorKind: documentOperations.authorKind,
          authorId: documentOperations.authorId,
          ops: documentOperations.ops,
          result: documentOperations.result,
          idempotencyKey: documentOperations.idempotencyKey,
          payloadDigest: documentOperations.payloadDigest,
          createdAt: documentOperations.createdAt,
        })
        .from(documentOperations)
        .where(
          and(
            eq(documentOperations.artifactId, artifactId),
            eq(documentOperations.tabId, tabId ?? MAIN_TAB_ID),
            eq(documentOperations.result, "applied"),
            gt(documentOperations.seq, afterSeq),
            lte(documentOperations.seq, toSeq),
          ),
        )
        .orderBy(documentOperations.seq);
      return rows.map((row) => ({
        ...row,
        authorKind: row.authorKind as DocumentAuthorKind,
        result: row.result as "applied" | "rejected",
        ops: Array.isArray(row.ops) ? (row.ops as DocumentOperation[]) : [],
      }));
    },
    async reanchorComments({ artifactId, text, blocks }) {
      const rows = await anchoredComments(db, artifactId);
      for (const upgrade of blockAnchorUpgradesOf(text, blocks, rows))
        await setCommentAnchor(db, upgrade.id, upgrade.anchor);
    },
    async readSuggestion(suggestionId) {
      const rows = await db
        .select({
          id: documentSuggestions.id,
          artifactId: documentSuggestions.artifactId,
          tabId: documentSuggestions.tabId,
          baseSeq: documentSuggestions.baseSeq,
          baseRev: documentSuggestions.baseRev,
          authorKind: documentSuggestions.authorKind,
          authorId: documentSuggestions.authorId,
          status: documentSuggestions.status,
          asOf: documentSuggestions.asOf,
          createdAt: documentSuggestions.createdAt,
          decidedAt: documentSuggestions.decidedAt,
          decidedBy: documentSuggestions.decidedBy,
        })
        .from(documentSuggestions)
        .where(eq(documentSuggestions.id, suggestionId))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      const listed = await withSuggestionOps([suggestionRowOf(row)]);
      return listed[0] ?? null;
    },
    async readSuggestions(artifactId, status, tabId) {
      const rows = await db
        .select({
          id: documentSuggestions.id,
          artifactId: documentSuggestions.artifactId,
          tabId: documentSuggestions.tabId,
          baseSeq: documentSuggestions.baseSeq,
          baseRev: documentSuggestions.baseRev,
          authorKind: documentSuggestions.authorKind,
          authorId: documentSuggestions.authorId,
          status: documentSuggestions.status,
          asOf: documentSuggestions.asOf,
          createdAt: documentSuggestions.createdAt,
          decidedAt: documentSuggestions.decidedAt,
          decidedBy: documentSuggestions.decidedBy,
        })
        .from(documentSuggestions)
        .where(
          and(
            eq(documentSuggestions.artifactId, artifactId),
            eq(documentSuggestions.tabId, tabId ?? MAIN_TAB_ID),
            status === undefined ? undefined : eq(documentSuggestions.status, status),
          ),
        )
        .orderBy(documentSuggestions.createdAt, documentSuggestions.id);
      return withSuggestionOps(rows.map(suggestionRowOf));
    },
    insertSuggestion: ({ suggestion, ops }) =>
      db.transaction(async (tx) => {
        const inserted = await tx
          .insert(documentSuggestions)
          .values({
            id: suggestion.id,
            artifactId: suggestion.artifactId,
            tabId: suggestion.tabId ?? MAIN_TAB_ID,
            baseSeq: suggestion.baseSeq,
            baseRev: suggestion.baseRev,
            authorKind: suggestion.authorKind,
            authorId: suggestion.authorId,
            status: suggestion.status,
            asOf: suggestion.asOf,
            createdAt: suggestion.createdAt,
            decidedAt: suggestion.decidedAt,
            decidedBy: suggestion.decidedBy,
          })
          .onConflictDoNothing()
          .returning({ id: documentSuggestions.id });
        if (inserted.length === 0) return { inserted: false };
        await tx.insert(documentSuggestionRows).values(
          ops.map((entry) => ({
            suggestionId: entry.suggestionId,
            opIndex: entry.opIndex,
            blockId: entry.blockId,
            ifHash: entry.ifHash,
            op: entry.op,
          })),
        );
        return { inserted: true };
      }),
    decideSuggestion: async ({ suggestionId, status, decidedBy, decidedAt }) => {
      const updated = await db
        .update(documentSuggestions)
        .set({ status, decidedBy, decidedAt })
        .where(and(eq(documentSuggestions.id, suggestionId), eq(documentSuggestions.status, "open")))
        .returning({ id: documentSuggestions.id });
      return updated.length > 0;
    },
    commitOperation: ({ operation, draft, blocks }) =>
      db.transaction(async (tx) => {
        const tabId = operation.tabId ?? MAIN_TAB_ID;
        const inserted = await tx
          .insert(documentOperations)
          .values({
            artifactId: operation.artifactId,
            tabId,
            seq: operation.seq,
            baseSeq: operation.baseSeq,
            authorKind: operation.authorKind,
            authorId: operation.authorId,
            ops: operation.ops,
            result: operation.result,
            idempotencyKey: operation.idempotencyKey,
            payloadDigest: operation.payloadDigest ?? null,
            createdAt: operation.createdAt,
          })
          .onConflictDoNothing()
          .returning({ id: documentOperations.id });
        if (inserted.length === 0) return { committed: false };
        if (draft) {
          await tx
            .update(documentDrafts)
            .set({
              seq: draft.seq,
              formatVersion: draft.formatVersion,
              state: draft.state,
              updatedByUserId: draft.updatedByUserId,
              updatedAt: draft.updatedAt,
            })
            .where(and(eq(documentDrafts.artifactId, draft.artifactId), eq(documentDrafts.tabId, tabId)));
        }
        if (blocks !== undefined && blocks.length > 0) {
          const touched = blocks.map((block) => block.blockId);
          await tx
            .delete(documentBlockRows)
            .where(
              and(
                eq(documentBlockRows.artifactId, operation.artifactId),
                eq(documentBlockRows.tabId, tabId),
                inArray(documentBlockRows.blockId, touched),
              ),
            );
          await tx.insert(documentBlockRows).values(
            blocks.map((block) => ({
              artifactId: block.artifactId,
              tabId: block.tabId ?? tabId,
              blockId: block.blockId,
              kind: block.kind,
              ordinal: block.ordinal,
              line: block.line,
              endLine: block.endLine,
              hash: block.hash,
              seq: block.seq,
              rev: block.rev,
              meta: block.meta ?? null,
              deletedAt: block.deletedAt,
            })),
          );
        }
        return { committed: true };
      }),
    commitSnapshot: ({ revision, expectedPublishedSeq, expectedDraftSeq, operation, draft }) =>
      db.transaction(async (tx) => {
        const tabId = revision.tabId ?? MAIN_TAB_ID;
        const locked = await tx
          .select({ publishedSeq: artifacts.publishedSeq })
          .from(artifacts)
          .where(eq(artifacts.id, revision.artifactId))
          .for("update");
        const artifact = locked[0];
        if (!artifact) return { committed: false, revisionId: null, revisionNumber: null };
        const tabRows = await tx
          .select({ publishedSeq: documentTabs.publishedSeq })
          .from(documentTabs)
          .where(and(eq(documentTabs.artifactId, revision.artifactId), eq(documentTabs.tabId, tabId)))
          .for("update");
        const tab = tabRows[0];
        const publishedSeq = tabId === MAIN_TAB_ID ? artifact.publishedSeq : (tab?.publishedSeq ?? 0);
        const draftRows = await tx
          .select({ seq: documentDrafts.seq })
          .from(documentDrafts)
          .where(and(eq(documentDrafts.artifactId, revision.artifactId), eq(documentDrafts.tabId, tabId)))
          .for("update");
        if (publishedSeq !== expectedPublishedSeq || (draftRows[0]?.seq ?? publishedSeq) !== expectedDraftSeq)
          return { committed: false, revisionId: null, revisionNumber: null };
        if (operation) {
          const logged = await tx
            .insert(documentOperations)
            .values({
              artifactId: operation.artifactId,
              tabId,
              seq: operation.seq,
              baseSeq: operation.baseSeq,
              authorKind: operation.authorKind,
              authorId: operation.authorId,
              ops: operation.ops,
              result: operation.result,
              idempotencyKey: operation.idempotencyKey,
              createdAt: operation.createdAt,
            })
            .onConflictDoNothing()
            .returning({ id: documentOperations.id });
          if (logged.length === 0) return { committed: false, revisionId: null, revisionNumber: null };
        }
        const counts = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(artifactRevisions)
          .where(and(eq(artifactRevisions.artifactId, revision.artifactId), eq(artifactRevisions.tabId, tabId)));
        const revisionNumber = (counts[0]?.count ?? 0) + 1;
        const revisionId = randomUUID();
        await tx.insert(artifactRevisions).values({
          id: revisionId,
          artifactId: revision.artifactId,
          tabId,
          revision: revisionNumber,
          formatVersion: revision.formatVersion,
          seqFrom: revision.seqFrom,
          seqTo: revision.seqTo,
          sizeBytes: revision.sizeBytes,
          sha256: revision.sha256,
          storageKey: revision.storageKey,
          blockIndex: revision.blockIndex,
          createdAt: revision.createdAt,
        });
        if (tab !== undefined)
          await tx
            .update(documentTabs)
            .set({ publishedSeq: revision.seqTo, currentRevisionId: revisionId })
            .where(and(eq(documentTabs.artifactId, revision.artifactId), eq(documentTabs.tabId, tabId)));
        if (tabId === MAIN_TAB_ID)
          await tx
            .update(artifacts)
            .set({ currentRevisionId: revisionId, publishedSeq: revision.seqTo, updatedAt: sql`now()` })
            .where(eq(artifacts.id, revision.artifactId));
        if (draft) {
          const moved = {
            seq: draft.seq,
            formatVersion: draft.formatVersion,
            state: draft.state,
            updatedByUserId: draft.updatedByUserId,
            updatedAt: draft.updatedAt,
          };
          await tx
            .insert(documentDrafts)
            .values({ artifactId: draft.artifactId, tabId, ...moved })
            .onConflictDoUpdate({ target: [documentDrafts.artifactId, documentDrafts.tabId], set: moved });
        }
        return { committed: true, revisionId, revisionNumber };
      }),
  };
}
