import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";

import { createArtifactTools } from "../apps/api/src/mcp/artifact-tools.ts";
import { createMcpBackend } from "../apps/api/src/mcp/backend.ts";
import { handleMcpRequest } from "../apps/api/src/mcp/mount.ts";
import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";

const ORIGIN = "https://artifacts.example.com";
const MODERN = "2026-07-28";
const ACCEPT_BOTH = "application/json, text/event-stream";
const PRODUCT_SKILLS = ["creating-artifacts", "designing-artifacts", "using-artiflow"];
const ALLOWLIST = { allowedHosts: ["artifacts.example.com"], allowedOrigins: [ORIGIN] };

const createServer = () =>
  createArtifactTools({
    backend: createMcpBackend({ db: {} } as unknown as Database, {} as never),
    publicOrigin: ORIGIN,
  })({ userId: "user-1", scopes: ["artifacts:read", "artifacts:write"] });

const send = (init: RequestInit): Promise<Response> => {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", "artifacts.example.com");
  return handleMcpRequest(new Request(`${ORIGIN}/mcp`, { ...init, headers }), createServer, ALLOWLIST);
};

const connect = async (mode: "legacy" | { pin: string }) => {
  const responses: Response[] = [];
  const client = new Client({ name: "mcp-skills-test", version: "0.0.0" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: async (_url, init) => {
        if (init?.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
        const response = await send(init);
        responses.push(response);
        return response;
      },
    }),
  );
  return { client, responses };
};

const modernRequest = (method: string, params: Record<string, unknown> = {}) => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: ACCEPT_BOTH,
    "mcp-protocol-version": MODERN,
    "mcp-method": method,
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN,
        "io.modelcontextprotocol/clientInfo": { name: "mcp-skills-test", version: "0.0.0" },
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  }),
});

for (const [era, mode] of [
  ["2026-07-28", { pin: MODERN }],
  ["2025", "legacy"],
] as const)
  test(`a ${era} client lists the product skills and reads each one verified`, async () => {
    const { client } = await connect(mode);
    const skills = new SkillsClient(client);
    assert.equal(skills.supported, true);
    const { skills: listed } = await skills.list();
    assert.deepEqual(
      listed.map((skill) => skill.uri),
      PRODUCT_SKILLS.map((name) => `skill://${name}/SKILL.md`),
    );
    for (const skill of listed) {
      const file = await skills.read(skill);
      const text = "text" in file ? file.text : undefined;
      assert.equal(
        text,
        readFileSync(
          new URL(`../packages/mcp-server/skills/${skill.frontmatter.name}/SKILL.md`, import.meta.url),
          "utf8",
        ),
      );
      assert.deepEqual(
        Array.isArray(skill.resources) ? skill.resources.map((resource) => resource.uri) : skill.resources,
        [skill.uri],
      );
      const links = [...String(text).matchAll(/\]\(([^)]+)\)/g)].map((match) => String(match[1]));
      assert.deepEqual(
        links.filter((link) => !listed.some((entry) => entry.uri === link)),
        [],
        `${skill.uri} links to something the server does not serve`,
      );
      assert.deepEqual(Object.keys(skill.frontmatter).sort(), ["description", "name"]);
      assert.doesNotMatch(String(text), /harness:|\/harness/, `${skill.uri} leaks a generator marker`);
    }
    await client.close();
  });

test("every tool a served skill names is a tool the server registers", async () => {
  const { client } = await connect("legacy");
  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of PRODUCT_SKILLS) {
    const text = readFileSync(new URL(`../packages/mcp-server/skills/${name}/SKILL.md`, import.meta.url), "utf8");
    const named = [...text.matchAll(/`((?:artifact|document|scene|asset)_[a-z_]+)`/g)].map((match) => String(match[1]));
    assert.ok(named.length > 0, `${name} names no tool`);
    assert.deepEqual(
      [...new Set(named)].filter((tool) => !tools.includes(tool)),
      [],
      `${name} names a tool the server does not register`,
    );
  }
  await client.close();
});

test("both eras list the same tools and answer in JSON without a session", async () => {
  const [modern, legacy] = [await connect({ pin: MODERN }), await connect("legacy")];
  const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name);
  assert.deepEqual(await names(modern.client), await names(legacy.client));
  for (const response of [...modern.responses, ...legacy.responses]) {
    assert.equal(response.headers.get("mcp-session-id"), null);
    if (response.status === 200) assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  }
  await Promise.all([modern.client.close(), legacy.client.close()]);
});

test("the rebinding guard refuses a foreign host or origin in both eras", async () => {
  const legacy = {
    method: "POST",
    headers: { "content-type": "application/json", accept: ACCEPT_BOTH },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  };
  for (const request of [legacy, modernRequest("tools/list")]) {
    assert.equal((await send(request)).status, 200);
    assert.equal((await send({ ...request, headers: { ...request.headers, origin: ORIGIN } })).status, 200);
    for (const forged of [{ host: "evil.example" }, { origin: "http://evil.example" }]) {
      const response = await send({ ...request, headers: { ...request.headers, ...forged } });
      assert.equal(response.status, 403);
      const body = (await response.json()) as { id: unknown; error: { code: number } };
      assert.equal(body.id, null);
      assert.equal(body.error.code, -32000);
    }
  }
});

test("a subscription request ends at once because the server never announces changes", async () => {
  const response = await send(
    modernRequest("subscriptions/listen", {
      notifications: { toolsListChanged: true, resourcesListChanged: true },
    }),
  );
  assert.match(await response.text(), /"resultType":"complete"/);
});

test("a server failure on the 2026-07-28 path answers 500, logs its name and keeps its message private", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const response = await handleMcpRequest(
    new Request(`${ORIGIN}/mcp`, {
      ...modernRequest("tools/list"),
      headers: { ...modernRequest("tools/list").headers, host: "artifacts.example.com" },
    }),
    () => {
      throw new TypeError("private detail");
    },
    ALLOWLIST,
  );
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /private detail/);
  assert.deepEqual(
    logged.mock.calls.map((call) => call.arguments),
    [["[api] unhandled TypeError on /mcp"]],
  );
});

test("the generator refuses a stray served file and a marker it does not know", () => {
  const repository = fileURLToPath(new URL("..", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "artiflow-served-skills-"));
  const check = () =>
    spawnSync("node", [join(repository, "scripts/build-harness-skills.mjs"), "--check", "--root", root], {
      encoding: "utf8",
    });
  try {
    for (const folder of ["skills", "plugins/opencode/src", "plugins/opencode/skills", "packages/mcp-server/skills"])
      cpSync(join(repository, folder), join(root, folder), { recursive: true });
    assert.equal(check().status, 0);
    const stray = join(root, "packages/mcp-server/skills/using-artiflow/NOTES.md");
    writeFileSync(stray, "internal note\n");
    const refused = check();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /NOTES\.md: the MCP server would serve a file no skill generates/);
    rmSync(stray);
    const canonical = join(root, "skills/using-artiflow/SKILL.md");
    const original = readFileSync(canonical, "utf8");
    for (const [marker, message] of [
      ["<!-- harness:mcponly -->", /unknown marker/],
      ["<!-- /harness -->", /unbalanced/],
    ] as const) {
      writeFileSync(canonical, `${original}\n${marker}\n`);
      const result = check();
      assert.notEqual(result.status, 0, marker);
      assert.match(result.stderr, message);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
