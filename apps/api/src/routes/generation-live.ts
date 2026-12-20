import { Hono, type Context } from "hono";
import { and, eq } from "drizzle-orm";

import { artifactShares, artifacts } from "../adapters/postgres/db/artifact-schema.ts";
import { user } from "../adapters/postgres/db/schema.ts";
import type { Database } from "../adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { readableArtifactPredicate } from "../adapters/postgres/artifact-access.ts";
import type { createAuth } from "../auth.ts";
import { isActiveAccount } from "../identity/account-status.ts";
import { cookieMutationGuard, isUuid, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";
import type { McpBearerVerifier } from "../http/bearer.ts";
import { MAIN_TAB_ID, isTabId } from "../domain/documents/service.ts";
import { postgresGenerationPorts } from "../adapters/postgres/generation-service.ts";
import { readGenerationLiveSnapshot, type GenerationLiveSnapshot } from "../domain/generation/live.ts";
import type { SceneV2 } from "@artiflow/domain/scene";
import { updateGeneration } from "../domain/generation/service.ts";
import {
  generationFailure,
  generationOk,
  type GenerationReservation,
  type GenerationResult,
} from "../domain/generation/model.ts";
import { readVersionedDocument } from "@artiflow/domain/doc-readers";
import { docV2SpecializedRenderOptions } from "@artiflow/domain/doc-v2-specialized";
import { withoutPendingBlocks } from "@artiflow/domain/document-export";
import { documentBlocks } from "@artiflow/domain/document-operations";
import { blockHash } from "@artiflow/domain/document-blocks";
import { projectMarkdown } from "@artiflow/domain/doc-v2-markdown";
import type { ShareableBlock } from "@artiflow/domain/generation-projection";
import type { ArtifactStore } from "../domain/storage/artifact-store.ts";
import {
  hashLinkToken,
  normalizedLinkOf,
  publicContentDigestOf,
  publicDocumentOf,
  publicRenderOptionsOf,
  readPublicLinkRow,
  resolvePublicLinkTab,
  selectPublicTab,
  type NormalizedLink,
  type PublicTabResult,
} from "./public-access.ts";
import { liveReservationsOf, shareableIsCurrent } from "./generation-reader-scene.ts";
import { sceneAssetDigests } from "../adapters/postgres/asset-store.ts";
import { originOf } from "../viewer/artifact.ts";
import { renderSceneDocumentAndFrames } from "../viewer/views/scene.ts";
import { renderShareMarkdown } from "../viewer/views/markdown.ts";
import { renderDocV2Reading } from "@artiflow/domain/doc-v2-render";

const LINK_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const announcementVisibleTo = (viewerId: string | null, ownerId: string | null): boolean =>
  viewerId !== null && ownerId !== null && viewerId === ownerId;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;

export type GenerationLiveOptions = {
  database: Database;
  store: ArtifactStore;
  auth: ReturnType<typeof createAuth>;
  bearerVerifier?: McpBearerVerifier;
  principal?: true;
  publicOrigin?: string;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
};

type LiveFailure = { ok: false; kind: string; reason: string; [key: string]: unknown };
type GenerationLiveResult = GenerationResult<GenerationLiveSnapshot>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const publicBlocksOf = (text: string): readonly ShareableBlock[] =>
  documentBlocks(text).map((block, ordinal) => ({
    blockId: block.id,
    kind: block.kind,
    ordinal,
    line: block.line,
    endLine: block.endLine,
    hash: blockHash(block.content),
    rev: 0,
    origin: "shared",
  }));

const redactPublicSnapshot = (snapshot: GenerationLiveSnapshot): GenerationLiveSnapshot => {
  if (snapshot.generation === null) return { ...snapshot, announcement: null };
  return {
    ...snapshot,
    generation: { ...snapshot.generation, currentIntent: null, reservations: [] },
    announcement: null,
  };
};

const redactReaderSnapshot = (snapshot: GenerationLiveSnapshot): GenerationLiveSnapshot => {
  if (snapshot.generation === null) return snapshot;
  return {
    ...snapshot,
    generation: { ...snapshot.generation, currentIntent: null, reservations: [] },
  };
};

const publicMarkdownFallbackOf = (snapshot: GenerationLiveSnapshot) => {
  const generation = snapshot.generation;
  const view = snapshot.shareable;
  if (generation === null || view === null || view.kind !== "markdown") return null;
  if ("doc" in view && view.formatVersion === 2) {
    const projected = publicDocumentOf({ formatVersion: 2, kind: "doc", doc: view.doc }, generation.reservations);
    if (projected === null || projected.formatVersion !== 2) return null;
    return {
      kind: "markdown" as const,
      formatVersion: 2 as const,
      doc: projected.doc,
      text: projectMarkdown(projected).markdown,
      blocks: [],
    };
  }
  if (typeof view.text !== "string") return null;
  const text = withoutPendingBlocks(view.text);
  return { kind: "markdown" as const, formatVersion: view.formatVersion, text, blocks: publicBlocksOf(text) };
};

const publicCanvasShareableOf = (snapshot: GenerationLiveSnapshot) => {
  const generation = snapshot.generation;
  const view = snapshot.shareable;
  if (generation === null || view === null || view.kind !== "canvas") return null;
  const excluded = new Set(
    generation.reservations
      .filter((reservation) => reservation.state !== "completed")
      .map((reservation) => reservation.id),
  );
  const scene = view.scene as { frames?: readonly { id?: string }[] };
  const filteredScene =
    excluded.size === 0 || !Array.isArray(scene.frames)
      ? view.scene
      : ({
          ...scene,
          frames: scene.frames.filter((frame) => frame.id === undefined || !excluded.has(frame.id)),
        } as typeof view.scene);
  return {
    kind: "canvas" as const,
    scene: filteredScene,
    frames: view.frames.filter((frame) => !excluded.has(frame.frameId)).map((frame) => ({ ...frame })),
  };
};

const STATUS_BY_KIND: Record<string, 400 | 401 | 403 | 404 | 409 | 500> = {
  validation: 400,
  not_found: 404,
  forbidden: 403,
  conflict: 409,
  operation_rejected: 409,
  error: 500,
};

const liveJsonHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};

const sseHeaders = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache, no-store, no-transform",
  connection: "keep-alive",
  "x-accel-buffering": "no",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex",
};

const failureResponse = (
  c: Context,
  failure: LiveFailure,
  headers: Record<string, string> = liveJsonHeaders,
): Response => {
  const versionReason = failure.reason === "unsupported_document_version" || failure.reason === "version_mismatch";
  if (versionReason) return c.json({ error: failure.reason, message: failure.reason }, 409, headers);
  return c.json(
    { error: failure.kind === "not_found" ? "generation_not_found" : failure.kind, message: failure.reason },
    STATUS_BY_KIND[failure.kind] ?? 500,
    headers,
  );
};

const parseTab = (c: Context): string | null => {
  const tab = c.req.query("tab") ?? c.req.query("tabId");
  if (tab === undefined || tab.length === 0) return MAIN_TAB_ID;
  return isTabId(tab) ? tab : null;
};

const publicTabOf = (c: Context, link: NormalizedLink): string | Response => {
  const raw = c.req.query("tab") ?? c.req.query("tabId");
  const selection = selectPublicTab(link, raw);
  if (!selection.ok) {
    if (selection.reason === "invalid") return c.json({ error: "tab_id_invalid" }, 400, liveJsonHeaders);
    return c.json({ error: "not_found" }, 404, liveJsonHeaders);
  }
  return selection.tabId;
};

const sseFrameOf = (snapshot: GenerationLiveSnapshot): string =>
  `id: ${snapshot.progressSeq}\ndata: ${JSON.stringify(snapshot)}\n\n`;

const snapshotKey = (snapshot: GenerationLiveSnapshot): string =>
  JSON.stringify({
    progressSeq: snapshot.progressSeq,
    shareableSeq: snapshot.shareableSeq,
    generation:
      snapshot.generation === null
        ? null
        : [
            snapshot.generation.sessionId,
            snapshot.generation.status,
            snapshot.generation.activity,
            snapshot.generation.progressSeq,
            snapshot.generation.shareableSeq,
            snapshot.generation.updatedAt,
          ],
    announcement:
      snapshot.announcement === undefined || snapshot.announcement === null
        ? null
        : [snapshot.announcement.announcementId, snapshot.announcement.expiresAt, snapshot.announcement.target],
  });

const unrefTimer = <T extends { unref?: () => void }>(timer: T): T => {
  timer.unref?.();
  return timer;
};

function openEventStream(input: {
  initial: GenerationLiveSnapshot;
  authorize: () => Promise<boolean>;
  read: () => Promise<GenerationLiveResult>;
  signal: AbortSignal;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
}): Response {
  const encoder = new TextEncoder();
  let closed = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let lastKey = snapshotKey(input.initial);

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    if (pollTimer !== undefined) clearTimeout(pollTimer);
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
    input.signal.removeEventListener("abort", onAbort);
  };
  const onAbort = (): void => {
    closeStream();
  };
  const enqueue = (text: string): void => {
    if (closed || controllerRef === null) return;
    try {
      controllerRef.enqueue(encoder.encode(text));
    } catch {
      cleanup();
    }
  };
  const closeStream = (): void => {
    const controller = controllerRef;
    cleanup();
    if (controller === null) return;
    try {
      controller.close();
    } catch {
      return;
    }
  };
  const tick = async (): Promise<void> => {
    if (closed) return;
    let allowed = false;
    try {
      allowed = await input.authorize();
    } catch {
      allowed = false;
    }
    if (closed) return;
    if (!allowed) {
      closeStream();
      return;
    }
    let snapshot: GenerationLiveSnapshot | null = null;
    try {
      const read = await input.read();
      snapshot = read.ok ? read.value : null;
    } catch {
      snapshot = null;
    }
    if (closed) return;
    if (snapshot === null) {
      closeStream();
      return;
    }
    let allowedAfterRead = false;
    try {
      allowedAfterRead = await input.authorize();
    } catch {
      allowedAfterRead = false;
    }
    if (closed) return;
    if (!allowedAfterRead) {
      closeStream();
      return;
    }
    const key = snapshotKey(snapshot);
    if (key === lastKey) return;
    lastKey = key;
    enqueue(sseFrameOf(snapshot));
  };
  const schedulePoll = (): void => {
    pollTimer = unrefTimer(
      setTimeout(() => {
        if (closed) return;
        void tick().finally(() => {
          if (!closed) schedulePoll();
        });
      }, input.pollIntervalMs),
    );
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      enqueue(sseFrameOf(input.initial));
      if (input.signal.aborted) {
        cleanup();
        try {
          controller.close();
        } catch {
          return;
        }
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
      schedulePoll();
      heartbeatTimer = unrefTimer(
        setInterval(() => {
          enqueue(": keepalive\n\n");
        }, input.heartbeatIntervalMs),
      );
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { status: 200, headers: sseHeaders });
}

export function createGenerationLiveApp(options: GenerationLiveOptions): Hono {
  const { database, store, auth } = options;
  const db = database.db;
  const documents = drizzleDocumentStore(database);
  const ports = postgresGenerationPorts({ database, artifactStore: store });
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const app = new Hono();

  const authenticatedAccess = async (
    artifactId: string,
    userId: string,
  ): Promise<{ ownerId: string; canEdit: boolean } | null> => {
    const viewer = (await db.select({ status: user.status }).from(user).where(eq(user.id, userId)).limit(1))[0];
    if (!viewer || !isActiveAccount(viewer.status)) return null;
    const row = (
      await db
        .select({ ownerId: artifacts.ownerId, ownerStatus: user.status, role: artifactShares.role })
        .from(artifacts)
        .innerJoin(user, eq(user.id, artifacts.ownerId))
        .leftJoin(
          artifactShares,
          and(eq(artifactShares.artifactId, artifacts.id), eq(artifactShares.sharedWithUserId, userId)),
        )
        .where(and(eq(artifacts.id, artifactId), readableArtifactPredicate(userId)))
        .limit(1)
    )[0];
    if (!row || !isActiveAccount(row.ownerStatus)) return null;
    const canEdit = row.ownerId === userId || row.role === "editor" || row.role === "owner";
    return { ownerId: row.ownerId, canEdit };
  };

  const authenticatedOwner = async (artifactId: string, userId: string): Promise<string | null> =>
    (await authenticatedAccess(artifactId, userId))?.ownerId ?? null;

  const publicOwner = async (
    token: string,
  ): Promise<{ ownerId: string; artifactId: string; link: NormalizedLink } | null> => {
    if (!LINK_TOKEN_RE.test(token)) return null;
    const row = await readPublicLinkRow(db, hashLinkToken(token));
    if (row === undefined) return null;
    const link = normalizedLinkOf(row);
    if (link.state !== "live") return null;
    if (link.ownerId === null) return null;
    if (link.ownerStatus !== null && !isActiveAccount(link.ownerStatus)) return null;
    if (link.pinned) return null;
    if (!link.showGeneration) return null;
    if (link.allowedTabs.length === 0) return null;
    return { ownerId: link.ownerId, artifactId: link.artifactId, link };
  };

  const publicStillAllowed = async (token: string, tabId: string): Promise<boolean> => {
    const current = await publicOwner(token);
    if (current === null) return false;
    const selection = selectPublicTab(current.link, tabId);
    return selection.ok && selection.tabId === tabId;
  };

  const readAuthenticatedSnapshot = async (
    artifactId: string,
    tabId: string,
    userId: string,
  ): Promise<GenerationLiveResult> => {
    const access = await authenticatedAccess(artifactId, userId);
    if (access === null) return generationFailure("not_found", "generation_not_found");
    const read = await readGenerationLiveSnapshot(ports, {
      artifactOwnerId: access.ownerId,
      artifactId,
      tabId,
      includeAnnouncement: announcementVisibleTo(userId, access.ownerId),
    });
    if (!read.ok) return read;
    if (access.canEdit) return generationOk(read.value);
    const redacted = redactReaderSnapshot(read.value);
    const generation = read.value.generation;
    const view = read.value.shareable;
    if (
      generation !== null &&
      generation.kind === "markdown" &&
      view !== null &&
      view.kind === "markdown" &&
      "doc" in view &&
      view.formatVersion === 2
    ) {
      const projection = await publicMarkdownProjectionOf(artifactId, tabId, generation.reservations);
      if (projection.kind === "diverged") return generationFailure("error", "generation_shareable_unavailable");
      if (projection.kind === "ok") return generationOk({ ...redacted, shareable: projection.shareable });
      const fallback = publicMarkdownFallbackOf(read.value);
      if (fallback !== null) return generationOk({ ...redacted, shareable: fallback });
      return generationFailure("error", "generation_shareable_unavailable");
    }
    return generationOk(redacted);
  };

  type PublicGenerationAccess = { ownerId: string; artifactId: string; link: NormalizedLink };
  type PublicMarkdownProjection =
    | { kind: "ok"; shareable: GenerationLiveSnapshot["shareable"]; digest: string }
    | { kind: "fallback" }
    | { kind: "diverged" };

  const publicMarkdownProjectionOf = async (
    artifactId: string,
    tabId: string,
    reservations: readonly GenerationReservation[],
  ): Promise<PublicMarkdownProjection> => {
    let draft;
    try {
      draft = await documents.readDraft(artifactId, tabId);
    } catch {
      return { kind: "diverged" };
    }
    if (draft === null || draft === undefined) return { kind: "fallback" };
    const rawState = isRecord(draft.state) ? draft.state : null;
    if (rawState === null) return { kind: "diverged" };
    const stateWithVersion =
      rawState.formatVersion === undefined ? { ...rawState, formatVersion: draft.formatVersion } : rawState;
    const decoded = readVersionedDocument(stateWithVersion, { tabId });
    if (decoded === null || !decoded.ok) return { kind: "diverged" };
    const projected = publicDocumentOf(decoded.value, reservations);
    if (projected === null) return { kind: "diverged" };
    const digest = publicContentDigestOf(projected).sha256;
    if (projected.formatVersion === 2) {
      return {
        kind: "ok",
        digest,
        shareable: {
          kind: "markdown",
          formatVersion: 2,
          doc: projected.doc,
          text: projectMarkdown(projected).markdown,
          blocks: [],
        },
      };
    }
    return {
      kind: "ok",
      digest,
      shareable: {
        kind: "markdown",
        formatVersion: 1,
        text: projected.text,
        blocks: publicBlocksOf(projected.text),
      },
    };
  };

  const publicShareableFromResult = (
    result: Extract<PublicTabResult, { ok: true }>,
  ): GenerationLiveSnapshot["shareable"] => {
    if (result.formatVersion === 2 && result.doc !== undefined) {
      return {
        kind: "markdown",
        formatVersion: 2,
        doc: result.doc.doc,
        text: projectMarkdown(result.doc).markdown,
        blocks: [],
      };
    }
    if (result.formatVersion === 1 && typeof result.text === "string") {
      return { kind: "markdown", formatVersion: 1, text: result.text, blocks: publicBlocksOf(result.text) };
    }
    return null;
  };

  const readPublicSnapshot = async (access: PublicGenerationAccess, tabId: string): Promise<GenerationLiveResult> => {
    const read = await readGenerationLiveSnapshot(ports, {
      artifactOwnerId: access.ownerId,
      artifactId: access.artifactId,
      tabId,
      publicView: false,
    });
    if (!read.ok) return read;
    const snapshot = redactPublicSnapshot(read.value);
    if (read.value.generation === null) return generationOk(snapshot);
    const kind = read.value.generation.kind;
    if (kind === "markdown") {
      const resolved = await resolvePublicLinkTab({ db, store, documents }, access.link, tabId, { readBytes: true });
      if (!resolved.ok) return generationFailure("error", "public_projection_unavailable");
      const shareable = publicShareableFromResult(resolved);
      if (shareable === null) return generationFailure("error", "public_projection_unavailable");
      return generationOk({ ...snapshot, shareable });
    }
    const shareable = publicCanvasShareableOf(read.value);
    if (shareable === null) return generationFailure("error", "public_projection_unavailable");
    return generationOk({ ...snapshot, shareable });
  };

  const withDashboardViewer = (c: Context, respond: (userId: string) => Promise<Response>): Promise<Response> => {
    if (options.principal === true) {
      const principal = readPrincipal(c.req.raw.headers);
      if (principal === null) return Promise.resolve(c.json({ error: "unauthorized" }, 401));
      if (!principal.scopes.includes("artifacts:read"))
        return Promise.resolve(c.json({ error: "insufficient_scope" }, 401));
      return respond(principal.userId);
    }
    if (c.req.raw.headers.has("authorization")) {
      if (options.bearerVerifier === undefined) return Promise.resolve(c.json({ error: "unauthorized" }, 401));
      return options.bearerVerifier(c.req.raw, (_request, claims) => {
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
    return sessionUserId(auth, c.req.raw.headers).then((userId) =>
      userId ? respond(userId) : c.json({ error: "unauthorized" }, 401),
    );
  };

  const registerAuthenticated = (
    path: string,
    handler: (c: Context, userId: string, artifactId: string, tabId: string) => Promise<Response>,
  ): void => {
    app.get(path, async (c: Context) => {
      const artifactId = c.req.param("id") ?? "";
      if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
      const tabId = parseTab(c);
      if (tabId === null) return c.json({ error: "tab_id_invalid" }, 400, liveJsonHeaders);
      return withDashboardViewer(c, (userId) => handler(c, userId, artifactId, tabId));
    });
  };

  const openAuthorizedStream = async (
    c: Context,
    input: {
      read: () => Promise<GenerationLiveResult>;
      authorize: () => Promise<boolean>;
      headers?: Record<string, string>;
    },
  ): Promise<Response> => {
    const initial = await input.read();
    if (!initial.ok) return failureResponse(c, initial, input.headers ?? liveJsonHeaders);
    if (!(await input.authorize())) return c.json({ error: "not_found" }, 404, input.headers ?? liveJsonHeaders);
    return openEventStream({
      initial: initial.value,
      authorize: input.authorize,
      read: input.read,
      signal: c.req.raw.signal,
      pollIntervalMs,
      heartbeatIntervalMs,
    });
  };

  registerAuthenticated("/api/artifacts/:id/generation/live", async (c, userId, artifactId, tabId) => {
    const snapshot = await readAuthenticatedSnapshot(artifactId, tabId, userId);
    if (!snapshot.ok) return failureResponse(c, snapshot, liveJsonHeaders);
    return c.json(snapshot.value, 200, liveJsonHeaders);
  });

  registerAuthenticated("/api/artifacts/:id/generation/events", async (c, userId, artifactId, tabId) => {
    const access = await authenticatedAccess(artifactId, userId);
    if (access === null) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    return openAuthorizedStream(c, {
      read: () => readAuthenticatedSnapshot(artifactId, tabId, userId),
      authorize: async () => (await authenticatedAccess(artifactId, userId)) !== null,
    });
  });

  const WITHDRAW_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

  app.post("/api/artifacts/:id/generation/withdraw", async (c: Context) => {
    if (options.principal === true) return c.json({ error: "not_found" }, 404);
    if (options.publicOrigin === undefined) return c.json({ error: "origin_not_allowed" }, 403, liveJsonHeaders);
    const rejected = cookieMutationGuard(c, options.publicOrigin);
    if (rejected !== null)
      return c.json({ error: rejected }, rejected === "origin_not_allowed" ? 403 : 415, liveJsonHeaders);
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    const userId = await sessionUserId(auth, c.req.raw.headers);
    if (!userId) return c.json({ error: "unauthorized" }, 401, liveJsonHeaders);
    const ownerId = await authenticatedOwner(artifactId, userId);
    if (ownerId === null) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    if (ownerId !== userId) return c.json({ error: "forbidden" }, 403, liveJsonHeaders);
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const reservationId = body?.reservationId;
    const idempotencyKey = body?.idempotencyKey;
    const tabId = body?.tabId === undefined ? MAIN_TAB_ID : body.tabId;
    if (
      typeof reservationId !== "string" ||
      reservationId.length === 0 ||
      reservationId.length > 200 ||
      typeof idempotencyKey !== "string" ||
      !WITHDRAW_KEY_RE.test(idempotencyKey) ||
      typeof tabId !== "string" ||
      !isTabId(tabId)
    )
      return c.json({ error: "invalid_request" }, 400, liveJsonHeaders);
    const updated = await updateGeneration(ports, {
      ownerId,
      target: { artifactId, tabId },
      idempotencyKey: `withdraw-${idempotencyKey}`,
      mutation: { kind: "withdraw", reservationIds: [reservationId] },
    });
    if (!updated.ok) return failureResponse(c, updated, liveJsonHeaders);
    const snapshot = await readGenerationLiveSnapshot(ports, {
      artifactOwnerId: ownerId,
      artifactId,
      tabId,
      includeAnnouncement: announcementVisibleTo(userId, ownerId),
    });
    if (!snapshot.ok) return failureResponse(c, snapshot, liveJsonHeaders);
    return c.json(snapshot.value, 200, liveJsonHeaders);
  });

  app.get("/api/share/:token/generation", async (c: Context) => {
    const token = c.req.param("token") ?? "";
    const access = await publicOwner(token);
    if (access === null) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    const tabId = publicTabOf(c, access.link);
    if (tabId instanceof Response) return tabId;
    const snapshot = await readPublicSnapshot(access, tabId);
    if (!snapshot.ok) return failureResponse(c, snapshot, liveJsonHeaders);
    if (!(await publicStillAllowed(token, tabId))) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    return c.json(snapshot.value, 200, liveJsonHeaders);
  });

  app.get("/api/share/:token/generation/fragment", async (c: Context) => {
    const token = c.req.param("token") ?? "";
    const access = await publicOwner(token);
    if (access === null) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    const tabId = publicTabOf(c, access.link);
    if (tabId instanceof Response) return tabId;
    const snapshot = await readPublicSnapshot(access, tabId);
    if (!snapshot.ok) return failureResponse(c, snapshot, liveJsonHeaders);
    const shareable = snapshot.value.shareable;
    if (shareable === null) return c.json({ error: "generation_not_found" }, 404, liveJsonHeaders);
    const current = await shareableIsCurrent(db, access.artifactId, snapshot.value);
    if (shareable.kind === "canvas") {
      const scene = shareable.scene as SceneV2;
      const page = c.req.query("page") ?? null;
      const origin = originOf(c.req.url);
      const images =
        origin === null
          ? undefined
          : {
              origin,
              artifactId: access.artifactId,
              digests: await sceneAssetDigests(db, access.artifactId, scene),
              token,
            };
      const { live } = renderSceneDocumentAndFrames(
        scene,
        undefined,
        images,
        [],
        "canvas",
        {},
        undefined,
        undefined,
        page,
        { reservations: liveReservationsOf(snapshot.value, scene, page) },
      );
      if (!(await publicStillAllowed(token, tabId))) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
      return c.json(
        {
          progressSeq: snapshot.value.progressSeq,
          shareableSeq: snapshot.value.shareableSeq,
          current,
          ...live,
        },
        200,
        liveJsonHeaders,
      );
    }
    if (!(await publicStillAllowed(token, tabId))) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    if (shareable.formatVersion === 2 && "doc" in shareable) {
      const selectedResult = {
        ok: true as const,
        tabId,
        kind: "markdown",
        pinned: false,
        title: access.link.title,
        revisionId: null,
        revisionNumber: 0,
        sha256: "",
        sizeBytes: 0,
        formatVersion: 2 as const,
        storageKey: null,
        createdAt: null,
        fromDraft: false,
        doc: { formatVersion: 2 as const, kind: "doc" as const, doc: shareable.doc },
      };
      const options = await publicRenderOptionsOf({ db, store, documents }, access.link, token, tabId, selectedResult);
      const rendered = renderDocV2Reading(selectedResult.doc, {
        mode: "screen",
        ...options,
        ...docV2SpecializedRenderOptions(),
      });
      if (!rendered.ok) return c.json({ error: "generation_shareable_unavailable" }, 500, liveJsonHeaders);
      return c.json(
        {
          progressSeq: snapshot.value.progressSeq,
          shareableSeq: snapshot.value.shareableSeq,
          current,
          html: rendered.value.html,
        },
        200,
        liveJsonHeaders,
      );
    }
    return c.json(
      {
        progressSeq: snapshot.value.progressSeq,
        shareableSeq: snapshot.value.shareableSeq,
        current,
        html: renderShareMarkdown(shareable.text),
      },
      200,
      liveJsonHeaders,
    );
  });

  app.get("/api/share/:token/generation/events", async (c: Context) => {
    const token = c.req.param("token") ?? "";
    const access = await publicOwner(token);
    if (access === null) return c.json({ error: "not_found" }, 404, liveJsonHeaders);
    const tabId = publicTabOf(c, access.link);
    if (tabId instanceof Response) return tabId;
    return openAuthorizedStream(c, {
      read: async () => {
        const current = await publicOwner(token);
        if (current === null) return generationFailure("not_found", "generation_not_found");
        return readPublicSnapshot(current, tabId);
      },
      authorize: async () => publicStillAllowed(token, tabId),
    });
  });
  return app;
}
