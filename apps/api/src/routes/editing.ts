import { createHash, randomUUID } from "node:crypto";

import { Hono, type Context } from "hono";
import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";

import { setRevisionCas, type RevisionInput } from "../domain/commits.ts";
import { revisionHistory, revisionRow, tabHeadRevisionOf } from "../domain/revisions.ts";
import { editsDocumentInApp, rendersSandboxedHtml, rendersScene } from "@artiflow/domain/kinds";
import { readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { diffDocumentOperations } from "@artiflow/domain/document-operations";
import {
  parseDocumentFormatVersion,
  readRevisionBytes,
  type VersionedDocumentContent,
} from "@artiflow/domain/doc-readers";
import { isJsonContentType, isUuid } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import {
  applyOperations,
  freezeIfDue,
  isTabId,
  MAIN_TAB_ID,
  openDraft,
  operationDigest,
  publish,
  restoreDocument,
  textAt,
  type DocumentStore,
  type TabRecord,
} from "../domain/documents/service.ts";
import {
  docV2OperationApplier,
  updateDocV2ProtectedNodes,
  type DocV2PersistenceStore,
} from "../domain/documents/doc-v2-persistence.ts";
import {
  publishDocV2Drafts,
  snapshotDocV2ForLink,
  type DocV2PublishFailure,
} from "../domain/documents/doc-v2-publish.ts";
import { postgresDocV2Store } from "../adapters/postgres/doc-v2-store.ts";
import { deriveApiDocV2Actor, deriveWebDocV2Actor } from "../identity/doc-v2-actor.ts";
import {
  docV2HistoryInput,
  docV2RestoreInput,
  docV2VersionCreateInput,
  type DocV2HistoryHandlers,
  type DocV2RefusalBody,
} from "@artiflow/mcp-server/doc-v2-tools";
import type {
  DocumentResponse,
  DocumentV2Response,
  RevisionListResponse,
  SavedRevision,
} from "@artiflow/contracts/document";
import type { createAuth } from "../auth.ts";
import type { McpBearerVerifier } from "../http/bearer.ts";
import { htmlDocumentResponse } from "./html-document.ts";
import {
  artifacts,
  artifactRevisions,
  artifactShares,
  generationSessions,
  MAX_ARTIFACT_BYTES,
} from "../adapters/postgres/db/artifact-schema.ts";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import { postgresGenerationPorts } from "../adapters/postgres/generation-service.ts";
import { readGenerationLiveSnapshot } from "../domain/generation/live.ts";
import { projectDocV2Shareable } from "../domain/generation/doc-v2.ts";
import { validateDocV2State } from "@artiflow/domain/doc-v2";

type EditingAuth = ReturnType<typeof createAuth>;
export type EditingOptions = {
  database: Database;
  auth: EditingAuth;
  store: ArtifactStore;
  publicOrigin: string;
  principal?: true;
  maxArtifactBytes?: number;
  documentStore?: DocumentStore;
  docV2Store?: DocV2PersistenceStore;
  docV2History?: DocV2HistoryHandlers;
  bearerVerifier?: McpBearerVerifier;
};

export const maxBytes = (cap?: number): number => Math.min(cap ?? MAX_ARTIFACT_BYTES, MAX_ARTIFACT_BYTES);

export type DocRow = {
  id: string;
  ownerId: string;
  kind: string;
  title: string | null;
  revisionId: string | null;
  revisionNumber: number | null;
  storageKey: string | null;
  sha256: string | null;
  formatVersion?: number | null;
  publishedSeq: number;
  access: string;
};

export async function documentFor(db: AppDb, userId: string, artifactId: string): Promise<DocRow | undefined> {
  return (
    await db
      .select({
        id: artifacts.id,
        ownerId: artifacts.ownerId,
        kind: artifacts.kind,
        title: artifacts.title,
        revisionId: artifactRevisions.id,
        revisionNumber: artifactRevisions.revision,
        storageKey: artifactRevisions.storageKey,
        sha256: artifactRevisions.sha256,
        formatVersion: artifactRevisions.formatVersion,
        publishedSeq: artifacts.publishedSeq,
        access: sql<string>`case when ${artifacts.ownerId} = ${userId} then 'owner' else coalesce(${artifactShares.role}, 'none') end`,
      })
      .from(artifacts)
      .leftJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
      .leftJoin(
        artifactShares,
        and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
      )
      .where(
        and(
          eq(artifacts.id, artifactId),
          isNull(artifacts.deletedAt),
          or(eq(artifacts.ownerId, userId), isNotNull(artifactShares.sharedWithUserId)),
        ),
      )
  )[0];
}

async function revisionCount(db: AppDb, artifactId: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(artifactRevisions)
    .where(and(eq(artifactRevisions.artifactId, artifactId), eq(artifactRevisions.tabId, MAIN_TAB_ID)));
  return rows[0]?.count ?? 0;
}

export type DocGate = { userId: string; row: DocRow };

export type EditingSession = {
  sessionUserId: (c: Context) => Promise<string | null>;
  guard: (c: Context) => Response | null;
};

export function editingSession(options: Pick<EditingOptions, "auth" | "publicOrigin" | "principal">): EditingSession {
  const { auth, publicOrigin } = options;
  return {
    sessionUserId: async (c: Context): Promise<string | null> => {
      const bearerUserId = options.principal ? readPrincipal(c.req.raw.headers)?.userId : undefined;
      if (bearerUserId) return bearerUserId;
      const session = await auth.api.getSession({ headers: c.req.raw.headers });
      const id = session?.user?.id;
      return typeof id === "string" && id.length > 0 ? id : null;
    },
    guard: (c: Context): Response | null => {
      if (options.principal) return null;
      if (c.req.header("origin") !== publicOrigin) return c.json({ error: "origin_not_allowed" }, 403);
      if (!isJsonContentType(c.req.header("content-type"))) return c.json({ error: "json_content_type_required" }, 415);
      return null;
    },
  };
}

export async function docGateFor(
  c: Context,
  db: AppDb,
  sessionUserId: EditingSession["sessionUserId"],
): Promise<DocGate | Response> {
  const artifactId = c.req.param("id") ?? "";
  if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
  const userId = await sessionUserId(c);
  if (!userId) return c.json({ error: "unauthorized" }, 401);
  const row = await documentFor(db, userId, artifactId);
  if (!row) return c.json({ error: "not_found" }, 404);
  return { userId, row };
}

export function serveReadable(
  c: Context,
  sessionUserId: (c: Context) => Promise<string | null>,
  bearerVerifier: McpBearerVerifier | undefined,
  respond: (userId: string) => Promise<Response>,
): Promise<Response> {
  if (c.req.raw.headers.has("authorization")) {
    if (bearerVerifier === undefined) return Promise.resolve(c.json({ error: "unauthorized" }, 401));
    return bearerVerifier(c.req.raw, (_request, claims) => {
      if (!claims.userId) {
        c.header("www-authenticate", 'Bearer error="invalid_token"');
        return c.json({ error: "unauthorized" }, 401);
      }
      if (!claims.scopes.includes("artifacts:read")) {
        c.header("www-authenticate", 'Bearer error="insufficient_scope", scope="artifacts:read"');
        return c.json({ error: "insufficient_scope" }, 401);
      }
      return respond(claims.userId);
    });
  }
  return sessionUserId(c).then((userId) => (userId ? respond(userId) : c.json({ error: "unauthorized" }, 401)));
}

export const canEdit = (row: { access: string }): boolean => row.access === "owner" || row.access === "editor";

export const requireEditor = (c: Context, row: DocRow): Response | null =>
  canEdit(row) ? null : c.json({ error: "forbidden" }, 403);

export const requireCurrent = (c: Context, row: DocRow): Response | null =>
  row.revisionId && row.storageKey && row.sha256 ? null : c.json({ error: "no_current_revision" }, 409);

const sha256Of = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export const tabIdFromQuery = (c: Context): string | null => {
  const raw = c.req.query("tabId");
  if (raw === undefined || raw.length === 0) return MAIN_TAB_ID;
  return isTabId(raw) ? raw : null;
};

export const tabIdFromBody = (body: { tabId?: unknown } | null): string | null => {
  const raw = body?.tabId;
  if (raw === undefined) return MAIN_TAB_ID;
  return typeof raw === "string" && isTabId(raw) ? raw : null;
};
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function createEditingApp(options: EditingOptions) {
  const { database, store } = options;
  const db = database.db;
  const cap = maxBytes(options.maxArtifactBytes);
  const documents = options.documentStore ?? drizzleDocumentStore(database);
  const docV2Store = options.docV2Store ?? postgresDocV2Store(database);
  const generationPorts = { ...postgresGenerationPorts({ database, artifactStore: store }), documents };
  const app = new Hono();

  const { sessionUserId, guard } = editingSession(options);
  const docGate = (c: Context): Promise<DocGate | Response> => docGateFor(c, db, sessionUserId);
  const requireMarkdown = (c: Context, row: DocRow): Response | null =>
    editsDocumentInApp(row.kind) ? null : c.json({ error: "wrong_kind" }, 409);
  const requireRestorable = (c: Context, row: DocRow): Response | null =>
    editsDocumentInApp(row.kind) || rendersScene(row.kind) ? null : c.json({ error: "wrong_kind" }, 409);
  const tabRowOf = async (artifactId: string, tabId: string): Promise<TabRecord | null> =>
    ((await documents.readTabs?.(artifactId)) ?? []).find((tab) => tab.tabId === tabId) ?? null;
  const publishedSeqOf = (row: DocRow, tabId: string, tab: TabRecord | null): number =>
    tabId === MAIN_TAB_ID || tab === null ? row.publishedSeq : tab.publishedSeq;
  const tabHeadOf = async (
    artifactId: string,
    row: DocRow,
    tabId: string,
    tab: TabRecord | null,
  ): Promise<{ revisionId: string; revisionNumber: number } | null> => {
    if (tabId === MAIN_TAB_ID || tab === null)
      return row.revisionId !== null && row.revisionNumber !== null
        ? { revisionId: row.revisionId, revisionNumber: row.revisionNumber }
        : null;
    return tabHeadRevisionOf({ db, documents, artifactId, tabId, tab });
  };
  const sceneRevisionContent = (bytes: Uint8Array): { scene: Scene | SceneV2 } | null => {
    const parsed = readScene(new TextDecoder().decode(bytes));
    return parsed.ok ? { scene: parsed.value } : null;
  };

  const documentPayload = (
    row: DocRow,
    head: { revisionId: string | null; revisionNumber: number },
    document: VersionedDocumentContent,
    extra: { seq?: number; publishedSeq?: number; readOnly?: boolean; protectedNodes?: string[] } = {},
  ): DocumentResponse | DocumentV2Response => {
    const base = {
      artifactId: row.id,
      title: row.title,
      kind: row.kind as DocumentResponse["kind"],
      revisionId: head.revisionId,
      revisionNumber: head.revisionNumber,
    };
    if (document.formatVersion === 2)
      return { ...base, formatVersion: 2, schemaVersion: 1, doc: document.doc, ...extra };
    return { ...base, text: document.text, ...extra };
  };

  const readVersionedRevision = async (
    revision: { storageKey: string; sha256: string; formatVersion?: number | null },
    tabId: string = MAIN_TAB_ID,
  ): Promise<
    | { ok: true; document: VersionedDocumentContent }
    | { ok: false; status: 409 | 500; error: string; formatVersion?: unknown }
  > => {
    const parsed = parseDocumentFormatVersion(revision.formatVersion ?? 1, tabId);
    if (!parsed.ok)
      return {
        ok: false,
        status: 409,
        error: parsed.error.code,
        ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
      };
    const read = await store.getRevision(revision.storageKey, revision.sha256, cap);
    if (!read.ok) return { ok: false, status: 500, error: "artifact_unavailable" };
    const decoded = readRevisionBytes(read.value.bytes, parsed.value, { tabId });
    if (!decoded.ok) {
      if (decoded.error.code === "unsupported_document_version")
        return {
          ok: false,
          status: 409,
          error: "unsupported_document_version",
          ...(decoded.error.formatVersion === undefined ? {} : { formatVersion: decoded.error.formatVersion }),
        };
      return { ok: false, status: 500, error: "artifact_unavailable" };
    }
    return { ok: true, document: decoded.value };
  };

  const publishedRevisionOf = async (c: Context, row: DocRow): Promise<Response | null> => {
    const requested = c.req.query("revision");
    if (requested === undefined || requested === "") return null;
    if (!isUuid(requested)) return c.json({ error: "revision_not_found" }, 404);
    const revision = await revisionRow(db, row.id, requested);
    if (revision === undefined) return c.json({ error: "revision_not_found" }, 404);
    const content = await readVersionedRevision(revision);
    if (!content.ok)
      return c.json(
        {
          error: content.error,
          ...(content.formatVersion === undefined ? {} : { formatVersion: content.formatVersion }),
        },
        content.status,
      );
    return c.json(
      documentPayload(row, { revisionId: revision.id, revisionNumber: revision.revisionNumber }, content.document, {
        readOnly: true,
      }),
    );
  };

  const publishedSince = async (artifactId: string, since: string): Promise<boolean> => {
    const published = (
      await db
        .select({ createdAt: artifactRevisions.createdAt })
        .from(artifacts)
        .innerJoin(artifactRevisions, eq(artifactRevisions.id, artifacts.currentRevisionId))
        .where(eq(artifacts.id, artifactId))
        .limit(1)
    )[0];
    if (published === undefined) return false;
    return new Date(published.createdAt).getTime() > Date.parse(since);
  };

  const currentPublishedDocument = async (
    c: Context,
    row: DocRow,
    tabId: string,
    tab: TabRecord | null,
  ): Promise<Response | null> => {
    const head = await tabHeadOf(row.id, row, tabId, tab);
    if (head === null) return null;
    const revision = await revisionRow(db, row.id, head.revisionId);
    if (revision === undefined) return null;
    const content = await readVersionedRevision(revision, tabId);
    if (!content.ok)
      return c.json(
        {
          error: content.error,
          ...(content.formatVersion === undefined ? {} : { formatVersion: content.formatVersion }),
        },
        content.status,
      );
    return c.json(
      documentPayload(row, { revisionId: revision.id, revisionNumber: revision.revisionNumber }, content.document, {
        readOnly: true,
      }),
    );
  };

  const markdownDocumentOf = async (c: Context, row: DocRow): Promise<Response> => {
    const published = await publishedRevisionOf(c, row);
    if (published !== null) return published;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const tabId = tabIdFromQuery(c);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const tab = await tabRowOf(row.id, tabId);
    if (tab === null && tabId !== MAIN_TAB_ID) return c.json({ error: "unknown_tab" }, 404);
    if (!canEdit(row)) {
      const sessionRows = await db
        .select({ id: generationSessions.id })
        .from(generationSessions)
        .where(and(eq(generationSessions.artifactId, row.id), eq(generationSessions.tabId, tabId)))
        .limit(1);
      if (sessionRows[0] !== undefined) {
        const live = await readGenerationLiveSnapshot(generationPorts, {
          artifactOwnerId: row.ownerId,
          artifactId: row.id,
          tabId,
        });
        if (
          !live.ok ||
          live.value.shareable === null ||
          live.value.shareable.kind !== "markdown" ||
          live.value.generation === null
        )
          return c.json({ error: "generation_shareable_unavailable" }, 409);
        const generation = live.value.generation;
        const draft = await documents.readDraft(row.id, tabId);
        if (generation.status !== "active" && draft?.formatVersion !== 2) {
          const since = generation.closedAt ?? generation.updatedAt;
          if (await publishedSince(row.id, since)) {
            const publishedCurrent = await currentPublishedDocument(c, row, tabId, tab);
            if (publishedCurrent !== null) return publishedCurrent;
            return c.json({ error: "artifact_unavailable" }, 500);
          }
        }
        const head = await tabHeadOf(row.id, row, tabId, tab);
        if (draft?.formatVersion === 2) {
          const validated = validateDocV2State(draft.state, { tabId });
          if (!validated.ok) return c.json({ error: "artifact_unavailable" }, 500);
          const projected = projectDocV2Shareable({
            state: validated.value,
            reservations: live.value.generation.reservations,
          });
          if (!projected.ok) return c.json({ error: "artifact_unavailable" }, 500);
          return c.json(
            documentPayload(
              row,
              { revisionId: head?.revisionId ?? null, revisionNumber: head?.revisionNumber ?? 0 },
              { formatVersion: 2, kind: "doc", doc: projected.value.doc },
              {
                seq: draft.seq,
                publishedSeq: publishedSeqOf(row, tabId, tab),
                readOnly: true,
                ...(draft.protectedNodes === undefined ? {} : { protectedNodes: draft.protectedNodes }),
              },
            ),
          );
        }
        return c.json({
          artifactId: row.id,
          title: row.title,
          kind: row.kind as DocumentResponse["kind"],
          revisionId: head?.revisionId ?? null,
          revisionNumber: head?.revisionNumber ?? 0,
          text: live.value.shareable.text,
          publishedSeq: publishedSeqOf(row, tabId, tab),
          readOnly: true,
        } satisfies DocumentResponse);
      }
      const readerDraft = await documents.readDraft(row.id, tabId);
      if (readerDraft?.formatVersion === 2) {
        const validated = validateDocV2State(readerDraft.state, { tabId });
        if (!validated.ok) return c.json({ error: "artifact_unavailable" }, 500);
        const projected = projectDocV2Shareable({ state: validated.value, reservations: [] });
        if (!projected.ok) return c.json({ error: "artifact_unavailable" }, 500);
        const head = await tabHeadOf(row.id, row, tabId, tab);
        return c.json(
          documentPayload(
            row,
            { revisionId: head?.revisionId ?? null, revisionNumber: head?.revisionNumber ?? 0 },
            { formatVersion: 2, kind: "doc", doc: projected.value.doc },
            {
              seq: readerDraft.seq,
              publishedSeq: publishedSeqOf(row, tabId, tab),
              readOnly: true,
              ...(readerDraft.protectedNodes === undefined ? {} : { protectedNodes: readerDraft.protectedNodes }),
            },
          ),
        );
      }
    }
    const draft = await documents.readDraft(row.id, tabId);
    if (draft) {
      const resolved = await textAt({
        store: documents,
        artifactStore: store,
        artifactId: row.id,
        seq: draft.seq,
        tabId,
        applyDocV2Operations: docV2OperationApplier,
      });
      if (!resolved.ok) {
        if (resolved.reason === "unsupported_document_version")
          return c.json(
            {
              error: "unsupported_document_version",
              ...(resolved.formatVersion === undefined ? {} : { formatVersion: resolved.formatVersion }),
            },
            409,
          );
        return c.json({ error: "artifact_unavailable" }, 500);
      }
      const head = await tabHeadOf(row.id, row, tabId, tab);
      const document: VersionedDocumentContent =
        "doc" in resolved.value ? resolved.value.doc : { formatVersion: 1, text: resolved.value.text };
      return c.json(
        documentPayload(
          row,
          { revisionId: head?.revisionId ?? null, revisionNumber: head?.revisionNumber ?? 0 },
          document,
          {
            seq: draft.seq,
            publishedSeq: resolved.value.publishedSeq,
            ...(draft.protectedNodes === undefined ? {} : { protectedNodes: draft.protectedNodes }),
          },
        ),
      );
    }
    if (tabId !== MAIN_TAB_ID) return c.json({ error: "tab_has_no_draft" }, 409);
    const content = await readVersionedRevision(
      {
        storageKey: row.storageKey as string,
        sha256: row.sha256 as string,
        formatVersion: row.formatVersion,
      },
      tabId,
    );
    if (!content.ok)
      return c.json(
        {
          error: content.error,
          ...(content.formatVersion === undefined ? {} : { formatVersion: content.formatVersion }),
        },
        content.status,
      );
    return c.json(
      documentPayload(
        row,
        { revisionId: row.revisionId as string, revisionNumber: row.revisionNumber as number },
        content.document,
        { seq: row.publishedSeq, publishedSeq: row.publishedSeq },
      ),
    );
  };

  const documentOf = async (c: Context, userId: string): Promise<Response> => {
    const artifactId = c.req.param("id") ?? "";
    const row = await documentFor(db, userId, artifactId);
    if (!row) return c.json({ error: "not_found" }, 404);
    if (rendersSandboxedHtml(row.kind)) return htmlDocumentResponse(c, { db, store, maxBytes: cap, userId, row });
    if (!editsDocumentInApp(row.kind)) return c.json({ error: "not_html" }, 409);
    return markdownDocumentOf(c, row);
  };

  app.get("/api/artifacts/:id/document", async (c) => {
    if (!isUuid(c.req.param("id") ?? "")) return c.json({ error: "not_found" }, 404);
    if (options.principal === true || !c.req.raw.headers.has("authorization")) {
      const userId = await sessionUserId(c);
      return userId ? documentOf(c, userId) : c.json({ error: "unauthorized" }, 401);
    }
    return serveReadable(c, sessionUserId, options.bearerVerifier, (userId) => documentOf(c, userId));
  });

  const historyStatusOf = (refusal: DocV2RefusalBody): 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503 => {
    const status: Record<string, 400 | 401 | 403 | 404 | 409 | 413 | 500 | 503> = {
      validation: 400,
      invalid_operation: 400,
      unauthorized: 401,
      forbidden: 403,
      insufficient_scope: 403,
      not_found: 404,
      concurrent_edit: 409,
      request_payload_mismatch: 409,
      version_mismatch: 409,
      too_large: 413,
      unavailable: 503,
      error: 500,
    };
    return status[refusal.error] ?? 400;
  };

  app.get("/api/artifacts/:id/doc-v2/history", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    if (options.docV2History === undefined)
      return c.json({ error: "unavailable", message: "doc_v2_history_unavailable", artifactId: gate.row.id }, 503);
    const limitRaw = c.req.query("limit");
    const limit =
      limitRaw === undefined || limitRaw === "" ? undefined : /^\d+$/.test(limitRaw) ? Number(limitRaw) : -1;
    if (limit === -1)
      return c.json(
        { error: "validation", message: "invalid_history_filter", artifactId: gate.row.id, pointer: "/limit" },
        400,
      );
    const queryText = (name: string): string | undefined => {
      const value = c.req.query(name);
      return value === undefined || value === "" ? undefined : value;
    };
    const parsed = docV2HistoryInput.omit({ artifactId: true }).safeParse({
      ...(queryText("kind") === undefined ? {} : { kind: queryText("kind") }),
      ...(queryText("tabId") === undefined ? {} : { tabId: queryText("tabId") }),
      ...(queryText("surface") === undefined ? {} : { surface: queryText("surface") }),
      ...(queryText("authorKind") === undefined ? {} : { authorKind: queryText("authorKind") }),
      ...(queryText("authorId") === undefined ? {} : { authorId: queryText("authorId") }),
      ...(queryText("from") === undefined ? {} : { from: queryText("from") }),
      ...(queryText("to") === undefined ? {} : { to: queryText("to") }),
      ...(queryText("search") === undefined ? {} : { search: queryText("search") }),
      ...(queryText("versionId") === undefined ? {} : { versionId: queryText("versionId") }),
      ...(limit === undefined ? {} : { limit }),
    });
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId: gate.row.id }, 400);
    const outcome = await options.docV2History.list({
      ...parsed.data,
      artifactId: gate.row.id,
      caller: { userId: gate.userId, scopes: [] },
    });
    if (!outcome.ok) return c.json({ ...outcome.refusal }, historyStatusOf(outcome.refusal));
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/versions", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    if (options.docV2History === undefined)
      return c.json({ error: "unavailable", message: "doc_v2_history_unavailable", artifactId: gate.row.id }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docV2VersionCreateInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId: gate.row.id }, 400);
    const outcome = await options.docV2History.createVersion({
      ...parsed.data,
      artifactId: gate.row.id,
      caller: { userId: gate.userId, scopes: [] },
    });
    if (!outcome.ok) return c.json({ ...outcome.refusal }, historyStatusOf(outcome.refusal));
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/restore", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    if (options.docV2History === undefined)
      return c.json({ error: "unavailable", message: "doc_v2_history_unavailable", artifactId: gate.row.id }, 503);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = docV2RestoreInput.omit({ artifactId: true }).safeParse(body);
    if (!parsed.success) return c.json({ error: "invalid_request", artifactId: gate.row.id }, 400);
    const outcome = await options.docV2History.restore({
      ...parsed.data,
      artifactId: gate.row.id,
      caller: { userId: gate.userId, scopes: [] },
    });
    if (!outcome.ok) return c.json({ ...outcome.refusal }, historyStatusOf(outcome.refusal));
    return c.json(outcome.value, 200);
  });

  app.post("/api/artifacts/:id/doc-v2/protection", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { userId, row } = gate;
    const wrongKind = requireMarkdown(c, row);
    if (wrongKind) return wrongKind;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as {
      tabId?: unknown;
      add?: unknown;
      remove?: unknown;
      expectedSeq?: unknown;
    } | null;
    const tabId = tabIdFromBody(body);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const add = body?.add === undefined ? [] : body.add;
    const remove = body?.remove === undefined ? [] : body.remove;
    const invalidList = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === "string");
    if (!invalidList(add) || !invalidList(remove)) return c.json({ error: "invalid_node_id" }, 400);
    if (add.length === 0 && remove.length === 0) return c.json({ error: "protection_change_required" }, 400);
    const expectedSeq = body?.expectedSeq;
    if (expectedSeq !== undefined && (!Number.isSafeInteger(expectedSeq) || (expectedSeq as number) < 0))
      return c.json({ error: "expected_seq_invalid" }, 400);
    const principal = options.principal === true ? readPrincipal(c.req.raw.headers) : null;
    const actorResult =
      options.principal === true
        ? deriveApiDocV2Actor({ userId, scopes: principal?.scopes ?? [] })
        : deriveWebDocV2Actor({ userId });
    if (!actorResult.ok) {
      return c.json({ error: actorResult.reason }, actorResult.kind === "unauthorized" ? 401 : 400);
    }
    const updated = await updateDocV2ProtectedNodes({
      store: docV2Store,
      artifactId: row.id,
      actor: actorResult.actor,
      tabId,
      add,
      remove,
      ...(expectedSeq === undefined ? {} : { expectedSeq: expectedSeq as number }),
    });
    if (!updated.ok) {
      const status =
        updated.kind === "validation"
          ? 400
          : updated.kind === "forbidden"
            ? 403
            : updated.kind === "not_found"
              ? 404
              : updated.kind === "concurrent_edit" || updated.kind === "operation_rejected"
                ? 409
                : 500;
      return c.json(
        {
          error: updated.reason,
          ...(updated.currentSeq === undefined ? {} : { currentSeq: updated.currentSeq }),
          ...(updated.nodeId === undefined ? {} : { nodeId: updated.nodeId }),
          ...(updated.expectedFormatVersion === undefined
            ? {}
            : { expectedFormatVersion: updated.expectedFormatVersion }),
          ...(updated.actualFormatVersion === undefined ? {} : { actualFormatVersion: updated.actualFormatVersion }),
          ...(updated.pointer === undefined ? {} : { pointer: updated.pointer }),
        },
        status,
      );
    }
    return c.json({ ok: true, ...updated.value });
  });

  const publishFailureStatus = (failure: DocV2PublishFailure): 400 | 404 | 409 | 500 => {
    if (failure.kind === "not_found") return 404;
    if (failure.kind === "nothing_to_publish" || failure.kind === "concurrent_edit") return 409;
    if (failure.kind === "validation")
      return failure.reason === "version_mismatch" || failure.reason === "draft_not_found" ? 409 : 400;
    return 500;
  };

  const publishFailureBody = (failure: DocV2PublishFailure) => ({
    error: failure.reason,
    message: failure.reason,
    ...(failure.tabId === undefined ? {} : { tabId: failure.tabId }),
    ...(failure.currentSeq === undefined ? {} : { currentSeq: failure.currentSeq }),
  });

  app.post("/api/artifacts/:id/doc-v2/publish", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as { tabId?: unknown } | null;
    const tabId = tabIdFromBody(body);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const published = await publishDocV2Drafts({
      database,
      artifactStore: store,
      artifactId: gate.row.id,
      tabIds: [tabId],
    });
    if (!published.ok) return c.json(publishFailureBody(published), publishFailureStatus(published));
    const tab = published.value.tabs[0];
    if (tab === undefined) return c.json({ error: "nothing_to_publish" }, 409);
    return c.json({
      artifactId: gate.row.id,
      tabId: tab.tabId,
      revisionId: tab.revisionId,
      revisionNumber: tab.revisionNumber,
      seqFrom: tab.seqFrom,
      seqTo: tab.seqTo,
    });
  });

  app.post("/api/artifacts/:id/doc-v2/snapshots", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const wrongKind = requireMarkdown(c, gate.row);
    if (wrongKind) return wrongKind;
    const notEditor = requireEditor(c, gate.row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as { tabs?: unknown; versionId?: unknown } | null;
    if (
      body === null ||
      !Array.isArray(body.tabs) ||
      body.tabs.length === 0 ||
      body.tabs.some((entry) => typeof entry !== "string")
    )
      return c.json({ error: "invalid_tabs" }, 400);
    const versionId =
      body.versionId === undefined || body.versionId === null
        ? null
        : typeof body.versionId === "string"
          ? body.versionId
          : undefined;
    if (versionId === undefined) return c.json({ error: "invalid_version_id" }, 400);
    const snapshotted = await snapshotDocV2ForLink({
      database,
      artifactStore: store,
      artifactId: gate.row.id,
      tabIds: body.tabs as string[],
      versionId,
    });
    if (!snapshotted.ok) return c.json(publishFailureBody(snapshotted), publishFailureStatus(snapshotted));
    return c.json({
      artifactId: gate.row.id,
      tabs: snapshotted.value.tabs,
      pinnedRevisions: Object.fromEntries(snapshotted.value.tabs.map((tab) => [tab.tabId, tab.revisionId])),
    });
  });

  app.put("/api/artifacts/:id/document", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { userId, row } = gate;
    const wrongKind = requireMarkdown(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as {
      text?: unknown;
      expectedRevisionId?: unknown;
      expectedSeq?: unknown;
      requestId?: unknown;
      tabId?: unknown;
    } | null;
    const tabId = tabIdFromBody(body);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    if (typeof body?.text !== "string" || body.text.length === 0) return c.json({ error: "text_required" }, 400);
    const requestId =
      body.requestId === undefined
        ? null
        : typeof body.requestId === "string" && REQUEST_ID.test(body.requestId)
          ? body.requestId
          : undefined;
    if (requestId === undefined) return c.json({ error: "request_id_invalid" }, 400);
    const expectedSeq = body.expectedSeq;
    if (expectedSeq !== undefined && (!Number.isSafeInteger(expectedSeq) || (expectedSeq as number) < 0))
      return c.json({ error: "expected_seq_invalid" }, 400);
    const expectedRevisionId = body.expectedRevisionId;
    if (expectedRevisionId !== undefined && (typeof expectedRevisionId !== "string" || expectedRevisionId.length === 0))
      return c.json({ error: "expected_revision_id_required" }, 400);
    if (expectedSeq !== undefined && expectedRevisionId !== undefined)
      return c.json({ error: "unexpected_revision_token" }, 400);
    const tab = await tabRowOf(row.id, tabId);
    if (tab === null && tabId !== MAIN_TAB_ID) return c.json({ error: "unknown_tab" }, 404);
    const publishedSeq = publishedSeqOf(row, tabId, tab);
    const head = await tabHeadOf(row.id, row, tabId, tab);
    const headId = head?.revisionId ?? null;
    const headNumber = head?.revisionNumber ?? 0;
    const publishFirst = async (): Promise<
      | Response
      | {
          revisionId: string;
          revisionNumber: number;
          sizeBytes: number | null;
          sha256: string | null;
          publishedSeq: number;
        }
    > => {
      const first = await publish({ store: documents, artifactStore: store, artifactId: row.id, tabId });
      if (!first.ok) return c.json({ error: "publish_failed", reason: first.reason }, 500);
      if (first.value.revisionId === null || first.value.revisionNumber === null)
        return c.json({ error: "publish_failed", reason: "revision_missing" }, 500);
      return {
        revisionId: first.value.revisionId,
        revisionNumber: first.value.revisionNumber,
        sizeBytes: first.value.sizeBytes,
        sha256: first.value.sha256,
        publishedSeq: first.value.publishedSeq,
      };
    };
    const draft = await documents.readDraft(row.id, tabId);
    let baseSeqInput: number | undefined = expectedSeq as number | undefined;
    if (expectedSeq === undefined && draft !== null && draft.seq !== publishedSeq)
      return c.json({ error: "sequence_required", currentSeq: draft.seq, currentRevisionId: headId }, 409);
    if (expectedSeq === undefined && draft !== null) baseSeqInput = draft.seq;
    if (expectedSeq === undefined && head === null)
      return c.json({ error: "concurrent_edit", currentSeq: publishedSeq, currentRevisionId: headId }, 409);
    if (expectedSeq === undefined) {
      if (draft === null && expectedRevisionId === undefined)
        return c.json({ error: "expected_revision_id_required" }, 400);
      if (expectedRevisionId !== headId)
        return c.json({ error: "concurrent_edit", currentSeq: publishedSeq, currentRevisionId: headId }, 409);
    }
    const bytes = Buffer.from(body.text, "utf8");
    if (bytes.length > cap) return c.json({ error: "too_large", maxBytes: cap }, 413);
    if (baseSeqInput === undefined) {
      if (tabId !== MAIN_TAB_ID) return c.json({ error: "tab_has_no_draft" }, 409);
      const sha256 = sha256Of(bytes);
      const stored = await store.putRevision(bytes, sha256);
      if (!stored.ok) return c.json({ error: "artifact_unavailable" }, 500);
      const count = await revisionCount(db, row.id);
      const next: RevisionInput = {
        revision: count + 1,
        sizeBytes: bytes.length,
        sha256,
        storageKey: stored.value.storageKey,
        observedSizeBytes: bytes.length,
      };
      const advanced = await setRevisionCas(database.db, {
        artifactId: row.id,
        ownerId: row.ownerId,
        expectedRevisionId: row.revisionId,
        next,
      });
      if (!advanced.ok) {
        if (advanced.kind === "error") return c.json({ error: "internal_error", reason: advanced.reason }, 500);
        if (advanced.kind === "concurrent_commit")
          return c.json(
            { error: "concurrent_edit", currentSeq: row.publishedSeq, currentRevisionId: advanced.currentRevisionId },
            409,
          );
        if (advanced.reason === "version_mismatch")
          return c.json(
            {
              error: "version_mismatch",
              expectedFormatVersion: advanced.expectedFormatVersion ?? 1,
              actualFormatVersion: advanced.actualFormatVersion ?? 2,
              currentSeq: row.publishedSeq,
              currentRevisionId: advanced.currentRevisionId,
            },
            409,
          );
        if (advanced.reason === "unsupported_document_version")
          return c.json(
            {
              error: "unsupported_document_version",
              ...(advanced.formatVersion === undefined ? {} : { formatVersion: advanced.formatVersion }),
            },
            409,
          );
        return c.json(
          { error: advanced.kind, reason: advanced.reason, currentRevisionId: advanced.currentRevisionId },
          409,
        );
      }
      return c.json({
        artifactId: row.id,
        revisionId: advanced.value.revisionId,
        revisionNumber: advanced.value.revisionNumber,
        sizeBytes: bytes.length,
        sha256,
        publish: "published",
        publishFailure: null,
      } satisfies SavedRevision);
    }
    const opened = await openDraft({
      store: documents,
      artifactStore: store,
      artifactId: row.id,
      tabId,
    });
    if (!opened.ok) {
      if (opened.reason === "unsupported_document_version")
        return c.json(
          {
            error: "unsupported_document_version",
            ...(opened.formatVersion === undefined ? {} : { formatVersion: opened.formatVersion }),
          },
          409,
        );
      return opened.kind === "not_found"
        ? c.json({ error: "not_found" }, 404)
        : c.json({ error: "artifact_unavailable" }, 500);
    }
    if ("doc" in opened.value)
      return c.json(
        {
          error: "version_mismatch",
          expectedFormatVersion: 1,
          actualFormatVersion: 2,
          currentSeq: opened.value.seq,
          currentRevisionId: headId,
        },
        409,
      );
    const baseSeq = baseSeqInput as number;
    const payloadFingerprint = operationDigest(body.text);
    if (requestId !== null) {
      const recorded = await documents.readOperation(row.id, requestId);
      if (recorded !== null) {
        if (recorded.result !== "applied")
          return c.json(
            {
              error: "operation_rejected",
              kind: "operation_rejected",
              reason: "replayed_rejection",
              currentSeq: opened.value.seq,
              currentRevisionId: headId,
            },
            409,
          );
        if (recorded.payloadDigest != null && recorded.payloadDigest !== payloadFingerprint)
          return c.json(
            {
              error: "operation_rejected",
              kind: "operation_rejected",
              reason: "request_payload_mismatch",
              currentSeq: opened.value.seq,
              currentRevisionId: headId,
            },
            409,
          );
        if (head === null) {
          const first = await publishFirst();
          if (first instanceof Response) return first;
          return c.json({
            artifactId: row.id,
            revisionId: first.revisionId,
            revisionNumber: first.revisionNumber,
            sizeBytes: first.sizeBytes ?? undefined,
            sha256: first.sha256 ?? undefined,
            seq: recorded.seq,
            headSeq: opened.value.seq,
            publishedSeq: first.publishedSeq,
            publish: "published",
            publishFailure: null,
          } satisfies SavedRevision);
        }
        const retried = await freezeIfDue({
          store: documents,
          artifactStore: store,
          artifactId: row.id,
          tabId,
        });
        return c.json({
          artifactId: row.id,
          revisionId: retried.ok && retried.value.revisionId !== null ? retried.value.revisionId : head.revisionId,
          revisionNumber:
            retried.ok && retried.value.revisionNumber !== null ? retried.value.revisionNumber : headNumber,
          sizeBytes: retried.ok && retried.value.sizeBytes !== null ? retried.value.sizeBytes : undefined,
          sha256: retried.ok && retried.value.sha256 !== null ? retried.value.sha256 : undefined,
          seq: recorded.seq,
          headSeq: opened.value.seq,
          publishedSeq: retried.ok ? retried.value.publishedSeq : publishedSeq,
          publish: retried.ok ? (retried.value.frozen ? "published" : "pending") : "failed",
          publishFailure: retried.ok ? null : retried.reason,
        } satisfies SavedRevision);
      }
    }
    if (baseSeq !== opened.value.seq)
      return c.json({ error: "concurrent_edit", currentSeq: opened.value.seq, currentRevisionId: headId }, 409);
    const operations = diffDocumentOperations(opened.value.text, body.text);
    if (operations.length === 0) {
      if (head === null) {
        const first = await publishFirst();
        if (first instanceof Response) return first;
        return c.json({
          artifactId: row.id,
          revisionId: first.revisionId,
          revisionNumber: first.revisionNumber,
          seq: opened.value.seq,
          publishedSeq: first.publishedSeq,
          publish: "published",
          publishFailure: null,
        } satisfies SavedRevision);
      }
      return c.json({
        artifactId: row.id,
        revisionId: head.revisionId,
        revisionNumber: headNumber,
        seq: opened.value.seq,
        publishedSeq,
        publish: opened.value.seq > publishedSeq ? "pending" : "published",
        publishFailure: null,
      } satisfies SavedRevision);
    }
    const applied = await applyOperations({
      store: documents,
      artifactStore: store,
      artifactId: row.id,
      tabId,
      authorKind: "person",
      authorId: userId,
      baseSeq,
      idempotencyKey: requestId ?? randomUUID(),
      payloadFingerprint,
      ops: operations,
    });
    if (!applied.ok) {
      if (applied.kind === "concurrent_edit")
        return c.json({ error: "concurrent_edit", currentSeq: applied.currentSeq, currentRevisionId: headId }, 409);
      if (applied.kind === "not_found") return c.json({ error: "not_found" }, 404);
      return c.json({ error: "operation_rejected", kind: applied.kind, reason: applied.reason }, 409);
    }
    if (head === null) {
      const first = await publishFirst();
      if (first instanceof Response) return first;
      return c.json({
        artifactId: row.id,
        revisionId: first.revisionId,
        revisionNumber: first.revisionNumber,
        sizeBytes: first.sizeBytes ?? undefined,
        sha256: first.sha256 ?? undefined,
        seq: applied.value.seq,
        publishedSeq: first.publishedSeq,
        publish: "published",
        publishFailure: null,
      } satisfies SavedRevision);
    }
    const frozen = await freezeIfDue({
      store: documents,
      artifactStore: store,
      artifactId: row.id,
      tabId,
    });
    if (
      frozen.ok &&
      frozen.value.frozen &&
      frozen.value.revisionId !== null &&
      frozen.value.revisionNumber !== null &&
      frozen.value.sizeBytes !== null &&
      frozen.value.sha256 !== null
    )
      return c.json({
        artifactId: row.id,
        revisionId: frozen.value.revisionId,
        revisionNumber: frozen.value.revisionNumber,
        sizeBytes: frozen.value.sizeBytes,
        sha256: frozen.value.sha256,
        seq: applied.value.seq,
        publishedSeq: frozen.value.publishedSeq,
        publish: "published",
        publishFailure: null,
      } satisfies SavedRevision);
    return c.json({
      artifactId: row.id,
      revisionId: head.revisionId,
      revisionNumber: headNumber,
      seq: applied.value.seq,
      publishedSeq: frozen.ok ? frozen.value.publishedSeq : publishedSeq,
      publish: frozen.ok ? "pending" : "failed",
      publishFailure: frozen.ok ? null : frozen.reason,
    } satisfies SavedRevision);
  });

  app.get("/api/artifacts/:id/revisions", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const history = await revisionHistory(db, gate.row.id);
    return c.json({
      revisions: history.map((row) => ({
        id: row.id,
        revisionNumber: row.revisionNumber,
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt.toISOString(),
      })),
    } satisfies RevisionListResponse);
  });

  app.post("/api/artifacts/:id/revisions/:revisionId/restore", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const { userId, row } = gate;
    const wrongKind = requireRestorable(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const revisionId = c.req.param("revisionId");
    if (!isUuid(revisionId)) return c.json({ error: "revision_not_found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { expectedRevisionId?: unknown; tabId?: unknown } | null;
    if (typeof body?.expectedRevisionId !== "string" || body.expectedRevisionId.length === 0)
      return c.json({ error: "expected_revision_id_required" }, 400);
    const tabId = tabIdFromBody(body);
    if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400);
    const tab = await tabRowOf(row.id, tabId);
    if (tab === null && tabId !== MAIN_TAB_ID) return c.json({ error: "unknown_tab" }, 404);
    const publishedSeq = publishedSeqOf(row, tabId, tab);
    const head = await tabHeadOf(row.id, row, tabId, tab);
    if (head === null) return c.json({ error: "tab_unpublished" }, 409);
    if (body.expectedRevisionId !== head.revisionId) {
      const current = await documents.readDraft(row.id, tabId);
      return c.json(
        {
          error: "concurrent_edit",
          currentSeq: current?.seq ?? publishedSeq,
          currentRevisionId: head.revisionId,
        },
        409,
      );
    }
    const pinned = await revisionRow(db, row.id, revisionId);
    if (!pinned?.sha256) return c.json({ error: "revision_not_found" }, 404);
    let content: { scene: Scene | SceneV2 } | { text: string; formatVersion: number };
    if (rendersScene(row.kind)) {
      const read = await store.getRevision(pinned.storageKey, pinned.sha256, cap);
      if (!read.ok) return c.json({ error: "artifact_unavailable" }, 500);
      const scene = sceneRevisionContent(read.value.bytes);
      if (scene === null) return c.json({ error: "artifact_unavailable" }, 500);
      content = scene;
    } else {
      const parsed = parseDocumentFormatVersion(pinned.formatVersion ?? 1, tabId);
      if (!parsed.ok)
        return c.json(
          {
            error: "unsupported_document_version",
            ...(parsed.error.formatVersion === undefined ? {} : { formatVersion: parsed.error.formatVersion }),
          },
          409,
        );
      if (parsed.value !== 1)
        return c.json({ error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: parsed.value }, 409);
      const read = await store.getRevision(pinned.storageKey, pinned.sha256, cap);
      if (!read.ok) return c.json({ error: "artifact_unavailable" }, 500);
      const decoded = readRevisionBytes(read.value.bytes, parsed.value, { tabId });
      if (!decoded.ok)
        return c.json(
          {
            error:
              decoded.error.code === "unsupported_document_version"
                ? "unsupported_document_version"
                : "artifact_unavailable",
          },
          decoded.error.code === "unsupported_document_version" ? 409 : 500,
        );
      if (decoded.value.formatVersion !== 1)
        return c.json({ error: "version_mismatch", expectedFormatVersion: 1, actualFormatVersion: 2 }, 409);
      content = { text: decoded.value.text, formatVersion: 1 };
    }
    const rewound = await restoreDocument({
      store: documents,
      artifactStore: store,
      artifactId: row.id,
      tabId,
      authorKind: "person",
      authorId: userId,
      idempotencyKey: randomUUID(),
      formatVersion: pinned.formatVersion ?? 1,
      ...content,
    });
    if (!rewound.ok) {
      if (rewound.kind === "concurrent_edit")
        return c.json(
          {
            error: rewound.reason === "pending_changes" ? "restore_pending_changes" : "concurrent_edit",
            currentSeq: rewound.currentSeq,
            currentRevisionId: head.revisionId,
          },
          409,
        );
      if (rewound.kind === "not_found") return c.json({ error: "not_found" }, 404);
      if (rewound.kind === "validation" && rewound.reason === "unsupported_document_version")
        return c.json(
          {
            error: "unsupported_document_version",
            ...(rewound.formatVersion === undefined ? {} : { formatVersion: rewound.formatVersion }),
          },
          409,
        );
      if (rewound.reason === "version_mismatch")
        return c.json(
          {
            error: "version_mismatch",
            ...(rewound.expectedFormatVersion === undefined
              ? {}
              : { expectedFormatVersion: rewound.expectedFormatVersion }),
            ...(rewound.actualFormatVersion === undefined ? {} : { actualFormatVersion: rewound.actualFormatVersion }),
          },
          409,
        );
      if (rewound.kind === "operation_rejected")
        return c.json({ error: "operation_rejected", kind: rewound.kind, reason: rewound.reason }, 409);
      return c.json({ error: "artifact_unavailable" }, 500);
    }
    return c.json({
      artifactId: row.id,
      revisionId: rewound.value.revisionId,
      revisionNumber: rewound.value.revisionNumber,
      restoredFrom: revisionId,
      sha256: rewound.value.sha256,
      seq: rewound.value.seq,
      publishedSeq: rewound.value.publishedSeq,
      publish: "published",
      publishFailure: null,
    } satisfies SavedRevision);
  });

  return app;
}
