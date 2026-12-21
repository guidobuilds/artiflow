import type { AnyCommentAnchor } from "@artiflow/domain/comment-anchors";
import type { DocAnchorWire } from "@artiflow/contracts/comments";
import type { ArtboardOpRejection } from "@artiflow/domain/artboard-edits";
import type { DocState } from "@artiflow/domain/doc";
import type { DocNotificationListWire } from "@artiflow/domain/doc-notifications";
import type { DocumentOperation } from "@artiflow/domain/document-operations";
import type { SceneNodeBox, SceneOperation, SceneViolation } from "@artiflow/domain/scene-operations";
import { UUID_RE, HEX_SHA256, BASE64 } from "./constants.ts";

export type McpExecutor = object | undefined;

export type McpDocDraft = {
  artifactId: string;
  tabId: string;
  seq: number;
  publishedSeq: number;
  revisionId: string | null;
  state: DocState;
  protectedNodes: readonly string[];
};

export type McpDocCreateInput = {
  ownerId: string;
  title: string;
  tabId?: string;
  state?: DocState;
  markdown?: string;
  format?: string;
  filename?: string;
};

export type McpDocCreated = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  tabId: string;
  seq: number;
  digest: string;
  state: DocState;
  sizeBytes: number;
  sha256: string;
};

export type McpDocReadCall = {
  artifactId: string;
  tabId?: string;
  caller: { userId: string; scopes: readonly string[] };
};

export type McpCaps = {
  maxArtifactBytes: number;
  maxChunkBytes: number;
  maxCommentBody: number;
  maxCommentQuote: number;
};

export type McpResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      kind: string;
      reason: string;
      currentRevisionId?: string | null;
      currentSeq?: number;
      opIndex?: number;
      tabId?: string;
      blockId?: string;
      currentHash?: string;
      currentRev?: number;
      nearest?: readonly { blockId: string; line: number; hash: string; rev: number }[];
      artifactKind?: string;
      maxBytes?: number;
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
      formatVersion?: unknown;
      expectedFormatVersion?: number;
      actualFormatVersion?: number;
      nodeId?: string;
      pointer?: string;
      expected?: string;
      detail?: Record<string, unknown>;
      validation?: unknown;
      currentSourceSeq?: number;
      currentTargetSeq?: number;
    };

export type McpGenerationPlacement = {
  pageId?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type McpGenerationReservation = {
  id: string;
  label: string;
  state: "pending" | "completed" | "withdrawn";
  placement?: McpGenerationPlacement;
  type?: string;
  level?: number;
  guard?: string;
};

export type McpGenerationIntent = { label: string; reservationId?: string } | null;

export type McpGenerationBlock = {
  sessionId: string;
  nextIntent?: { label: string; reservationId?: string } | null;
  close?: boolean;
};

export type McpGenerationMutation =
  | { kind: "activity"; activity: string }
  | { kind: "intent"; intent: { label: string; reservationId?: string } | null }
  | {
      kind: "append";
      reservations: readonly {
        label: string;
        placement?: McpGenerationPlacement;
        type?: string;
        level?: number;
      }[];
    }
  | { kind: "withdraw"; reservationIds: readonly string[] }
  | { kind: "cancel" }
  | { kind: "fail" }
  | { kind: "complete" }
  | { kind: "resume" };

export type McpGenerationSnapshot = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: "doc" | "canvas";
  formatVersion?: 2;
  title: string | null;
  status: "active" | "completed" | "cancelled" | "failed";
  activity: "working" | "idle";
  currentIntent: McpGenerationIntent;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly McpGenerationReservation[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
  draftSeq: number;
  publishedSeq: number;
};

export type McpGenerationBatch = McpGenerationSnapshot & {
  contentSeq: number;
  completedReservationIds: readonly string[];
  remaining: readonly string[];
};

export type McpEditAnnouncementTarget =
  | { kind: "insert-block"; afterBlockId?: string }
  | { kind: "replace-block"; blockId: string }
  | { kind: "add-frame"; pageId?: string; placement?: McpGenerationPlacement }
  | { kind: "edit-frame"; frameId: string }
  | { kind: "move-frame"; frameId: string };

export type McpEditAnnounceInput = {
  ownerId: string;
  artifactId: string;
  tabId?: string;
  target: McpEditAnnouncementTarget;
};

export type McpEditAnnouncement = {
  announcementId: string;
  artifactId: string;
  tabId: string;
  kind: "doc" | "canvas";
  target: McpEditAnnouncementTarget;
  createdAt: string;
  expiresAt: string;
};

export type McpGenerationUpdateResult = McpGenerationSnapshot & {
  replayed: boolean;
  reservationsAdded: readonly McpGenerationReservation[];
  reservationsWithdrawn: readonly string[];
};
export type McpGenerationStartInput = {
  ownerId: string;
  title: string;
  kind?: "doc" | "canvas";
  outline?: readonly {
    label: string;
    placement?: { pageId?: string; x: number; y: number; w: number; h: number };
    type?: string;
    level?: number;
  }[];
  idempotencyKey: string;
};
export type McpGenerationGetInput = {
  ownerId: string;
  sessionId?: string;
  artifactId?: string;
  tabId?: string;
};
export type McpGenerationUpdateCommand = McpGenerationGetInput & {
  idempotencyKey: string;
  expectedProgressSeq?: number;
  mutation: McpGenerationMutation;
  scopes?: readonly string[];
  channel?: "mcp" | "plugin";
};

export type McpUploadRow = {
  id: string;
  ownerId: string;
  status: string;
  declaredSizeBytes: number;
  declaredSha256: string;
  expiresAt: Date;
};
export type McpChunkRow = { uploadId: string; chunkIndex: number; sizeBytes: number; sha256: string };
export type McpChunkListing = { chunks: McpChunkRow[]; receivedBytes: number };

export type McpCreateUploadInput = {
  ownerId: string;
  uploadId: string;
  declaredSizeBytes: number;
  declaredSha256: string;
};
export type McpPutChunkInput = {
  ownerId: string;
  uploadId: string;
  chunkIndex: number;
  sizeBytes: number;
  sha256: string;
};

export type McpCommitInput = {
  ownerId: string;
  uploadId: string;
  bytes: Uint8Array;
  artifactId?: string;
  title?: string | null;
  expectedRevisionId?: string;
  kind?: string;
};
export type McpWriteInput = Omit<McpCommitInput, "uploadId">;
export type McpCommitted = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  observedSizeBytes: number;
  sizeBytes?: number;
};

export type McpRevisionInput = {
  revision: number;
  sizeBytes: number;
  sha256: string;
  storageKey: string;
  observedSizeBytes: number;
};
export type McpCasInput = {
  artifactId: string;
  ownerId: string;
  expectedRevisionId: string | null;
  next: McpRevisionInput;
};
export type McpCurrentState = {
  currentRevisionId: string | null;
  observedSizeBytes: number | null;
  deletedAt: Date | null;
  revisionCount: number;
  kind: string;
};
export type McpReadRevision = {
  id: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  formatVersion?: number | null;
  deletedAt: Date | null;
  kind: string;
  title: string | null;
};

export type McpRenameInput = {
  artifactId: string;
  ownerId: string;
  title: string;
  expectedRevisionId: string | null;
};

export type McpCommentRow = {
  id: string;
  authorId: string;
  authorName: string | null;
  authorImage: string | null;
  anchor: unknown;
  body: string;
  parentId: string | null;
  tabId: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
};
export type McpCommentDocument = {
  id: string;
  kind: string;
  ownerId: string;
  access: string;
  deletedAt: Date | null;
};
export type McpDocCommentAddInput = {
  artifactId: string;
  userId: string;
  body: string;
  anchor: DocAnchorWire;
  tabId?: string;
  surface: "mcp" | "plugin" | "api";
  scopes: readonly string[];
};
export type McpCommentInsert = {
  artifactId: string;
  authorId: string;
  parentId: string | null;
  anchor: AnyCommentAnchor | null;
  tabId: string | null;
  revisionId: string | null;
  body: string;
};

export type McpDocumentAuthorKind = "agent" | "person";
export type McpDocumentCreateInput = { ownerId: string; title: string; kind?: string; text?: string };
export type McpDocumentCreated = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  sizeBytes: number;
  observedSizeBytes: number;
  sha256: string;
  seq: number;
};
export type McpDocumentState = {
  artifactId: string;
  kind: string;
  seq: number;
  text: string;
  publishedSeq?: number;
  revisionId?: string | null;
};
export type McpDocumentBlockRow = {
  blockId: string;
  kind: string;
  ordinal: number;
  line: number;
  endLine: number;
  hash: string;
  seq: number;
  rev: number;
  intent: string | null;
  deleted: boolean;
};
export type McpDocumentDraft = McpDocumentState;
export type McpDocumentText = { artifactId: string; seq: number; text: string };
export type McpDocumentSource = {
  artifactId: string;
  title: string | null;
  kind: string;
  seq: number;
  text: string;
  tabId?: string;
  formatVersion?: 1 | 2;
  doc?: DocState;
};
export type McpDocumentApplyInput = {
  artifactId: string;
  ownerId: string;
  authorKind: McpDocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: DocumentOperation[];
  tabId?: string;
  generation?: McpGenerationBlock;
};
export type McpDocumentTab = {
  tabId: string;
  name: string;
  position: number;
  publishedSeq: number;
  currentRevisionId: string | null;
};
export type McpDocumentTabCreateInput = {
  artifactId: string;
  ownerId: string;
  tabId: string;
  name: string;
  position?: number;
};
export type McpDocumentTabRenameInput = {
  artifactId: string;
  ownerId: string;
  tabId: string;
  name: string;
};
export type McpDocumentTabReorderInput = {
  artifactId: string;
  ownerId: string;
  tabIds: readonly string[];
};
export type McpDocumentTabDeleteInput = { artifactId: string; ownerId: string; tabId: string };
export type McpDocumentTabsDeleted = { artifactId: string; tabId: string };
export type McpPublishState = "published" | "pending" | "failed";

export type McpSuggestionStatus = "open" | "accepted" | "rejected" | "withdrawn";
export type McpSuggestionVerdict = "accept" | "reject" | "withdraw";
export type McpSuggestionBlock = { suggestionId: string; blockId: string; op: DocumentOperation };
export type McpSuggestionRow = {
  id: string;
  status: McpSuggestionStatus;
  author: { kind: McpDocumentAuthorKind; id: string };
  createdAt: Date;
  asOf: string;
  blocks: McpSuggestionBlock[];
};
export type McpDocumentSuggestInput = {
  artifactId: string;
  ownerId: string;
  authorKind: McpDocumentAuthorKind;
  authorId: string;
  baseSeq?: number;
  ops: DocumentOperation[];
  tabId?: string;
};
export type McpDocumentSuggested = {
  suggestionId: string;
  status: McpSuggestionStatus;
  members: string[];
  asOf: string;
  createdAt: Date;
};
export type McpDocumentSuggestions = { artifactId: string; suggestions: McpSuggestionRow[] };
export type McpDocumentDecideInput = {
  ownerId: string;
  authorKind: McpDocumentAuthorKind;
  authorId: string;
  suggestionId: string;
  verdict: McpSuggestionVerdict;
  asOf?: string;
  tabId?: string;
};
export type McpSuggestionApplied = {
  seq: number;
  blocks: McpChangedBlock[];
  deletedBlocks: string[];
  notices: McpNotice[];
};
export type McpSuggestionDecided = {
  suggestionId: string;
  status: McpSuggestionStatus;
  applied: McpSuggestionApplied | null;
};

export type McpNotice = { code: string; ids?: string[] };

export type McpChangedBlock = { id: string; line: number; endLine: number; hash: string; rev: number };

export type McpDocumentApplied = {
  artifactId: string;
  tabId?: string;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: McpPublishState;
  publishFailure: string | null;
  blocks: McpChangedBlock[];
  deletedBlocks: string[];
  notices: McpNotice[];
  stored?: boolean;
  generation?: McpGenerationBatch;
};
export type McpDocumentPublished = {
  artifactId: string;
  revisionId: string;
  revisionNumber: number;
  seqFrom: number;
  seqTo: number;
};

export type McpSceneApplyInput = {
  artifactId: string;
  ownerId: string;
  authorKind: McpDocumentAuthorKind;
  authorId: string;
  baseSeq: number;
  idempotencyKey: string;
  ops: SceneOperation[];
  generation?: McpGenerationBlock;
};
export type McpFrameHtmlChange = { id: string; htmlSha256: string };
export type McpSceneApplied = {
  artifactId: string;
  seq: number;
  applied: number;
  replayed: boolean;
  published: boolean;
  revisionId: string | null;
  publishedSeq: number;
  publish: McpPublishState;
  publishFailure: string | null;
  boxes: SceneNodeBox[];
  violations: SceneViolation[];
  frames?: McpFrameHtmlChange[];
  notices?: readonly McpNotice[];
  stored?: boolean;
  generation?: McpGenerationBatch;
};

export type McpAssetUploadInput = {
  ownerId: string;
  artifactId: string;
  contentType: string;
  bytes: Uint8Array;
};
export type McpAssetStored = { sha256: string; sizeBytes: number; contentType: string };

export class McpRollback<T> extends Error {
  readonly carried: T;
  constructor(carried: T) {
    super("mcp transaction rolled back by a typed refusal");
    this.carried = carried;
  }
}

export type McpArtboardRef = { artifactId: string; revisionId: string };

export type McpArtboardState = {
  artifactId: string;
  revisionId: string;
  status: "ready" | "unavailable" | "missing" | "not_html";
  revisionNumber: number | null;
  currentRevisionId: string | null;
  currentRevisionNumber: number | null;
};

export type McpDraftVersion = { draftSeq: number; publishedSeq: number; revisionId: string | null };

export type McpNotificationsInput = { userId: string; limit?: number };

export type McpBackend = {
  caps: McpCaps;
  createUpload(input: McpCreateUploadInput): Promise<McpResult<McpUploadRow>>;
  putChunk(input: McpPutChunkInput): Promise<McpResult<McpChunkRow>>;
  getUpload(uploadId: string, ownerId: string): Promise<McpResult<McpUploadRow>>;
  listChunks(uploadId: string, ownerId: string): Promise<McpResult<McpChunkListing>>;
  commitUpload(input: McpCommitInput): Promise<McpResult<McpCommitted>>;
  writeArtifact(input: McpWriteInput): Promise<McpResult<McpCommitted>>;
  putRevisionBytes(input: { sha256: string; bytes: Uint8Array }): Promise<McpResult<{ storageKey: string }>>;
  getRevisionBytes(input: {
    storageKey: string;
    maxBytes: number;
  }): Promise<McpResult<{ bytes: Uint8Array; sizeBytes: number }>>;
  getStagingChunk(sha256: string): Promise<Uint8Array | undefined>;
  putStagingChunk(sha256: string, bytes: Uint8Array): Promise<boolean>;
  getCurrentState(artifactId: string, ownerId: string): Promise<McpResult<McpCurrentState>>;
  renameArtifact(
    input: McpRenameInput,
  ): Promise<McpResult<{ artifactId: string; title: string; currentRevisionId: string | null; revisionCount: number }>>;
  setRevisionCas(
    input: McpCasInput,
  ): Promise<McpResult<{ revisionId: string; revisionNumber: number; observedSizeBytes: number }>>;
  selectReadRevision(
    executor: McpExecutor,
    ownerId: string,
    artifactId: string,
    revisionId?: string,
  ): Promise<McpReadRevision | null>;
  commentDocument(
    executor: McpExecutor,
    userId: string,
    artifactId: string,
    access: string,
    lock?: boolean,
  ): Promise<McpCommentDocument | null>;
  findComment(executor: McpExecutor, artifactId: string, commentId: string): Promise<McpCommentRow | null>;
  insertComment(executor: McpExecutor, input: McpCommentInsert): Promise<{ id: string }>;
  docCommentAdd?(input: McpDocCommentAddInput): Promise<McpResult<{ id: string }>>;
  listComments(executor: McpExecutor, artifactId: string, includeAuthors: boolean): Promise<McpCommentRow[]>;
  setCommentResolved(executor: McpExecutor, commentId: string, resolved: boolean, resolvedBy?: string): Promise<void>;
  currentRevision(
    executor: McpExecutor,
    artifactId: string,
    requireMatching: boolean,
  ): Promise<{ id: string; storageKey: string; sha256: string; formatVersion?: number | null } | null>;
  commentTransaction<T>(run: (executor: McpExecutor) => Promise<T>): Promise<T>;
  documentCreate(input: McpDocumentCreateInput): Promise<McpResult<McpDocumentCreated>>;
  docCreate?(input: McpDocCreateInput): Promise<McpResult<McpDocCreated>>;
  documentOpen(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentState>>;
  documentVersion(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDraftVersion>>;
  documentDraft(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentDraft>>;
  documentTextAt(ownerId: string, artifactId: string, seq: number, tabId?: string): Promise<McpResult<McpDocumentText>>;
  documentBlocks(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentBlockRow[]>>;
  documentSource(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentSource>>;
  documentApply(input: McpDocumentApplyInput): Promise<McpResult<McpDocumentApplied>>;
  docRead?(input: McpDocReadCall): Promise<McpResult<McpDocDraft>>;
  documentSuggest(input: McpDocumentSuggestInput): Promise<McpResult<McpDocumentSuggested>>;
  documentSuggestions(
    ownerId: string,
    artifactId: string,
    status?: McpSuggestionStatus,
    tabId?: string,
  ): Promise<McpResult<McpDocumentSuggestions>>;
  documentTabs(ownerId: string, artifactId: string): Promise<McpResult<McpDocumentTab[]>>;
  documentTabCreate(input: McpDocumentTabCreateInput): Promise<McpResult<McpDocumentTab>>;
  documentTabRename(input: McpDocumentTabRenameInput): Promise<McpResult<McpDocumentTab>>;
  documentTabReorder(input: McpDocumentTabReorderInput): Promise<McpResult<McpDocumentTab[]>>;
  documentTabDelete(input: McpDocumentTabDeleteInput): Promise<McpResult<McpDocumentTabsDeleted>>;
  documentDecide(input: McpDocumentDecideInput): Promise<McpResult<McpSuggestionDecided>>;
  documentPublish(ownerId: string, artifactId: string, tabId?: string): Promise<McpResult<McpDocumentPublished>>;
  generationStart?(input: McpGenerationStartInput): Promise<McpResult<McpGenerationSnapshot>>;
  generationGet?(input: McpGenerationGetInput): Promise<McpResult<McpGenerationSnapshot>>;
  generationUpdate?(input: McpGenerationUpdateCommand): Promise<McpResult<McpGenerationUpdateResult>>;
  editAnnounce?(input: McpEditAnnounceInput): Promise<McpResult<McpEditAnnouncement>>;
  listNotifications?(input: McpNotificationsInput): Promise<DocNotificationListWire>;
  sceneApply(input: McpSceneApplyInput): Promise<McpResult<McpSceneApplied>>;
  artboardStates(requesterId: string, refs: readonly McpArtboardRef[]): Promise<McpArtboardState[]>;
  uploadAsset(input: McpAssetUploadInput): Promise<McpResult<McpAssetStored>>;
};

export { UUID_RE, HEX_SHA256, BASE64 };
