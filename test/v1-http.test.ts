import assert from "node:assert/strict";
import { test } from "node:test";
import { createApiApp, type ApiAppDeps } from "../apps/api/src/app.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import type { AppConfig } from "../apps/api/src/config.ts";
import { requiredScope } from "../apps/api/src/routes/v1/scopes.ts";
import {
  byteUpdateArtifactKinds,
  createArtifactKinds,
  createArtifactRequestSchema,
  v1ArtifactUpdateRequestSchema,
} from "@artiflow/contracts/artifacts";

function config(): AppConfig {
  return {
    nodeEnv: "test",
    apiHost: "127.0.0.1",
    apiPort: 0,
    publicOrigin: "http://127.0.0.1:5173",
    allowedHosts: [],
    internalOrigin: "http://127.0.0.1:5173",
    demoAuth: false,
    authSecret: "x".repeat(32),
    authProviders: {},
    databaseUrl: "postgres://stub",
    storage: {
      driver: "s3",
      endpoint: "http://127.0.0.1:9000",
      region: "us-east-1",
      bucket: "stub",
      accessKeyId: "stub",
      secretAccessKey: "stub",
      forcePathStyle: true,
    },
  };
}

function stubDeps(): ApiAppDeps {
  const database = { db: {}, check: async () => {} } as unknown as ApiAppDeps["database"];
  const store = memoryStore().store;
  return { config: config(), database, store };
}

test("the scope table maps every phase-1 read to artifacts:read and nothing else", () => {
  for (const path of [
    "/api/artifacts",
    "/api/artifacts/shared",
    "/api/artifacts/11111111-1111-4111-8111-111111111111",
    "/api/artifacts/11111111-1111-4111-8111-111111111111/document",
    "/api/artifacts/11111111-1111-4111-8111-111111111111/revisions",
    "/api/artifacts/11111111-1111-4111-8111-111111111111/comments",
    "/api/artifacts/11111111-1111-4111-8111-111111111111/comments/participants",
  ]) {
    assert.equal(requiredScope("GET", path), "artifacts:read", path);
  }
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/document/apply"),
    "artifacts:write",
  );
  assert.equal(requiredScope("PUT", "/api/artifacts/11111111-1111-4111-8111-111111111111/document"), null);
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/revisions/r1/restore"),
    "artifacts:write",
  );
  assert.equal(requiredScope("DELETE", "/api/artifacts/11111111-1111-4111-8111-111111111111"), "artifacts:write");
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/comments/c1/resolve"),
    "comments:write",
  );
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/comments/c1/unresolve"),
    "comments:write",
  );
  assert.equal(
    requiredScope("PATCH", "/api/artifacts/11111111-1111-4111-8111-111111111111/comments/c1"),
    "comments:write",
  );
  assert.equal(
    requiredScope("DELETE", "/api/artifacts/11111111-1111-4111-8111-111111111111/comments/c1"),
    "comments:write",
  );
  for (const action of ["assign", "reactions", "read", "relink"]) {
    assert.equal(
      requiredScope("POST", `/api/artifacts/11111111-1111-4111-8111-111111111111/comments/c1/${action}`),
      "comments:write",
      action,
    );
  }
  assert.equal(requiredScope("GET", "/api/artifacts/11111111-1111-4111-8111-111111111111/shares"), "shares:manage");
  assert.equal(requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/shares"), "shares:manage");
  assert.equal(
    requiredScope("PATCH", "/api/artifacts/11111111-1111-4111-8111-111111111111/shares/c1"),
    "shares:manage",
  );
  assert.equal(
    requiredScope("DELETE", "/api/artifacts/11111111-1111-4111-8111-111111111111/shares/c1"),
    "shares:manage",
  );
  assert.equal(requiredScope("GET", "/api/artifacts/11111111-1111-4111-8111-111111111111/links"), "shares:manage");
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/links/l1/rotate"),
    "shares:manage",
  );
  assert.equal(
    requiredScope("DELETE", "/api/artifacts/11111111-1111-4111-8111-111111111111/links/l1"),
    "shares:manage",
  );
  assert.equal(requiredScope("POST", "/api/artifacts"), "artifacts:write", "creation is the /api/v1 route");
  assert.equal(requiredScope("HEAD", "/api/artifacts"), "artifacts:read", "HEAD rides GET");
  for (const path of [
    "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/outline",
    "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/read",
  ]) {
    assert.equal(requiredScope("GET", path), "artifacts:read", path);
    assert.equal(requiredScope("DELETE", path), null, path);
  }
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/apply"),
    "artifacts:write",
  );
  assert.equal(requiredScope("GET", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/apply"), null);
  assert.equal(requiredScope("DELETE", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/apply"), null);
  assert.equal(requiredScope("HEAD", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/apply"), null);
  assert.equal(requiredScope("PUT", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/read"), null);
  assert.equal(requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/scene/outline"), null);
  assert.equal(
    requiredScope(
      "POST",
      "/api/artifacts/11111111-1111-4111-8111-111111111111/document/suggestions/sgv_26be9bc4bbc1/decide",
    ),
    "artifacts:write",
    "the suggestion id path parameter is replaced by exact()",
  );
  assert.equal(
    requiredScope(
      "GET",
      "/api/artifacts/11111111-1111-4111-8111-111111111111/document/suggestions/sgv_26be9bc4bbc1/decide",
    ),
    null,
  );
  assert.equal(
    requiredScope("POST", "/api/artifacts/11111111-1111-4111-8111-111111111111/document/suggestions/decide"),
    "artifacts:write",
  );
  assert.equal(
    requiredScope("GET", "/api/artifacts/11111111-1111-4111-8111-111111111111/document/suggestions"),
    "artifacts:read",
  );
});

test("the scene tools live behind the bearer surface and not on the cookie one", async () => {
  const app = createApiApp(stubDeps());
  for (const suffix of ["outline", "read", "apply"]) {
    const response = await app.fetch(
      new Request(`http://127.0.0.1:5173/api/artifacts/11111111-1111-4111-8111-111111111111/scene/${suffix}`),
    );
    assert.equal(response.status, 405, `the dashboard surface has no scene/${suffix} route`);
  }
});

test("a stripped principal and no bearer are refused; the challenge targets the api/v1 document", async () => {
  const app = createApiApp(stubDeps());
  const response = await app.fetch(new Request("http://127.0.0.1:5173/api/v1/artifacts"));
  assert.equal(response.status, 401);
  const challenge = response.headers.get("www-authenticate") ?? "";
  assert.match(challenge, /Bearer/i);
  assert.match(
    challenge,
    /resource_metadata="http:\/\/127\.0\.0\.1:5173\/\.well-known\/oauth-protected-resource\/api\/v1"/,
  );
  const spoofed = await app.fetch(
    new Request("http://127.0.0.1:5173/api/v1/artifacts", {
      headers: { "x-artiflow-principal": JSON.stringify({ userId: "u", scopes: ["artifacts:read"] }) },
    }),
  );
  assert.notEqual(spoofed.status, 200, "a forged principal header never reaches the handlers");
});

test("unmapped methods and paths are 405 before credentials; orchestrated writes reach the verifier", async () => {
  const app = createApiApp(stubDeps());
  const creation = await app.fetch(new Request("http://127.0.0.1:5173/api/v1/artifacts", { method: "POST" }));
  assert.equal(creation.status, 401, "creation exists now and still requires a bearer credential");
  const spoofed = await app.fetch(
    new Request("http://127.0.0.1:5173/api/v1/artifacts/11111111-1111-4111-8111-111111111111", {
      method: "DELETE",
      headers: { "x-artiflow-principal": JSON.stringify({ userId: "u", scopes: ["artifacts:write"] }) },
    }),
  );
  assert.equal(spoofed.status, 400, "a forged principal header is refused before verification");
  const unauthenticated = await app.fetch(
    new Request("http://127.0.0.1:5173/api/v1/artifacts/11111111-1111-4111-8111-111111111111", { method: "DELETE" }),
  );
  assert.equal(unauthenticated.status, 401, "a real write rule reaches the verifier for its challenge");
  const suggestionDecide = await app.fetch(
    new Request(
      "http://127.0.0.1:5173/api/v1/artifacts/11111111-1111-4111-8111-111111111111/document/suggestions/sgv_26be9bc4bbc1/decide",
      { method: "POST" },
    ),
  );
  assert.equal(
    suggestionDecide.status,
    401,
    "the suggestion id decide path is scoped and reaches the bearer verifier instead of answering 405",
  );
  for (const path of [
    "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/scene/outline",
    "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/scene/read",
    "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/scene/apply",
  ]) {
    const response = await app.fetch(new Request(`http://127.0.0.1:5173${path}`, { method: "DELETE" }));
    assert.equal(response.status, 405, path);
  }
});

test("links management scope-gates to shares:manage and requires a bearer credential", async () => {
  assert.equal(requiredScope("GET", "/api/artifacts/11111111-1111-4111-8111-111111111111/links"), "shares:manage");
  const app = createApiApp(stubDeps());
  const response = await app.fetch(
    new Request("http://127.0.0.1:5173/api/v1/artifacts/11111111-1111-4111-8111-111111111111/links", {
      headers: { authorization: "Bearer junk" },
    }),
  );
  assert.equal(response.status, 401, "the token is verified against the api/v1 audience before any data call");
});

test("the v1 write schemas accept every kind the plugin can create; byte updates keep markdown out", () => {
  for (const kind of createArtifactKinds) {
    assert.equal(createArtifactRequestSchema.safeParse({ text: "x", kind }).success, true, `create ${kind}`);
  }
  for (const kind of byteUpdateArtifactKinds) {
    assert.equal(
      v1ArtifactUpdateRequestSchema.safeParse({ text: "x", kind, expectedRevisionId: "r" }).success,
      true,
      `update ${kind}`,
    );
  }
  assert.equal(
    v1ArtifactUpdateRequestSchema.safeParse({ text: "x", kind: "doc", expectedRevisionId: "r" }).success,
    false,
    "markdown keeps its document route",
  );
  assert.equal(createArtifactRequestSchema.safeParse({ text: "x", kind: "unknown" }).success, false);
});
