import { and, eq, inArray, isNull } from "drizzle-orm";

import {
  generationFailure,
  type GenerationActivity,
  type GenerationCurrentIntent,
  type GenerationFailure,
  type GenerationKind,
  type GenerationRequestOperation,
  type GenerationReservation,
  type GenerationSessionRecord,
  type GenerationShareable,
  type GenerationStatus,
} from "../../application/generation/model.ts";
import type {
  GenerationBatchClaim,
  GenerationBatchRecord,
  GenerationBatchRef,
  GenerationBatchStatus,
  GenerationCreateSessionInput,
  GenerationCreateSessionOutcome,
  GenerationRequestKeyRecord,
  GenerationRequestRef,
  GenerationSessionMutationInput,
  GenerationSessionOutcome,
  GenerationStore,
} from "../../application/generation/store.ts";
import { artifacts, generationBatches, generationRequestKeys, generationSessions } from "./db/artifact-schema.ts";
import type { AppTx, Database } from "./db/client.ts";

const SESSION_COLUMNS = {
  id: generationSessions.id,
  artifactId: generationSessions.artifactId,
  ownerId: generationSessions.ownerId,
  tabId: generationSessions.tabId,
  kind: generationSessions.kind,
  status: generationSessions.status,
  activity: generationSessions.activity,
  currentIntent: generationSessions.currentIntent,
  plan: generationSessions.plan,
  progressSeq: generationSessions.progressSeq,
  shareableSeq: generationSessions.shareableSeq,
  shareable: generationSessions.shareable,
  lastActivityAt: generationSessions.lastActivityAt,
  createdAt: generationSessions.createdAt,
  updatedAt: generationSessions.updatedAt,
  closedAt: generationSessions.closedAt,
};

const KEY_COLUMNS = {
  ownerId: generationRequestKeys.ownerId,
  operation: generationRequestKeys.operation,
  key: generationRequestKeys.key,
  payloadDigest: generationRequestKeys.payloadDigest,
  artifactId: generationRequestKeys.artifactId,
  sessionId: generationRequestKeys.sessionId,
  createdAt: generationRequestKeys.createdAt,
  completedAt: generationRequestKeys.completedAt,
};

const BATCH_COLUMNS = {
  sessionId: generationBatches.sessionId,
  artifactId: generationBatches.artifactId,
  tabId: generationBatches.tabId,
  kind: generationBatches.kind,
  key: generationBatches.key,
  payloadDigest: generationBatches.payloadDigest,
  status: generationBatches.status,
  contentSeq: generationBatches.contentSeq,
  result: generationBatches.result,
  failure: generationBatches.failure,
  createdAt: generationBatches.createdAt,
  updatedAt: generationBatches.updatedAt,
};

type SessionRow = {
  id: string;
  artifactId: string;
  ownerId: string;
  tabId: string;
  kind: string;
  status: string;
  activity: string;
  currentIntent: unknown;
  plan: unknown;
  progressSeq: number;
  shareableSeq: number;
  shareable: unknown;
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
};

type KeyRow = {
  ownerId: string;
  operation: string;
  key: string;
  payloadDigest: string;
  artifactId: string | null;
  sessionId: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

const sessionOf = (row: SessionRow, title: string | null): GenerationSessionRecord => ({
  id: row.id,
  artifactId: row.artifactId,
  ownerId: row.ownerId,
  tabId: row.tabId,
  kind: row.kind as GenerationKind,
  title,
  status: row.status as GenerationStatus,
  activity: row.activity as GenerationActivity,
  currentIntent: (row.currentIntent ?? null) as GenerationCurrentIntent | null,
  reservations: (Array.isArray(row.plan) ? row.plan : []) as GenerationReservation[],
  progressSeq: row.progressSeq,
  shareableSeq: row.shareableSeq,
  shareable: row.shareable as GenerationShareable,
  lastActivityAt: row.lastActivityAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  closedAt: row.closedAt,
});

type BatchRow = {
  sessionId: string;
  artifactId: string;
  tabId: string;
  kind: string;
  key: string;
  payloadDigest: string;
  status: string;
  contentSeq: number | null;
  result: unknown;
  failure: unknown;
  createdAt: Date;
  updatedAt: Date;
};

const batchRecordOf = (row: BatchRow): GenerationBatchRecord => ({
  sessionId: row.sessionId,
  artifactId: row.artifactId,
  tabId: row.tabId,
  kind: row.kind as GenerationKind,
  key: row.key,
  payloadDigest: row.payloadDigest,
  status: row.status as GenerationBatchStatus,
  contentSeq: row.contentSeq,
  result: row.result ?? null,
  failure: row.failure ?? null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const keyRecordOf = (row: KeyRow): GenerationRequestKeyRecord => ({
  ownerId: row.ownerId,
  operation: row.operation as GenerationRequestOperation,
  key: row.key,
  payloadDigest: row.payloadDigest,
  artifactId: row.artifactId,
  sessionId: row.sessionId,
  createdAt: row.createdAt,
  completedAt: row.completedAt,
});

class GenerationStoreSignal extends Error {
  readonly failure: GenerationFailure;
  constructor(failure: GenerationFailure) {
    super(failure.reason);
    this.failure = failure;
  }
}

const failureSignal = (failure: GenerationFailure): never => {
  throw new GenerationStoreSignal(failure);
};

const pgCode = (error: unknown): string | undefined =>
  (error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code;

const storeFailureOf = (error: unknown): GenerationFailure | null => {
  const code = pgCode(error);
  if (code === "23505") return generationFailure("conflict", "unique_constraint_violation");
  if (code === "23514") return generationFailure("validation", "check_constraint_violation");
  if (code === "23503") return generationFailure("not_found", "foreign_key_violation");
  return null;
};

const keyWhere = (input: { ownerId: string; operation: GenerationRequestOperation; key: string }) =>
  and(
    eq(generationRequestKeys.ownerId, input.ownerId),
    eq(generationRequestKeys.operation, input.operation),
    eq(generationRequestKeys.key, input.key),
  );

const finalizeKey = async (tx: AppTx, request: GenerationRequestRef, artifactId: string, sessionId: string) => {
  const finalized = await tx
    .update(generationRequestKeys)
    .set({ artifactId, sessionId, completedAt: request.now })
    .where(and(keyWhere(request), isNull(generationRequestKeys.completedAt)))
    .returning({ id: generationRequestKeys.id });
  if (finalized.length === 0) failureSignal(generationFailure("conflict", "request_key_finalize_failed"));
};

const finalizeBatch = async (tx: AppTx, batch: GenerationBatchRef & { now: Date }): Promise<void> => {
  const updated = await tx
    .update(generationBatches)
    .set({ status: "completed", updatedAt: batch.now })
    .where(
      and(
        eq(generationBatches.sessionId, batch.sessionId),
        eq(generationBatches.key, batch.key),
        eq(generationBatches.status, "content_applied"),
      ),
    )
    .returning({ id: generationBatches.id });
  if (updated.length === 0) failureSignal(generationFailure("conflict", "batch_finalize_failed"));
};

const validateRequestRow = (row: KeyRow | undefined, request: GenerationRequestRef): KeyRow => {
  if (row === undefined) return failureSignal(generationFailure("conflict", "request_key_missing"));
  if (row.payloadDigest !== request.payloadDigest)
    return failureSignal(generationFailure("request_payload_mismatch", "request_payload_mismatch"));
  if (row.completedAt !== null) return failureSignal(generationFailure("conflict", "request_key_already_completed"));
  return row;
};

export function drizzleGenerationStore(database: Database): GenerationStore {
  const db = database.db;

  const titleOf = async (tx: AppTx, artifactId: string): Promise<string | null> => {
    const rows = await tx
      .select({ title: artifacts.title })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId))
      .limit(1);
    return rows[0]?.title ?? null;
  };

  return {
    async claimRequest(input) {
      const inserted = await db
        .insert(generationRequestKeys)
        .values({
          ownerId: input.ownerId,
          operation: input.operation,
          key: input.key,
          payloadDigest: input.payloadDigest,
          createdAt: input.now,
        })
        .onConflictDoNothing({
          target: [generationRequestKeys.ownerId, generationRequestKeys.operation, generationRequestKeys.key],
        })
        .returning(KEY_COLUMNS);
      const created = inserted[0];
      if (created !== undefined) return { outcome: "claimed", record: keyRecordOf(created as KeyRow) };
      const existing = await db.select(KEY_COLUMNS).from(generationRequestKeys).where(keyWhere(input)).limit(1);
      const row = existing[0];
      if (row === undefined) throw new Error("generation_request_claim_unavailable");
      return { outcome: "existing", record: keyRecordOf(row as KeyRow) };
    },

    async releaseRequest(input) {
      await db.delete(generationRequestKeys).where(and(keyWhere(input), isNull(generationRequestKeys.completedAt)));
    },

    async readSession(input): Promise<GenerationSessionRecord | null> {
      const scope =
        "sessionId" in input.lookup
          ? eq(generationSessions.id, input.lookup.sessionId)
          : and(
              eq(generationSessions.artifactId, input.lookup.artifactId),
              eq(generationSessions.tabId, input.lookup.tabId),
            );
      const rows = await db
        .select({ ...SESSION_COLUMNS, title: artifacts.title })
        .from(generationSessions)
        .innerJoin(artifacts, eq(artifacts.id, generationSessions.artifactId))
        .where(and(scope, eq(generationSessions.ownerId, input.ownerId)))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      return sessionOf(row, row.title ?? null);
    },

    async readSessionByArtifact(input): Promise<GenerationSessionRecord | null> {
      const rows = await db
        .select({ ...SESSION_COLUMNS, title: artifacts.title })
        .from(generationSessions)
        .innerJoin(artifacts, eq(artifacts.id, generationSessions.artifactId))
        .where(and(eq(generationSessions.artifactId, input.artifactId), eq(generationSessions.tabId, input.tabId)))
        .limit(1);
      const row = rows[0];
      if (row === undefined) return null;
      return sessionOf(row, row.title ?? null);
    },

    async createSession(input: GenerationCreateSessionInput): Promise<GenerationCreateSessionOutcome> {
      try {
        return await db.transaction(async (tx) => {
          const keyRows = await tx
            .select(KEY_COLUMNS)
            .from(generationRequestKeys)
            .where(keyWhere(input.request))
            .for("update")
            .limit(1);
          validateRequestRow(keyRows[0] as KeyRow | undefined, input.request);
          const session = input.session;
          const inserted = await tx
            .insert(generationSessions)
            .values({
              id: session.id,
              artifactId: session.artifactId,
              ownerId: session.ownerId,
              tabId: session.tabId,
              kind: session.kind,
              status: session.status,
              activity: session.activity,
              currentIntent: session.currentIntent,
              plan: session.reservations,
              progressSeq: session.progressSeq,
              shareableSeq: session.shareableSeq,
              shareable: session.shareable,
              lastActivityAt: session.lastActivityAt,
              createdAt: session.createdAt,
              updatedAt: session.updatedAt,
              closedAt: session.closedAt,
            })
            .onConflictDoNothing({ target: [generationSessions.artifactId, generationSessions.tabId] })
            .returning({ id: generationSessions.id });
          if (inserted.length === 0)
            return {
              outcome: "refused" as const,
              failure: generationFailure("conflict", "generation_session_exists"),
            };
          await finalizeKey(tx, input.request, session.artifactId, session.id);
          return { outcome: "written" as const, session };
        });
      } catch (error) {
        if (error instanceof GenerationStoreSignal) return { outcome: "refused", failure: error.failure };
        const mapped = storeFailureOf(error);
        if (mapped !== null) return { outcome: "refused", failure: mapped };
        throw error;
      }
    },

    async mutateSession(input: GenerationSessionMutationInput): Promise<GenerationSessionOutcome> {
      try {
        return await db.transaction(async (tx) => {
          const locked = await tx
            .select(SESSION_COLUMNS)
            .from(generationSessions)
            .where(and(eq(generationSessions.id, input.sessionId), eq(generationSessions.ownerId, input.ownerId)))
            .for("update")
            .limit(1);
          const row = locked[0] as SessionRow | undefined;
          if (row === undefined)
            return {
              outcome: "refused" as const,
              failure: generationFailure("not_found", "generation_not_found"),
            };
          const title = await titleOf(tx, row.artifactId);
          const current = sessionOf(row, title);
          if (input.expectedProgressSeq !== undefined && input.expectedProgressSeq !== current.progressSeq)
            return {
              outcome: "refused" as const,
              failure: generationFailure("conflict", "progress_seq_mismatch", {
                retryable: true,
                currentProgressSeq: current.progressSeq,
              }),
            };
          if (input.request !== undefined) {
            const keyRows = await tx
              .select(KEY_COLUMNS)
              .from(generationRequestKeys)
              .where(keyWhere(input.request))
              .for("update")
              .limit(1);
            validateRequestRow(keyRows[0] as KeyRow | undefined, input.request);
          }
          const mutation = await input.mutate(current);
          if (mutation.kind === "refusal") return { outcome: "refused" as const, failure: mutation.failure };
          if (mutation.kind === "noop") {
            if (input.request !== undefined) await finalizeKey(tx, input.request, current.artifactId, current.id);
            return { outcome: "noop" as const, session: current };
          }
          const next = mutation.session;
          if (
            next.id !== current.id ||
            next.artifactId !== current.artifactId ||
            next.ownerId !== current.ownerId ||
            next.tabId !== current.tabId ||
            next.kind !== current.kind
          )
            return {
              outcome: "refused" as const,
              failure: generationFailure("validation", "session_identity_changed"),
            };
          if (next.progressSeq <= current.progressSeq)
            return {
              outcome: "refused" as const,
              failure: generationFailure("validation", "progress_sequence_not_advanced"),
            };
          if (next.shareableSeq < current.shareableSeq)
            return {
              outcome: "refused" as const,
              failure: generationFailure("validation", "shareable_sequence_regressed"),
            };
          const updated = await tx
            .update(generationSessions)
            .set({
              status: next.status,
              activity: next.activity,
              currentIntent: next.currentIntent,
              plan: next.reservations,
              progressSeq: next.progressSeq,
              shareableSeq: next.shareableSeq,
              shareable: next.shareable,
              lastActivityAt: next.lastActivityAt,
              updatedAt: next.updatedAt,
              closedAt: next.closedAt,
            })
            .where(and(eq(generationSessions.id, input.sessionId), eq(generationSessions.ownerId, input.ownerId)))
            .returning({ id: generationSessions.id });
          if (updated.length === 0)
            return {
              outcome: "refused" as const,
              failure: generationFailure("not_found", "generation_not_found"),
            };
          if (input.request !== undefined) await finalizeKey(tx, input.request, current.artifactId, current.id);
          if (input.batch !== undefined) await finalizeBatch(tx, input.batch);
          return { outcome: "written" as const, session: { ...next, title: current.title } };
        });
      } catch (error) {
        if (error instanceof GenerationStoreSignal) return { outcome: "refused", failure: error.failure };
        const mapped = storeFailureOf(error);
        if (mapped !== null) return { outcome: "refused", failure: mapped };
        throw error;
      }
    },

    async claimBatch(input): Promise<GenerationBatchClaim> {
      const inserted = await db
        .insert(generationBatches)
        .values({
          sessionId: input.sessionId,
          artifactId: input.artifactId,
          tabId: input.tabId,
          kind: input.kind,
          key: input.key,
          payloadDigest: input.payloadDigest,
          status: "pending",
          result: input.result ?? null,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .onConflictDoNothing({ target: [generationBatches.sessionId, generationBatches.key] })
        .returning(BATCH_COLUMNS);
      const created = inserted[0];
      if (created !== undefined) return { outcome: "claimed", record: batchRecordOf(created as BatchRow) };
      const existing = await db
        .select(BATCH_COLUMNS)
        .from(generationBatches)
        .where(and(eq(generationBatches.sessionId, input.sessionId), eq(generationBatches.key, input.key)))
        .limit(1);
      const row = existing[0];
      if (row === undefined) throw new Error("generation_batch_claim_unavailable");
      return { outcome: "existing", record: batchRecordOf(row as BatchRow) };
    },

    async readBatch(input): Promise<GenerationBatchRecord | null> {
      const rows = await db
        .select(BATCH_COLUMNS)
        .from(generationBatches)
        .where(and(eq(generationBatches.sessionId, input.sessionId), eq(generationBatches.key, input.key)))
        .limit(1);
      const row = rows[0];
      return row === undefined ? null : batchRecordOf(row as BatchRow);
    },

    async listInFlightBatches(sessionId: string): Promise<readonly GenerationBatchRecord[]> {
      const rows = await db
        .select(BATCH_COLUMNS)
        .from(generationBatches)
        .where(
          and(
            eq(generationBatches.sessionId, sessionId),
            inArray(generationBatches.status, ["pending", "content_applied"]),
          ),
        )
        .orderBy(generationBatches.createdAt);
      return rows.map((row) => batchRecordOf(row as BatchRow));
    },

    async recordBatch(input): Promise<boolean> {
      const values: {
        status: "content_applied" | "rejected";
        updatedAt: Date;
        contentSeq?: number | null;
        result?: unknown;
        failure?: unknown;
      } = { status: input.status, updatedAt: input.now };
      if (input.contentSeq !== undefined) values.contentSeq = input.contentSeq;
      if (input.result !== undefined) values.result = input.result;
      if (input.failure !== undefined) values.failure = input.failure;
      const updated = await db
        .update(generationBatches)
        .set(values)
        .where(
          and(
            eq(generationBatches.sessionId, input.sessionId),
            eq(generationBatches.key, input.key),
            eq(generationBatches.status, "pending"),
          ),
        )
        .returning({ id: generationBatches.id });
      return updated.length > 0;
    },

    async releaseBatch(input): Promise<void> {
      await db
        .delete(generationBatches)
        .where(
          and(
            eq(generationBatches.sessionId, input.sessionId),
            eq(generationBatches.key, input.key),
            eq(generationBatches.status, "pending"),
          ),
        );
    },
  };
}
