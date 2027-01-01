import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { ArtiflowAuth, type SavedAuth } from "@artiflow/plugin-core/auth";
import { ArtifactRefusal, createArtifactApi } from "@artiflow/plugin-core/core";
import { createViewerRpc } from "../plugins/opencode/src/viewer-rpc.ts";

const base = "https://artifacts.example";
const sdkKey = `sdk-auth:${createHash("sha256").update(base).digest("base64url")}`;
const unsupportedMessage =
  "This Artiflow instance does not support the embedded viewer. Update the instance or open the artifact in the browser.";

const saved = (access: string, refresh?: string): SavedAuth => ({
  client: { client_id: "client" },
  tokens: { access_token: access, ...(refresh === undefined ? {} : { refresh_token: refresh }) },
});

const storage = (initial: Record<string, unknown> = {}) => {
  const writes: { key: string; value: SavedAuth }[] = [];
  const values = new Map(Object.entries(initial));
  return {
    writes,
    async get(key: string) {
      return values.get(key);
    },
    async set(key: string, value: SavedAuth) {
      writes.push({ key, value });
      values.set(key, value);
    },
  };
};

const noConsent = async () => {
  assert.fail("viewer RPC must not open consent");
};

const rpcFor = (request: typeof fetch, initial: Record<string, unknown> = { [sdkKey]: saved("access-token") }) => {
  const store = storage(initial);
  const auth = new ArtiflowAuth(base, store, request, noConsent);
  return { viewer: createViewerRpc({ base, auth }), store, auth };
};

const failRequest =
  (reason: string): typeof fetch =>
  async () => {
    assert.fail(reason);
  };

test("embedUrl exchanges a bootstrap code into the OpenCode embed URL", async () => {
  const artifactId = randomUUID();
  const code = "A".repeat(43);
  const calls: { url: string; init?: RequestInit }[] = [];
  const { viewer } = rpcFor(async (url, init) => {
    calls.push({ url: String(url), init });
    assert.equal(String(url), `${base}/api/viewer/bootstrap`);
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
    return Response.json({ code });
  });
  assert.deepEqual(await viewer.embedUrl({ artifactId }), {
    url: `${base}/api/viewer/exchange#code=${code}&artifactId=${artifactId}`,
  });
  assert.equal(calls.length, 1);
});

test("embedUrl rejects a bad artifact id without any network", async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    return Response.json({ code: "A".repeat(43) });
  };
  const { viewer } = rpcFor(request);
  for (const artifactId of ["", "not-a-uuid", `${randomUUID()}x`]) {
    assert.deepEqual(await viewer.embedUrl({ artifactId }), {
      error: "unavailable",
      message: "Invalid artifact id.",
    });
  }
  assert.equal(calls, 0);
});

test("embedUrl answers login without a credential and without network", async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    return Response.json({ code: "A".repeat(43) });
  };
  const { viewer } = rpcFor(request, {});
  assert.deepEqual(await viewer.embedUrl({ artifactId: randomUUID() }), { error: "login" });
  assert.equal(calls, 0);
});

test("embedUrl maps 404 and 405 bootstrap answers to viewer_unsupported", async () => {
  for (const status of [404, 405]) {
    const { viewer } = rpcFor(async () => new Response(JSON.stringify({ error: "method_not_allowed" }), { status }));
    assert.deepEqual(await viewer.embedUrl({ artifactId: randomUUID() }), {
      error: "unavailable",
      message: unsupportedMessage,
    });
  }
});

test("embedUrl maps an invalid code and other failures without rejecting", async () => {
  for (const code of ["short", "A".repeat(42), `${"A".repeat(43)}!`]) {
    const { viewer } = rpcFor(async () => Response.json({ code }));
    assert.deepEqual(await viewer.embedUrl({ artifactId: randomUUID() }), {
      error: "unavailable",
      message: "the instance answered a body this plugin cannot read",
    });
  }
  const refused = rpcFor(async () => new Response(JSON.stringify({ error: "insufficient_scope" }), { status: 403 }));
  assert.deepEqual(await refused.viewer.embedUrl({ artifactId: randomUUID() }), {
    error: "unavailable",
    message: "the connection has not authorized a scope this tool needs",
  });
  const network = rpcFor(async () => {
    throw new Error("network down");
  });
  assert.deepEqual(await network.viewer.embedUrl({ artifactId: randomUUID() }), {
    error: "unavailable",
    message: "Artiflow could not prepare the embedded viewer.",
  });
});

test("embedUrl refreshes an expired token and retries bootstrap", async () => {
  const artifactId = randomUUID();
  const code = "B".repeat(43);
  const store = storage({ [sdkKey]: saved("expired-token", "refresh-token") });
  let refreshes = 0;
  let bootstraps = 0;
  const auth = new ArtiflowAuth(
    base,
    store,
    async (url, init) => {
      if (url === `${base}/api/auth/oauth2/token`) {
        refreshes++;
        return Response.json({ access_token: "fresh-token", refresh_token: "rotated" });
      }
      assert.equal(String(url), `${base}/api/viewer/bootstrap`);
      bootstraps++;
      const authorization = new Headers(init?.headers).get("authorization");
      if (authorization === "Bearer expired-token") return new Response(null, { status: 401 });
      assert.equal(authorization, "Bearer fresh-token");
      return Response.json({ code });
    },
    noConsent,
  );
  const viewer = createViewerRpc({ base, auth });
  assert.deepEqual(await viewer.embedUrl({ artifactId }), {
    url: `${base}/api/viewer/exchange#code=${code}&artifactId=${artifactId}`,
  });
  assert.equal(refreshes, 1);
  assert.equal(bootstraps, 2);
  assert.deepEqual(store.writes, [{ key: sdkKey, value: saved("fresh-token", "rotated") }]);
});

const detail = (artifactId: string, title: string | null = "Demo") => ({
  id: artifactId,
  title,
  kind: "doc",
  createdAt: "2027-01-01T00:00:00.000Z",
  updatedAt: "2027-01-01T00:00:00.000Z",
  observedSizeBytes: 12,
  revision: { id: "rev-1", revisionNumber: 2, sha256: "a".repeat(64), sizeBytes: 12 },
});

test("metadata returns the artifact metadata with and without a title", async () => {
  const artifactId = randomUUID();
  const seen: string[] = [];
  const { viewer } = rpcFor(async (url, init) => {
    seen.push(String(url));
    assert.equal(init?.method, "GET");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer access-token");
    return Response.json(detail(artifactId));
  });
  assert.deepEqual(await viewer.metadata({ artifactId }), {
    metadata: {
      artifactId,
      revisionId: "rev-1",
      revisionNumber: 2,
      kind: "doc",
      sha256: "a".repeat(64),
      sizeBytes: 12,
      title: "Demo",
    },
  });
  assert.deepEqual(seen, [`${base}/api/v1/artifacts/${artifactId}`]);
  const untitled = rpcFor(async () => Response.json(detail(artifactId, null)));
  const withoutTitle = await untitled.viewer.metadata({ artifactId });
  assert.deepEqual(withoutTitle, {
    metadata: {
      artifactId,
      revisionId: "rev-1",
      revisionNumber: 2,
      kind: "doc",
      sha256: "a".repeat(64),
      sizeBytes: 12,
    },
  });
  assert.equal(Object.hasOwn((withoutTitle as { metadata: object }).metadata, "title"), false);
});

test("metadata answers login without a credential and without network", async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    return Response.json(detail(randomUUID()));
  };
  const { viewer } = rpcFor(request, {});
  assert.deepEqual(await viewer.metadata({ artifactId: randomUUID() }), { error: "login" });
  assert.equal(calls, 0);
});

test("metadata maps 404 and 403 refusals to missing and denied", async () => {
  for (const error of ["not_found", "gone"]) {
    const { viewer } = rpcFor(async () => new Response(JSON.stringify({ error }), { status: 404 }));
    assert.deepEqual(await viewer.metadata({ artifactId: randomUUID() }), { error: "missing" });
  }
  for (const error of ["forbidden", "insufficient_scope"]) {
    const { viewer } = rpcFor(async () => new Response(JSON.stringify({ error }), { status: 403 }));
    assert.deepEqual(await viewer.metadata({ artifactId: randomUUID() }), { error: "denied" });
  }
});

test("metadata answers unavailable for other failures without rejecting", async () => {
  const server = rpcFor(async () => new Response(JSON.stringify({ error: "internal_error" }), { status: 500 }));
  assert.deepEqual(await server.viewer.metadata({ artifactId: randomUUID() }), { error: "unavailable" });
  const network = rpcFor(async () => {
    throw new Error("network down");
  });
  assert.deepEqual(await network.viewer.metadata({ artifactId: randomUUID() }), { error: "unavailable" });
  const malformed = rpcFor(async () => Response.json({ ...detail(randomUUID()), revision: null }));
  assert.deepEqual(await malformed.viewer.metadata({ artifactId: randomUUID() }), { error: "unavailable" });
});

test("viewerCode posts to the bootstrap endpoint with the token and signal", async () => {
  const code = "D".repeat(43);
  const controller = new AbortController();
  const api = createArtifactApi({
    base,
    token: "secret-access-token",
    signal: controller.signal,
    request: async (url, init) => {
      assert.equal(String(url), `${base}/api/viewer/bootstrap`);
      assert.equal(init?.method, "POST");
      assert.equal(init?.signal, controller.signal);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer secret-access-token");
      return Response.json({ code });
    },
  });
  assert.equal(await api.viewerCode(), code);
});

test("viewerCode refuses unsupported instances and malformed answers without leaking secrets", async () => {
  for (const status of [404, 405]) {
    const api = createArtifactApi({
      base,
      token: "secret-access-token",
      request: async () => new Response(null, { status }),
    });
    await assert.rejects(api.viewerCode(), (error: unknown) => {
      assert.ok(error instanceof ArtifactRefusal);
      assert.deepEqual(error.body, { error: "viewer_unsupported", message: unsupportedMessage });
      assert.equal(error.message, unsupportedMessage);
      assert.equal(error.message.includes("secret-access-token"), false);
      return true;
    });
  }
  const invalidCode = "secret-code-value!";
  const api = createArtifactApi({
    base,
    token: "secret-access-token",
    request: async () => Response.json({ code: invalidCode }),
  });
  await assert.rejects(api.viewerCode(), (error: unknown) => {
    assert.ok(error instanceof ArtifactRefusal);
    assert.equal(error.body.error, "unreadable_response");
    assert.equal(error.message.includes(invalidCode), false);
    assert.equal(error.message.includes("secret-access-token"), false);
    return true;
  });
});

test("no viewer RPC answer contains the access token", async () => {
  const access = "super-secret-access-token-value";
  const artifactId = randomUUID();
  const answers: unknown[] = [];
  const success = rpcFor(
    async (url) => {
      if (String(url) === `${base}/api/viewer/bootstrap`) return Response.json({ code: "E".repeat(43) });
      return Response.json(detail(artifactId));
    },
    { [sdkKey]: saved(access) },
  );
  answers.push(await success.viewer.embedUrl({ artifactId }));
  answers.push(await success.viewer.metadata({ artifactId }));
  const denied = rpcFor(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }), {
    [sdkKey]: saved(access),
  });
  answers.push(await denied.viewer.embedUrl({ artifactId }));
  answers.push(await denied.viewer.metadata({ artifactId }));
  const missing = rpcFor(async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }), {
    [sdkKey]: saved(access),
  });
  answers.push(await missing.viewer.embedUrl({ artifactId }));
  answers.push(await missing.viewer.metadata({ artifactId }));
  const offline = rpcFor(failRequest("offline"), { [sdkKey]: saved(access) });
  answers.push(await offline.viewer.metadata({ artifactId }));
  for (const answer of answers)
    assert.equal(JSON.stringify(answer).includes(access), false, `answer leaked the token: ${JSON.stringify(answer)}`);
});
