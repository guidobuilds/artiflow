import { Hono, type Context } from "hono";
import { randomUUID } from "node:crypto";
import { bodyLimit } from "./http/body-limit.ts";

import { createArtifactTools } from "./mcp/artifact-tools.ts";
import { createAuthApp } from "./auth.ts";
import type { EmailTransportFactory } from "./email/transport.ts";
import { createAuthHolder, type AuthHolder } from "./auth-holder.ts";
import { resolveMcpNetwork, type AppConfig } from "./config.ts";
import { MAX_ARTIFACT_BYTES } from "./adapters/postgres/db/artifact-schema.ts";
import { createAdminApp } from "./routes/admin.ts";
import { createAccountSessionsApp } from "./routes/sessions.ts";
import { createEditingApp } from "./routes/editing.ts";
import { createSceneApp } from "./routes/scene.ts";
import { createAssetsApp } from "./routes/assets.ts";
import { createCommentsApp } from "./routes/comments.ts";
import { createTabsApp } from "./routes/tabs.ts";
import { createDocumentExportApp } from "./routes/export.ts";
import { createBrandApp } from "./routes/brand.ts";
import { createHealthApp } from "./routes/health.ts";
import { buildInfoFromEnv, createVersionApp, type BuildInfo } from "./routes/version.ts";
import { createLibraryApp } from "./routes/library.ts";
import { createExamplesApp, exampleWriteOf } from "./routes/examples.ts";
import { createManualArtifactsApp, manualArtifactWriteOf } from "./routes/manual-artifacts.ts";
import { createDocArtifact } from "./application/documents/doc-create.ts";
import { DOC_FORMAT_VERSION } from "@artiflow/domain/doc";
import { createMcpApp, createMcpBearerVerifier, createMultiAudienceBearerVerifier } from "./mcp/mount.ts";
import { API_RESOURCE_SCOPES, publicApiResource, publicIssuer, publicResource } from "./oauth.ts";
import { requiredScope, type ApiV1Method } from "./routes/v1/scopes.ts";
import { createMcpBackend } from "./mcp/backend.ts";
import { createArtifactsV1App } from "./routes/v1/create.ts";
import { createArtifactBytesV1App } from "./routes/v1/bytes.ts";
import { createArtifactUpdateV1App } from "./routes/v1/update.ts";
import { createLinksV1App } from "./routes/v1/links.ts";
import { createSceneV1App } from "./routes/v1/scene.ts";
import { createGenerationV1App } from "./routes/v1/generation.ts";
import { createDocV1App } from "./routes/v1/doc.ts";
import { drizzleDocumentStore } from "./adapters/postgres/documents-store.ts";
import { postgresDocStore } from "./adapters/postgres/doc-store.ts";
import { createDocWriteTransport } from "./application/documents/doc-tool-transport.ts";
import { createDocHistoryHandlers } from "./application/documents/doc-history.ts";
import { createDocSuggestionHandlers } from "./application/documents/doc-suggestions.ts";
import { createDocSuggestionsApp } from "./routes/doc-suggestions.ts";
import { createNotificationsApp } from "./routes/notifications.ts";
import { createDocSuggestionNotifier } from "./application/notifications/notifications.ts";
import { drizzleDocGenerationCreate } from "./adapters/postgres/generation-service.ts";
import { drizzleGenerationStore } from "./adapters/postgres/generation-store.ts";
import { drizzleEditAnnouncementStore } from "./adapters/postgres/announcement-store.ts";
import { applyDocWithGeneration } from "./application/generation/doc-delivery.ts";
import type { GenerationDocSupport } from "./application/generation/service.ts";
import type { Rooms } from "./collab/rooms.ts";
import { createGenerationLiveApp } from "./routes/generation-live.ts";
import { encodePrincipal, PRINCIPAL_HEADER, principalFromClaims } from "./http/principal.ts";
import { accountIsActive } from "./identity/accounts.ts";
import { readPasswordPolicyView } from "./password-policy/policy.ts";

import { jsonError } from "./http/index.ts";
import { createShareViewerApp, createSharingApp } from "./routes/sharing.ts";
import type { Database } from "./adapters/postgres/db/client.ts";
import type { ArtifactStore } from "./application/storage/artifact-store.ts";
import type { DocWriteTransport } from "@artiflow/mcp-server/doc-tools";
import { createPrintClient, type HtmlPdfPrinter } from "./adapters/print/client.ts";

export type ApiAppDeps = {
  config: AppConfig;
  database: Database;
  store: ArtifactStore;
  auth?: AuthHolder;
  build?: BuildInfo;
  createEmailTransport?: EmailTransportFactory;
  docWriteTransport?: DocWriteTransport;
  docRooms?: Pick<Rooms, "applyExternalDoc" | "broadcastArtifactTitle">;
  printClient?: HtmlPdfPrinter;
};

export function createApiApp({
  config,
  database,
  store,
  auth: suppliedAuth,
  build: suppliedBuild,
  createEmailTransport,
  docWriteTransport,
  docRooms,
  printClient: suppliedPrintClient,
}: ApiAppDeps) {
  const printClient = suppliedPrintClient ?? createPrintClient();
  const mcpNetwork = resolveMcpNetwork(config);
  const databaseView = database;
  const onArtifactRenamed =
    docRooms === undefined
      ? undefined
      : (artifactId: string, title: string): void => docRooms.broadcastArtifactTitle(artifactId, title);
  type AppEnv = { Variables: { requestId: string } };
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? randomUUID();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    await next();
  });
  const corsForApiV1 = async (c: Context, next: () => Promise<void>): Promise<void | Response> => {
    if (c.req.method === "OPTIONS") {
      c.header("access-control-allow-origin", "*");
      c.header("access-control-allow-methods", "GET, HEAD, PUT, POST, DELETE");
      c.header("access-control-allow-headers", "authorization, content-type");
      c.header("access-control-max-age", "600");
      return c.body(null, 204);
    }
    await next();
    c.header("access-control-allow-origin", "*");
    c.header("access-control-expose-headers", "www-authenticate");
  };
  app.use("/api/v1", corsForApiV1);
  app.use("/api/v1/*", corsForApiV1);

  app.onError((error, c) => {
    const requestId = c.get("requestId") ?? "unassigned";
    if (c.req.path === "/api/v1" || c.req.path.startsWith("/api/v1/")) {
      c.header("access-control-allow-origin", "*");
      c.header("access-control-expose-headers", "www-authenticate");
    }
    console.error(
      `[api] unhandled ${error instanceof Error ? error.name : "non-error"} on ${c.req.path} (${requestId})`,
    );
    return c.json({ error: "internal_error", requestId }, 500);
  });

  app.route(
    "/",
    createHealthApp({
      checkDatabase: database.check,
      checkStorage: () => store.health(),
    }),
  );
  app.route("/", createVersionApp(suppliedBuild ?? buildInfoFromEnv()));
  app.route("/", createBrandApp());

  const holder = suppliedAuth ?? createAuthHolder({ config, database: databaseView });
  const auth = holder.auth;
  app.route(
    "/",
    createAuthApp(auth, config, holder.snapshot, () => readPasswordPolicyView(databaseView.db)),
  );

  app.use("/api/artifacts/*/scene", async (c, next) => {
    if (c.req.method !== "PUT") return next();
    return bodyLimit({ kind: "document-save", limitBytes: MAX_ARTIFACT_BYTES })(c, next);
  });
  app.use("/api/artifacts/*/comments", async (c, next) => {
    if (c.req.method !== "POST") return next();
    return bodyLimit({ kind: "comment", limitBytes: 64 * 1024 })(c, next);
  });
  app.use("/mcp", bodyLimit({ kind: "mcp", limitBytes: 2 * 1024 * 1024 }));

  const mcpAuthOptions = {
    jwksUrl: mcpNetwork.jwksUrl,
    resource: publicResource(config),
    issuer: publicIssuer(config),
    challengeScopes: ["artifacts:read", "artifacts:write"],
    isAccountActive: (userId: string) => accountIsActive(databaseView.db, userId),
  };
  const apiAuthOptions = {
    jwksUrl: mcpNetwork.jwksUrl,
    resource: publicApiResource(config),
    issuer: publicIssuer(config),
    challengeScopes: [...API_RESOURCE_SCOPES],
    isAccountActive: (userId: string) => accountIsActive(databaseView.db, userId),
  };

  const docPersistenceStore = postgresDocStore(databaseView, {
    automaticVersionLimit: config.docHistoryAutomaticLimit,
  });
  const docPersistenceDocuments = drizzleDocumentStore(databaseView);
  const applyExternalDoc =
    docRooms === undefined
      ? undefined
      : (external: Parameters<Rooms["applyExternalDoc"]>[0]) => docRooms.applyExternalDoc(external);
  const docWriteTransports =
    applyExternalDoc === undefined
      ? { mcp: docWriteTransport, api: docWriteTransport }
      : {
          mcp: createDocWriteTransport({
            store: docPersistenceStore,
            documents: docPersistenceDocuments,
            surface: "mcp",
            applyExternal: applyExternalDoc,
          }),
          api: createDocWriteTransport({
            store: docPersistenceStore,
            documents: docPersistenceDocuments,
            surface: "api",
            applyExternal: applyExternalDoc,
          }),
        };
  const historyHandlers = (surface: "web" | "mcp" | "api") =>
    createDocHistoryHandlers({
      store: docPersistenceStore,
      artifactStore: store,
      surface,
      ...(applyExternalDoc === undefined ? {} : { applyExternal: applyExternalDoc }),
    });
  const webDocHistory = historyHandlers("web");
  const apiDocHistory = historyHandlers("api");
  const mcpDocHistory = historyHandlers("mcp");
  const suggestionHandlers = (surface: "web" | "mcp" | "api") =>
    createDocSuggestionHandlers({
      store: docPersistenceStore,
      surface,
      ...(applyExternalDoc === undefined ? {} : { applyExternal: applyExternalDoc }),
      notifications: createDocSuggestionNotifier(databaseView.db),
    });
  const webDocSuggestions = suggestionHandlers("web");
  const apiDocSuggestions = suggestionHandlers("api");
  const mcpDocSuggestions = suggestionHandlers("mcp");

  app.route(
    "/",
    createAdminApp({
      database: databaseView,
      auth,
      publicOrigin: config.publicOrigin,
      config,
      ...(createEmailTransport === undefined ? {} : { createEmailTransport }),
    }),
  );
  app.route("/", createAccountSessionsApp({ database: databaseView, auth, publicOrigin: config.publicOrigin }));
  app.route("/", createSharingApp({ database: databaseView, auth, publicOrigin: config.publicOrigin }));
  app.route(
    "/",
    createEditingApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      bearerVerifier: createMultiAudienceBearerVerifier(auth, [mcpAuthOptions, apiAuthOptions]),
      docStore: docPersistenceStore,
      docHistory: webDocHistory,
    }),
  );
  app.route(
    "/",
    createSceneApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      bearerVerifier: createMultiAudienceBearerVerifier(auth, [mcpAuthOptions, apiAuthOptions]),
    }),
  );
  app.route("/", createCommentsApp({ database: databaseView, auth, store, publicOrigin: config.publicOrigin }));
  app.route("/", createNotificationsApp({ database: databaseView, auth, publicOrigin: config.publicOrigin }));
  app.route(
    "/",
    createDocSuggestionsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      handlers: webDocSuggestions,
    }),
  );
  app.route("/", createTabsApp({ database: databaseView, auth, store, publicOrigin: config.publicOrigin }));
  app.route(
    "/",
    createDocumentExportApp({ database: databaseView, auth, store, publicOrigin: config.publicOrigin, printClient }),
  );
  app.route(
    "/",
    createAssetsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      previewSecret: config.authSecret,
    }),
  );
  app.route(
    "/",
    createShareViewerApp({
      database: databaseView,
      store,
      maxArtifactBytes: MAX_ARTIFACT_BYTES,
      printClient,
      auth,
      previewSecret: config.authSecret,
    }),
  );
  app.route(
    "/",
    createGenerationLiveApp({
      database: databaseView,
      store,
      auth,
      bearerVerifier: createMultiAudienceBearerVerifier(auth, [mcpAuthOptions, apiAuthOptions]),
      publicOrigin: config.publicOrigin,
    }),
  );
  app.route(
    "/",
    createExamplesApp({
      auth,
      publicOrigin: config.publicOrigin,
      examples: { write: exampleWriteOf(databaseView, store) },
    }),
  );

  app.route(
    "/",
    createManualArtifactsApp({
      auth,
      publicOrigin: config.publicOrigin,
      writer: manualArtifactWriteOf(databaseView, store),
      docWriter: async (input: { ownerId: string; title: string; state?: import("@artiflow/domain/doc").DocState }) => {
        const created = await createDocArtifact({
          database: databaseView,
          artifactStore: store,
          ownerId: input.ownerId,
          title: input.title,
          ...(input.state === undefined ? {} : { state: input.state }),
        });
        return created.ok
          ? {
              ok: true as const,
              artifactId: created.value.artifactId,
              revisionId: created.value.revisionId,
              formatVersion: DOC_FORMAT_VERSION,
            }
          : { ok: false as const, kind: created.kind, reason: created.reason };
      },
    }),
  );

  app.route(
    "/",
    createLibraryApp({
      database: databaseView,
      auth,
      store,
      maxArtifactBytes: MAX_ARTIFACT_BYTES,
      deletion: { publicOrigin: config.publicOrigin },
      publicOrigin: config.publicOrigin,
      bearerVerifier: createMultiAudienceBearerVerifier(auth, [mcpAuthOptions, apiAuthOptions]),
      ...(onArtifactRenamed === undefined ? {} : { onArtifactRenamed }),
    }),
  );

  const generationStore = drizzleGenerationStore(databaseView);
  const generationDocuments = drizzleDocumentStore(databaseView);
  const docAnnouncements = drizzleEditAnnouncementStore(databaseView);
  const docGenerationOf = (transport: typeof docWriteTransport): GenerationDocSupport => ({
    createArtifact: drizzleDocGenerationCreate(databaseView, store),
    ...(transport === undefined ? {} : { writeTransport: transport }),
  });
  const docApplyOfTransport = (
    transport: typeof docWriteTransport,
  ):
    | ((
        input: Parameters<typeof applyDocWithGeneration>[1],
      ) => Promise<Awaited<ReturnType<typeof applyDocWithGeneration>>>)
    | undefined =>
    transport === undefined
      ? undefined
      : (input) =>
          applyDocWithGeneration(
            {
              store: generationStore,
              documents: generationDocuments,
              transport,
              announcements: docAnnouncements,
            },
            input,
          );
  const mcpDocGeneration = docGenerationOf(docWriteTransports.mcp);
  const apiDocGeneration = docGenerationOf(docWriteTransports.api);
  const mcpDocApply = docApplyOfTransport(docWriteTransports.mcp);
  const apiDocApply = docApplyOfTransport(docWriteTransports.api);
  const artifactTools = createArtifactTools({
    backend: createMcpBackend(databaseView, store, undefined, {
      ...(mcpDocGeneration === undefined ? {} : { docGeneration: mcpDocGeneration }),
      ...(onArtifactRenamed === undefined ? {} : { onArtifactTitleRenamed: onArtifactRenamed }),
    }),
    database: databaseView,
    store,
    publicOrigin: config.publicOrigin,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(docWriteTransports.mcp === undefined ? {} : { docWrite: docWriteTransports.mcp }),
    ...(mcpDocApply === undefined ? {} : { docApply: mcpDocApply }),
    docHistory: mcpDocHistory,
    docSuggestions: mcpDocSuggestions,
    printClient,
  });

  app.route(
    "/",
    createMcpApp(auth, {
      allowedHosts: mcpNetwork.allowedHosts,
      allowedOrigins: [config.publicOrigin],
      ...mcpAuthOptions,
      mcpServerFactory: artifactTools,
    }),
  );

  const v1Target = new Hono();
  v1Target.route("/", createArtifactsV1App({ database: databaseView, store }));
  v1Target.route("/", createArtifactBytesV1App({ database: databaseView, store }));
  v1Target.route("/", createArtifactUpdateV1App({ database: databaseView, store }));
  v1Target.route("/", createSceneV1App({ database: databaseView, store }));
  v1Target.route(
    "/",
    createGenerationV1App({
      database: databaseView,
      store,
      publicOrigin: config.publicOrigin,
      ...(apiDocGeneration === undefined ? {} : { docGeneration: apiDocGeneration }),
    }),
  );
  v1Target.route(
    "/",
    createDocV1App({
      database: databaseView,
      store,
      ...(docWriteTransports.api === undefined ? {} : { docWriteTransport: docWriteTransports.api }),
      ...(apiDocApply === undefined ? {} : { docApply: apiDocApply }),
      docHistory: apiDocHistory,
    }),
  );
  v1Target.route(
    "/",
    createGenerationLiveApp({
      database: databaseView,
      store,
      auth,
      principal: true,
      publicOrigin: config.publicOrigin,
    }),
  );
  v1Target.route("/", createLinksV1App({ database: databaseView, store, publicOrigin: config.publicOrigin }));
  v1Target.route(
    "/",
    createSharingApp({ database: databaseView, auth, publicOrigin: config.publicOrigin, principal: true }),
  );
  v1Target.route(
    "/",
    createEditingApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      principal: true,
      docStore: docPersistenceStore,
      docHistory: apiDocHistory,
    }),
  );
  v1Target.route(
    "/",
    createCommentsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      principal: true,
    }),
  );
  v1Target.route(
    "/",
    createDocSuggestionsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      principal: true,
      handlers: apiDocSuggestions,
    }),
  );
  v1Target.route(
    "/",
    createLibraryApp({
      database: databaseView,
      auth,
      store,
      maxArtifactBytes: MAX_ARTIFACT_BYTES,
      deletion: { publicOrigin: config.publicOrigin },
      publicOrigin: config.publicOrigin,
      principal: true,
      ...(onArtifactRenamed === undefined ? {} : { onArtifactRenamed }),
    }),
  );
  const apiVerifier = createMcpBearerVerifier(auth, apiAuthOptions);

  const serveV1 = async (c: Context): Promise<Response> => {
    const rewrittenPath = `/api${c.req.path.slice("/api/v1".length)}`;
    const method = c.req.method.toUpperCase() as ApiV1Method;
    if (requiredScope(method, rewrittenPath) === null) {
      return jsonError(c, "method_not_allowed", 405);
    }
    if (
      (method === "PUT" && rewrittenPath.endsWith("/document")) ||
      (method === "POST" && rewrittenPath === "/api/artifacts")
    ) {
      const declared = c.req.header("content-length");
      if (declared !== undefined && Number.isFinite(Number(declared)) && Number(declared) > MAX_ARTIFACT_BYTES) {
        return c.json({ error: "too_large", maxBytes: MAX_ARTIFACT_BYTES }, 413);
      }
    }
    const inboundPrincipal = c.req.header(PRINCIPAL_HEADER);
    if (inboundPrincipal !== undefined && inboundPrincipal !== null) {
      return jsonError(c, "invalid_request", 400);
    }
    try {
      return await apiVerifier(c.req.raw, async (verifiedRequest, claims) => {
        const principal = principalFromClaims(claims);
        if (principal === null) return jsonError(c, "invalid_token", 401);
        const scope = requiredScope(method, rewrittenPath);
        if (scope === null) return jsonError(c, "method_not_allowed", 405);
        if (!principal.scopes.includes(scope)) {
          c.header(
            "www-authenticate",
            `Bearer realm="api", scope="${scope}", resource_metadata="${config.publicOrigin}/.well-known/oauth-protected-resource/api/v1"`,
          );
          return jsonError(c, "insufficient_scope", 403);
        }
        const url = new URL(verifiedRequest.url);
        url.pathname = rewrittenPath;
        const headers = new Headers(verifiedRequest.headers);
        headers.set(PRINCIPAL_HEADER, encodePrincipal(principal));
        const requestInit: RequestInit & { duplex?: "half" } = {
          method: verifiedRequest.method,
          headers,
          body: verifiedRequest.body,
        };
        if (verifiedRequest.body) requestInit.duplex = "half";
        return v1Target.fetch(new Request(url, requestInit));
      });
    } catch {
      return jsonError(c, "invalid_token", 401);
    }
  };
  app.all("/api/v1", (c) => serveV1(c));
  app.all("/api/v1/*", (c) => serveV1(c));
  return app;
}
