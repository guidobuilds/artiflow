#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const BASE = process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787";
const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";
const OWNER = {
  name: "e2e owner",
  email: "e2e-owner@example.test",
  password: "E2e-owner-password-1",
};
const READER = {
  name: "e2e reader",
  email: "e2e-reader@example.test",
  password: "E2e-reader-password-1",
};
const RESOURCE = `${ORIGIN}/mcp`;
const MCP_ENDPOINT = `${BASE}/mcp`;
const SCOPES = "artifacts:write artifacts:read";
const RUNTIME = path.resolve(process.env.ARTIFLOW_E2E_RUNTIME ?? ".runtime");
const SEED = path.join(RUNTIME, "e2e-seed.json");
const CANVAS_ARTBOARD_HTML = (heading, body) =>
  `<!doctype html><html style="width:1280px;height:800px"><head><meta charset="utf-8"></head><body style="margin:0;width:1280px;height:800px;font:16px/1.5 system-ui"><h1 id="hero">${heading}</h1><p>${body}</p></body></html>`;

const request = (pathname, init = {}) => fetch(`${BASE}${pathname}`, { ...init, signal: AbortSignal.timeout(20_000) });

const cookieOf = (response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .find((value) => value.includes("session_token")) ?? null;

const mutation = (cookie) => ({ "content-type": "application/json", origin: ORIGIN, cookie });

const recordOf = (value) => (typeof value === "object" && value !== null ? value : {});

async function invitation(email) {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync("bun", ["run", "--silent", "user:invite", email], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error(`user:invite failed: ${result.stderr}`);
  const url = (result.stdout ?? "").trim();
  const marker = url.indexOf("#token=");
  if (marker < 0) throw new Error("the invitation carries no token fragment");
  return url.slice(marker + "#token=".length);
}

async function signIn(user) {
  const response = await request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  return response.ok ? cookieOf(response) : null;
}

async function ensureUser(user) {
  const cookie = await signIn(user);
  if (cookie) return cookie;
  const token = await invitation(user.email);
  const completion = await request("/api/auth/registration/complete", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ token, name: user.name, password: user.password }),
  });
  if (!completion.ok) throw new Error(`registration failed: ${completion.status}`);
  const retry = await signIn(user);
  if (!retry) throw new Error("the seeded account cannot sign in");
  return retry;
}

async function createArtifact(cookie, kind) {
  const response = await request("/api/artifacts/new", {
    method: "POST",
    headers: mutation(cookie),
    body: JSON.stringify({ kind }),
  });
  if (!response.ok) throw new Error(`create ${kind} failed: ${response.status}`);
  return response.json();
}

async function createDoc(cookie, title, filename, text) {
  const response = await request("/api/artifacts/import", {
    method: "POST",
    headers: mutation(cookie),
    body: JSON.stringify({ filename, title, text }),
  });
  if (!response.ok) throw new Error(`import doc failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function documentState(cookie, id) {
  const response = await request(`/api/artifacts/${id}/document`, { headers: { cookie } });
  if (!response.ok) throw new Error(`document read failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function saveScene(cookie, id, scene, seq) {
  const response = await request(`/api/artifacts/${id}/scene`, {
    method: "PUT",
    headers: mutation(cookie),
    body: JSON.stringify({ scene, expectedSeq: seq, requestId: randomUUID() }),
  });
  if (!response.ok) throw new Error(`scene save failed: ${response.status} ${await response.text()}`);
  return response.json();
}

async function addComment(cookie, id, anchor, body, revisionId) {
  const response = await request(`/api/artifacts/${id}/comments`, {
    method: "POST",
    headers: mutation(cookie),
    body: JSON.stringify({ anchor, body, expectedRevisionId: revisionId }),
  });
  if (!response.ok) throw new Error(`comment failed: ${response.status}`);
  return response.json();
}

async function rename(cookie, id, title) {
  const response = await request(`/api/artifacts/${id}/metadata`, {
    method: "PATCH",
    headers: mutation(cookie),
    body: JSON.stringify({ title }),
  });
  if (!response.ok) throw new Error(`rename failed: ${response.status}`);
}

async function ensureClient(cookie, credentials) {
  if (credentials.clientId && credentials.clientSecret && credentials.redirectUri) return;
  const redirectUri = `${ORIGIN}/oauth/callback`;
  const response = await request("/api/auth/oauth2/create-client", {
    method: "POST",
    headers: mutation(cookie),
    body: JSON.stringify({
      redirect_uris: [redirectUri],
      client_name: "E2E seed CLI",
      application_type: "native",
      token_endpoint_auth_method: "client_secret_basic",
    }),
  });
  if (!response.ok) throw new Error(`create-client failed: ${response.status}`);
  const created = await response.json();
  Object.assign(credentials, { clientId: created.client_id, clientSecret: created.client_secret, redirectUri });
}

async function accessToken(cookie, credentials) {
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: credentials.clientId,
    redirect_uri: credentials.redirectUri,
    scope: SCOPES,
    state: randomUUID(),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const authorize = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { cookie },
    redirect: "manual",
  });
  if (!authorize.ok) throw new Error(`authorize answered ${authorize.status}`);
  const authorized = await authorize.json();
  let target = recordOf(authorized).url ?? "";
  if (target.startsWith("/consent?")) {
    const consent = await request("/api/auth/oauth2/consent", {
      method: "POST",
      headers: mutation(cookie),
      body: JSON.stringify({ accept: true, oauth_query: target.slice("/consent?".length) }),
    });
    if (!consent.ok) throw new Error(`consent answered ${consent.status}`);
    const approved = await consent.json();
    target = recordOf(approved).url ?? "";
  }
  const code = URL.parse(target)?.searchParams.get("code") ?? "";
  if (code === "") throw new Error(`authorization returned no code; target=${target || "(empty)"}`);
  const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString("base64");
  const token = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: credentials.redirectUri,
      code_verifier: verifier,
    }).toString(),
  });
  if (!token.ok) throw new Error(`token answered ${token.status}`);
  const granted = await token.json();
  const issued = recordOf(granted).access_token;
  if (typeof issued !== "string" || issued === "") throw new Error("token response carried no access token");
  return issued;
}

async function commitHtmlPage(cookie, credentials, title, html) {
  await ensureClient(cookie, credentials);
  const bearer = await accessToken(cookie, credentials);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "artiflow-e2e-seed", version: "0.1.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_ENDPOINT), {
      requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    }),
  );
  try {
    const bytes = Buffer.from(html, "utf8");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const started = await client.callTool({
      name: "artifact_start_upload",
      arguments: { declaredSizeBytes: bytes.length, declaredSha256: digest, title },
    });
    const upload = JSON.parse(started.content?.find((part) => part.type === "text")?.text ?? "{}");
    if (!upload.uploadId) throw new Error(`start_upload refused: ${started.isError ? (upload.error ?? "") : ""}`);
    const chunk = await client.callTool({
      name: "artifact_put_chunk",
      arguments: { uploadId: upload.uploadId, chunkIndex: 0, contentBase64: bytes.toString("base64") },
    });
    if (chunk.isError) throw new Error(`put_chunk refused: ${chunk.content?.[0]?.text ?? ""}`);
    const committed = await client.callTool({
      name: "artifact_commit",
      arguments: { uploadId: upload.uploadId, artifactId: randomUUID(), title },
    });
    const body = JSON.parse(committed.content?.find((part) => part.type === "text")?.text ?? "{}");
    if (committed.isError || !body.artifactId) throw new Error(`commit refused: ${committed.content?.[0]?.text ?? ""}`);
    return body.artifactId;
  } finally {
    await client.close();
  }
}

async function seededTitle(entry) {
  const response = await request(`/api/artifacts/${entry.id}`, { headers: { cookie: entry.cookie } });
  if (!response.ok) return null;
  const body = await response.json();
  return recordOf(body).title ?? null;
}

async function main() {
  const cookie = await ensureUser(OWNER);
  await ensureUser(READER);
  const listed = await request("/api/artifacts", { headers: { cookie } });
  const listedBody = listed.ok ? await listed.json() : null;
  const rows = recordOf(listedBody).artifacts ?? [];
  const seed = { owner: OWNER.email, artifacts: {} };
  for (const row of rows) if (!seed.artifacts[row.title]) seed.artifacts[row.title] = row.id;

  if (!seed.artifacts["Release notes"]) {
    const doc = await createDoc(
      cookie,
      "Release notes",
      "release-notes.md",
      "# Release notes\n\nThe first paragraph seeds an e2e comment.\n",
    );
    const read = await documentState(cookie, doc.artifactId);
    const findParagraph = (node) => {
      if (typeof node !== "object" || node === null) return null;
      if (node.type === "paragraph") return node;
      for (const child of node.content ?? []) {
        const found = findParagraph(child);
        if (found) return found;
      }
      return null;
    };
    const paragraph = findParagraph(read.doc);
    const nodeId = paragraph?.attrs?.nodeId;
    if (typeof nodeId !== "string") throw new Error("the seeded document has no paragraph node");
    await addComment(
      cookie,
      doc.artifactId,
      {
        kind: "doc",
        tabId: "main",
        nodeId,
        targetKind: "block",
        quotedText: "The first paragraph seeds an e2e comment.",
      },
      "Seed thread from the e2e pass",
      read.revisionId ?? doc.revisionId,
    );
    seed.artifacts["Release notes"] = doc.artifactId;
  }

  if (!seed.artifacts["Scratch doc"]) {
    const scratch = await createDoc(
      cookie,
      "Scratch doc",
      "scratch-doc.md",
      "# Scratch doc\n\nA disposable paragraph the collab e2e types over.\n",
    );
    seed.artifacts["Scratch doc"] = scratch.artifactId;
  }

  if (!seed.artifacts["Status page"]) {
    const page = await createDoc(
      cookie,
      "Status page",
      "status-page.md",
      "# Status page\n\nA structured document the viewer e2e reads.\n",
    );
    seed.artifacts["Status page"] = page.artifactId;
  }

  if (!seed.artifacts["Canvas boards"]) {
    const canvas = await createArtifact(cookie, "canvas");
    const pageId = randomUUID();
    const first = randomUUID();
    const second = randomUUID();
    const scene = {
      formatVersion: 2,
      pages: [{ id: pageId, name: "Page 1" }],
      frames: [
        {
          id: first,
          name: "Artboard 1",
          x: 0,
          y: 0,
          w: 1280,
          h: 800,
          page: pageId,
          html: CANVAS_ARTBOARD_HTML("Board one", "First seeded artboard."),
          mode: "fixed",
        },
        {
          id: second,
          name: "Artboard 2",
          x: 1380,
          y: 0,
          w: 1280,
          h: 800,
          page: pageId,
          html: CANVAS_ARTBOARD_HTML("Board two", "Second seeded artboard."),
          mode: "fixed",
        },
      ],
      nodes: [
        {
          id: "note-seed-1",
          type: "text",
          text: "A sticky note from the seed pass.",
          x: 0,
          y: 900,
          w: 240,
          h: 120,
          annotation: { kind: "note", targets: [first] },
        },
      ],
    };
    await saveScene(cookie, canvas.artifactId, scene, 0);
    await rename(cookie, canvas.artifactId, "Canvas boards");
    seed.artifacts["Canvas boards"] = canvas.artifactId;
  }

  if (!seed.artifacts["Pricing page"]) {
    const credentials = {};
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pricing page</title></head><body><main><h1 id="pricing-title">Pricing page</h1><p id="pricing-copy">A seeded HTML page the viewer e2e reads.</p><section id="pricing-plans"><h2>Plans</h2><p>Two plans with placeholder copy.</p></section></main></body></html>`;
    const id = await commitHtmlPage(cookie, credentials, "Pricing page", html);
    seed.artifacts["Pricing page"] = id;
  }

  const known = Object.entries(seed.artifacts).map(([title, id]) => ({ title, id }));
  for (const entry of known) {
    const title = await seededTitle({ id: entry.id, cookie });
    if (title !== entry.title) throw new Error(`the seeded artifact ${entry.id} is titled ${title}`);
  }

  mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  writeFileSync(SEED, `${JSON.stringify(seed, null, 2)}\n`, { mode: 0o600 });
  const exported = Object.entries(seed.artifacts)
    .map(([title, id]) => `ARTIFLOW_E2E_${title.toUpperCase().replaceAll(" ", "_")}=${id}`)
    .join("\n");
  writeFileSync(path.join(RUNTIME, "e2e-ids.env"), `${exported}\n`, { mode: 0o600 });
  console.log(`seeded: ${JSON.stringify(seed.artifacts)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
