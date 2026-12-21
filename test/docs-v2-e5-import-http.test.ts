import assert from "node:assert/strict";
import test from "node:test";

import { Hono } from "hono";

import {
  createManualArtifactsApp,
  type ManualArtifactsOptions,
  type ManualArtifactWriteInput,
} from "../apps/api/src/routes/manual-artifacts.ts";
import type { DocV2State } from "@artiflow/domain/doc-v2";
import { renderDocV2PlainText } from "@artiflow/domain/doc-v2-export";
import { DOCUMENT_IMPORT_MAX_BYTES } from "@artiflow/domain/document-import";

const ORIGIN = "http://localhost";
const SESSION = { "content-type": "application/json", origin: ORIGIN };

const auth = (userId: string | null): ManualArtifactsOptions["auth"] =>
  ({
    api: {
      getSession: async () => (userId === null ? null : { user: { id: userId }, session: { id: "session-one" } }),
    },
  }) as unknown as ManualArtifactsOptions["auth"];

const harness = (
  options: {
    userId?: string | null;
    withV2?: boolean;
    v2Result?: ManualArtifactsOptions["docV2Writer"] extends undefined
      ? never
      : Awaited<ReturnType<NonNullable<ManualArtifactsOptions["docV2Writer"]>>>;
  } = {},
) => {
  const v1Calls: ManualArtifactWriteInput[] = [];
  const v2Calls: { ownerId: string; title: string; state?: DocV2State }[] = [];
  const writer = async (input: ManualArtifactWriteInput) => {
    v1Calls.push(input);
    return { ok: true as const, artifactId: "artifact-v1", revisionId: "revision-v1" };
  };
  const app = new Hono();
  app.route(
    "/",
    createManualArtifactsApp({
      auth: auth(options.userId === undefined ? "owner-1" : options.userId),
      publicOrigin: ORIGIN,
      writer,
      ...(options.withV2 === true
        ? {
            docV2Writer: async (input: { ownerId: string; title: string; state?: DocV2State }) => {
              v2Calls.push(input);
              return (
                options.v2Result ?? {
                  ok: true as const,
                  artifactId: "artifact-v2",
                  revisionId: "revision-v2",
                  formatVersion: 2,
                }
              );
            },
          }
        : {}),
    }),
  );
  const request = async (body: unknown, headers: Record<string, string> = SESSION) => {
    const response = await app.request("/api/artifacts/import", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed, text };
  };
  return { request, v1Calls, v2Calls };
};

test("import requires a session, same origin and JSON content", async () => {
  const anonymous = harness({ userId: null });
  assert.equal((await anonymous.request({ filename: "a.md", text: "# Hola\n" })).status, 401);
  const foreign = harness();
  assert.equal(
    (await foreign.request({ filename: "a.md", text: "# Hola\n" }, { ...SESSION, origin: "http://127.0.0.1:1" }))
      .status,
    403,
  );
  assert.equal(
    (await foreign.request({ filename: "a.md", text: "# Hola\n" }, { origin: ORIGIN, "content-type": "text/plain" }))
      .status,
    415,
  );
  assert.equal(foreign.v1Calls.length, 0);
});

test("v1 import writes Markdown with a title derived from the filename", async () => {
  const { request, v1Calls } = harness();
  const response = await request({
    filename: "Informe anual.md",
    text: "# Hola\n\nVer [docs](https://example.com).\n",
  });
  assert.equal(response.status, 201);
  assert.deepEqual(response.body, {
    artifactId: "artifact-v1",
    kind: "markdown",
    title: "Informe anual",
    revisionId: "revision-v1",
    format: "markdown",
  });
  assert.equal(v1Calls.length, 1);
  assert.equal(v1Calls[0]?.kind, "markdown");
  assert.equal(new TextDecoder().decode(v1Calls[0]?.bytes), "# Hola\n\nVer [docs](https://example.com).\n");
});

test("v2 import hands a sanitized Doc v2 state to the v2 writer for HTML and CSV", async () => {
  const html = harness({ withV2: true });
  const htmlResponse = await html.request({
    filename: "pagina.html",
    text: '<h1>Hola 漢字</h1><script>alert(1)</script><p onclick="x">Texto <a href="javascript:alert(2)">malo</a></p><table><tr><th>A</th></tr><tr><td>1</td></tr></table>',
  });
  assert.equal(htmlResponse.status, 201);
  assert.equal((htmlResponse.body as Record<string, unknown>).formatVersion, 2);
  assert.equal((htmlResponse.body as Record<string, unknown>).format, "html");
  const htmlState = html.v2Calls[0]?.state;
  assert.ok(htmlState);
  const htmlText = renderDocV2PlainText(htmlState);
  assert.ok(htmlText.includes("Hola 漢字"));
  assert.ok(htmlText.includes("Texto malo"));
  assert.ok(htmlText.includes("A"));
  assert.equal(htmlText.includes("alert(1)"), false);
  assert.equal(htmlText.includes("javascript:"), false);

  const csv = harness({ withV2: true });
  const csvResponse = await csv.request({
    filename: "datos.csv",
    title: "Datos importados",
    text: 'Nombre,Importe\n"Árbol, alto","1,50 €"\nHan|zo,漢字\n',
  });
  assert.equal(csvResponse.status, 201);
  const csvState = csv.v2Calls[0]?.state;
  assert.ok(csvState);
  assert.equal(
    csvState.doc.content.some((node) => node.type === "table"),
    true,
  );
  const csvText = renderDocV2PlainText(csvState);
  assert.ok(csvText.includes("Nombre | Importe"));
  assert.ok(csvText.includes("Árbol, alto | 1,50 €"));
  assert.ok(csvText.includes("Han|zo | 漢字"));
});

test("import refuses deferred DOCX/PDF, limits, malformed CSV and unsafe titles", async () => {
  const { request, v1Calls, v2Calls } = harness();
  for (const filename of ["contrato.docx", "contrato.pdf"]) {
    const deferred = await request({ filename, text: "contenido" });
    assert.equal(deferred.status, 400);
    assert.equal((deferred.body as Record<string, unknown>).error, "import_format_unsupported");
    assert.equal((deferred.body as Record<string, unknown>).deferred, true);
  }
  const tooLarge = await request({ filename: "a.txt", text: "x".repeat(DOCUMENT_IMPORT_MAX_BYTES + 1) });
  assert.equal(tooLarge.status, 413);
  assert.equal((tooLarge.body as Record<string, unknown>).maxBytes, DOCUMENT_IMPORT_MAX_BYTES);
  const ragged = await request({ filename: "a.csv", text: "a,b\n1\n" });
  assert.equal(ragged.status, 400);
  assert.equal((ragged.body as Record<string, unknown>).error, "csv_invalid_shape");
  const empty = await request({ filename: "a.txt", text: "   " });
  assert.equal(empty.status, 400);
  assert.equal((empty.body as Record<string, unknown>).error, "import_empty");
  const longTitle = await request({ filename: "a.txt", text: "hola", title: "x".repeat(201) });
  assert.equal(longTitle.status, 400);
  assert.equal((longTitle.body as Record<string, unknown>).error, "title_too_long");
  const invalidDoc = await request({ filename: "a.md", text: "# Title ![alt](https://example.com/a.png)" });
  assert.equal(invalidDoc.status, 400, "an unrepresentable imported document is a client error");
  assert.equal((invalidDoc.body as Record<string, unknown>).error, "doc_invalid");
  const invalid = await request({ filename: "a.bin", text: "hola" });
  assert.equal(invalid.status, 400);
  assert.equal((invalid.body as Record<string, unknown>).error, "import_format_required");
  assert.equal(v1Calls.length, 0);
  assert.equal(v2Calls.length, 0);
});

test("import surfaces writer failures without presenting a created artifact", async () => {
  const { request } = harness({
    withV2: true,
    v2Result: { ok: false, kind: "too_large", reason: "payload_exceeds_artifact_cap" },
  });
  const failed = await request({ filename: "a.txt", text: "hola" });
  assert.equal(failed.status, 413);
  assert.deepEqual(failed.body, { error: "too_large" });
});
