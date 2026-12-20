import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { validateDocV2State } from "@artiflow/domain/doc-v2";
import { diffDocV2States } from "@artiflow/domain/doc-v2-editor";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { drizzleDocumentStore } from "../apps/api/src/adapters/postgres/documents-store.ts";
import { postgresDocV2Store } from "../apps/api/src/adapters/postgres/doc-v2-store.ts";
import { createPrintClient } from "../apps/api/src/adapters/print/client.ts";
import { createRooms, type Rooms } from "../apps/api/src/collab/rooms.ts";
import { wrapDocV2PersistenceMetadata } from "../apps/api/src/domain/documents/doc-v2-tool-transport.ts";
import { persistDocV2DocumentBatch } from "../apps/api/src/domain/documents/doc-v2-persistence.ts";
import { publicResource } from "../apps/api/src/oauth.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import { createPkce } from "./helpers/oauth.ts";
import { inspectPdf } from "./helpers/pdf-inspect.ts";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
};

const startPrintService = async (): Promise<{ socketPath: string; stop: () => Promise<void> }> => {
  const directory = mkdtempSync(join(tmpdir(), "artiflow-pdf-joint-"));
  const socketPath = join(directory, "print.sock");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: process.env.LANG,
    ARTIFLOW_PRINT_SOCKET: socketPath,
  };
  const child: ChildProcess = spawn(process.execPath, ["apps/api/src/adapters/print/service.ts"], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`print service exited ${child.exitCode}: ${output}`);
    if (existsSync(socketPath) && output.includes("print service: ready")) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!existsSync(socketPath)) throw new Error(`print service did not start: ${output}`);
  return {
    socketPath,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            resolve();
          }, 5_000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      rmSync(directory, { recursive: true, force: true });
    },
  };
};

const earnToken = async (input: {
  baseUrl: string;
  origin: string;
  cookie: string;
  scope: string;
  resource: string;
}): Promise<string> => {
  const redirectUri = `${input.origin}/oauth/callback`;
  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${input.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
  const registration = await request("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "pdf joint check",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [input.resource],
    }),
  });
  assert.equal(registration.status, 201);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const pkce = createPkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: input.scope,
    resource: input.resource,
    state: randomUUID(),
    code_challenge: pkce.challenge,
    code_challenge_method: "S256",
  });
  const authorized = await request(`/api/auth/oauth2/authorize?${params}`, {
    headers: { cookie: input.cookie },
    redirect: "manual",
  });
  assert.equal(authorized.status, 200);
  const { url } = (await authorized.json()) as { url: string };
  const consent = await request("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "content-type": "application/json", origin: input.origin, cookie: input.cookie },
    body: JSON.stringify({ accept: true, oauth_query: url.slice("/consent?".length) }),
  });
  assert.equal(consent.status, 200);
  const callback = (await consent.json()) as { url: string };
  const code = new URL(callback.url).searchParams.get("code") ?? "";
  const exchanged = await request("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code,
      code_verifier: pkce.verifier,
      resource: input.resource,
    }).toString(),
  });
  assert.equal(exchanged.status, 200);
  return ((await exchanged.json()) as { access_token: string }).access_token;
};

const callMcp = async (
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    result?: { isError?: boolean; content?: { type?: string; text?: string }[] };
    error?: { message?: string };
  };
  assert.ok(body.result, `MCP call failed: ${body.error?.message ?? "no result"}`);
  return JSON.parse(body.result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
};

test(
  "PDF export of edited and MCP-generated Docs stays faithful and isolates pending reservations and private notes for readers and public links",
  { skip: READY ? false : "env missing", timeout: 120_000 },
  async () => {
    const apiPort = await freePort();
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    const origin = `http://127.0.0.1:${await freePort()}`;
    const baseConfig = loadConfig(process.env);
    const config: AppConfig = {
      ...baseConfig,
      apiHost: "127.0.0.1",
      apiPort,
      publicOrigin: origin,
      internalOrigin: apiUrl,
      docV2NewDocs: true,
    };
    const workspace = memoryStore();
    const rawUrl = new URL(DATABASE_URL);
    const admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
    const databaseName = `artiflow_pdf_joint_${randomUUID().replaceAll("-", "")}`;
    await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
    const databaseUrl = new URL(rawUrl.toString());
    databaseUrl.pathname = `/${databaseName}`;
    const database: Database = createDatabase(databaseUrl.toString());
    const printService = await startPrintService();
    let server: ReturnType<typeof serve> | null = null;
    let rooms: Rooms | null = null;
    try {
      await migrate(drizzle(database.pool), { migrationsFolder: MIGRATIONS });
      const documents = drizzleDocumentStore(database);
      rooms = createRooms({
        store: documents,
        artifactStore: workspace.store,
        docV2Persistence: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
        debounceMs: 20,
        log: () => undefined,
      });
      const holder = createAuthHolder({ config, database });
      const app = createApiApp({
        config,
        database,
        store: workspace.store,
        auth: holder,
        docV2Rooms: rooms,
        printClient: createPrintClient({ socketPath: printService.socketPath }),
      });
      server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
        const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
        started.once("error", reject);
      });
      await waitForHttp(`${apiUrl}/api/health`);
      const owner = await seedTrustedAccount(database, { name: "PDF Joint Owner" });
      const reader = await seedTrustedAccount(database, { name: "PDF Joint Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, origin, owner);
      const readerCookie = await signInTrustedAccount(apiUrl, origin, reader);

      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: origin }),
      });

      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Informe MCP",
        kind: "markdown",
        outline: [{ label: "Resumen" }, { label: "Pendiente privado" }],
        idempotencyKey: `pdf-joint-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, 2);
      await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `pdf-joint-intent-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA-MCP", reservationId: reservations[1]!.id } },
      });
      const draftRow = async (id: string) => {
        const rows = await database.pool.query<{ seq: number; state: Record<string, unknown> }>(
          `select seq, state from "documentDrafts" where "artifactId" = $1 and "tabId" = 'main'`,
          [id],
        );
        return rows.rows[0]!;
      };
      const beforeDelivery = await draftRow(artifactId);
      const delivered = await callMcp(apiUrl, mcpToken, "document_v2_apply", {
        artifactId,
        baseSeq: beforeDelivery.seq,
        idempotencyKey: `pdf-joint-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: reservations[0]!.id },
            markdown: "Contenido entregado MCP.\n",
          },
        ],
        generation: { sessionId },
      });
      assert.equal(delivered.replayed, false);
      const deliveredDraft = await draftRow(artifactId);
      const validatedDraft = validateDocV2State(deliveredDraft.state);
      assert.equal(validatedDraft.ok, true, JSON.stringify(validatedDraft));
      if (!validatedDraft.ok) throw new Error("invalid delivered draft");
      const deliveredNode = validatedDraft.value.doc.content.find((node) => node.attrs.nodeId === reservations[0]!.id);
      assert.ok(deliveredNode !== undefined);
      if (deliveredNode.type !== "paragraph") throw new Error("delivered node must be a paragraph");
      const splitNodeId = `n_${"7".repeat(32)}`;
      const splitNode = JSON.parse(JSON.stringify(deliveredNode)) as typeof deliveredNode;
      splitNode.attrs.nodeId = splitNodeId;
      const emptyTopNode = JSON.parse(JSON.stringify(deliveredNode)) as typeof deliveredNode;
      emptyTopNode.content = [];
      const splitContent = validatedDraft.value.doc.content.flatMap((node) =>
        node === deliveredNode ? [emptyTopNode, splitNode] : [node],
      );
      const checkedTarget = validateDocV2State({
        formatVersion: 2,
        kind: "doc",
        doc: { type: "doc", attrs: { schemaVersion: 1 }, content: splitContent },
      });
      assert.equal(checkedTarget.ok, true, JSON.stringify(checkedTarget));
      if (!checkedTarget.ok) throw new Error("invalid split target");
      const splitDiff = diffDocV2States(validatedDraft.value, checkedTarget.value, { tabId: "main" });
      assert.equal(splitDiff.ok, true, splitDiff.ok ? "" : `${splitDiff.reason} ${splitDiff.detail ?? ""}`);
      if (!splitDiff.ok) throw new Error("split diff failed");
      const persistSplit = (operations: Parameters<typeof persistDocV2DocumentBatch>[0]["operations"]) =>
        persistDocV2DocumentBatch({
          store: wrapDocV2PersistenceMetadata(postgresDocV2Store(database)),
          artifactId,
          requestKey: `pdf-joint-split-${randomUUID()}`,
          actor: {
            authorId: owner.userId,
            authorKind: "person",
            surface: "web",
            sessionId: "pdf-joint-web",
            incarnation: "pdf-joint-web-1",
            scopes: ["artifacts:read", "artifacts:write"],
          },
          operations,
        });
      const splitPersisted = await persistSplit([
        { kind: "tab_batch", tabId: "main", baseSeq: deliveredDraft.seq, operations: splitDiff.operations },
      ]);
      assert.equal(splitPersisted.ok, true, JSON.stringify(splitPersisted));
      const splitDraft = await draftRow(artifactId);
      const typePersisted = await persistSplit([
        {
          kind: "tab_batch",
          tabId: "main",
          baseSeq: splitDraft.seq,
          operations: [
            {
              op: "replace_range",
              target: { nodeId: reservations[0]!.id },
              start: 0,
              end: 0,
              content: [{ type: "text", text: "NUEVO INICIO PRIVADO" }],
            },
          ],
        },
      ]);
      assert.equal(typePersisted.ok, true, JSON.stringify(typePersisted));
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, reader.userId, owner.userId],
      );

      const newDoc = await fetch(`${apiUrl}/api/artifacts/new`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie: ownerCookie },
        body: JSON.stringify({ kind: "markdown" }),
      });
      assert.equal(newDoc.status, 201);
      const editedId = ((await newDoc.json()) as { artifactId: string }).artifactId;
      const editedDraft = await draftRow(editedId);
      const heading = (editedDraft.state as { doc: { content: { attrs: { nodeId: string } }[] } }).doc.content[0]!;
      const persisted = await persistDocV2DocumentBatch({
        store: postgresDocV2Store(database),
        artifactId: editedId,
        requestKey: `pdf-joint-edit-${randomUUID()}`,
        actor: {
          authorId: owner.userId,
          authorKind: "person",
          surface: "web",
          sessionId: "pdf-joint-web",
          incarnation: "pdf-joint-web-1",
        },
        operations: [
          {
            kind: "tab_batch",
            tabId: "main",
            baseSeq: editedDraft.seq,
            operations: [
              {
                op: "replace_range",
                target: { nodeId: heading.attrs.nodeId },
                start: 0,
                end: "Untitled document".length,
                content: [{ type: "text", text: "Documento editado a mano" }],
              },
              {
                op: "insert_nodes",
                parent: "doc",
                index: 2,
                nodes: [
                  {
                    type: "paragraph",
                    attrs: { nodeId: `n_${"2".repeat(32)}` },
                    content: [{ type: "text", text: "Párrafo editado con acentos y 漢字." }],
                  },
                ],
              },
            ],
          },
        ],
      });
      assert.equal(persisted.ok, true, JSON.stringify(persisted));
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [editedId, reader.userId, owner.userId],
      );
      const renamedEdited = await fetch(`${apiUrl}/api/artifacts/${editedId}/metadata`, {
        method: "PATCH",
        headers: { "content-type": "application/json", origin, cookie: ownerCookie },
        body: JSON.stringify({ title: "Documento editado" }),
      });
      assert.equal(renamedEdited.status, 200);

      const fetchBytes = async (path: string, cookie?: string) => {
        const response = await fetch(`${apiUrl}${path}`, {
          headers: cookie === undefined ? {} : { cookie },
          signal: AbortSignal.timeout(30_000),
        });
        return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
      };
      const pdfTextOf = async (path: string, cookie?: string) => {
        const { response, bytes } = await fetchBytes(path, cookie);
        assert.equal(response.status, 200, `${path} status ${response.status}`);
        assert.equal(Buffer.from(bytes.subarray(0, 4)).toString("latin1"), "%PDF");
        const inspected = await inspectPdf(bytes);
        return { text: inspected.pages.join("\n"), pages: inspected.pageCount, bytes: bytes.length };
      };

      const ownerGenPdf = await pdfTextOf(`/api/artifacts/${artifactId}/export?format=pdf`, ownerCookie);
      const readerGenPdf = await pdfTextOf(`/api/artifacts/${artifactId}/export?format=pdf`, readerCookie);
      const ownerEditedPdf = await pdfTextOf(`/api/artifacts/${editedId}/export?format=pdf`, ownerCookie);
      const readerEditedPdf = await pdfTextOf(`/api/artifacts/${editedId}/export?format=pdf`, readerCookie);
      assert.equal(readerGenPdf.text.includes("Contenido entregado MCP."), true);
      assert.equal(
        readerGenPdf.text.includes("Pendiente privado"),
        false,
        "reader PDF hides pending reservation label",
      );
      assert.equal(readerGenPdf.text.includes("[!pending]"), false, "reader PDF hides raw pending marker");
      assert.equal(readerGenPdf.text.includes("NOTA-PRIVADA-MCP"), false);
      assert.equal(ownerGenPdf.text.includes("Contenido entregado MCP."), true);
      assert.equal(ownerGenPdf.text.includes("NOTA-PRIVADA-MCP"), false, "private generation notes never enter PDF");
      const readerGenHtml = await fetch(`${apiUrl}/api/artifacts/${artifactId}/export?format=html`, {
        headers: { cookie: readerCookie },
        signal: AbortSignal.timeout(20_000),
      });
      assert.equal(readerGenHtml.status, 200);
      const readerHtmlText = await readerGenHtml.text();
      assert.equal(readerHtmlText.includes("Contenido entregado MCP."), true);
      assert.equal(readerHtmlText.includes("Pendiente privado"), false, "reader HTML hides pending reservation label");
      assert.equal(readerHtmlText.includes("NOTA-PRIVADA-MCP"), false, "reader HTML hides private notes");
      assert.equal(ownerEditedPdf.text.includes("Documento editado a mano"), true);
      assert.equal(ownerEditedPdf.text.includes("Párrafo editado con acentos y"), true, ownerEditedPdf.text);
      assert.equal(ownerEditedPdf.text.includes("漢字"), true, ownerEditedPdf.text);
      assert.equal(readerEditedPdf.text.includes("Documento editado a mano"), true);

      const createdLink = await fetch(`${apiUrl}/api/artifacts/${artifactId}/links`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie: ownerCookie },
        body: JSON.stringify({ downloads: true }),
      });
      assert.equal(createdLink.status, 201);
      const genLink = (await createdLink.json()) as { token: string };
      const publicGenPdf = await pdfTextOf(`/api/share/${genLink.token}/export?format=pdf`);
      assert.equal(publicGenPdf.text.includes("Contenido entregado MCP."), true);
      assert.equal(publicGenPdf.text.includes("NUEVO INICIO PRIVADO"), false, "public link PDF hides new start line");
      assert.equal(publicGenPdf.text.includes("Pendiente privado"), false, "public link PDF hides pending reservation");
      assert.equal(publicGenPdf.text.includes("[!pending]"), false);
      assert.equal(publicGenPdf.text.includes("NOTA-PRIVADA-MCP"), false);

      const editedLink = await fetch(`${apiUrl}/api/artifacts/${editedId}/links`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, cookie: ownerCookie },
        body: JSON.stringify({ downloads: true }),
      });
      assert.equal(editedLink.status, 201);
      const editedToken = ((await editedLink.json()) as { token: string }).token;
      const publicEditedPdf = await pdfTextOf(`/api/share/${editedToken}/export?format=pdf`);
      assert.equal(publicEditedPdf.text.includes("Documento editado a mano"), true);
      assert.equal(publicEditedPdf.text.includes("Párrafo editado con acentos y"), true, publicEditedPdf.text);
      assert.equal(publicEditedPdf.text.includes("漢字"), true, publicEditedPdf.text);

      console.log(
        "[pdf-joint]",
        JSON.stringify({
          ownerGen: { pages: ownerGenPdf.pages, bytes: ownerGenPdf.bytes },
          readerGen: { pages: readerGenPdf.pages, bytes: readerGenPdf.bytes },
          publicGen: { pages: publicGenPdf.pages, bytes: publicGenPdf.bytes },
          ownerEdited: { pages: ownerEditedPdf.pages, bytes: ownerEditedPdf.bytes },
          readerEdited: { pages: readerEditedPdf.pages, bytes: readerEditedPdf.bytes },
          publicEdited: { pages: publicEditedPdf.pages, bytes: publicEditedPdf.bytes },
        }),
      );
    } finally {
      await rooms?.closeAll().catch(() => undefined);
      await new Promise<void>((resolve) => {
        if (server === null) return resolve();
        server.close(() => resolve());
      });
      await database.close().catch(() => undefined);
      await admin.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
      await admin.end().catch(() => undefined);
      await printService.stop();
    }
  },
);
