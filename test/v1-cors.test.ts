import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { generateKeyPairSync, randomUUID, sign as signWithKey } from "node:crypto";
import { after, before, test } from "node:test";

import { createApiApp, type ApiAppDeps } from "../apps/api/src/app.ts";
import type { AppConfig } from "../apps/api/src/config.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";

const PUBLIC_ORIGIN = "http://127.0.0.1:5173";
const ISSUER = `${PUBLIC_ORIGIN}/api/auth`;
const API_RESOURCE = `${PUBLIC_ORIGIN}/api/v1`;

type TokenSigner = { jwksOrigin: string; sign(scope: string): string; close: () => Promise<void> };

async function startSigner(): Promise<TokenSigner> {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const kid = randomUUID();
  const document = JSON.stringify({
    keys: [{ ...publicKey.export({ format: "jwk" }), kid, alg: "EdDSA", use: "sig" }],
  });
  const server: Server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(document);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = address !== null && typeof address === "object" ? address.port : 0;
  return {
    jwksOrigin: `http://127.0.0.1:${port}`,
    sign(scope) {
      const now = Math.floor(Date.now() / 1000);
      const header = Buffer.from(JSON.stringify({ alg: "EdDSA", kid, typ: "at+jwt" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({
          iss: ISSUER,
          aud: API_RESOURCE,
          sub: "user-1",
          azp: "client-1",
          scope,
          iat: now,
          exp: now + 600,
        }),
      ).toString("base64url");
      const signature = signWithKey(null, Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
      return `${header}.${payload}.${signature}`;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function configOf(jwksOrigin: string): AppConfig {
  return {
    nodeEnv: "test",
    apiHost: "127.0.0.1",
    apiPort: 0,
    publicOrigin: PUBLIC_ORIGIN,
    allowedHosts: [],
    internalOrigin: jwksOrigin,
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

const rowsFor = (columns: Record<string, unknown>): unknown[] => ("status" in columns ? [{ status: "active" }] : []);

function databaseStub(): ApiAppDeps["database"] {
  const chain = (rows: unknown[]): Record<string, unknown> => {
    const next = (): Record<string, unknown> => chain(rows);
    return {
      from: next,
      leftJoin: next,
      where: next,
      orderBy: next,
      limit: async () => rows,
    };
  };
  const db = { select: (columns: Record<string, unknown>) => chain(rowsFor(columns)) };
  return { db, check: async () => {} } as unknown as ApiAppDeps["database"];
}

function authStub(): ApiAppDeps["auth"] {
  const instance = {
    handler: async () => new Response(null, { status: 404 }),
    api: { getSession: async () => null },
    $context: Promise.resolve({ baseURL: PUBLIC_ORIGIN, getPlugin: () => undefined }),
    options: {},
  } as unknown as NonNullable<ApiAppDeps["auth"]>["auth"];
  return {
    auth: instance,
    resolve: async () => instance,
    snapshot: async () => ({}) as never,
    builds: () => 1,
  };
}

let signer: TokenSigner;
let app: ReturnType<typeof createApiApp>;
const seen: Response[] = [];

const fetchApp = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const response = await app.fetch(new Request(`${PUBLIC_ORIGIN}${path}`, init));
  seen.push(response);
  return response;
};

before(async () => {
  signer = await startSigner();
  app = createApiApp({
    config: configOf(signer.jwksOrigin),
    database: databaseStub(),
    store: memoryStore().store,
    auth: authStub(),
  });
});

after(async () => {
  await signer.close();
});

test("an OPTIONS preflight answers 204 with the CORS contract before auth", async () => {
  const response = await fetchApp("/api/v1/artifacts", {
    method: "OPTIONS",
    headers: { origin: "https://docs.example.com", "access-control-request-method": "GET" },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, HEAD, PUT, POST, DELETE");
  assert.equal(response.headers.get("access-control-allow-headers"), "authorization, content-type");
  assert.equal(response.headers.get("access-control-max-age"), "600");
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
});

test("an authenticated GET carries the origin header and exposes the challenge", async () => {
  const response = await fetchApp("/api/v1/artifacts", {
    headers: { authorization: `Bearer ${signer.sign("artifacts:read")}` },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { artifacts: [] });
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.equal(response.headers.get("access-control-expose-headers"), "www-authenticate");
});

test("401, 403, 405 and 413 responses carry the origin header too", async () => {
  const unauthorized = await fetchApp("/api/v1/artifacts");
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("access-control-allow-origin"), "*");

  const forbidden = await fetchApp("/api/v1/artifacts/11111111-1111-4111-8111-111111111111/document", {
    method: "PUT",
    headers: { authorization: `Bearer ${signer.sign("artifacts:read")}` },
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get("access-control-allow-origin"), "*");

  const method = await fetchApp("/api/v1/artifacts", { method: "PATCH" });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("access-control-allow-origin"), "*");

  const tooLarge = await fetchApp("/api/v1/artifacts", {
    method: "POST",
    headers: {
      authorization: `Bearer ${signer.sign("artifacts:write")}`,
      "content-length": String(17 * 1024 * 1024 + 1),
      "content-type": "application/json",
    },
  });
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.headers.get("access-control-allow-origin"), "*");
});

test("the internal dashboard and MCP routes stay without CORS", async () => {
  const internal = await fetchApp("/api/artifacts");
  assert.equal(internal.status, 401);
  assert.equal(internal.headers.get("access-control-allow-origin"), null);

  const mcp = await fetchApp("/mcp", { method: "POST" });
  assert.equal(mcp.status, 401);
  assert.equal(mcp.headers.get("access-control-allow-origin"), null);
});

test("no response ever opts into credentials", () => {
  for (const response of seen) {
    assert.equal(response.headers.get("access-control-allow-credentials"), null);
  }
});
