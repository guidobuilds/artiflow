import { createHash } from "node:crypto";

import { DOCUMENT_AUTHOR_KINDS, DOCUMENT_FORMAT_VERSION } from "./constants.ts";
import type { StorageErrorKind } from "../../adapters/storage/driver.ts";
import { newRevisionStorageKey, type ArtifactStore } from "../storage/artifact-store.ts";
import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  frameHtmlOf,
  readScene,
  sceneBlockIndex,
  sceneBytes,
  validateScene,
  validateSceneV2,
  type Scene,
  type SceneAnyDocument,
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
import {
  isSupportedDocumentFormatVersion,
  parseDocumentFormatVersion,
  readRevisionBytes,
} from "@artiflow/domain/doc-readers";
import {
  DOC_FORMAT_VERSION,
  generateDocNodeId,
  validateDocState,
  type DocState as DocStateValue,
} from "@artiflow/domain/doc";
import { cloneDocWithFreshIds } from "@artiflow/domain/doc-navigation";
import { sceneArtboardDigest } from "@artiflow/domain/scene-artboard";
import { rendersScene } from "@artiflow/domain/kinds";
import type { ArtboardOpRejection } from "@artiflow/domain/artboard-edits";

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
  | "storage"
  | "error";

export type DocumentFailure = {
  ok: false;
  kind: DocumentErrorKind;
  reason: string;
  currentSeq?: number;
  opIndex?: number;
  frameId?: string;
  currentHtmlDigest?: string;
  artboard?: ArtboardOpRejection;
  formatVersion?: unknown;
  expectedFormatVersion?: number;
  actualFormatVersion?: number;
};
export type DocumentResult<T> = { ok: true; value: T } | DocumentFailure;

export type DocumentOperationsBatch = SceneOperation[] | readonly unknown[];
export type DraftSceneContent = { formatVersion: number; scene: Scene | SceneV2 };
export type DraftDocContent = DocStateValue;
export type DocumentDraftContent = DraftSceneContent | DraftDocContent;
export type OperationLogEnvelope = { opFormat: string; schemaVersion?: unknown; ops: readonly unknown[] };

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
  protectedNodes?: string[];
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
  ops: DocumentOperationsBatch | OperationLogEnvelope;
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

export type DocumentNotice = { code: string; ids?: string[] };

export type DocumentStore = {
  readArtifact(artifactId: string): Promise<ArtifactDocumentState | null>;
  readTabs?(artifactId: string): Promise<TabRecord[]>;
  insertTab?(input: InsertTabInput): Promise<{ inserted: boolean }>;
  renameTab?(input: { artifactId: string; tabId: string; name: string }): Promise<boolean>;
  reorderTabs?(input: { artifactId: string; tabs: readonly { tabId: string; position: number }[] }): Promise<boolean>;
  deleteTab?(input: { artifactId: string; tabId: string }): Promise<{ deleted: boolean; storageKeys: string[] }>;
  insertTabWithDraft?(input: InsertTabWithDraftInput): Promise<{ inserted: boolean }>;
  listTabTrash?(artifactId: string): Promise<TabTrashRecord[]>;
  restoreTabFromTrash?(input: {
    artifactId: string;
    trashId: string;
    tab: TabRecord;
  }): Promise<{ restored: boolean; reason?: "trash_missing" | "tab_exists" }>;
  readDraft(artifactId: string, tabId?: string): Promise<DraftRecord | null>;
  insertDraftIfAbsent(record: DraftRecord): Promise<DraftRecord>;
  readOperation(artifactId: string, idempotencyKey: string): Promise<OperationRecord | null>;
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
  }): Promise<{ committed: boolean }>;
  commitSnapshot(input: {
    revision: SnapshotRecord;
    expectedPublishedSeq: number;
    expectedDraftSeq: number;
    operation?: OperationRecord;
    draft?: DraftRecord;
  }): Promise<CommitSnapshotOutcome>;
};

export type OpenedDraftText = {
  artifactId: string;
  seq: number;
  publishedSeq: number;
  formatVersion: number;
  kind: string;
  text: string;
  scene: Scene | SceneV2;
};

export type OpenedDraftDoc = {
  artifactId: string;
  seq: number;
  publishedSeq: number;
  formatVersion: 2;
  kind: string;
  doc: DocStateValue;
  text?: never;
  scene: null;
};
export type OpenedDraft = OpenedDraftText | OpenedDraftDoc;

export type SnapshotAtSeq = {
  seqTo: number;
  storageKey: string;
  sha256: string;
  formatVersion: number;
  createdAt?: Date;
};
export type FrameHtmlChange = { id: string; htmlSha256: string };
export type AppliedOperations = {
  artifactId: string;
  seq: number;
  applied: number;
  replayed: boolean;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames: FrameHtmlChange[];
  notices: DocumentNotice[];
};
export type PublishState = "published" | "pending" | "failed";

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
  artifactStore: ArtifactStore;
  artifactId: string;
  tabId?: string;
  now?: Date;
};

export type ApplyOperationsInput = OpenDraftInput & {
  authorKind: DocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: readonly SceneOperation[];
  payloadFingerprint?: string;
  notify?: boolean;
  htmlCompleteness?: boolean;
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

export type DocOperationReplayInput = {
  state: DocStateValue;
  ops: readonly unknown[];
  seq: number;
  tabId?: string;
};
export type DocOperationReplayResult =
  { ok: true; state: DocStateValue } | { ok: false; reason: string; opIndex?: number };
export type DocOperationApplier = (
  input: DocOperationReplayInput,
) => DocOperationReplayResult | Promise<DocOperationReplayResult>;

export type RestoreDocumentInput = OpenDraftInput & {
  authorKind: DocumentAuthorKind;
  authorId: string;
  idempotencyKey: string;
  formatVersion?: number;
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
    currentHtmlDigest?: string;
    artboard?: ArtboardOpRejection;
    formatVersion?: unknown;
    expectedFormatVersion?: number;
    actualFormatVersion?: number;
  } = {},
): DocumentFailure => ({ ok: false, kind, reason, ...extra });
const isIdentifier = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const storageKind = (kind: StorageErrorKind): DocumentErrorKind =>
  kind === "not_found" ? "not_found" : kind === "validation" ? "validation" : "storage";

const isSceneContent = (content: DocumentDraftContent): content is DraftSceneContent => "scene" in content;
const isDocContent = (content: DocumentDraftContent): content is DraftDocContent => !("scene" in content);
const kindOf = (artifact: ArtifactDocumentState): string => artifact.kind ?? "doc";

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
  artifactStore: ArtifactStore;
  artifactId: string;
  tabId: string;
};

export type TabDraftSnapshot = {
  tabId: string;
  seq: number;
  formatVersion: number;
  state: unknown;
  anchors?: unknown[];
  anchorMap?: Record<string, unknown>;
  protectedNodes?: string[];
};

export type InsertTabWithDraftInput = { tab: TabRecord; draft: TabDraftSnapshot };

export type TabTrashRecord = {
  id: string;
  artifactId: string;
  tabId: string;
  name: string;
  position: number;
  formatVersion: number;
  seq: number;
  deletedAt: Date;
};

export type DuplicateTabInput = {
  store: DocumentStore;
  artifactId: string;
  sourceTabId: string;
  tabId: string;
  name: string;
  position?: number;
};

export type ListTabTrashInput = { store: DocumentStore; artifactId: string };

export type RecoverTabInput = {
  store: DocumentStore;
  artifactId: string;
  trashId: string;
  tabId?: string;
  name?: string;
  position?: number;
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

const emptyDocTabState = (): DocStateValue | null => {
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [{ type: "paragraph", attrs: { nodeId: generateDocNodeId() }, content: [] }],
    },
  });
  return validated.ok ? validated.value : null;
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
  if (kindOf(artifact) !== "doc") return fail("validation", "wrong_kind");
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
  const tabState = emptyDocTabState();
  if (tabState === null) return fail("error", "draft_state_invalid");
  const inserted = await store.insertTab({ tab });
  if (!inserted.inserted) return fail("concurrent_edit", "tab_insert_raced");
  await store.insertDraftIfAbsent({
    artifactId,
    tabId: tab.tabId,
    seq: 0,
    formatVersion: DOC_FORMAT_VERSION,
    state: tabState,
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
  const { store, artifactStore, artifactId, tabId } = input;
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
  for (const storageKey of removed.storageKeys) await artifactStore.deleteRevision(storageKey);
  return ok({ artifactId, tabId, droppedRevisions: removed.storageKeys });
}

const uniqueRecoveredTabId = (base: string, taken: ReadonlySet<string>): string => {
  if (!taken.has(base)) return base;
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const addition = suffix === 1 ? "-r" : `-r${suffix}`;
    const candidate = `${base.slice(0, 32 - addition.length)}${addition}`;
    if (isTabId(candidate) && !taken.has(candidate)) return candidate;
  }
  return "tab";
};

const uniqueCopyTabId = (sourceTabId: string, taken: ReadonlySet<string>): string => {
  const base = `${sourceTabId}-copy`.slice(0, 32);
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const addition = `-copy-${suffix}`;
    const candidate = `${sourceTabId.slice(0, 32 - addition.length)}${addition}`;
    if (isTabId(candidate) && !taken.has(candidate)) return candidate;
  }
  return "tab";
};

export async function duplicateTab(
  input: DuplicateTabInput,
): Promise<DocumentResult<{ tab: TabRecord; sourceTabId: string }>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (!isTabId(input.sourceTabId)) return fail("validation", "tab_id_invalid");
  if (!isTabId(input.tabId)) return fail("validation", "tab_id_invalid");
  const name = tabNameOf(input.name);
  if (!name.ok) return name;
  if (store.insertTabWithDraft === undefined) return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  if (kindOf(artifact) !== "doc") return fail("validation", "wrong_kind");
  const tabs = await tabsOf(store, artifactId);
  const source = tabs.find((tab) => tab.tabId === input.sourceTabId);
  if (source === undefined) return fail("validation", "unknown_tab");
  if (tabs.some((tab) => tab.tabId === input.tabId)) return fail("validation", "tab_exists");
  const position = input.position ?? (tabs.at(-1)?.position ?? -1) + 1;
  if (!Number.isSafeInteger(position) || position < 0) return fail("validation", "tab_position_invalid");
  const draft = await store.readDraft(artifactId, input.sourceTabId);
  if (draft === null) return fail("validation", "source_tab_has_no_draft");
  let state: unknown = draft.state;
  if (draft.formatVersion === DOC_FORMAT_VERSION) {
    const validated = validateDocState(draft.state, { tabId: input.sourceTabId });
    if (!validated.ok) return fail("validation", validated.error.reason);
    const cloned = cloneDocWithFreshIds(validated.value, generateDocNodeId);
    if (!cloned.ok) return fail("validation", cloned.reason);
    state = cloned.value;
  }
  const tab: TabRecord = {
    artifactId,
    tabId: input.tabId,
    name: name.value,
    position,
    publishedSeq: 0,
    currentRevisionId: null,
  };
  const inserted = await store.insertTabWithDraft({
    tab,
    draft: {
      tabId: input.tabId,
      seq: 0,
      formatVersion: draft.formatVersion,
      state,
      anchors: [],
      anchorMap: {},
      protectedNodes: [],
    },
  });
  if (!inserted.inserted) return fail("concurrent_edit", "tab_insert_raced");
  return ok({ tab, sourceTabId: input.sourceTabId });
}

export async function listDeletedTabs(input: ListTabTrashInput): Promise<DocumentResult<TabTrashRecord[]>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (store.listTabTrash === undefined) return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  return ok(await store.listTabTrash(artifactId));
}

export async function recoverTab(input: RecoverTabInput): Promise<DocumentResult<TabRecord>> {
  const { store, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  if (typeof input.trashId !== "string" || input.trashId.length === 0) return fail("validation", "trash_id_invalid");
  if (store.listTabTrash === undefined || store.restoreTabFromTrash === undefined)
    return fail("error", "tab_store_unavailable");
  const artifact = await store.readArtifact(artifactId);
  if (artifact === null) return fail("not_found", "artifact_not_found");
  if (kindOf(artifact) !== "doc") return fail("validation", "wrong_kind");
  const trash = (await store.listTabTrash(artifactId)).find((entry) => entry.id === input.trashId);
  if (trash === undefined) return fail("validation", "trash_missing");
  const tabs = await tabsOf(store, artifactId);
  const taken = new Set(tabs.map((tab) => tab.tabId));
  let tabId: string;
  if (input.tabId !== undefined) {
    if (!isTabId(input.tabId)) return fail("validation", "tab_id_invalid");
    if (taken.has(input.tabId)) return fail("validation", "tab_exists");
    tabId = input.tabId;
  } else {
    tabId = uniqueRecoveredTabId(trash.tabId, taken);
  }
  const name = tabNameOf(input.name ?? trash.name);
  if (!name.ok) return name;
  const position = input.position ?? (tabs.at(-1)?.position ?? -1) + 1;
  if (!Number.isSafeInteger(position) || position < 0) return fail("validation", "tab_position_invalid");
  const tab: TabRecord = {
    artifactId,
    tabId,
    name: name.value,
    position,
    publishedSeq: 0,
    currentRevisionId: null,
  };
  const restored = await store.restoreTabFromTrash({ artifactId, trashId: input.trashId, tab });
  if (!restored.restored) {
    if (restored.reason === "trash_missing") return fail("validation", "trash_missing");
    if (restored.reason === "tab_exists") return fail("validation", "tab_exists");
    return fail("concurrent_edit", "tab_restore_raced");
  }
  return ok(tab);
}

export { uniqueCopyTabId };

const isOpenedDoc = (opened: OpenedDraft): opened is OpenedDraftDoc => "doc" in opened;

const openedOf = (
  artifactId: string,
  seq: number,
  publishedSeq: number,
  kind: string,
  content: DocumentDraftContent,
): OpenedDraft => {
  if (isDocContent(content))
    return { artifactId, seq, publishedSeq, formatVersion: DOC_FORMAT_VERSION, kind, doc: content, scene: null };
  return {
    artifactId,
    seq,
    publishedSeq,
    formatVersion: content.formatVersion,
    kind,
    text: canonicalScene(content.scene),
    scene: content.scene,
  };
};

const RETIRED_SCENE_REASONS = new Set(["unsupported_format_version", "unsupported_artboard_source"]);

const sceneContentOf = (value: unknown): DocumentResult<Scene> => {
  const checked = validateScene(value);
  if (checked.ok) return ok(checked.value);
  return fail("error", RETIRED_SCENE_REASONS.has(checked.reason) ? "unsupported_scene_format" : "draft_state_invalid");
};

const draftContentOf = (record: DraftRecord): DocumentResult<DocumentDraftContent> => {
  const rawVersion = record.formatVersion;
  if (!isSupportedDocumentFormatVersion(rawVersion))
    return fail("error", "unsupported_document_version", { formatVersion: rawVersion });
  const state = record.state;
  if (!isRecord(state)) return fail("error", "draft_state_invalid");
  if ("scene" in state) {
    const scene = sceneContentOf(state.scene);
    if (!scene.ok) return scene;
    return ok({ formatVersion: rawVersion, scene: scene.value });
  }
  if (rawVersion === DOC_FORMAT_VERSION) {
    if (state.kind !== "doc") return fail("error", "draft_state_invalid");
    const validated = validateDocState(state, record.tabId === undefined ? {} : { tabId: record.tabId });
    if (!validated.ok) {
      if (validated.error.code === "unsupported_document_version")
        return fail("error", "unsupported_document_version", {
          formatVersion: validated.error.detail?.formatVersion,
        });
      return fail("error", "draft_state_invalid");
    }
    return ok(validated.value);
  }
  return fail("error", "version_mismatch", {
    expectedFormatVersion: DOC_FORMAT_VERSION,
    actualFormatVersion: rawVersion,
  });
};

async function materialise(input: {
  store: DocumentStore;
  artifactStore: ArtifactStore;
  artifact: ArtifactDocumentState;
  tab: TabDocumentState;
  now: Date;
}): Promise<DocumentResult<OpenedDraft>> {
  const { store, artifactStore, artifact, tab, now } = input;
  const kind = kindOf(artifact);
  let content: DocumentDraftContent | null = null;
  if (tab.latestSnapshot) {
    const read = await artifactStore.getRevision(tab.latestSnapshot.storageKey, tab.latestSnapshot.sha256);
    if (!read.ok) return fail(storageKind(read.kind), read.reason);
    const formatVersion = tab.latestSnapshot.formatVersion;
    const parsedVersion = parseDocumentFormatVersion(formatVersion, tab.tabId);
    if (!parsedVersion.ok) {
      const formatVersion = parsedVersion.error.formatVersion;
      return fail("error", "unsupported_document_version", formatVersion === undefined ? {} : { formatVersion });
    }
    if (rendersScene(kind)) {
      const decoded = decodeMarkdownText(read.value.bytes);
      if (!decoded.ok) return fail("error", "snapshot_is_not_valid_utf8");
      const parsed = readScene(decoded.text);
      if (!parsed.ok) return fail("error", "snapshot_is_not_valid_scene");
      content = { formatVersion, scene: parsed.value };
    } else {
      const decoded = readRevisionBytes(read.value.bytes, formatVersion, { tabId: tab.tabId });
      if (!decoded.ok)
        return fail(
          "error",
          decoded.error.code === "unsupported_document_version"
            ? "unsupported_document_version"
            : "snapshot_is_not_valid_document",
          decoded.error.formatVersion === undefined ? {} : { formatVersion: decoded.error.formatVersion },
        );
      content = decoded.value;
    }
  } else if (rendersScene(kind)) {
    content = {
      formatVersion: SCENE_FORMAT_VERSION,
      scene: { formatVersion: SCENE_FORMAT_VERSION, pages: [{ id: "page-1", name: "Page 1" }], frames: [] } as SceneV2,
    };
  }
  if (content === null) {
    const initialDoc = emptyDocTabState();
    if (initialDoc === null) return fail("error", "draft_state_invalid");
    content = initialDoc;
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
};

const contentOfOpened = (opened: OpenedDraft): DocumentDraftContent => {
  if ("doc" in opened) return opened.doc;
  return { formatVersion: opened.formatVersion, scene: opened.scene };
};

export async function openDraft(input: OpenDraftInput): Promise<DocumentResult<OpenedDraft>> {
  const { store, artifactStore, artifactId } = input;
  if (!isIdentifier(artifactId)) return fail("validation", "artifact_id_required");
  const artifact = await store.readArtifact(artifactId);
  if (!artifact) return fail("not_found", "artifact_not_found");
  const now = input.now ?? new Date();
  const tab = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!tab.ok) return tab;
  const draft = await store.readDraft(artifactId, tab.value.tabId);
  if (!draft) {
    const materialised = await materialise({ store, artifactStore, artifact, tab: tab.value, now });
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

const loggedOperationCount = (ops: unknown): number => {
  if (Array.isArray(ops)) return ops.length;
  if (isRecord(ops) && Array.isArray(ops.ops)) return ops.ops.length;
  return 0;
};

const replayOf = (record: OperationRecord): AppliedOperations => ({
  artifactId: record.artifactId,
  seq: record.seq,
  applied: loggedOperationCount(record.ops),
  replayed: true,
  boxes: [],
  violations: [],
  frames: [],
  notices: [],
});

const htmlByFrameId = (scene: SceneAnyDocument): Map<string, string> => {
  const html = new Map<string, string>();
  for (const frame of scene.frames) {
    const value = frameHtmlOf(frame);
    if (value !== null) html.set(frame.id, value);
  }
  return html;
};

const changedFrameHtml = (before: SceneAnyDocument, after: SceneAnyDocument): FrameHtmlChange[] => {
  const previous = htmlByFrameId(before);
  const next = htmlByFrameId(after);
  const ids = [...previous.keys(), ...[...next.keys()].filter((id) => !previous.has(id))];
  const changes: FrameHtmlChange[] = [];
  for (const id of ids) {
    const was = previous.get(id);
    const now = next.get(id);
    if (was === now) continue;
    const html = now ?? was;
    if (html === undefined) continue;
    changes.push({ id, htmlSha256: sceneArtboardDigest(html) });
  }
  return changes;
};

export async function applyOperations(input: ApplyOperationsInput): Promise<DocumentResult<AppliedOperations>> {
  const { store, artifactStore, artifactId, authorKind, authorId, baseSeq, idempotencyKey, ops } = input;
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
  const opened = await openDraft({ store, artifactStore, artifactId, tabId, now: input.now });
  if (!opened.ok) return opened;
  const draft = opened.value;
  if (isOpenedDoc(draft))
    return fail("operation_rejected", "version_mismatch", {
      currentSeq: draft.seq,
      expectedFormatVersion: 2,
      actualFormatVersion: 2,
    });
  if (!rendersScene(draft.kind)) return fail("validation", "wrong_kind");
  if (baseSeq !== draft.seq)
    return fail("concurrent_edit", "base_sequence_is_stale", { currentSeq: draft.seq });
  const before = draft.scene;
  const sceneOperations = ops as SceneOperation[];
  const applied = applySceneOperations(before, sceneOperations, {
    htmlDigest: sceneArtboardDigest,
    ...(input.htmlCompleteness === undefined ? {} : { htmlCompleteness: input.htmlCompleteness }),
  });
  const now = input.now ?? new Date();
  const seq = draft.seq + 1;
  const operation: OperationRecord = {
    artifactId,
    tabId,
    seq,
    baseSeq,
    authorKind,
    authorId,
    ops: [...sceneOperations],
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
        formatVersion: applied.value.formatVersion,
        state: { formatVersion: applied.value.formatVersion, scene: applied.value.scene },
        updatedByUserId: authorKind === "person" ? authorId : null,
        updatedAt: now,
      }
    : null;
  const committed = await store.commitOperation({ operation, draft: nextDraft });
  if (!committed.committed) {
    const raced = await store.readOperation(artifactId, idempotencyKey);
    if (raced) {
      const racedDigest = raced.payloadDigest ?? operationDigest(raced.ops);
      if (raced.result === "applied" && racedDigest === fingerprint) return ok(replayOf(raced));
      return fail(
        "operation_rejected",
        raced.result === "applied" ? "request_payload_mismatch" : "replayed_rejection",
        { currentSeq: await liveSeqOr(raced.seq) },
      );
    }
    const current = await store.readDraft(artifactId, tabId);
    return fail("concurrent_edit", "sequence_taken", { currentSeq: current?.seq ?? draft.seq });
  }
  if (!applied.ok)
    return fail("operation_rejected", applied.reason, {
      currentSeq: draft.seq,
      opIndex: applied.opIndex,
      ...(applied.detail.currentHtmlDigest === undefined
        ? {}
        : { currentHtmlDigest: applied.detail.currentHtmlDigest }),
      ...(applied.detail.artboard === undefined ? {} : { artboard: applied.detail.artboard }),
    });
  if (input.notify !== false) announceApplied({ artifactId, tabId, seq, baseSeq, authorKind, authorId });
  return ok({
    artifactId,
    seq,
    applied: applied.value.applied,
    replayed: false,
    boxes: applied.value.boxes,
    violations: applied.value.violations,
    frames: changedFrameHtml(before, applied.value.scene),
    notices: [],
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
  const freezing = {
    store: input.store,
    artifactStore: input.artifactStore,
    artifactId: input.artifactId,
    tabId,
    now: input.now,
  };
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
  artifactStore: ArtifactStore;
  artifactId: string;
  storageKey: string;
}): Promise<void> => {
  const artifact = await input.store.readArtifact(input.artifactId);
  if (artifact?.latestSnapshot?.storageKey === input.storageKey) return;
  await input.artifactStore.deleteRevision(input.storageKey);
};

async function freeze(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  const { store, artifactStore, artifactId } = input;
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
  const firstRevision = tabId !== MAIN_TAB_ID && tab.currentRevisionId === null;
  if (input.force !== true && !firstRevision && pending < FREEZE_OPERATION_THRESHOLD && elapsed < FREEZE_INTERVAL_MS)
    return unfrozen(artifactId, publishedSeq, draftSeq);
  const state = draftContentOf(draft);
  if (!state.ok) return state;
  if (!rendersScene(kindOf(artifact)) || !isSceneContent(state.value))
    return fail("validation", "version_mismatch", {
      currentSeq: draftSeq,
      expectedFormatVersion: 2,
      actualFormatVersion: state.value.formatVersion,
    });
  const bytes = sceneBytes(state.value.scene);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = newRevisionStorageKey();
  const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
  if (!stored.ok) {
    await dropUnreferencedBytes({ store, artifactStore, artifactId, storageKey });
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
    blockIndex: sceneBlockIndex(state.value.scene),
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
    await dropUnreferencedBytes({ store, artifactStore, artifactId, storageKey });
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

const replaceWholeScene = (scene: Scene | SceneV2, replacement: Scene | SceneV2) =>
  applySceneOperations(scene, [{ op: "replace_scene", scene: replacement }], { htmlCompleteness: false });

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

async function restoreScene(
  input: RestoreDocumentInput,
  tab: TabDocumentState,
): Promise<DocumentResult<RestoredDocument>> {
  const { store, artifactStore, artifactId, authorKind, authorId, idempotencyKey } = input;
  const pinned = input.scene;
  if (pinned === undefined) return fail("validation", "scene_required");
  const checked = isRecord(pinned) && pinned.formatVersion === 2 ? validateSceneV2(pinned) : validateScene(pinned);
  if (!checked.ok) return fail("validation", "scene_invalid");
  const now = input.now ?? new Date();
  const opened = await openDraft({ store, artifactStore, artifactId, tabId: tab.tabId, now });
  if (!opened.ok) return opened;
  const current = opened.value;
  if (isOpenedDoc(current))
    return fail("operation_rejected", "version_mismatch", {
      currentSeq: current.seq,
      expectedFormatVersion: 2,
      actualFormatVersion: 2,
    });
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
  const stored = await artifactStore.putRevisionAtKey(storageKey, bytes, sha256);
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
  if (input.formatVersion !== undefined) {
    const parsed = parseDocumentFormatVersion(input.formatVersion, tabIdOf(input));
    if (!parsed.ok) {
      const formatVersion = parsed.error.formatVersion;
      return fail("validation", "unsupported_document_version", formatVersion === undefined ? {} : { formatVersion });
    }
    if (!rendersScene(kindOf(artifact)) && parsed.value !== DOCUMENT_FORMAT_VERSION)
      return fail("operation_rejected", "version_mismatch", {
        expectedFormatVersion: DOCUMENT_FORMAT_VERSION,
        actualFormatVersion: parsed.value,
      });
  }
  const resolved = await ensureTab({ store, artifact, tabId: tabIdOf(input) });
  if (!resolved.ok) return resolved;
  if (!rendersScene(kindOf(artifact)))
    return fail("operation_rejected", "version_mismatch", {
      expectedFormatVersion: DOCUMENT_FORMAT_VERSION,
      actualFormatVersion: DOCUMENT_FORMAT_VERSION,
    });
  return restoreScene(input, resolved.value);
}

export async function freezeIfDue(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  return freeze({ ...input, force: false });
}

export async function publish(input: FreezeInput): Promise<DocumentResult<FreezeOutcome>> {
  return freeze({ ...input, force: true });
}
