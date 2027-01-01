import { Hono, type Context } from "hono";

import type { AppDb, Database } from "../adapters/postgres/db/client.ts";

import type { createAuth } from "../auth.ts";
import { MAX_ARTIFACT_BYTES } from "../adapters/postgres/db/artifact-schema.ts";
import { revisionRow, type RevisionRow } from "../application/revisions.ts";
import { deleteArtifact, type DeletionWiring } from "../application/deletion.ts";
import { renameArtifact } from "../application/commits.ts";
import {
  listOwnedArtifacts,
  listSharedArtifacts,
  liveArtifactExists,
  readableArtifact,
} from "../adapters/postgres/artifact-library.ts";
import { sceneAssetDigests } from "../adapters/postgres/asset-store.ts";
import type { ArtifactStore } from "../application/storage/artifact-store.ts";
import type { McpBearerVerifier } from "../http/bearer.ts";
import type { EmbedSessionRecord, EmbedSessions } from "../application/embed-sessions.ts";
import { embedSession } from "../http/embed-session.ts";
import { createPreviewAssetToken } from "../application/public-links/preview-token.ts";
import { assetIdsInPublicText, rewritePreviewAssetUrls } from "../application/public-links/assets.ts";
import {
  artifactAccessSchema,
  type ArtifactDetail,
  type ArtifactListResponse,
  type ArtifactMetadataUpdateResponse,
  type ArtifactSummary,
  type SharedArtifactListResponse,
} from "@artiflow/contracts/artifacts";
import { acceptsHtml } from "@artiflow/domain/artifact-access";
import { docSpecializedRenderOptions } from "@artiflow/domain/doc-specialized";
import { originOf } from "../viewer/artifact.ts";
import {
  accessPage,
  ARTIFACT_PAGE_HEADERS,
  missingTargetPage,
  NOT_FOUND_PAGE,
  type AccessPageInput,
} from "../viewer/chrome/theme.ts";
import { commentConfig, commentThreads } from "../viewer/model.ts";
import { prepareViewer } from "../viewer/prepare.ts";
import { htmlView } from "../viewer/views/html.ts";
import { markdownView } from "../viewer/views/markdown.ts";
import { renderViewOf, sceneView, type SceneImages } from "../viewer/views/scene.ts";
import { documentFor } from "../adapters/postgres/document-access.ts";
import { canEdit } from "../application/access/document-access.ts";

import { resolveSceneArtboards } from "../viewer/artboards.ts";
import { artboardDepsOf } from "../adapters/postgres/artboard-sources.ts";
import { parseDocumentFormatVersion, readRevisionBytes } from "@artiflow/domain/doc-readers";
import { renderDocReading } from "@artiflow/domain/doc-render";
import { readScene, type Scene, type SceneV2 } from "@artiflow/domain/scene";
import { parseSceneLink, planSceneView, sceneLinkGap } from "@artiflow/domain/scene-link";
import { acceptsSceneAnchors } from "@artiflow/domain/comment-anchors";
import {
  rendersDoc,
  editsDocumentInApp,
  editsSceneInApp,
  presentsSlides,
  rendersSandboxedHtml,
  rendersScene,
  viewerFor,
  wireNameFor,
} from "@artiflow/domain/kinds";
import { cookieMutationGuard, isJsonContentType, isUuid, jsonError, sessionUserId } from "../http/index.ts";
import { readPrincipal } from "../http/principal.ts";

const METADATA_BODY_LIMIT = 64 * 1024;

type LibraryAuth = ReturnType<typeof createAuth>;

export type LibraryOptions = {
  database: Database;
  auth: LibraryAuth;
  store: ArtifactStore;
  bearerVerifier?: McpBearerVerifier;
  maxArtifactBytes?: number;
  deletion?: DeletionWiring;
  publicOrigin?: string;
  principal?: true;
  onArtifactRenamed?: (artifactId: string, title: string) => void;
  embedSessions?: Pick<EmbedSessions, "resolve">;
  previewSecret?: string;
};
export type ViewerTransport = "session" | "bearer" | "embed";
type ViewerPageTarget =
  | {
      readonly transport: "session";
      readonly embed: boolean;
      readonly requestedRevisionId?: string | undefined;
      readonly email: string | null;
    }
  | {
      readonly transport: "bearer";
      readonly embed: boolean;
      readonly requestedRevisionId?: string | undefined;
    }
  | {
      readonly transport: "embed";
      readonly embed: boolean;
      readonly requestedRevisionId?: string | undefined;
      readonly embedSessionId: string;
    };
const answersWithPages = (transport: ViewerTransport): boolean => transport === "session" || transport === "embed";
type ReadableArtifactRow = {
  storageKey: string | null;
  sha256: string | null;
  revisionNumber: number | null;
  formatVersion?: number | null;
};

export type CommentsListGate<A extends ReadableArtifactRow> =
  | { kind: "ok"; ownerId: string; artifact: A; storageKey: string; sha256: string; revisionNumber: number }
  | { kind: "unauthorized" }
  | { kind: "not_found" }
  | { kind: "no_current_revision" };

export function commentsListGate<A extends ReadableArtifactRow>(input: {
  bearerPresent: boolean;
  sessionUserId: string | null;
  artifact: A | null | undefined;
}): CommentsListGate<A> {
  if (input.bearerPresent) return { kind: "unauthorized" };
  if (input.sessionUserId === null) return { kind: "unauthorized" };
  if (input.artifact === null || input.artifact === undefined) return { kind: "not_found" };
  const { storageKey, sha256, revisionNumber } = input.artifact;
  if (!storageKey || !sha256 || revisionNumber === null) return { kind: "no_current_revision" };
  return { kind: "ok", ownerId: input.sessionUserId, artifact: input.artifact, storageKey, sha256, revisionNumber };
}

const methodNotAllowed = (c: Context) => jsonError(c, "method_not_allowed", 405);

type BrowserIdentity = { userId: string; email: string | null };
type PageStatus = 401 | 403 | 404 | 409 | 500;

const browserIdentity = async (auth: LibraryAuth, headers: Headers): Promise<BrowserIdentity | null> => {
  const session = (await auth.api.getSession({ headers })) as {
    user?: { id?: unknown; email?: unknown };
  } | null;
  const id = session?.user?.id;
  if (typeof id !== "string" || id.length === 0) return null;
  const email = typeof session?.user?.email === "string" ? session.user.email : null;
  return { userId: id, email };
};

const requestAddress = (c: Context): string => {
  const url = new URL(c.req.url);
  return `${url.pathname}${url.search}`;
};

const accessResponse = (c: Context, status: PageStatus, input: AccessPageInput): Response =>
  c.html(accessPage(input), status, ARTIFACT_PAGE_HEADERS);

const artifactExists = async (db: AppDb, artifactId: string): Promise<boolean> =>
  isUuid(artifactId) && (await liveArtifactExists(db, artifactId));

export function createLibraryApp(options: LibraryOptions): Hono {
  const { database, auth, store } = options;
  const db = database.db;
  const maxBytes = Math.min(options.maxArtifactBytes ?? MAX_ARTIFACT_BYTES, MAX_ARTIFACT_BYTES);
  const previewSecret = options.previewSecret ?? "";
  const app = new Hono();

  app.get("/api/artifacts", async (c) => {
    const ownerId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!ownerId) return c.json({ error: "unauthorized" }, 401);
    const rows = await listOwnedArtifacts(db, ownerId);
    const artifacts: ArtifactSummary[] = rows.map((row) => ({
      id: row.id,
      title: row.title,
      kind: wireNameFor(row.kind),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      observedSizeBytes: row.observedSizeBytes,
      revisionCount: row.revisionCount,
      currentRevisionId: row.currentRevisionId,
      sha256: row.sha256,
    }));
    return c.json({ artifacts } satisfies ArtifactListResponse);
  });

  app.get("/api/artifacts/shared", async (c) => {
    const userId = readPrincipal(c.req.raw.headers)?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    const rows = await listSharedArtifacts(db, userId);
    const artifacts = rows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      observedSizeBytes: row.observedSizeBytes,
      revisionCount: row.revisionCount,
      currentRevisionId: row.currentRevisionId,
      sha256: row.sha256,
      kind: wireNameFor(row.kind),
      sharedBy: { email: row.sharedBy },
    }));
    return c.json({ artifacts } satisfies SharedArtifactListResponse);
  });

  app.get("/api/artifacts/:id", async (c) => {
    const principal = options.principal ? readPrincipal(c.req.raw.headers) : null;
    const userId = principal?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    const row = await readableArtifact(db, c.req.param("id"), userId);
    if (!row) return c.json({ error: "not_found" }, 404);
    const revision =
      row.revisionId !== null && row.revisionNumber !== null && row.sha256 !== null && row.sizeBytes !== null
        ? { id: row.revisionId, revisionNumber: row.revisionNumber, sha256: row.sha256, sizeBytes: row.sizeBytes }
        : null;
    const mine = row.ownerId === userId;
    const editor = await documentFor(db, userId, row.id);
    const parsedAccess = artifactAccessSchema.safeParse(editor?.access);
    return c.json({
      id: row.id,
      title: row.title,
      kind: wireNameFor(row.kind),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      observedSizeBytes: row.observedSizeBytes,
      revision,
      canEdit: editor !== undefined && canEdit(editor),
      capabilities: { share: mine, delete: mine && options.deletion !== undefined },
      access: parsedAccess.success ? parsedAccess.data : "reader",
    } satisfies ArtifactDetail);
  });

  app.get("/api/artifacts/:id/access", async (c) => {
    c.header("cache-control", "no-store");
    if (c.req.raw.headers.has("authorization")) return c.json({ error: "unauthorized" }, 401);
    const identity = await browserIdentity(auth, c.req.raw.headers);
    if (!identity) return c.json({ error: "unauthorized" }, 401);
    const artifactId = c.req.param("id");
    if (!isUuid(artifactId)) return c.json({ access: "missing" });
    const row = await readableArtifact(db, artifactId, identity.userId);
    if (row) return c.json({ access: "allowed" });
    const exists = await artifactExists(db, artifactId);
    return c.json({ access: exists ? "denied" : "missing" });
  });

  const publishedSceneOf = (storageKey: string, sha256: string) => async (): Promise<Scene | SceneV2 | null> => {
    const read = await store.getRevision(storageKey, sha256, maxBytes);
    if (!read.ok) return null;
    const parsed = readScene(new TextDecoder().decode(read.value.bytes));
    return parsed.ok ? parsed.value : null;
  };

  const viewerPage = async (c: Context, artifactId: string, viewerId: string, target: ViewerPageTarget) => {
    const embed = target.embed;
    const transport = target.transport;
    const requestedRevisionId = target.requestedRevisionId;
    const email = target.transport === "session" ? target.email : null;
    const embedPage = embed || transport === "embed";
    const embedInput = embedPage ? { embed: { artifactId } } : {};
    const embedTarget = embedPage ? { artifactId } : undefined;
    const failure = (status: 409 | 500, error: string, extra: Record<string, unknown> = {}): Response =>
      answersWithPages(transport) && acceptsHtml(c.req.header("accept"))
        ? accessResponse(c, status, { reason: "server", returnTo: requestAddress(c), ...embedInput })
        : c.json({ error, ...extra }, status);
    const row = await readableArtifact(db, artifactId, viewerId);
    const artifactHref = `/artifact/${encodeURIComponent(artifactId)}`;
    if (!row) {
      if (answersWithPages(transport)) {
        const exists = await artifactExists(db, artifactId);
        return exists
          ? accessResponse(c, 403, { reason: "denied", email, returnTo: requestAddress(c), ...embedInput })
          : accessResponse(c, 404, { reason: "missing", returnTo: requestAddress(c), ...embedInput });
      }
      return c.html(NOT_FOUND_PAGE, 404, ARTIFACT_PAGE_HEADERS);
    }
    if (!row.storageKey || !row.sha256 || row.revisionNumber === null || row.revisionId === null)
      return failure(409, "no_current_revision");
    const pinnedRow =
      requestedRevisionId === undefined ? undefined : await revisionRow(db, artifactId, requestedRevisionId);
    if (requestedRevisionId !== undefined && pinnedRow === undefined) {
      return answersWithPages(transport)
        ? accessResponse(c, 404, { reason: "version", returnTo: requestAddress(c), ...embedInput })
        : c.html(missingTargetPage("revision", artifactHref), 404, ARTIFACT_PAGE_HEADERS);
    }
    const appHref = appSurfaceHref(c, row, transport);
    if (appHref !== null) return c.redirect(appHref, 302);
    const shown =
      pinnedRow === undefined
        ? {
            id: row.revisionId,
            revisionNumber: row.revisionNumber,
            sha256: row.sha256,
            storageKey: row.storageKey,
            formatVersion: row.formatVersion ?? (rendersDoc(row.kind) ? 2 : 1),
            publishedAt: row.updatedAt,
          }
        : {
            id: pinnedRow.id,
            revisionNumber: pinnedRow.revisionNumber,
            sha256: pinnedRow.sha256,
            storageKey: pinnedRow.storageKey,
            formatVersion: pinnedRow.formatVersion,
            publishedAt: pinnedRow.createdAt,
          };
    const artifact = { ...row, revisionId: shown.id, revisionNumber: shown.revisionNumber, sha256: shown.sha256 };
    const request =
      transport === "session" ? ({ kind: "session", viewerId } as const) : ({ kind: "bearer", viewerId } as const);
    const embedViewer = transport === "embed" ? true : embed;
    const read = await store.getRevision(shown.storageKey, shown.sha256, maxBytes);
    if (!read.ok) return failure(500, "artifact_unavailable");
    const search = new URL(c.req.url).searchParams;
    const shared = {
      db,
      artifact,
      request,
      embed: embedViewer,
      currentRevision: pinnedRow === undefined,
      ...(transport === "embed" ? { noRefresh: true } : {}),
    };
    if (rendersDoc(row.kind)) {
      const parsedVersion = parseDocumentFormatVersion(shown.formatVersion ?? 2);
      if (!parsedVersion.ok) {
        const formatVersion = parsedVersion.error.formatVersion;
        return failure(409, "unsupported_document_version", formatVersion === undefined ? {} : { formatVersion });
      }
      if (parsedVersion.value !== 2) return failure(409, "version_mismatch", { formatVersion: parsedVersion.value });
      const decoded = readRevisionBytes(read.value.bytes, 2, { tabId: "main" });
      if (!decoded.ok) return failure(500, "artifact_unavailable");
      const rendered = renderDocReading(decoded.value, { mode: "screen", ...docSpecializedRenderOptions() });
      if (!rendered.ok) return failure(500, "artifact_unavailable");
      const model = await prepareViewer({ ...shared, source: null });
      const page = markdownView(model, rendered.value.html);
      return c.html(page.html, 200, { ...page.headers, vary: "accept" });
    }
    if (viewerFor(row.kind) === "scene") {
      const scene = readScene(new TextDecoder().decode(read.value.bytes));
      if (!scene.ok) return failure(500, "artifact_unavailable");
      const link = parseSceneLink(search);
      const gap = sceneLinkGap(scene.value, link);
      if (gap !== null) return c.html(missingTargetPage(gap, artifactHref, embedTarget), 404, ARTIFACT_PAGE_HEADERS);
      const plan = planSceneView(scene.value, link);
      const origin = originOf(c.req.url);
      const digests = await sceneAssetDigests(db, row.id, scene.value);
      const previewToken =
        target.transport === "embed"
          ? createPreviewAssetToken(previewSecret, {
              artifactId: row.id,
              digests: [...digests],
              linkId: null,
              embedSessionId: target.embedSessionId,
            })
          : undefined;
      const images: SceneImages | undefined =
        origin === null
          ? undefined
          : { origin, artifactId: row.id, digests, ...(previewToken === undefined ? {} : { previewToken }) };
      const model = await prepareViewer({
        ...shared,
        source: null,
        publishedScene: async () => scene.value,
      });
      const page = sceneView(model, {
        scene: scene.value,
        frameId: plan.frameId ?? undefined,
        view: renderViewOf(plan),
        images,
        threads: commentThreads(model.comments),
        kind: row.kind,
        pageId: plan.kind === "canvas" ? plan.page : null,
        artboards: await resolveSceneArtboards(
          scene.value,
          viewerId,
          artboardDepsOf({ db, artifactStore: store, viewerId, origin, maxBytes }),
        ),
      });
      return c.html(page.html, 200, { ...page.headers, vary: "accept" });
    }
    if (!rendersSandboxedHtml(row.kind)) return failure(409, "wrong_kind");
    const htmlText = new TextDecoder().decode(read.value.bytes);
    const model = await prepareViewer({ ...shared, source: null });
    if (target.transport === "embed") {
      const digests = assetIdsInPublicText(htmlText, row.id);
      const token = createPreviewAssetToken(previewSecret, {
        artifactId: row.id,
        digests: [...digests],
        linkId: null,
        embedSessionId: target.embedSessionId,
      });
      const page = htmlView(model, rewritePreviewAssetUrls(htmlText, row.id, token, digests));
      return c.html(page.html, 200, { ...page.headers, vary: "accept" });
    }
    const page = htmlView(model, htmlText);
    return c.html(page.html, 200, { ...page.headers, vary: "accept" });
  };

  const requestedRevision = (c: Context): { invalid: true } | { invalid: false; id: string | undefined } => {
    const value = c.req.query("revision");
    if (value === undefined || value === "") return { invalid: false, id: undefined };
    return isUuid(value) ? { invalid: false, id: value } : { invalid: true };
  };

  const FORWARDED_PARAMS = ["page", "frame", "view", "width", "revision"] as const;
  const appSurfaceHref = (
    c: Context,
    row: { id?: string; kind?: string },
    transport: ViewerTransport,
  ): string | null => {
    if (transport !== "session") return null;
    if (row.id === undefined || row.kind === undefined) return null;
    const search = new URL(c.req.url).searchParams;
    const embed = search.get("embed") === "1";
    const id = encodeURIComponent(row.id);
    if (editsDocumentInApp(row.kind)) {
      const query = new URLSearchParams();
      const revision = search.get("revision");
      if (revision !== null && revision !== "") query.set("revision", revision);
      if (embed) {
        query.set("view", "read");
        query.set("embed", "1");
      }
      const suffix = query.toString();
      return suffix === "" ? `/edit/${id}` : `/edit/${id}?${suffix}`;
    }
    const html = rendersSandboxedHtml(row.kind);
    const path = html
      ? `/view/${id}`
      : editsSceneInApp(row.kind)
        ? `/canvas/${id}`
        : presentsSlides(row.kind)
          ? `/deck/${id}`
          : null;
    if (path === null) return null;
    const query = new URLSearchParams();
    const forwarded = html ? (["revision", "view"] as const) : FORWARDED_PARAMS;
    for (const name of forwarded) {
      const value = search.get(name);
      if (value !== null && value !== "") query.set(name, value);
    }
    if (embed) query.set("embed", "1");
    const suffix = query.toString();
    return suffix === "" ? path : `${path}?${suffix}`;
  };

  app.get("/artifact/:id", async (c) => {
    const artifactId = c.req.param("id");
    const embedRequested = c.req.query("embed") === "1";
    const embedInput = embedRequested ? { embed: { artifactId } } : {};
    const revision = requestedRevision(c);
    if (c.req.raw.headers.has("authorization")) {
      if (revision.invalid)
        return c.html(
          missingTargetPage("revision", `/artifact/${encodeURIComponent(artifactId)}`),
          404,
          ARTIFACT_PAGE_HEADERS,
        );
      if (!options.bearerVerifier) return c.json({ error: "unauthorized" }, 401);
      return options.bearerVerifier(c.req.raw, (_request, claims) => {
        if (!claims.userId) {
          c.header("www-authenticate", 'Bearer error="invalid_token"');
          return c.json({ error: "unauthorized" }, 401);
        }
        if (!claims.scopes.includes("artifacts:read")) {
          c.header("www-authenticate", 'Bearer error="insufficient_scope", scope="artifacts:read"');
          return c.json({ error: "insufficient_scope" }, 401);
        }
        return viewerPage(c, artifactId, claims.userId, {
          transport: "bearer",
          embed: embedRequested,
          requestedRevisionId: revision.id,
        });
      });
    }
    const renderEmbed = async (session: EmbedSessionRecord): Promise<Response> => {
      c.header("cache-control", "no-store");
      c.header("referrer-policy", "no-referrer");
      if (revision.invalid)
        return accessResponse(c, 404, {
          reason: "version",
          returnTo: requestAddress(c),
          embed: { artifactId },
        });
      return viewerPage(c, artifactId, session.userId, {
        transport: "embed",
        embed: true,
        requestedRevisionId: revision.id,
        embedSessionId: session.id,
      });
    };
    const browser = await browserIdentity(auth, c.req.raw.headers);
    const embed = browser === null || embedRequested ? await embedSession(c, options.embedSessions) : null;
    if (embed !== null && (browser === null || browser.userId === embed.userId)) return renderEmbed(embed);
    if (!browser) {
      if (acceptsHtml(c.req.header("accept")))
        return accessResponse(c, 401, { reason: "login", returnTo: requestAddress(c), ...embedInput });
      return c.json({ error: "unauthorized" }, 401);
    }
    if (revision.invalid)
      return accessResponse(c, 404, { reason: "version", returnTo: requestAddress(c), ...embedInput });
    return viewerPage(c, artifactId, browser.userId, {
      transport: "session",
      embed: embedRequested,
      requestedRevisionId: revision.id,
      email: browser.email,
    });
  });

  app.get("/artifact/:id/compare", async (c) => {
    const browser = await browserIdentity(auth, c.req.raw.headers);
    if (!browser) {
      if (!c.req.raw.headers.has("authorization") && acceptsHtml(c.req.header("accept")))
        return accessResponse(c, 401, { reason: "login", returnTo: requestAddress(c) });
      return c.json({ error: "unauthorized" }, 401);
    }
    const artifactId = c.req.param("id");
    const row = await readableArtifact(db, artifactId, browser.userId);
    if (!row) {
      const exists = await artifactExists(db, artifactId);
      return exists
        ? accessResponse(c, 403, { reason: "denied", email: browser.email, returnTo: requestAddress(c) })
        : accessResponse(c, 404, { reason: "missing", returnTo: requestAddress(c) });
    }
    if (!rendersScene(row.kind)) {
      const id = encodeURIComponent(artifactId);
      const normal = editsDocumentInApp(row.kind)
        ? `/edit/${id}`
        : rendersSandboxedHtml(row.kind)
          ? `/view/${id}`
          : `/artifact/${id}`;
      return c.redirect(normal, 302);
    }
    const from = c.req.query("from") ?? "";
    const to = c.req.query("to") ?? "";
    if (!isUuid(from) || !isUuid(to)) return accessResponse(c, 404, { reason: "version", returnTo: requestAddress(c) });
    const [before, after] = await Promise.all([revisionRow(db, artifactId, from), revisionRow(db, artifactId, to)]);
    if (before === undefined || after === undefined)
      return accessResponse(c, 404, { reason: "version", returnTo: requestAddress(c) });
    const sceneOf = async (revision: RevisionRow): Promise<Scene | SceneV2 | null> => {
      const read = await store.getRevision(revision.storageKey, revision.sha256, maxBytes);
      if (!read.ok) return null;
      const parsed = readScene(new TextDecoder().decode(read.value.bytes));
      return parsed.ok ? parsed.value : null;
    };
    const [beforeScene, afterScene] = await Promise.all([sceneOf(before), sceneOf(after)]);
    if (beforeScene === null || afterScene === null) {
      if (acceptsHtml(c.req.header("accept")))
        return accessResponse(c, 500, { reason: "server", returnTo: requestAddress(c) });
      return c.json({ error: "artifact_unavailable" }, 500);
    }
    const asked = c.req.query("frame");
    const requested = asked === undefined || asked === "" ? null : asked;
    const hasFrame = (scene: Scene | SceneV2): boolean =>
      requested !== null && scene.frames.some((entry) => entry.id === requested);
    if (requested !== null && !(hasFrame(beforeScene) && hasFrame(afterScene)))
      return c.html(
        missingTargetPage("artboard", `/artifact/${encodeURIComponent(artifactId)}`),
        404,
        ARTIFACT_PAGE_HEADERS,
      );
    const surface = editsSceneInApp(row.kind) ? "canvas" : presentsSlides(row.kind) ? "deck" : null;
    if (surface === null) return accessResponse(c, 404, { reason: "missing", returnTo: requestAddress(c) });
    const query = new URLSearchParams({ revision: from, compare: to });
    if (requested !== null) query.set("frame", requested);
    return c.redirect(`/${surface}/${encodeURIComponent(artifactId)}?${query.toString()}`, 302);
  });

  app.get("/artifact/:id/comments", async (c) => {
    const bearerPresent = c.req.raw.headers.has("authorization");
    const viewerId = bearerPresent ? null : await sessionUserId(auth, c.req.raw.headers);
    const row = viewerId === null ? null : await readableArtifact(db, c.req.param("id"), viewerId);
    const gate = commentsListGate({ bearerPresent, sessionUserId: viewerId, artifact: row });
    if (gate.kind === "unauthorized") return c.json({ error: "unauthorized" }, 401);
    if (gate.kind === "not_found") return c.json({ error: "not_found" }, 404);
    if (gate.kind === "no_current_revision") return c.json({ error: "no_current_revision" }, 409);
    if (gate.kind !== "ok") return c.json({ error: "not_found" }, 404);
    const model = await prepareViewer({
      db,
      artifact: { ...gate.artifact, revisionNumber: gate.revisionNumber, sha256: gate.sha256 },
      request: { kind: "session", viewerId: gate.ownerId },
      embed: false,
      source: null,
      ...(acceptsSceneAnchors(gate.artifact.kind)
        ? { publishedScene: publishedSceneOf(gate.storageKey, gate.sha256) }
        : {}),
    });
    const config = commentConfig(model.comments);
    if (config === null) return c.json({ error: "not_found" }, 404);
    c.header("cache-control", "no-store");
    return c.json({ canComment: config.canComment, threads: config.threads });
  });

  const mutationOrigin = options.publicOrigin ?? "";
  if (mutationOrigin !== "") {
    app.patch("/api/artifacts/:id/metadata", async (c) => {
      const rejected = cookieMutationGuard(c, mutationOrigin);
      if (rejected === "origin_not_allowed") return jsonError(c, rejected, 403);
      if (rejected === "json_content_type_required") return jsonError(c, rejected, 415);
      const ownerId = await sessionUserId(auth, c.req.raw.headers);
      if (!ownerId) return jsonError(c, "unauthorized", 401);
      const artifactId = c.req.param("id");
      if (!isUuid(artifactId)) return jsonError(c, "not_found", 404);
      const declared = c.req.header("content-length");
      if (declared !== undefined && Number.isFinite(Number(declared)) && Number(declared) > METADATA_BODY_LIMIT)
        return jsonError(c, "too_large", 413);
      const raw = await c.req.text();
      if (Buffer.byteLength(raw, "utf8") > METADATA_BODY_LIMIT) return jsonError(c, "too_large", 413);
      const body = ((): { title?: unknown } | null => {
        try {
          return JSON.parse(raw) as { title?: unknown } | null;
        } catch {
          return null;
        }
      })();
      const title = typeof body?.title === "string" ? body.title.trim() : "";
      const renamed = await renameArtifact(db, { artifactId, ownerId, title });
      if (renamed.ok) {
        options.onArtifactRenamed?.(artifactId, renamed.value.title);
        return c.json(renamed.value satisfies ArtifactMetadataUpdateResponse, 200);
      }
      if (renamed.kind === "validation") return jsonError(c, renamed.reason, 400);
      if (renamed.kind === "not_found" || renamed.kind === "gone") return jsonError(c, "not_found", 404);
      return jsonError(c, "rename_failed", 500);
    });
  }

  if (options.deletion) {
    const { publicOrigin, deleteRevision } = options.deletion;
    app.delete("/api/artifacts/:id", async (c) => {
      const principal = options.principal ? readPrincipal(c.req.raw.headers) : null;
      if (!principal) {
        if (c.req.header("origin") !== publicOrigin) return c.json({ error: "origin_not_allowed" }, 403);
        if (!isJsonContentType(c.req.header("content-type")))
          return c.json({ error: "json_content_type_required" }, 415);
      }
      const ownerId = principal?.userId ?? (await sessionUserId(auth, c.req.raw.headers));
      if (!ownerId) return c.json({ error: "unauthorized" }, 401);
      const artifactId = c.req.param("id");
      if (!isUuid(artifactId)) return c.json({ error: "not_found" }, 404);
      const deleted = await deleteArtifact({ database, artifactStore: store, deleteRevision }, artifactId, ownerId);
      if (deleted.ok) return c.json({ ok: true }, 200);
      if (deleted.reason === "not_found") return c.json({ error: "not_found" }, 404);
      return c.json({ error: deleted.reason }, deleted.reason === "not_deletable" ? 409 : 500);
    });
  }

  app.all("/api/artifacts/*", methodNotAllowed);
  app.all("/artifact/*", methodNotAllowed);
  return app;
}
