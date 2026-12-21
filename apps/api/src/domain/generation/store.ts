import type {
  EditAnnouncementRecord,
  EditAnnouncementTarget,
  GenerationFailure,
  GenerationKind,
  GenerationRequestOperation,
  GenerationSessionRecord,
} from "./model.ts";

export type GenerationRequestKeyRecord = {
  ownerId: string;
  operation: GenerationRequestOperation;
  key: string;
  payloadDigest: string;
  artifactId: string | null;
  sessionId: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

export type GenerationRequestClaim =
  | { outcome: "claimed"; record: GenerationRequestKeyRecord }
  | { outcome: "existing"; record: GenerationRequestKeyRecord };

export type GenerationSessionLookup = { sessionId: string } | { artifactId: string; tabId: string };

export type GenerationRequestRef = {
  ownerId: string;
  operation: GenerationRequestOperation;
  key: string;
  payloadDigest: string;
  now: Date;
};

export type GenerationSessionMutation =
  | { kind: "noop" }
  | { kind: "write"; session: GenerationSessionRecord }
  | { kind: "refusal"; failure: GenerationFailure };

export type GenerationBatchStatus = "pending" | "content_applied" | "completed" | "rejected";

export type GenerationBatchRecord = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: GenerationKind;
  key: string;
  payloadDigest: string;
  status: GenerationBatchStatus;
  contentSeq: number | null;
  result: unknown;
  failure: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export type GenerationBatchClaim =
  { outcome: "claimed"; record: GenerationBatchRecord } | { outcome: "existing"; record: GenerationBatchRecord };

export type GenerationBatchRef = { sessionId: string; key: string };

export type GenerationSessionMutationInput = {
  sessionId: string;
  ownerId: string;
  expectedProgressSeq?: number;
  request?: GenerationRequestRef;
  batch?: GenerationBatchRef & { now: Date };
  mutate: (current: GenerationSessionRecord) => GenerationSessionMutation | Promise<GenerationSessionMutation>;
};

export type GenerationSessionOutcome =
  | { outcome: "noop"; session: GenerationSessionRecord }
  | { outcome: "written"; session: GenerationSessionRecord }
  | { outcome: "refused"; failure: GenerationFailure };

export type GenerationCreateSessionInput = {
  session: GenerationSessionRecord;
  request: GenerationRequestRef;
};

export type GenerationCreateSessionOutcome =
  { outcome: "written"; session: GenerationSessionRecord } | { outcome: "refused"; failure: GenerationFailure };

export type EditAnnouncementWriteInput = {
  record: EditAnnouncementRecord;
  now: Date;
};

export type EditAnnouncementLookup = {
  artifactId: string;
  tabId: string;
  ownerId: string;
};

export type EditAnnouncementClearInput = EditAnnouncementLookup & { announcementId?: string };

export type EditAnnouncementStore = {
  write(input: EditAnnouncementWriteInput): Promise<EditAnnouncementRecord>;
  read(input: EditAnnouncementLookup): Promise<EditAnnouncementRecord | null>;
  clear(input: EditAnnouncementClearInput): Promise<void>;
};

export type GenerationStore = {
  claimRequest(input: {
    ownerId: string;
    operation: GenerationRequestOperation;
    key: string;
    payloadDigest: string;
    now: Date;
  }): Promise<GenerationRequestClaim>;
  releaseRequest(input: { ownerId: string; operation: GenerationRequestOperation; key: string }): Promise<void>;
  createSession(input: GenerationCreateSessionInput): Promise<GenerationCreateSessionOutcome>;
  readSession(input: { lookup: GenerationSessionLookup; ownerId: string }): Promise<GenerationSessionRecord | null>;
  readSessionByArtifact?(input: { artifactId: string; tabId: string }): Promise<GenerationSessionRecord | null>;
  mutateSession(input: GenerationSessionMutationInput): Promise<GenerationSessionOutcome>;
  claimBatch(input: {
    sessionId: string;
    artifactId: string;
    tabId: string;
    kind: GenerationKind;
    key: string;
    payloadDigest: string;
    result?: unknown;
    now: Date;
  }): Promise<GenerationBatchClaim>;
  readBatch(input: GenerationBatchRef): Promise<GenerationBatchRecord | null>;
  listInFlightBatches(sessionId: string): Promise<readonly GenerationBatchRecord[]>;
  recordBatch(
    input: GenerationBatchRef & {
      status: "content_applied" | "rejected";
      contentSeq?: number | null;
      result?: unknown;
      failure?: unknown;
      now: Date;
    },
  ): Promise<boolean>;
  releaseBatch(input: GenerationBatchRef): Promise<void>;
};

export type { EditAnnouncementTarget };
