import { Hono, type Context } from "hono";
import { randomUUID } from "node:crypto";
import { bodyLimit } from "./http/body-limit.ts";

import { createArtifactTools } from "./mcp/artifact-tools.ts";
import { createAuthApp } from "./auth.ts";
import { createAuthHolder, type AuthHolder } from "./auth-holder.ts";
import { resolveMcpNetwork, type AppConfig } from "./config.ts";
import { MAX_ARTIFACT_BYTES } from "./adapters/postgres/db/artifact-schema.ts";
import { createAdminApp } from "./routes/admin.ts";
import { createAccountSessionsApp } from "./routes/sessions.ts";
import { createEditingApp } from "./routes/editing.ts";
import { createSceneApp } from "./routes/scene.ts";
import { createAssetsApp } from "./routes/assets.ts";
import { createCommentsApp } from "./routes/comments.ts";
import { createSuggestionsApp } from "./routes/suggestions.ts";
import { createTabsApp } from "./routes/tabs.ts";
import { createDocumentExportApp } from "./routes/export.ts";
import { createBrandApp } from "./routes/brand.ts";
import { createHealthApp } from "./routes/health.ts";
import { buildInfoFromEnv, createVersionApp, type BuildInfo } from "./routes/version.ts";
import { createLibraryApp } from "./routes/library.ts";
import { createExamplesApp, exampleWriteOf } from "./routes/examples.ts";
import { createManualArtifactsApp, manualArtifactWriteOf } from "./routes/manual-artifacts.ts";
import { createDocV2Artifact } from "./domain/documents/doc-v2-create.ts";
import { DOC_V2_FORMAT_VERSION } from "@artiflow/domain/doc-v2";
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
import { createDocV2V1App } from "./routes/v1/doc-v2.ts";
import { drizzleDocumentStore } from "./adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "./adapters/postgres/doc-v2-store.ts";
import { createDocV2WriteTransport } from "./domain/documents/doc-v2-tool-transport.ts";
import { createDocV2HistoryHandlers } from "./domain/documents/doc-v2-history.ts";
import { createDocV2SuggestionHandlers } from "./domain/documents/doc-v2-suggestions.ts";
import { createDocV2SuggestionsApp } from "./routes/doc-v2-suggestions.ts";
import { createNotificationsApp } from "./routes/notifications.ts";
import { createDocV2SuggestionNotifier } from "./domain/notifications/notifications.ts";
import { drizzleDocV2GenerationCreate } from "./adapters/postgres/generation-service.ts";
import { drizzleGenerationStore } from "./adapters/postgres/generation-store.ts";
import { applyDocV2WithGeneration } from "./domain/generation/doc-v2-delivery.ts";
import type { GenerationDocV2Support } from "./domain/generation/service.ts";
import type { Rooms } from "./collab/rooms.ts";
import { createGenerationLiveApp } from "./routes/generation-live.ts";
import { encodePrincipal, PRINCIPAL_HEADER, principalFromClaims } from "./http/principal.ts";
import { accountIsActive } from "./identity/accounts.ts";
import { readPasswordPolicyView } from "./password-policy/policy.ts";

import { jsonError } from "./http/index.ts";
import { createShareViewerApp, createSharingApp } from "./routes/sharing.ts";
import type { Database } from "./adapters/postgres/db/client.ts";
import type { ArtifactStore } from "./domain/storage/artifact-store.ts";
import type { DocV2WriteTransport } from "@artiflow/mcp-server/doc-v2-tools";
import { createPrintClient, type HtmlPdfPrinter } from "./adapters/print/client.ts";

export type ApiAppDeps = {
  config: AppConfig;
  database: Database;
  store: ArtifactStore;
  auth?: AuthHolder;
  build?: BuildInfo;
  docV2WriteTransport?: DocV2WriteTransport;
  docV2Rooms?: Pick<Rooms, "applyExternalDocV2" | "broadcastArtifactTitle">;
  printClient?: HtmlPdfPrinter;
};

export function createApiApp({
  config,
  database,
  store,
  auth: suppliedAuth,
  build: suppliedBuild,
  docV2WriteTransport,
  docV2Rooms,
  printClient: suppliedPrintClient,
}: ApiAppDeps) {
  const printClient = suppliedPrintClient ?? createPrintClient();
  const mcpNetwork = resolveMcpNetwork(config);
  const databaseView = database;
  const onArtifactRenamed =
    docV2Rooms === undefined
      ? undefined
      : (artifactId: string, title: string): void => docV2Rooms.broadcastArtifactTitle(artifactId, title);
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

  app.use("/api/artifacts/*/document", async (c, next) => {
    if (c.req.method !== "PUT") return next();
    return bodyLimit({ kind: "document-save", limitBytes: MAX_ARTIFACT_BYTES })(c, next);
  });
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

  const docV2PersistenceStore = postgresDocV2Store(databaseView, {
    automaticVersionLimit: config.docV2HistoryAutomaticLimit,
  });
  const docV2PersistenceDocuments = drizzleDocumentStore(databaseView);
  const applyExternalDocV2 =
    docV2Rooms === undefined
      ? undefined
      : (external: Parameters<Rooms["applyExternalDocV2"]>[0]) => docV2Rooms.applyExternalDocV2(external);
  const docV2WriteTransports =
    applyExternalDocV2 === undefined
      ? { mcp: docV2WriteTransport, api: docV2WriteTransport }
      : {
          mcp: createDocV2WriteTransport({
            store: docV2PersistenceStore,
            documents: docV2PersistenceDocuments,
            surface: "mcp",
            applyExternal: applyExternalDocV2,
          }),
          api: createDocV2WriteTransport({
            store: docV2PersistenceStore,
            documents: docV2PersistenceDocuments,
            surface: "api",
            applyExternal: applyExternalDocV2,
          }),
        };
  const historyHandlers = (surface: "web" | "mcp" | "api") =>
    createDocV2HistoryHandlers({
      store: docV2PersistenceStore,
      artifactStore: store,
      surface,
      ...(applyExternalDocV2 === undefined ? {} : { applyExternal: applyExternalDocV2 }),
    });
  const webDocV2History = historyHandlers("web");
  const apiDocV2History = historyHandlers("api");
  const mcpDocV2History = historyHandlers("mcp");
  const suggestionHandlers = (surface: "web" | "mcp" | "api") =>
    createDocV2SuggestionHandlers({
      store: docV2PersistenceStore,
      surface,
      ...(applyExternalDocV2 === undefined ? {} : { applyExternal: applyExternalDocV2 }),
      notifications: createDocV2SuggestionNotifier(databaseView.db),
    });
  const webDocV2Suggestions = suggestionHandlers("web");
  const apiDocV2Suggestions = suggestionHandlers("api");
  const mcpDocV2Suggestions = suggestionHandlers("mcp");

  app.route("/", createAdminApp({ database: databaseView, auth, publicOrigin: config.publicOrigin, config }));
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
      docV2Store: docV2PersistenceStore,
      docV2History: webDocV2History,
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
    createDocV2SuggestionsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      handlers: webDocV2Suggestions,
    }),
  );
  app.route("/", createSuggestionsApp({ database: databaseView, auth, store, publicOrigin: config.publicOrigin }));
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
      ...(config.docV2NewDocs === true
        ? {
            docV2Writer: async (input: {
              ownerId: string;
              title: string;
              state?: import("@artiflow/domain/doc-v2").DocV2State;
            }) => {
              const created = await createDocV2Artifact({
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
                    formatVersion: DOC_V2_FORMAT_VERSION,
                  }
                : { ok: false as const, kind: created.kind, reason: created.reason };
            },
          }
        : {}),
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
  const docV2GenerationOf = (transport: typeof docV2WriteTransport): GenerationDocV2Support | undefined =>
    config.docV2NewDocs === true
      ? {
          enabled: true,
          createArtifact: drizzleDocV2GenerationCreate(databaseView, store),
          ...(transport === undefined ? {} : { writeTransport: transport }),
        }
      : undefined;
  const docV2ApplyOfTransport = (
    transport: typeof docV2WriteTransport,
  ):
    | ((
        input: Parameters<typeof applyDocV2WithGeneration>[1],
      ) => Promise<Awaited<ReturnType<typeof applyDocV2WithGeneration>>>)
    | undefined =>
    transport === undefined
      ? undefined
      : (input) =>
          applyDocV2WithGeneration({ store: generationStore, documents: generationDocuments, transport }, input);
  const mcpDocV2Generation = docV2GenerationOf(docV2WriteTransports.mcp);
  const apiDocV2Generation = docV2GenerationOf(docV2WriteTransports.api);
  const mcpDocV2Apply = docV2ApplyOfTransport(docV2WriteTransports.mcp);
  const apiDocV2Apply = docV2ApplyOfTransport(docV2WriteTransports.api);
  const artifactTools = createArtifactTools({
    backend: createMcpBackend(databaseView, store, undefined, {
      ...(mcpDocV2Generation === undefined ? {} : { docV2Generation: mcpDocV2Generation }),
      ...(onArtifactRenamed === undefined ? {} : { onArtifactTitleRenamed: onArtifactRenamed }),
    }),
    database: databaseView,
    store,
    publicOrigin: config.publicOrigin,
    requireScope: "artifacts:write",
    readScope: "artifacts:read",
    ...(docV2WriteTransports.mcp === undefined ? {} : { docV2Write: docV2WriteTransports.mcp }),
    ...(mcpDocV2Apply === undefined ? {} : { docV2Apply: mcpDocV2Apply }),
    docV2History: mcpDocV2History,
    docV2Suggestions: mcpDocV2Suggestions,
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
      ...(apiDocV2Generation === undefined ? {} : { docV2Generation: apiDocV2Generation }),
    }),
  );
  v1Target.route(
    "/",
    createDocV2V1App({
      database: databaseView,
      store,
      ...(docV2WriteTransports.api === undefined ? {} : { docV2WriteTransport: docV2WriteTransports.api }),
      ...(apiDocV2Apply === undefined ? {} : { docV2Apply: apiDocV2Apply }),
      docV2History: apiDocV2History,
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
      docV2Store: docV2PersistenceStore,
      docV2History: apiDocV2History,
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
    createDocV2SuggestionsApp({
      database: databaseView,
      auth,
      store,
      publicOrigin: config.publicOrigin,
      principal: true,
      handlers: apiDocV2Suggestions,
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
