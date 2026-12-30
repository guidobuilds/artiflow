import { randomUUID } from "node:crypto";

import { Hono, type Context } from "hono";

import {
  frameSourceOf,
  readScene,
  validateScene,
  type Scene,
  type SceneArtboardOverrides,
  type SceneV2,
} from "@artiflow/domain/scene";
import {
  deliverySummary,
  deliverySummaryText,
  includedDeliveryFrames,
  type DeliverySummary,
} from "@artiflow/domain/scene-delivery";
import { designLookupOf } from "@artiflow/domain/design-system";
import { appliedArtboardOverridesOf, SCENE_HTML_DIGEST_PATTERN } from "@artiflow/domain/scene-overrides";
import { sceneArtboardDigest, sceneArtboardOf } from "@artiflow/domain/scene-artboard";
import type { PublishedSceneResponse, SceneDraftResponse } from "@artiflow/contracts/scene";
import type { PublishState } from "@artiflow/contracts/document";
import { documentFor, type DocRow } from "../adapters/postgres/document-access.ts";
import {
  docGateFor,
  editingSession,
  maxBytes,
  requireCurrent,
  requireEditor,
  serveReadable as serveArtifactRead,
  type DocGate,
} from "../http/document-gate.ts";
import type { EditingOptions } from "./editing.ts";
import {
  publishedAccessOf,
  publishedSceneResponse,
  requireScene,
  type PublishedRevision,
} from "../http/published-scene.ts";
import { readerLiveSceneOf } from "../application/generation/reader-scene.ts";
import { postgresGenerationPorts } from "../adapters/postgres/generation-service.ts";
import { editFrameHtml, recordedFrameHtmlOf } from "../application/scene/edit-frame-html.ts";
import {
  RETIRED_SCENE_REASONS,
  unreadableDraftRefusal,
  type SceneEditRefusal,
} from "../application/scene/edit-refusals.ts";
import { editScene } from "../application/scene/edit-scene.ts";
import { revisionRow } from "../application/revisions.ts";
import { isUuid } from "../http/index.ts";
import type { McpBearerVerifier } from "../http/bearer.ts";
import { drizzleDocumentStore } from "../adapters/postgres/documents-store.ts";
import { openDraft } from "../application/documents/service.ts";
import { artboardOpsFailureOf } from "@artiflow/domain/artboard-ops";
import { artboardDepsOf } from "../adapters/postgres/artboard-sources.ts";
import { resolveSceneArtboards } from "../viewer/artboards.ts";
import { originOf } from "../viewer/artifact.ts";
import { artboardPickPage } from "../viewer/artboard-pick.ts";
import { designSystemStyleTag } from "../viewer/overrides-bridge-script.ts";
import {
  deliveryManifestOf,
  deliveryRefusalOf,
  renderDeliveryDocument,
  type DeliveryDocumentInput,
} from "../viewer/views/delivery.ts";

export type FrameHtmlState = {
  readonly artifactId: string;
  readonly frameId: string;
  readonly seq: number;
  readonly htmlDigest: string;
  readonly opId: string | null;
  readonly opApplied: boolean | null;
  readonly opSeq: number | null;
  readonly opHtmlDigest: string | null;
  readonly publishedSeq: number;
  readonly publish: PublishState;
};

const FRAME_OP_ID = /^[A-Za-z0-9_-]{8,64}$/;

const EDIT_REFUSAL_STATUS: Record<string, 400 | 404 | 413 | 500> = {
  scene_required: 400,
  html_digest_invalid: 400,
  not_found: 404,
  too_large: 413,
  artifact_unavailable: 500,
};

const editRefused = (c: Context, refusal: SceneEditRefusal): Response =>
  c.json(refusal, EDIT_REFUSAL_STATUS[refusal.error] ?? 409);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type SceneOptions = EditingOptions & { bearerVerifier?: McpBearerVerifier };

export function createSceneApp(options: SceneOptions) {
  const { database, store: artifactStore } = options;
  const db = database.db;
  const cap = maxBytes(options.maxArtifactBytes);
  const store = options.documentStore ?? drizzleDocumentStore(database);
  const app = new Hono();
  const { sessionUserId, guard } = editingSession(options);
  const docGate = (c: Context): Promise<DocGate | Response> => docGateFor(c, db, sessionUserId);
  const generationPorts = postgresGenerationPorts({ database, artifactStore });
  const readerLiveScene = async (c: Context, row: DocRow) => {
    if (row.access === "owner" || row.access === "editor") return null;
    const wanted = c.req.query("revision");
    if (wanted !== undefined && wanted !== "") return null;
    return readerLiveSceneOf({ db, ports: generationPorts, artifactId: row.id, ownerId: row.ownerId });
  };

  app.get("/api/artifacts/:id/scene", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const opened = await openDraft({
      store,
      artifactStore,
      artifactId: row.id,
    });
    if (!opened.ok) return editRefused(c, unreadableDraftRefusal(opened));
    if (opened.value.scene === null) return c.json({ error: "artifact_unavailable" }, 500);
    return c.json({
      kind: "canvas",
      artifactId: row.id,
      seq: opened.value.seq,
      publishedSeq: row.publishedSeq,
      revisionId: row.revisionId as string,
      scene: opened.value.scene as SceneV2,
    } satisfies SceneDraftResponse);
  });

  app.put("/api/artifacts/:id/scene", async (c) => {
    const rejected = guard(c);
    if (rejected) return rejected;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as {
      scene?: unknown;
      expectedSeq?: unknown;
      requestId?: unknown;
    } | null;
    const wanted = body?.scene;
    if (!isRecord(wanted)) return c.json({ error: "scene_required" }, 400);
    const expectedSeq = body?.expectedSeq;
    if (expectedSeq !== undefined && (!Number.isSafeInteger(expectedSeq) || (expectedSeq as number) < 0))
      return c.json({ error: "expected_seq_invalid" }, 400);
    const requestedId = body?.requestId;
    const requestId =
      requestedId === undefined
        ? null
        : typeof requestedId === "string" && FRAME_OP_ID.test(requestedId)
          ? requestedId
          : undefined;
    if (requestId === undefined) return c.json({ error: "request_id_invalid" }, 400);
    if (Buffer.byteLength(JSON.stringify(wanted), "utf8") > cap)
      return c.json({ error: "too_large", maxBytes: cap }, 413);
    const saved = await editScene(
      { store, artifactStore },
      {
        artifactId: row.id,
        authorId: gate.userId,
        published: { revisionId: row.revisionId as string, publishedSeq: row.publishedSeq },
        scene: wanted,
        expectedSeq: expectedSeq as number | undefined,
        requestId,
      },
    );
    if (!saved.ok) return editRefused(c, saved.refusal);
    return c.json(saved.value);
  });

  const publishedRevisionOf = async (
    c: Context,
    artifactId: string,
    row: DocRow,
  ): Promise<PublishedRevision | Response> => {
    const wanted = c.req.query("revision");
    if (wanted !== undefined && wanted !== "") {
      const pinned = isUuid(wanted) ? await revisionRow(db, artifactId, wanted) : undefined;
      if (pinned === undefined) return c.json({ error: "not_found" }, 404);
      return {
        artifactId,
        revisionId: pinned.id,
        revisionNumber: pinned.revisionNumber,
        storageKey: pinned.storageKey,
        sha256: pinned.sha256,
      };
    }
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    return {
      artifactId,
      revisionId: row.revisionId as string,
      revisionNumber: row.revisionNumber as number,
      storageKey: row.storageKey as string,
      sha256: row.sha256 as string,
    };
  };

  const publishedOf = async (c: Context, userId: string): Promise<Response> => {
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const row = await documentFor(db, userId, artifactId);
    if (!row) return c.json({ error: "not_found" }, 404);
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const live = await readerLiveScene(c, row);
    if (live !== null && typeof row.revisionId === "string" && typeof row.revisionNumber === "number")
      return c.json(
        {
          kind: "canvas",
          artifactId,
          revisionId: row.revisionId,
          revisionNumber: row.revisionNumber,
          access: publishedAccessOf(row.access),
          scene: live.scene,
        } satisfies PublishedSceneResponse,
        200,
        { "cache-control": "no-store" },
      );
    const revision = await publishedRevisionOf(c, artifactId, row);
    if (revision instanceof Response) return revision;
    return publishedSceneResponse(c, {
      store: artifactStore,
      maxArtifactBytes: options.maxArtifactBytes,
      revision,
      access: publishedAccessOf(row.access),
    });
  };

  const serveReadable = (c: Context, respond: (userId: string) => Promise<Response>): Promise<Response> =>
    serveArtifactRead(c, sessionUserId, options.bearerVerifier, respond);

  const artboardPickResponse = async (
    c: Context,
    input: { scene: Scene | SceneV2; frameId: string; artifactId: string; userId: string },
  ): Promise<Response> => {
    const frame = input.scene.frames.find((entry) => entry.id === input.frameId);
    if (frame === undefined) return c.json({ error: "unknown_frame" }, 404);
    const artboard = sceneArtboardOf(input.scene, frame.id);
    const source = frameSourceOf(frame);
    if (artboard === null && source === null) return c.json({ error: "not_an_artboard" }, 409);
    const lookup = designLookupOf(input.scene.system);
    const inlineOverrides =
      artboard === null || frame.overrides === undefined
        ? []
        : appliedArtboardOverridesOf(
            { html: artboard.html, overrides: frame.overrides as SceneArtboardOverrides },
            sceneArtboardDigest,
            lookup,
          );
    const content =
      artboard === null
        ? (
            await resolveSceneArtboards(
              { ...input.scene, frames: [frame] } as Scene,
              input.userId,
              artboardDepsOf({
                db,
                artifactStore,
                viewerId: input.userId,
                origin: originOf(c.req.url),
                maxBytes: cap,
              }),
            )
          )[frame.id]
        : { kind: "ready" as const, html: artboard.html, revisionNumber: null, origin: null };
    if (content === undefined || content.kind !== "ready") return c.json({ error: "artboard_unavailable" }, 409);
    const nonce = randomUUID();
    c.header("cache-control", "no-store");
    return c.json({
      artifactId: input.artifactId,
      frameId: frame.id,
      revisionId: source === null ? null : source.revisionId,
      htmlSha256: artboard === null ? null : artboard.sha256,
      nonce,
      html: artboardPickPage(
        content,
        artboard === null ? [] : inlineOverrides,
        nonce,
        designSystemStyleTag(input.scene.system),
      ),
    });
  };

  const publishedPickOf = async (c: Context, userId: string): Promise<Response> => {
    const artifactId = c.req.param("id") ?? "";
    if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
    const row = await documentFor(db, userId, artifactId);
    if (!row) return c.json({ error: "not_found" }, 404);
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const live = await readerLiveScene(c, row);
    if (live !== null)
      return artboardPickResponse(c, {
        scene: live.scene,
        frameId: c.req.param("frameId") ?? "",
        artifactId,
        userId,
      });
    const revision = await publishedRevisionOf(c, artifactId, row);
    if (revision instanceof Response) return revision;
    const read = await artifactStore.getRevision(revision.storageKey, revision.sha256, cap);
    if (!read.ok) return c.json({ error: "artifact_unavailable" }, 500);
    const parsed = readScene(new TextDecoder().decode(read.value.bytes));
    if (!parsed.ok) return c.json({ error: "artifact_unavailable" }, 500);
    return artboardPickResponse(c, {
      scene: parsed.value,
      frameId: c.req.param("frameId") ?? "",
      artifactId,
      userId,
    });
  };

  app.get("/api/artifacts/:id/published", (c) => serveReadable(c, (userId) => publishedOf(c, userId)));

  app.get("/api/artifacts/:id/published/frames/:frameId/pick", (c) =>
    serveReadable(c, (userId) => publishedPickOf(c, userId)),
  );

  app.get("/api/artifacts/:id/frames/:frameId/pick", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const opened = await openDraft({
      store,
      artifactStore,
      artifactId: row.id,
    });
    if (!opened.ok) return editRefused(c, unreadableDraftRefusal(opened));
    const current = opened.value;
    if (current.scene === null) return c.json({ error: "artifact_unavailable" }, 500);
    return artboardPickResponse(c, {
      scene: current.scene,
      frameId: c.req.param("frameId") ?? "",
      artifactId: row.id,
      userId: gate.userId,
    });
  });

  app.get("/api/artifacts/:id/frames/:frameId/html", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const opened = await openDraft({
      store,
      artifactStore,
      artifactId: row.id,
    });
    if (!opened.ok) return editRefused(c, unreadableDraftRefusal(opened));
    const current = opened.value;
    if (current.scene === null) return c.json({ error: "artifact_unavailable" }, 500);
    const frameId = c.req.param("frameId") ?? "";
    const artboard = sceneArtboardOf(current.scene, frameId);
    if (artboard === null) return c.json({ error: "not_an_artboard" }, 409);
    const opId = c.req.query("opId") ?? null;
    const recorded = opId === null ? null : await store.readOperation(row.id, opId);
    const replay = recordedFrameHtmlOf(recorded, frameId);
    c.header("cache-control", "no-store");
    return c.json({
      artifactId: row.id,
      frameId,
      seq: current.seq,
      htmlDigest: artboard.sha256,
      opId,
      opApplied: opId === null ? null : recorded?.result === "applied",
      opSeq: replay?.seq ?? null,
      opHtmlDigest: replay?.htmlDigest ?? null,
      publishedSeq: row.publishedSeq,
      publish: current.seq > row.publishedSeq ? "pending" : "published",
    } satisfies FrameHtmlState);
  });

  app.put("/api/artifacts/:id/frames/:frameId/html", async (c) => {
    const rejectedRequest = guard(c);
    if (rejectedRequest) return rejectedRequest;
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const body = (await c.req.json().catch(() => null)) as {
      ops?: unknown;
      htmlDigest?: unknown;
      expectedSeq?: unknown;
      opId?: unknown;
    } | null;
    if (body === null || !Array.isArray(body.ops)) return c.json({ error: "ops_required" }, 400);
    if (typeof body.htmlDigest !== "string" || !SCENE_HTML_DIGEST_PATTERN.test(body.htmlDigest))
      return c.json({ error: "html_digest_invalid" }, 400);
    const expectedSeq = body.expectedSeq;
    if (!Number.isSafeInteger(expectedSeq) || (expectedSeq as number) < 0)
      return c.json({ error: "expected_seq_invalid" }, 400);
    const opId =
      body.opId === undefined
        ? randomUUID()
        : typeof body.opId === "string" && FRAME_OP_ID.test(body.opId)
          ? body.opId
          : null;
    if (opId === null) return c.json({ error: "op_id_invalid" }, 400);
    const invalid = artboardOpsFailureOf(body.ops);
    if (invalid !== null) return c.json({ error: "edit_invalid", reason: invalid.reason, index: invalid.index }, 400);
    if (Buffer.byteLength(JSON.stringify(body.ops), "utf8") > cap)
      return c.json({ error: "too_large", maxBytes: cap }, 413);
    const written = await editFrameHtml(
      { store, artifactStore },
      {
        artifactId: row.id,
        authorId: gate.userId,
        publishedSeq: row.publishedSeq,
        frameId: c.req.param("frameId") ?? "",
        ops: body.ops,
        htmlDigest: body.htmlDigest,
        expectedSeq: expectedSeq as number,
        opId,
      },
    );
    if (!written.ok) return editRefused(c, written.refusal);
    return c.json(written.value);
  });

  const deliveryOf = async (
    userId: string,
    row: DocRow,
  ): Promise<
    | { readonly kind: "ok"; readonly document: DeliveryDocumentInput; readonly summary: DeliverySummary }
    | { readonly kind: "retired_format"; readonly reason: string }
    | { readonly kind: "unavailable" }
    | { readonly kind: "scene_invalid"; readonly reason: string }
    | { readonly kind: "not_an_artboard"; readonly frameId: string }
    | { readonly kind: "source_unavailable"; readonly frameId: string; readonly reason: string }
    | { readonly kind: "frame_without_html"; readonly frameId: string }
  > => {
    const opened = await openDraft({
      store,
      artifactStore,
      artifactId: row.id,
    });
    if (!opened.ok) {
      const retired = opened.kind === "error" && RETIRED_SCENE_REASONS.includes(opened.reason);
      if (retired) return { kind: "retired_format", reason: opened.reason };
      if (opened.kind !== "error" || opened.reason !== "draft_state_invalid") return { kind: "unavailable" };
      const stored = await store.readDraft(row.id);
      const state = stored?.state;
      const raw = isRecord(state) && "scene" in state ? state.scene : null;
      const checked = validateScene(raw);
      return { kind: "scene_invalid", reason: checked.ok ? opened.reason : checked.reason };
    }
    const current = opened.value;
    if (current.scene === null) return { kind: "unavailable" };
    const included = includedDeliveryFrames(current.scene);
    const artboardless = included.find(
      (frame) => frameSourceOf(frame) === null && sceneArtboardOf(current.scene as Scene | SceneV2, frame.id) === null,
    );
    if (artboardless !== undefined) return { kind: "not_an_artboard", frameId: artboardless.id };
    const single: Scene | SceneV2 = { ...current.scene, frames: included } as Scene | SceneV2;
    const deps = artboardDepsOf({
      db,
      artifactStore,
      viewerId: userId,
      origin: null,
      maxBytes: cap,
    });
    const artboards = await resolveSceneArtboards(single, userId, deps);
    const digests: Record<string, string> = {};
    const seen = new Map<string, string | null>();
    for (const frame of included) {
      const source = frameSourceOf(frame);
      if (source === null) continue;
      const key = `${source.artifactId}:${source.revisionId}`;
      const digest = seen.has(key)
        ? (seen.get(key) as string | null)
        : ((await deps.sourceOf(source.artifactId, source.revisionId))?.sha256 ?? null);
      seen.set(key, digest);
      if (digest !== null) digests[frame.id] = digest;
    }
    for (const frame of included) {
      const content = artboards[frame.id];
      if (content === undefined) return { kind: "source_unavailable", frameId: frame.id, reason: "forbidden" };
      if (content.kind !== "ready") return { kind: "source_unavailable", frameId: frame.id, reason: content.reason };
    }
    const document: DeliveryDocumentInput = {
      artifactId: row.id,
      title: row.title ?? "Design",
      scene: single,
      revisionId: row.revisionId as string,
      revisionNumber: row.revisionNumber,
      seq: current.seq,
      artboards,
      digests,
    };
    const refused = deliveryRefusalOf(document);
    if (refused !== null) return { kind: "frame_without_html", frameId: refused.frameId };
    return { kind: "ok", document, summary: deliverySummary(single) };
  };

  app.get("/api/artifacts/:id/delivery", async (c) => {
    const gate = await docGate(c);
    if (gate instanceof Response) return gate;
    const row = gate.row;
    const wrongKind = requireScene(c, row);
    if (wrongKind) return wrongKind;
    const noCurrent = requireCurrent(c, row);
    if (noCurrent) return noCurrent;
    const notEditor = requireEditor(c, row);
    if (notEditor) return notEditor;
    const delivery = await deliveryOf(gate.userId, row);
    if (delivery.kind === "retired_format")
      return c.json({ error: "unsupported_scene_format", reason: delivery.reason }, 409);
    if (delivery.kind === "unavailable") return c.json({ error: "artifact_unavailable" }, 500);
    if (delivery.kind === "scene_invalid")
      return c.json({ error: "delivery_scene_invalid", reason: delivery.reason }, 409);
    if (delivery.kind === "not_an_artboard")
      return c.json({ error: "delivery_frame_not_an_artboard", frameId: delivery.frameId }, 409);
    if (delivery.kind === "source_unavailable")
      return c.json({ error: "delivery_source_unavailable", frameId: delivery.frameId, reason: delivery.reason }, 409);
    if (delivery.kind === "frame_without_html")
      return c.json({ error: "delivery_frame_without_html", frameId: delivery.frameId }, 409);
    if (c.req.query("format") === "html") {
      const slug =
        (row.title ?? "design")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "design";
      return c.body(renderDeliveryDocument(delivery.document), 200, {
        "content-type": "text/html; charset=utf-8",
        "content-disposition": `attachment; filename="${slug}-delivery.html"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    }
    c.header("cache-control", "no-store");
    return c.json({
      artifactId: row.id,
      title: delivery.document.title,
      revisionId: row.revisionId as string,
      revisionNumber: row.revisionNumber,
      seq: delivery.document.seq,
      manifest: deliveryManifestOf(delivery.document),
      summary: {
        startFrameId: delivery.summary.startFrameId,
        notes: delivery.summary.notes,
        tally: delivery.summary.tally,
        text: deliverySummaryText(delivery.summary),
      },
    });
  });

  return app;
}
