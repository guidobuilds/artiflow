import type {
  DocApplyToolInput,
  DocDecideToolInput,
  DocHistoryToolInput,
  DocReadToolInput,
  DocRestoreToolInput,
  DocSuggestionsToolInput,
  DocSuggestToolInput,
  DocVersionCreateToolInput,
} from "@artiflow/contracts/doc-operations";
import type { DocState } from "@artiflow/domain/doc";
import type { DocConversionLoss } from "@artiflow/domain/doc-markdown";

export type DocRefusalBody = { error: string; message: string } & Record<string, unknown>;

export type DocReadOutcome = { ok: true; value: Record<string, unknown> } | { ok: false; refusal: DocRefusalBody };
export type DocApplyOutcome =
  | {
      ok: true;
      value: {
        artifactId: string;
        tabId: string;
        formatVersion: 2;
        schemaVersion: 1;
        baseSeq: number;
        seq?: number;
        requestKey: string;
        replayed: boolean;
        appliedOps: number;
        tabs: { tabId: string; seq: number; digest: string }[];
        affectedTabIds: string[];
        documentDigest: string;
        losses: DocConversionLoss[];
        stored?: boolean;
        generation?: DocGenerationBatch;
      };
    }
  | { ok: false; refusal: DocRefusalBody };

export type DocGenerationIntent = { label: string; reservationId?: string } | null;

export type DocGenerationBatch = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: "doc" | "canvas";
  formatVersion?: 2;
  title: string | null;
  status: "active" | "completed" | "cancelled" | "failed";
  activity: "working" | "idle";
  currentIntent: DocGenerationIntent;
  progressSeq: number;
  shareableSeq: number;
  reservations: readonly Record<string, unknown>[];
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
  closedAt: string | null;
  draftSeq: number;
  publishedSeq: number;
  contentSeq: number;
  completedReservationIds: readonly string[];
  remaining: readonly string[];
};

export type DocReadHandler = (input: DocReadToolInput & { caller: DocToolCaller }) => Promise<DocReadOutcome>;

export type DocApplyHandler = (
  input: DocApplyToolInput & { caller: { userId: string; scopes: readonly string[] } },
) => Promise<DocApplyOutcome>;

export type DocToolCaller = { userId: string; scopes: readonly string[] };
export type DocHistoryActorWire = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocHistoryEntryWire =
  | {
      type: "version";
      versionId: string;
      kind: "automatic" | "named";
      action: "edit" | "restore" | "named" | "published";
      name: string | null;
      formatVersion: 1 | 2;
      revisionNumber?: number;
      createdAt: string;
      actor: DocHistoryActorWire | null;
      tabs: { tabId: string; seq: number }[];
      restoredFromVersionId: string | null;
    }
  | {
      type: "protection";
      id: string;
      tabId: string;
      nodeId: string;
      action: "protect" | "unprotect";
      createdAt: string;
      actor: DocHistoryActorWire;
    };

export type DocHistoryListValue = {
  artifactId: string;
  entries: DocHistoryEntryWire[];
  total: number;
};

export type DocVersionDetailValue = {
  artifactId: string;
  version: {
    versionId: string;
    kind: "automatic" | "named" | "published";
    action: "edit" | "restore" | "named" | "published";
    name: string | null;
    formatVersion: 1 | 2;
    createdAt: string;
    actor: DocHistoryActorWire | null;
    restoredFromVersionId: string | null;
    tabs: { tabId: string; seq: number; state: DocState }[];
  };
};

export type DocVersionCreateValue = {
  artifactId: string;
  versionId: string;
  name: string;
  createdAt: string;
  tabs: { tabId: string; seq: number }[];
};

export type DocRestoreValue = {
  artifactId: string;
  versionId: string;
  restoredFromVersionId: string;
  scope: "document" | "tab" | "section" | "block" | "cell";
  tabId: string;
  nodeId?: string;
  requestKey: string;
  replayed: boolean;
  tabs: { tabId: string; seq: number; digest: string }[];
  affectedTabIds: string[];
  documentDigest: string;
  losses?: DocConversionLoss[];
};

export type DocHistoryOutcome<T> = { ok: true; value: T } | { ok: false; refusal: DocRefusalBody };

export type DocHistoryHandlers = {
  list(
    input: DocHistoryToolInput & { caller: DocToolCaller },
  ): Promise<DocHistoryOutcome<DocHistoryListValue | DocVersionDetailValue>>;
  createVersion(
    input: DocVersionCreateToolInput & { caller: DocToolCaller },
  ): Promise<DocHistoryOutcome<DocVersionCreateValue>>;
  restore(input: DocRestoreToolInput & { caller: DocToolCaller }): Promise<DocHistoryOutcome<DocRestoreValue>>;
};

export type DocSuggestionActorWire = {
  authorId: string;
  authorKind: "person" | "agent";
  surface: "web" | "mcp" | "plugin" | "api";
  authorName: string | null;
};

export type DocSuggestionPreviewWire = {
  nodeId: string;
  exists: boolean;
  kind: string | null;
  text: string | null;
};

export type DocSuggestionEntryWire = {
  id: string;
  artifactId: string;
  tabId: string;
  status: "open" | "accepted" | "rejected" | "withdrawn";
  category: "text" | "attributes" | "structure" | "table" | "mixed";
  intervention: string | null;
  author: DocSuggestionActorWire;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decidedAuthor: DocSuggestionActorWire | null;
  baseSeq: number;
  baseDigest: string;
  asOf: string;
  members: string[];
  sectionNodeId: string | null;
  operations: Record<string, unknown>[];
  original: DocSuggestionPreviewWire[];
  proposed: DocSuggestionPreviewWire[];
  current: DocSuggestionPreviewWire[];
  diverged: boolean;
};

export type DocSuggestionGroupWire = {
  groupBy: "block" | "section" | "category" | "author" | "intervention";
  groupKey: string;
  label: string;
  suggestionIds: string[];
  openSuggestionIds: string[];
  count: number;
  openCount: number;
};

export type DocSuggestionListValue = {
  artifactId: string;
  tabId: string;
  suggestions: DocSuggestionEntryWire[];
  groups?: DocSuggestionGroupWire[];
};

export type DocSuggestionDecisionEntryWire = {
  id: string;
  tabId: string;
  status: "open" | "accepted" | "rejected" | "withdrawn";
  decidedAt: string | null;
  decidedBy: string | null;
  decidedAuthor: DocSuggestionActorWire | null;
};

export type DocSuggestionAppliedWire = {
  requestKey: string;
  seq: number;
  tabs: { tabId: string; seq: number; digest: string }[];
  affectedTabIds: string[];
  documentDigest: string;
  appliedOps: number;
};

export type DocSuggestionDecisionValue = {
  artifactId: string;
  tabId: string;
  verdict: "accept" | "reject" | "withdraw";
  replayed: boolean;
  suggestions: DocSuggestionDecisionEntryWire[];
  applied: DocSuggestionAppliedWire | null;
};

export type DocSuggestionOutcome<T> = { ok: true; value: T } | { ok: false; refusal: DocRefusalBody };

export type DocSuggestionLooseCall = { caller: DocToolCaller } & Record<string, unknown>;

export type DocSuggestionHandlers = {
  list(
    input: (DocSuggestionsToolInput & { caller: DocToolCaller }) | DocSuggestionLooseCall,
  ): Promise<DocSuggestionOutcome<DocSuggestionListValue>>;
  create(
    input: (DocSuggestToolInput & { caller: DocToolCaller }) | DocSuggestionLooseCall,
  ): Promise<DocSuggestionOutcome<DocSuggestionEntryWire>>;
  decide(
    input: (DocDecideToolInput & { caller: DocToolCaller }) | DocSuggestionLooseCall,
  ): Promise<DocSuggestionOutcome<DocSuggestionDecisionValue>>;
};
