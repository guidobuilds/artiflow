import assert from "node:assert/strict";
import test from "node:test";

import { ARTIFACT_TOOL_NAMES } from "@artiflow/contracts/artifacts";
import type { CommentAnchorWire } from "@artiflow/contracts/comments";
import { Associations, type AssociationEvent } from "@artiflow/plugin-core/associations";
import { ArtifactRefusal, createArtifactApi, type ArtifactApi, type Refusal } from "@artiflow/plugin-core/core";
import { commentAnchorJsonSchema, executeArtifactTool } from "@artiflow/plugin-core/tools";
import { toolDefinitions } from "../plugins/opencode/src/tool-definitions.ts";

const base = "https://artifacts.example";
const token = "access";
const artifactId = "a";

type Sent = { method: string; url: string; body: unknown; authorization: string | null };

function transport(replies: ((sent: Sent) => Response | Promise<Response>)[]) {
  const sent: Sent[] = [];
  const request: typeof fetch = async (url, init) => {
    const entry = {
      method: init?.method ?? "GET",
      url: String(url),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      authorization: new Headers(init?.headers).get("authorization"),
    };
    sent.push(entry);
    const reply = replies[Math.min(sent.length - 1, replies.length - 1)];
    assert.ok(reply, "a reply must exist for every request");
    return reply(entry);
  };
  return { sent, request };
}

const apiOf = (request: typeof fetch) => createArtifactApi({ base, token, request });

const refusalOf = async (promise: Promise<unknown>): Promise<Refusal> => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ArtifactRefusal, `expected a typed refusal, got ${String(error)}`);
    return error.body;
  }
  assert.fail("expected a refusal");
};

const anchor: CommentAnchorWire = {
  kind: "doc",
  tabId: "main",
  nodeId: "n_00000000000000000000000000000001",
  targetKind: "text",
  start: 0,
  end: 6,
  quotedText: "Title",
};

const detail = {
  id: artifactId,
  title: "Notes",
  kind: "doc",
  revision: { id: "rev-1", revisionNumber: 1, sha256: "a".repeat(64), sizeBytes: 10 },
  deletedAt: null,
  observedSizeBytes: 10,
  publishedSeq: 0,
  currentRevisionId: "rev-1",
  currentRevisionNumber: 1,
};

const systemView = {
  artifactId,
  revisionId: "rev-1",
  seq: 4,
  formatVersion: 2,
  tokens: [{ id: "primary", kind: "color", name: "Primary", value: "#ff6a2b" }],
  css: ":root{--af-color-primary:#ff6a2b}",
  components: [
    {
      id: "card",
      name: "Card",
      entries: [{ selector: "#card-title", textHint: "", style: { color: { token: "primary" } } }],
      usedBy: [{ frameId: "checkout", frameName: "Checkout" }],
    },
  ],
  dangling: [],
};

const resolved = {
  artifactId,
  title: "Checkout",
  kind: "canvas",
  revisionId: "rev-9",
  revisionNumber: 3,
  pinnedRevision: true,
  url: "https://artifacts.example/artifact/a",
  link: "/artifact/a?revision=rev-9&frame=checkout",
  target: {
    view: "focus",
    width: 1280,
    frame: { id: "checkout", name: "Checkout" },
    page: { id: "page-1", name: "Store" },
  },
  missing: null,
};

test("scene_system reads the design system route and answers the reply verbatim", async () => {
  const { sent, request } = transport([() => Response.json(systemView)]);
  assert.deepEqual(await apiOf(request).sceneSystem({ artifactId }), systemView);
  assert.deepEqual(sent, [
    {
      method: "GET",
      url: `${base}/api/v1/artifacts/a/scene/system`,
      body: undefined,
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("scene_system refuses a non-canvas artifact with the instance's typed refusal", async () => {
  const wrongKind = { error: "wrong_kind", message: "artifact_is_not_a_canvas", artifactId, kind: "doc" };
  const { request } = transport([() => Response.json(wrongKind, { status: 409 })]);
  assert.deepEqual(await refusalOf(apiOf(request).sceneSystem({ artifactId })), wrongKind);
});

test("resolve_link encodes the pasted link and answers the resolved target verbatim", async () => {
  const link = "https://artifacts.example/artifact/a?revision=rev-9&frame=checkout&view=focus";
  const { sent, request } = transport([() => Response.json(resolved)]);
  assert.deepEqual(await apiOf(request).resolveLink({ link }), resolved);
  assert.deepEqual(sent, [
    {
      method: "GET",
      url: `${base}/api/v1/links/resolve?link=${encodeURIComponent(link)}`,
      body: undefined,
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("resolve_link keeps the instance's reason for a link that names nothing", async () => {
  const invalid = { error: "invalid_link", message: "not_an_artifact_link" };
  const missing = { error: "not_found", message: "link_target_not_visible", artifactId, revisionId: null };
  const { request } = transport([
    () => Response.json(invalid, { status: 400 }),
    () => Response.json(missing, { status: 404 }),
  ]);
  const api = apiOf(request);
  assert.deepEqual(await refusalOf(api.resolveLink({ link: "/s/token" })), invalid);
  assert.deepEqual(await refusalOf(api.resolveLink({ link: "/artifact/a" })), missing);
});

test("add_comment reads the current pointer, then posts anchor, body and expectedRevisionId", async () => {
  const { sent, request } = transport([
    () => Response.json(detail),
    () => Response.json({ id: "comment-1" }, { status: 201 }),
  ]);
  assert.deepEqual(await apiOf(request).addComment({ artifactId, anchor, body: "Add the version" }), {
    id: "comment-1",
  });
  assert.deepEqual(
    sent.map(({ method, url, body }) => ({ method, url, body })),
    [
      { method: "GET", url: `${base}/api/v1/artifacts/a`, body: undefined },
      {
        method: "POST",
        url: `${base}/api/v1/artifacts/a/comments`,
        body: { anchor, body: "Add the version", expectedRevisionId: "rev-1" },
      },
    ],
  );
});

test("add_comment refuses a stale pointer with revision_conflict and the fresh revision", async () => {
  const { request } = transport([
    () => Response.json(detail),
    () => Response.json({ error: "revision_conflict" }, { status: 409 }),
    () => Response.json({ ...detail, revision: { ...detail.revision, id: "rev-2" }, currentRevisionId: "rev-2" }),
  ]);
  assert.deepEqual(await refusalOf(apiOf(request).addComment({ artifactId, anchor, body: "Hi" })), {
    error: "revision_conflict",
    message: "document_changed_since_read",
    artifactId,
    currentRevisionId: "rev-2",
  });
});

test("add_comment keeps anchor_mismatch and an unsupported kind verbatim", async () => {
  const mismatch = { error: "anchor_mismatch" };
  const unsupported = { error: "unsupported_anchor_kind" };
  const { request } = transport([
    () => Response.json(detail),
    () => Response.json(mismatch, { status: 400 }),
    () => Response.json(detail),
    () => Response.json(unsupported, { status: 400 }),
  ]);
  const api = apiOf(request);
  const first = await refusalOf(api.addComment({ artifactId, anchor, body: "Hi" }));
  assert.equal(first.error, "anchor_mismatch");
  assert.equal(first.message, "anchor_quote_no_longer_matches_the_source");
  const second = await refusalOf(api.addComment({ artifactId, anchor, body: "Hi" }));
  assert.equal(second.error, "unsupported_anchor_kind");
});

test("reply_comment posts a parentId and no anchor", async () => {
  const { sent, request } = transport([() => Response.json({ id: "comment-2" }, { status: 201 })]);
  assert.deepEqual(await apiOf(request).replyComment({ artifactId, commentId: "comment-1", body: "Sure" }), {
    id: "comment-2",
  });
  assert.deepEqual(sent, [
    {
      method: "POST",
      url: `${base}/api/v1/artifacts/a/comments`,
      body: { parentId: "comment-1", body: "Sure" },
      authorization: `Bearer ${token}`,
    },
  ]);
});

test("reply_comment refuses a reply to a reply with nested_reply", async () => {
  const { request } = transport([() => Response.json({ error: "nested_reply" }, { status: 400 })]);
  assert.deepEqual(await refusalOf(apiOf(request).replyComment({ artifactId, commentId: "r", body: "x" })), {
    error: "nested_reply",
    message: "reply_target_is_not_a_root",
  });
});

test("resolve and unresolve post the named operation and answer the comment id", async () => {
  const { sent, request } = transport([
    () => Response.json({ id: "comment-1" }),
    () => Response.json({ id: "comment-1" }),
  ]);
  const api = apiOf(request);
  assert.deepEqual(await api.setCommentResolved({ artifactId, commentId: "comment-1", resolved: true }), {
    id: "comment-1",
  });
  assert.deepEqual(await api.setCommentResolved({ artifactId, commentId: "comment-1", resolved: false }), {
    id: "comment-1",
  });
  assert.deepEqual(
    sent.map(({ method, url }) => ({ method, url })),
    [
      { method: "POST", url: `${base}/api/v1/artifacts/a/comments/comment-1/resolve` },
      { method: "POST", url: `${base}/api/v1/artifacts/a/comments/comment-1/unresolve` },
    ],
  );
});

test("resolve on a reply keeps root_required and points at the reply, not the thread", async () => {
  const { request } = transport([() => Response.json({ error: "root_required" }, { status: 400 })]);
  assert.deepEqual(await refusalOf(apiOf(request).setCommentResolved({ artifactId, commentId: "r", resolved: true })), {
    error: "root_required",
    message: "reply_is_not_root",
  });
});

const byName = new Map(toolDefinitions.map((definition) => [definition.name, definition] as const));

const sharedNames = {
  scene_system: "scene_system",
  add_comment: "artifact_add_comment",
  reply_comment: "artifact_reply_comment",
  resolve_comment: "artifact_resolve_comment",
  unresolve_comment: "artifact_unresolve_comment",
  resolve_link: "artifact_resolve_link",
} as const;

test("the six parity tools answer the shared tool names the MCP contract publishes", () => {
  for (const [local, shared] of Object.entries(sharedNames)) {
    assert.ok(byName.has(local), `${local} must be declared`);
    assert.ok((ARTIFACT_TOOL_NAMES as readonly string[]).includes(shared), `${shared} must be a published tool name`);
  }
});

test("add_comment advertises the shared anchor union instead of a local copy", () => {
  const definition = byName.get("add_comment");
  assert.ok(definition);
  assert.deepEqual(definition.properties.anchor, commentAnchorJsonSchema);
  const oneOf = (commentAnchorJsonSchema as { oneOf?: { properties?: { kind?: { const?: string } } }[] }).oneOf ?? [];
  assert.deepEqual(
    oneOf.map((entry) => entry.properties?.kind?.const),
    [
      "doc",
      "element",
      "page-point",
      "board-point",
      "slide-point",
      "artboard-point",
      "interior-point",
    ],
  );
  assert.deepEqual(definition.required, ["artifactId", "anchor", "body"]);
});

test("the six parity tools carry their input names and required fields", () => {
  assert.deepEqual(byName.get("scene_system")?.required, ["artifactId"]);
  assert.deepEqual(byName.get("reply_comment")?.required, ["artifactId", "commentId", "body"]);
  assert.deepEqual(byName.get("resolve_comment")?.required, ["artifactId", "commentId"]);
  assert.deepEqual(byName.get("unresolve_comment")?.required, ["artifactId", "commentId"]);
  assert.deepEqual(byName.get("resolve_link")?.required, ["link"]);
});

type Recorded = { operation: string; input: unknown; scope: string | undefined };

function harness() {
  const stored = new Map<string, unknown>();
  const events: AssociationEvent[] = [];
  const calls: Recorded[] = [];
  const associations = new Associations(
    {
      get: async (key) => stored.get(key),
      set: async (key, value) => {
        stored.set(key, value);
      },
    },
    async (event) => {
      events.push(event);
    },
  );
  const record = <T>(operation: string, value: unknown, input: unknown, scope: string | undefined): T => {
    calls.push({ operation, input, scope });
    return value as T;
  };
  const auth = {
    api: async <T>(
      operation: (client: ArtifactApi) => Promise<T>,
      _signal?: AbortSignal,
      scope?: string,
    ): Promise<T> => {
      const client = {
        sceneSystem: async (input: unknown) => record("sceneSystem", systemView, input, scope),
        addComment: async (input: unknown) => record("addComment", { id: "c" }, input, scope),
        replyComment: async (input: unknown) => record("replyComment", { id: "c" }, input, scope),
        setCommentResolved: async (input: unknown) => record("setCommentResolved", { id: "c" }, input, scope),
        resolveLink: async (input: unknown) => record("resolveLink", resolved, input, scope),
      };
      return operation(client as unknown as ArtifactApi);
    },
  };
  const context = { sessionID: "s", signal: new AbortController().signal };
  return { associations, events, calls, auth, context };
}

const dispatchCases = [
  ["scene_system", "sceneSystem", { artifactId }, systemView, undefined],
  ["add_comment", "addComment", { artifactId, anchor, body: "Hi" }, { id: "c" }, "comments:write"],
  ["reply_comment", "replyComment", { artifactId, commentId: "c", body: "Hi" }, { id: "c" }, "comments:write"],
  [
    "resolve_comment",
    "setCommentResolved",
    { artifactId, commentId: "c", resolved: true },
    { id: "c" },
    "comments:write",
  ],
  [
    "unresolve_comment",
    "setCommentResolved",
    { artifactId, commentId: "c", resolved: false },
    { id: "c" },
    "comments:write",
  ],
  ["resolve_link", "resolveLink", { link: "/artifact/a" }, resolved, undefined],
] as const;

for (const [name, operation, input, reply, scope] of dispatchCases)
  test(`dispatch routes ${name} to ${operation} with ${scope ?? "no extra scope"}`, async () => {
    const h = harness();
    const reusable = {
      api: async <T>(run: (client: ArtifactApi) => Promise<T>, signal?: AbortSignal, required?: string): Promise<T> =>
        h.auth.api(run, signal, required),
    };
    assert.deepEqual(await executeArtifactTool(name, input, h.context, reusable, h.associations), {
      content: JSON.stringify(reply),
    });
    assert.deepEqual(
      h.calls.map(({ operation: called, input: passed, scope: required }) => ({ called, passed, required })),
      [{ called: operation, passed: input, required: scope }],
    );
    assert.deepEqual(h.events, []);
  });


test("generation_start without kind asks the instance for the default Doc and write_file refuses .md", async () => {
  const { sent, request } = transport([
    () =>
      Response.json({
        artifactId: "a",
        sessionId: "s",
        kind: "doc",
        status: "active",
        progressSeq: 0,
        shareableSeq: 0,
        reservations: [],
        draftSeq: 0,
      }),
  ]);
  const api = apiOf(request);
  const started = await api.generationStart({ title: "Notas", idempotencyKey: "key-1" });
  assert.equal(started.kind, "doc");
  assert.deepEqual(sent[0]?.body, { title: "Notas", idempotencyKey: "key-1" });
  const startedWithKind = await apiOf(transport([() => Response.json({ kind: "canvas" })]).request).generationStart({
    title: "Diseño",
    kind: "canvas",
    idempotencyKey: "key-2",
  });
  assert.equal(startedWithKind.kind, "canvas");
});

test("write_file description matches the runtime extension and kind inference", async () => {
  const { fileKind } = await import("@artiflow/plugin-core/write-kind");
  for (const [file, kind] of [
    ["notes.md", "doc"],
    ["notes.markdown", "doc"],
    ["page.html", "html"],
    ["page.htm", "html"],
    ["notes.txt", "html"],
    ["table.csv", "html"],
    ["board.canvas", "canvas"],
    ["scene.scene.json", "canvas"],
    ["slides.deck", "deck"],
    ["README", "html"],
  ] as const)
    assert.equal(fileKind(file), kind, file);
  const description = byName.get("write_file")?.description ?? "";
  assert.match(
    description,
    /Only \.md and \.markdown map to Docs \(kind doc\) and are refused by write_file with wrong_kind\/document_kind_requires_document_tools/,
  );
  assert.match(description, /\.html and \.htm default to html/);
  assert.match(description, /\.canvas and \.scene\.json to canvas/);
  assert.match(description, /\.deck to deck/);
  assert.match(description, /any other extension, including \.txt and \.csv, defaults to html/);
  assert.doesNotMatch(description, /\.txt and \.csv map to Docs/);
  assert.doesNotMatch(description, /\.txt\/\.html\/\.csv/);
});

test("write_file routes .txt, .csv and .html to an HTML write and refuses Markdown extensions", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { executeArtifactTool } = await import("@artiflow/plugin-core/tools");
  const directory = mkdtempSync(join(tmpdir(), "artiflow-write-file-kinds-"));
  try {
    for (const file of ["notes.txt", "table.csv", "page.html"]) {
      const path = join(directory, file);
      writeFileSync(path, "plain text\n");
      const calls: { operation: string; kind: string }[] = [];
      const result = await executeArtifactTool(
        "write_file",
        { path, title: file },
        { sessionID: "s", signal: new AbortController().signal },
        {
          api: async (run) => {
            calls.push({ operation: "dispatch", kind: "write" });
            return run({
              write: async (input: { kind: string }) => {
                calls.push({ operation: "write", kind: input.kind });
                return { kind: input.kind };
              },
            } as never);
          },
        },
        { record: async (name: string, _session: string, input: { kind: string }) => {
          calls.push({ operation: `record:${name}`, kind: input.kind });
        } } as never,
      );
      assert.deepEqual(calls, [
        { operation: "dispatch", kind: "write" },
        { operation: "write", kind: "html" },
        { operation: "record:write", kind: "html" },
      ]);
      assert.equal((JSON.parse(result.content) as { kind: string; error?: string }).error, undefined, file);
      assert.equal((JSON.parse(result.content) as { kind: string }).kind, "html", file);
    }
    for (const file of ["notes.markdown", "notes.md"]) {
      const path = join(directory, file);
      writeFileSync(path, "# Notes\n");
      const result = await executeArtifactTool(
        "write_file",
        { path, title: file },
        { sessionID: "s", signal: new AbortController().signal },
        {
          api: async () => {
            throw new Error("write_file must not dispatch a Doc write");
          },
        },
        { record: async () => undefined } as never,
      );
      const body = JSON.parse(result.content) as { error: string; message: string };
      assert.equal(body.error, "wrong_kind", file);
      assert.equal(body.message, "document_kind_requires_document_tools", file);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("write_file refuses a Doc file without dispatching a write and names the document path", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { executeArtifactTool } = await import("@artiflow/plugin-core/tools");
  const directory = mkdtempSync(join(tmpdir(), "artiflow-write-file-"));
  try {
    const path = join(directory, "notes.md");
    writeFileSync(path, "# Notas\n");
    const result = await executeArtifactTool(
      "write_file",
      { path, title: "Notas" },
      { sessionID: "s", signal: new AbortController().signal },
      {
        api: async () => {
          throw new Error("write_file must not dispatch a Doc write");
        },
      },
      {
        record: async () => undefined,
      } as never,
    );
    const body = JSON.parse(result.content) as { error: string; message: string; hint: string };
    assert.equal(body.error, "wrong_kind");
    assert.equal(body.message, "document_kind_requires_document_tools");
    assert.match(body.hint, /generation_start/);
    assert.match(body.hint, /document_apply/);
    assert.match(body.hint, /exchange projection/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
