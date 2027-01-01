import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { Hono } from "hono";

import {
  SCENE_FORMAT_VERSION,
  canonicalScene,
  type RectNode,
  type Scene,
  type SceneFrame,
  type SceneV2,
} from "@artiflow/domain/scene";
import { FIXTURE_PAGE } from "./scene-fixtures.ts";
import { editsDocumentInApp, editsSceneInApp, presentsSlides } from "@artiflow/domain/kinds";

import type { Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/application/storage/artifact-store.ts";
import { seededStore } from "./helpers/storage-fakes.ts";
import { createLibraryApp, type LibraryOptions } from "../apps/api/src/routes/library.ts";
import { createShareViewerApp } from "../apps/api/src/routes/sharing.ts";
import { DOCUMENT_CSP, NOT_FOUND_PAGE, SANDBOX, sceneHeaders, VIEWER_CSP } from "../apps/api/src/viewer/html.ts";
import { renderSceneDocument } from "../apps/api/src/viewer/scene.ts";
import { canonicalDocBytes, validateDocState } from "@artiflow/domain/doc";
import { SCENE_LINK_FRAME_MAX_LENGTH } from "../packages/domain/src/scene/scene-link.ts";

const ARTIFACT_ID = "artifact-one";
const VIEWER_ID = "user-one";
const TITLE = "A canvas";
const SHARE_TOKEN = "a".repeat(43);
const HTML_SOURCE = `<!doctype html><html><body><h1>Pinned</h1><script>document.title = "pwn"</script></body></html>`;
const documentState = (node: (id: number) => string) => ({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      { type: "heading", attrs: { nodeId: node(1), level: 1 }, content: [{ type: "text", text: "Notas" }] },
      {
        type: "paragraph",
        attrs: { nodeId: node(2) },
        content: [
          { type: "text", text: "Un párrafo con " },
          { type: "text", text: "negrita", marks: [{ type: "bold" }] },
        ],
      },
    ],
  },
});

const MARKDOWN_SOURCE = (() => {
  const node = (id: number) => `n_${String(id).padStart(32, "0")}`;
  const checked = validateDocState(documentState(node));
  if (!checked.ok) throw new Error(JSON.stringify(checked.error));
  return new TextDecoder().decode(canonicalDocBytes(checked.value));
})();

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

type Query = Promise<unknown> & {
  from: () => Query;
  leftJoin: () => Query;
  innerJoin: () => Query;
  where: () => Query;
  orderBy: () => Query;
  limit: () => Query;
  $dynamic: () => Query;
};

const queryBuilder = (results: readonly unknown[], onRead: () => void) => {
  let next = 0;
  const read = (): unknown => {
    onRead();
    return results[next++];
  };
  const chain = (): Query => {
    const query: Query = Object.assign(Promise.resolve().then(read), {
      from: () => query,
      leftJoin: () => query,
      innerJoin: () => query,
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      $dynamic: () => query,
    });
    return query;
  };
  return { select: chain };
};

const sessionAuth = {
  api: { getSession: async () => ({ user: { id: VIEWER_ID } }) },
} as unknown as LibraryOptions["auth"];

const rect = (id: string, y: number): RectNode => ({ id, type: "rect", x: 0, y, w: 40, h: 20, fill: "#eeeeee" });

const frame = (id: string, name: string, nodes: readonly RectNode[] = []): SceneFrame => ({
  id,
  name,
  x: 0,
  y: 0,
  w: 390,
  h: 844,
  nodes: [...nodes],
});

const scene: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [frame("home", "Home", [rect("home-card", 10)]), frame("checkout", "Checkout", [rect("pay-button", 30)])],
};
const SCENE_TEXT = canonicalScene(scene);
const SCENE_BYTES = new TextEncoder().encode(SCENE_TEXT);

const IMAGE_DIGEST = "c".repeat(64);
const SCENE_PAGE_POLICY =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self' http://localhost; base-uri 'none'; form-action 'none'; connect-src 'self'";

const imageScene = (assetId: string, id = "shot"): Scene => ({
  formatVersion: SCENE_FORMAT_VERSION,
  pages: [FIXTURE_PAGE],
  frames: [
    {
      ...frame("home", "Home"),
      nodes: [{ id, type: "image", x: 10, y: 20, w: 200, h: 120, assetId }],
    },
  ],
});
const imageSceneBytes = (assetId = IMAGE_DIGEST, id = "shot"): Uint8Array =>
  new TextEncoder().encode(canonicalScene(imageScene(assetId, id)));

const servedScene = (frameId?: string): string =>
  renderSceneDocument(scene, frameId, { origin: "http://localhost", artifactId: ARTIFACT_ID, digests: new Set() });

const metaPolicyOf = (document: string): string =>
  /content-security-policy" content="([^"]*)"/.exec(document)?.[1] ?? "";

const imageTagsOf = (document: string): string[] => document.match(/<img\b[^>]*>/g) ?? [];

type Revision = { storageKey: string; sha256: string; revisionNumber: number; sizeBytes: number };

const boardThread = {
  id: "comment-pin",
  artifactId: ARTIFACT_ID,
  authorId: VIEWER_ID,
  authorName: "Ann",
  authorImage: null,
  anchor: { kind: "board-point", boardId: "home", nodeId: "home-card", x: 0.25, y: 0.25 },
  body: "Tighten this",
  parentId: null,
  resolvedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

const revisionOf = (bytes: Uint8Array): Revision => ({
  storageKey: newRevisionStorageKey(),
  sha256: digestOf(bytes),
  revisionNumber: 1,
  sizeBytes: bytes.length,
});

type Probe = {
  status: number;
  body: string;
  csp: string | null;
  contentType: string | null;
  location: string | null;
  queries: number;
};

const ownerView = async (input: {
  bytes: Uint8Array;
  kind: string;
  query?: string;
  commentResults?: readonly unknown[];
  assetResults?: readonly unknown[];
  bearer?: boolean;
}): Promise<Probe> => {
  const revision = revisionOf(input.bytes);
  let queries = 0;
  const pinnedRevision = new URLSearchParams((input.query ?? "").replace(/^\?/, "")).get("revision");
  const rows = queryBuilder(
    [
      [{ id: ARTIFACT_ID, title: TITLE, kind: input.kind, ...revision }],
      ...(pinnedRevision === null
        ? []
        : [
            [
              {
                id: pinnedRevision,
                revisionNumber: revision.revisionNumber,
                sizeBytes: revision.sizeBytes,
                storageKey: revision.storageKey,
                sha256: revision.sha256,
                createdAt: new Date("2026-01-01T00:00:00.000Z"),
              },
            ],
          ]),
      ...(input.assetResults ?? []),
      ...(input.commentResults ?? []),
    ],
    () => {
      queries += 1;
    },
  );
  const app = new Hono();
  app.route(
    "/",
    createLibraryApp({
      database: { db: rows } as unknown as Database,
      auth: sessionAuth,
      store: seededStore(revision.storageKey, input.bytes),
      ...(input.bearer === true
        ? {
            bearerVerifier: (async (request, handler) =>
              handler(request, { userId: VIEWER_ID, scopes: ["artifacts:read"] })) as LibraryOptions["bearerVerifier"],
          }
        : {}),
    }),
  );
  const pageQuery =
    input.query ??
    (input.bearer === true
      ? ""
      : editsSceneInApp(input.kind) || presentsSlides(input.kind) || input.kind === "html"
        ? "?embed=1"
        : editsDocumentInApp(input.kind)
          ? "?view=canvas"
          : "");
  const response = await app.request(`/artifact/${ARTIFACT_ID}${pageQuery}`, {
    headers: input.bearer === true ? { authorization: "Bearer one" } : { cookie: "session=one" },
  });
  return {
    status: response.status,
    body: await response.text(),
    csp: response.headers.get("content-security-policy"),
    contentType: response.headers.get("content-type"),
    location: response.headers.get("location"),
    queries,
  };
};

const shareView = async (input: {
  bytes: Uint8Array;
  kind: string;
  query?: string;
  showComments?: boolean;
  assetResults?: readonly unknown[];
}): Promise<Probe> => {
  const revision = revisionOf(input.bytes);
  let queries = 0;
  const rows = queryBuilder(
    [
      [
        {
          artifactId: ARTIFACT_ID,
          showComments: input.showComments ?? false,
          kind: input.kind,
          ...revision,
        },
      ],
      ...(input.assetResults ?? []),
      [],
    ],
    () => {
      queries += 1;
    },
  );
  const app = new Hono();
  app.route(
    "/",
    createShareViewerApp({
      database: { db: rows } as unknown as Database,
      store: seededStore(revision.storageKey, input.bytes),
    }),
  );
  const response = await app.request(`/share/${SHARE_TOKEN}${input.query ?? ""}`);
  return {
    status: response.status,
    body: await response.text(),
    csp: response.headers.get("content-security-policy"),
    contentType: response.headers.get("content-type"),
    location: response.headers.get("location"),
    queries,
  };
};

type CommentsReply = {
  status: number;
  body: string;
  headers: string[];
};

const shareCommentsReply = async (input: {
  bytes: Uint8Array;
  kind: string;
  showComments?: boolean;
  method?: "GET" | "POST";
  commentRows?: readonly unknown[];
  link?: boolean;
}): Promise<CommentsReply> => {
  const revision = revisionOf(input.bytes);
  const linkRows =
    input.link === false
      ? []
      : [
          {
            artifactId: ARTIFACT_ID,
            showComments: input.showComments ?? false,
            kind: input.kind,
            ...revision,
          },
        ];
  const rows = queryBuilder([linkRows, [...(input.commentRows ?? [])]], () => undefined);
  const app = new Hono();
  app.route(
    "/",
    createShareViewerApp({
      database: { db: rows } as unknown as Database,
      store: seededStore(revision.storageKey, input.bytes),
    }),
  );
  const response = await app.request(`/share/${SHARE_TOKEN}/comments`, { method: input.method ?? "GET" });
  return {
    status: response.status,
    body: await response.text(),
    headers: [...response.headers.entries()].map(([name, value]) => `${name}: ${value}`).sort(),
  };
};
const unescapeAttribute = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const srcdocOf = (page: string): string => {
  const attribute = /srcdoc="([^"]*)"/.exec(page);
  assert.ok(attribute !== null, "the served page carries a srcdoc frame");
  return unescapeAttribute(attribute[1] ?? "");
};

const frameTag = (html: string, id: string): string =>
  html.match(new RegExp(`<section[^>]*id="frame-${id}"[^>]*>`))?.[0] ?? "";

const sectionTags = (html: string): string[] => html.match(/<section class="scene-frame"[^>]*>/g) ?? [];

const surfaceTag = (html: string): string => html.match(/<div class="scene-surface"[^>]*>/)?.[0] ?? "";

const htmlThread = {
  id: "comment-html",
  artifactId: ARTIFACT_ID,
  authorId: VIEWER_ID,
  authorName: "Ann",
  authorImage: null,
  anchor: { kind: "element", selector: "h1", point: { x: 0.5, y: 0.5 }, textHint: "Pinned", viewportWidth: 800 },
  body: "Tighten the heading",
  parentId: null,
  resolvedAt: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};
const htmlReply = { ...htmlThread, id: "comment-html-reply", body: "Agreed, done", parentId: "comment-html" };

test("a public scene link answers the comments path like a token that names nothing", async () => {
  const unknown = await shareCommentsReply({ bytes: SCENE_BYTES, kind: "canvas", link: false });
  assert.equal(unknown.status, 404, "an unknown token is the public not-found");
  assert.deepEqual(JSON.parse(unknown.body), { error: "not_found" }, "the unknown token names its reason");
  for (const kind of ["canvas", "deck"]) {
    for (const showComments of [false, true]) {
      const label = `${kind} option=${String(showComments)}`;
      const read = await shareCommentsReply({ bytes: SCENE_BYTES, kind, showComments, commentRows: [boardThread] });
      assert.equal(read.status, 404, `${label} is a refusal, not an empty list`);
      assert.equal(read.body, unknown.body, `${label} answers the body an unknown token gets`);
      assert.deepEqual(read.headers, unknown.headers, `${label} answers the headers an unknown token gets`);
      assert.deepEqual(JSON.parse(read.body), { error: "not_found" }, `${label} names its reason`);
      assert.equal(read.body.includes(boardThread.body), false, `${label} leaks no thread`);
    }
  }
});

test("the public comments path answers GET only: a write is the router's own not-found", async () => {
  const write = await shareCommentsReply({ bytes: SCENE_BYTES, kind: "canvas", showComments: true, method: "POST" });
  assert.equal(write.status, 404, "no public write route exists");
  assert.equal(write.body, "404 Not Found", "the write gets the router's plain fallback, not the guard's refusal");
  assert.deepEqual(
    write.headers,
    ["content-type: text/plain; charset=UTF-8"],
    "and none of the public headers the guard sets",
  );
});

test("PRESERVE: an html link with the option on still lists its threads and replies", async () => {
  const shown = await shareCommentsReply({
    bytes: new TextEncoder().encode(HTML_SOURCE),
    kind: "html",
    showComments: true,
    commentRows: [htmlThread, htmlReply],
  });
  assert.equal(shown.status, 200, "the html link answers its threads");
  const body = JSON.parse(shown.body) as {
    comments: { body: string; canDelete: boolean; author: { name: string }; replies: { body: string }[] }[];
  };
  assert.equal(body.comments.length, 1, "one root thread");
  assert.equal(body.comments[0]?.body, htmlThread.body, "the root body ships");
  assert.equal(body.comments[0]?.canDelete, false, "a public reader may delete nothing");
  assert.equal(body.comments[0]?.author.name, "Ann", "the author is an entity, not an address");
  assert.equal(shown.body.includes(`@`), false, "no email address reaches a public link");
  assert.deepEqual(
    body.comments[0]?.replies.map((reply) => reply.body),
    [htmlReply.body],
    "the reply ships under its root",
  );
  assert.equal(shown.headers.includes("cache-control: no-store"), true, "and the answer is not cached");
});

test("PRESERVE: the public comments endpoint still hides the threads of a link with the option off", async () => {
  for (const kind of ["doc", "html"]) {
    const bytes = new TextEncoder().encode(kind === "doc" ? MARKDOWN_SOURCE : HTML_SOURCE);
    const hidden = await shareCommentsReply({ bytes, kind, showComments: false, commentRows: [htmlThread] });
    const unknown = await shareCommentsReply({ bytes, kind, link: false });
    assert.equal(hidden.status, 404, `${kind} hides its threads while the link option is off`);
    assert.deepEqual(JSON.parse(hidden.body), { error: "not_found" }, `${kind} names the public not-found`);
    assert.equal(hidden.body, unknown.body, `${kind} answers the body an unknown token gets`);
    assert.deepEqual(hidden.headers, unknown.headers, `${kind} answers the headers an unknown token gets`);
  }
});

test("a bearer read keeps its bare page without embed and carries the embed bar with it", async () => {
  const sources: Record<string, Uint8Array> = {
    html: new TextEncoder().encode(HTML_SOURCE),
    doc: new TextEncoder().encode(MARKDOWN_SOURCE),
    canvas: SCENE_BYTES,
  };
  const surfaces: Record<string, string> = {
    html: `/view/${ARTIFACT_ID}?embed=1`,
    doc: `/edit/${ARTIFACT_ID}?view=read&embed=1`,
    canvas: `/canvas/${ARTIFACT_ID}?embed=1`,
  };
  for (const kind of ["html", "doc", "canvas"]) {
    const bytes = sources[kind] as Uint8Array;
    const bare = await ownerView({ bytes, kind, bearer: true });
    assert.deepEqual([bare.status, bare.location], [200, null], `${kind} bearer read serves the document`);
    assert.equal(bare.body.includes("<header"), false, `${kind} the bare bearer page draws no bar`);
    const embedded = await ownerView({ bytes, kind, bearer: true, query: "?embed=1" });
    assert.equal(embedded.status, 200, `${kind} bearer embed serves the server page`);
    assert.notEqual(embedded.body, bare.body, `${kind} embed adds the design bar`);
    assert.match(embedded.body, /<header class="vembed-bar">/, `${kind} embed renders the bar`);
    assert.ok(embedded.body.includes(">artiflow<"), `${kind} the bar carries the wordmark`);
    assert.ok(embedded.body.includes(">A canvas<"), `${kind} the bar carries the title`);
    assert.ok(embedded.body.includes(">You can view<"), `${kind} the bar carries the viewer status`);
    assert.ok(embedded.body.includes(">v1<"), `${kind} the bar carries the version`);
    assert.ok(
      embedded.body.includes(`<a class="vembed-open" href="/artifact/${ARTIFACT_ID}"`),
      `${kind} the bar links Open in Artiflow back to the artifact`,
    );
    assert.ok(embedded.body.includes(">Open in Artiflow<"), `${kind} the link carries its label`);
    for (const retired of [
      "Share",
      "Back to library",
      'id="viewer-comments"',
      "viewer-comments-data",
      "data-artiflow-bridge",
      "viewer-actions",
      'class="vbar-',
    ])
      assert.equal(embedded.body.includes(retired), false, `${kind} the embed page ships no ${retired}`);
    if (kind === "doc") {
      assert.ok(embedded.body.includes('<main class="mdpage" id="document">'), "the document content stays");
    } else {
      assert.equal(srcdocOf(embedded.body), srcdocOf(bare.body), `${kind} the artifact content is not restyled`);
    }
    const session = await ownerView({ bytes, kind, query: "?embed=1" });
    assert.equal(session.status, 302, `${kind} a signed-in embed read reaches the app`);
    assert.equal(session.location, surfaces[kind], `${kind} the redirect keeps embed=1`);
    for (const retired of [
      "<header",
      'id="viewer-comments"',
      "viewer-comments-data",
      "data-artiflow-bridge",
      "viewer-actions",
    ])
      assert.equal(bare.body.includes(retired), false, `${kind} bare bearer page ships no ${retired}`);
    if (kind === "doc") assert.equal(/<iframe/.test(bare.body), false, "the document renders inline");
    else assert.equal((bare.body.match(/<iframe /g) ?? []).length, 1, `${kind} keeps its one sandboxed frame`);
  }
});

test("a plain link to a design or a document is sent to the surface that edits it", async () => {
  const design = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "" });
  assert.deepEqual(
    [design.status, design.location],
    [302, `/canvas/${ARTIFACT_ID}`],
    "a design lands on its canvas rather than on the legacy page",
  );
  const document = await ownerView({ bytes: SCENE_BYTES, kind: "doc", query: "" });
  assert.deepEqual(
    [document.status, document.location],
    [302, `/edit/${ARTIFACT_ID}`],
    "a markdown page lands on its editor",
  );
  assert.equal(design.queries, 1, "the redirect reads the artifact once and serves no page");
});

test("an html page opens in the app, and a signed-in canvas or deck forwards its viewer parameters", async () => {
  const html = await ownerView({ bytes: new TextEncoder().encode(HTML_SOURCE), kind: "html", query: "" });
  assert.deepEqual([html.status, html.location], [302, `/view/${ARTIFACT_ID}`], "a page opens in the app");
  const htmlForwarded = [
    ["?view=focus", "view=focus"],
    ["?revision=11111111-1111-4111-8111-111111111111", "revision=11111111-1111-4111-8111-111111111111"],
    [
      "?view=focus&revision=11111111-1111-4111-8111-111111111111&frame=home",
      "revision=11111111-1111-4111-8111-111111111111&view=focus",
    ],
  ] as const;
  for (const [query, suffix] of htmlForwarded) {
    const pinned = await ownerView({ bytes: new TextEncoder().encode(HTML_SOURCE), kind: "html", query });
    assert.deepEqual(
      [pinned.status, pinned.location],
      [302, `/view/${ARTIFACT_ID}?${suffix}`],
      `${query} forwards revision and view only`,
    );
  }
  const htmlEmbedded = await ownerView({
    bytes: new TextEncoder().encode(HTML_SOURCE),
    kind: "html",
    query: "?embed=1",
  });
  assert.deepEqual(
    [htmlEmbedded.status, htmlEmbedded.location],
    [302, `/view/${ARTIFACT_ID}?embed=1`],
    "a signed-in embed read reaches the app with embed=1",
  );
  const htmlBearer = await ownerView({ bytes: new TextEncoder().encode(HTML_SOURCE), kind: "html", bearer: true });
  assert.deepEqual([htmlBearer.status, htmlBearer.location], [200, null], "a bearer request keeps the old viewer");
  const deck = await ownerView({ bytes: SCENE_BYTES, kind: "deck", query: "" });
  assert.deepEqual(
    [deck.status, deck.location],
    [302, `/deck/${ARTIFACT_ID}`],
    "a plain session request for a deck goes to the app",
  );
  const forwarded = [
    ["?view=canvas", "view=canvas"],
    ["?view=focus", "view=focus"],
    ["?view=play&frame=home&width=390", "frame=home&view=play&width=390"],
    ["?frame=home", "frame=home"],
    [`?page=${FIXTURE_PAGE.id}`, `page=${FIXTURE_PAGE.id}`],
    ["?width=1280", "width=1280"],
    ["?revision=11111111-1111-4111-8111-111111111111", "revision=11111111-1111-4111-8111-111111111111"],
  ] as const;
  for (const [query, suffix] of forwarded) {
    const canvas = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query });
    assert.deepEqual(
      [canvas.status, canvas.location],
      [302, `/canvas/${ARTIFACT_ID}?${suffix}`],
      `${query} is forwarded to the canvas`,
    );
    const deckKept = await ownerView({ bytes: SCENE_BYTES, kind: "deck", query });
    assert.deepEqual(
      [deckKept.status, deckKept.location],
      [302, `/deck/${ARTIFACT_ID}?${suffix}`],
      `${query} is forwarded to the deck`,
    );
  }
  const embedded = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&frame=home" });
  assert.deepEqual(
    [embedded.status, embedded.location],
    [302, `/canvas/${ARTIFACT_ID}?frame=home&embed=1`],
    "a signed-in embed read forwards its viewer parameters and embed=1 to the canvas",
  );
  const embeddedDeck = await ownerView({ bytes: SCENE_BYTES, kind: "deck", query: "?embed=1&frame=home" });
  assert.deepEqual(
    [embeddedDeck.status, embeddedDeck.location],
    [302, `/deck/${ARTIFACT_ID}?frame=home&embed=1`],
    "a signed-in embed read reaches the deck with embed=1",
  );
  const embedRevision = "11111111-1111-4111-8111-111111111111";
  const embeddedDocument = await ownerView({
    bytes: new TextEncoder().encode("# Notes\n"),
    kind: "doc",
    query: `?embed=1&revision=${embedRevision}`,
  });
  assert.deepEqual(
    [embeddedDocument.status, embeddedDocument.location],
    [302, `/edit/${ARTIFACT_ID}?revision=${embedRevision}&view=read&embed=1`],
    "a document embed read keeps its revision and opens the reading view",
  );
  const bearer = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?frame=home&view=play", bearer: true });
  assert.deepEqual([bearer.status, bearer.location], [200, null], "a bearer request keeps the old viewer");
  for (const query of ["", "?view=focus&frame=home", "?embed=0", "?width=390&page=p1"]) {
    const markdown = await ownerView({ bytes: new TextEncoder().encode("# Notes\n"), kind: "doc", query });
    assert.deepEqual(
      [markdown.status, markdown.location],
      [302, `/edit/${ARTIFACT_ID}`],
      `markdown always opens its editor and drops ${query || "no query"}`,
    );
  }
  const revision = "11111111-1111-4111-8111-111111111111";
  const withRevision = await ownerView({
    bytes: new TextEncoder().encode("# Notes\n"),
    kind: "doc",
    query: `?revision=${revision}&view=focus`,
  });
  assert.deepEqual(
    [withRevision.status, withRevision.location],
    [302, `/edit/${ARTIFACT_ID}?revision=${revision}`],
    "a revision is the one parameter the editor keeps",
  );
});

test("the owner viewer of a canvas serves the rendered scene inside the one sandboxed frame", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  assert.equal(reply.status, 200);
  assert.equal(reply.csp, SCENE_PAGE_POLICY, "the canvas page adds the same-origin icon beside its image source");
  assert.equal(reply.contentType, "text/html; charset=UTF-8");
  assert.equal((reply.body.match(/<iframe /g) ?? []).length, 1, "exactly one frame");
  assert.ok(reply.body.includes(`sandbox="${SANDBOX}"`), "the frame keeps its opaque origin");
  assert.equal(reply.body.includes("allow-same-origin"), false);
  assert.equal(srcdocOf(reply.body), servedScene(), "the frame carries the rendered document");
  assert.ok(srcdocOf(reply.body).includes('id="frame-home"'), "the wrapper is the same wrapper");
  assert.equal(reply.body.includes("/api/artifacts/" + ARTIFACT_ID + '"'), true, "and the same refresh poller");
});

test("the canvas document arrives as markup, never as the stored JSON", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  const document = srcdocOf(reply.body);
  assert.ok(document.includes('data-frame-id="home"'), document);
  assert.ok(document.includes('data-frame-id="checkout"'), document);
  assert.ok(document.includes('data-target="home"'), "the frame index ships the navigation");
  assert.ok(document.includes('data-target="checkout"'));
  assert.ok(document.includes('data-node-id="pay-button"'), "the nodes are rendered, not echoed");
  for (const dumped of [SCENE_TEXT, '"formatVersion"', '"frames":[', '{"id":"home"'])
    assert.equal(document.includes(dumped), false, `the stored JSON is not dumped as text: ${dumped}`);
});

test("the canvas document puts every frame on one surface, positioned by its own place", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  const document = srcdocOf(reply.body);
  assert.deepEqual(
    sectionTags(document).map((tag) => tag.includes("hidden")),
    [false, false],
    "both frames ship visible: a canvas is one surface, not a slideshow",
  );
  const surface = surfaceTag(document);
  assert.ok(surface.length > 0, `the frames share one surface container: ${document.slice(0, 400)}`);
  assert.ok(/data-surface-w="\d+"/.test(surface) && /data-surface-h="\d+"/.test(surface), surface);
  assert.ok(document.indexOf(surface) < document.indexOf('id="frame-home"'), "the surface wraps the frames");
  assert.ok(
    frameTag(document, "home").includes('data-frame-x="0" data-frame-y="0"') &&
      frameTag(document, "home").includes('style="left:0px;top:0px"'),
    frameTag(document, "home"),
  );
  assert.ok(
    frameTag(document, "checkout").includes('data-frame-x="0" data-frame-y="884"') &&
      frameTag(document, "checkout").includes('style="left:0px;top:884px"'),
    `two frames on the same origin are separated by the shared layout: ${frameTag(document, "checkout")}`,
  );
  assert.equal(surfaceTag(document).includes("data-active-frame"), false, "no frame was asked for, so none is opened");
});

test("?frame names the frame to open and the viewer still renders every frame", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&frame=checkout", bearer: true });
  assert.equal(reply.status, 200);
  const document = srcdocOf(reply.body);
  assert.equal(document, servedScene("checkout"));
  assert.equal(surfaceTag(document).includes('data-active-frame="checkout"'), true, surfaceTag(document));
  assert.deepEqual(
    sectionTags(document).map((tag) => tag.includes("hidden")),
    [false, false],
    "the deep link pans to its frame instead of hiding the others",
  );
  assert.ok(document.includes('data-target="checkout" aria-current="true"'), "the index follows the deep link");
});

test("a frame or page present but malformed answers as a missing target, never the whole canvas", async () => {
  const overlong = "f".repeat(SCENE_LINK_FRAME_MAX_LENGTH + 1);
  for (const [query, heading] of [
    [`?frame=${overlong}`, /This artboard isn&#39;t here\./],
    ["?frame=%01", /This artboard isn&#39;t here\./],
    [`?page=${overlong}`, /This page isn&#39;t here\./],
  ] as const) {
    const reply = await ownerView({
      bytes: SCENE_BYTES,
      kind: "canvas",
      query: `?embed=1&${query.slice(1)}`,
      bearer: true,
    });
    assert.equal(reply.status, 404, query.slice(0, 24));
    assert.ok(reply.body.includes("<title>Artiflow viewer: missing</title>"));
    assert.match(reply.body, heading);
    assert.equal(reply.body.includes("data-frame-id"), false, "no frame is drawn in place of the malformed one");
  }
  const empty = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&frame=", bearer: true });
  assert.equal(empty.status, 200, "an empty value names no target");
  assert.equal(srcdocOf(empty.body), servedScene());
});

test("reopening the same link serves the same version and the same content", async () => {
  const first = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  const second = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body, first.body, "a second open publishes nothing and changes nothing");
  assert.equal(second.csp, first.csp);
});

test("a canvas with an unknown ?frame answers that the artboard is gone and shows nothing else", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&frame=missing", bearer: true });
  assert.equal(reply.status, 404);
  assert.ok(reply.body.includes("<title>Artiflow viewer: missing</title>"));
  assert.match(reply.body, /This artboard isn&#39;t here\./);
  assert.match(reply.body, new RegExp(`<a class="cta p" href="/artifact/${ARTIFACT_ID}">Back to the Design</a>`));
  assert.equal(reply.body.includes("data-frame-id"), false, "no frame is rendered in place of the missing one");
  assert.equal(reply.body.includes("formatVersion"), false, "the scene is not shown as a fallback");
});

test("a canvas with an unknown ?page answers that the page is gone and shows nothing else", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&page=approved", bearer: true });
  assert.equal(reply.status, 404);
  assert.ok(reply.body.includes("<title>Artiflow viewer: missing</title>"));
  assert.match(reply.body, /This page isn&#39;t here\./);
  assert.equal(reply.body.includes("data-frame-id"), false);
});

test("the public link names a missing or malformed target instead of drawing the canvas", async () => {
  const overlong = "f".repeat(SCENE_LINK_FRAME_MAX_LENGTH + 1);
  for (const [query, heading] of [
    ["?frame=missing", /404 · Artboard not found/],
    ["?page=approved", /404 · Page not found/],
    [`?frame=${overlong}`, /404 · Artboard not found/],
  ] as const) {
    const reply = await shareView({ bytes: SCENE_BYTES, kind: "canvas", query });
    assert.equal(reply.status, 404, query.slice(0, 24));
    assert.match(reply.body, heading);
    assert.match(reply.body, new RegExp(`<a class="cta p" href="/share/${SHARE_TOKEN}">Back to the Design</a>`));
    assert.equal(reply.body.includes("data-frame-id"), false);
  }
  const known = await shareView({ bytes: SCENE_BYTES, kind: "canvas", query: "?frame=checkout" });
  assert.equal(known.status, 200, "a target the Design holds still opens");
});

test("the public link serves the canvas content in the shared shell, with server navigation", async () => {
  const owner = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", query: "?embed=1&frame=checkout", bearer: true });
  const shared = await shareView({ bytes: SCENE_BYTES, kind: "canvas", query: "?frame=checkout", showComments: true });
  assert.equal(shared.status, 200);
  assert.equal(shared.csp, SCENE_PAGE_POLICY);
  const document = srcdocOf(shared.body);
  assert.ok(document.includes('data-frame-id="checkout"'), "the public frame is rendered markup");
  assert.equal(document.includes('class="scene-tools"'), false, "the in-scene tools stay out of the link");
  assert.equal(document.includes('id="frame-index"'), false, "nor the in-scene index");
  assert.equal(document.includes("scene-artboard-bar"), false, "nor the artboard bar");
  assert.equal(srcdocOf(owner.body).includes('id="frame-index"'), true, "the session viewer keeps its chrome");
  assert.ok(shared.body.includes(`href="?page=${FIXTURE_PAGE.id}"`), "the wrapper dock links the pages");
  assert.equal(document.includes('"formatVersion"'), false, "and never the stored JSON as text");
  assert.ok(shared.body.includes("/share/" + SHARE_TOKEN + "?meta=1"), "the public poller is the share one");
  assert.equal(shared.body.includes("vbar-back"), false, "no back link on the public page");
  assert.ok(shared.body.includes('data-control="signIn"'), "Sign in rides the bar");
  assert.ok(shared.body.includes('data-control="play"'), "Play rides the bar");
});

test("a canvas reads its threads for the pins and still mounts no comments panel or bridge", async () => {
  const owner = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  assert.equal(owner.queries, 2, "the artifact row and one comment access read, nothing else");
  assert.equal(owner.body.includes('id="viewer-comments"'), false, "no margin");
  assert.equal(owner.body.includes("viewer-comments-data"), false, "no comment data island");
  assert.equal(owner.body.includes("data-artiflow-bridge"), false, "no bridge inside the frame");
  assert.equal(srcdocOf(owner.body).includes('class="scene-pin"'), false, "no threads means no pins");

  const shared = await shareView({ bytes: SCENE_BYTES, kind: "canvas", showComments: true });
  assert.equal(shared.queries, 1, "the public canvas never lists comments, even with the option on");
  assert.equal(shared.body.includes('id="viewer-comments"'), false);
  assert.equal(shared.body.includes("viewer-comments-data"), false);
  assert.equal(shared.body.includes("data-artiflow-bridge"), false);
});

test("a deck renders as slides with the counter and no strip, on both viewers", async () => {
  const images = { origin: "http://localhost", artifactId: ARTIFACT_ID, digests: new Set<string>() };
  const deck = renderSceneDocument(scene, undefined, images, [], "deck");
  const owner = await ownerView({ bytes: SCENE_BYTES, kind: "deck", bearer: true });
  assert.equal(owner.status, 200);
  assert.equal(owner.csp, SCENE_PAGE_POLICY, "the deck keeps the canvas policy unchanged");
  assert.ok(owner.body.includes(`sandbox="${SANDBOX}"`), "the deck keeps the same sandbox");
  assert.equal(srcdocOf(owner.body), deck, "the viewer hands the kind to the renderer");
  assert.ok(srcdocOf(owner.body).includes('class="scene-counter"'), "the counter is visible");
  assert.ok(/<nav class="scene-index"[^>]*hidden/.test(srcdocOf(owner.body)), "no index strip by default");
  const shared = await shareView({ bytes: SCENE_BYTES, kind: "deck" });
  assert.equal(shared.status, 200);
  const document = srcdocOf(shared.body);
  assert.equal(
    document,
    renderSceneDocument(scene, undefined, images, [], "deck", {}, { kind: "canvas" }, undefined, null, true),
    "the public link presents the same deck without the in-scene chrome",
  );
  assert.equal(document.includes('class="scene-tools"'), false, "no in-scene tools for the link");
  assert.ok(shared.body.includes('href="?frame=home"'), "the wrapper dock lists the slides");
  assert.ok(shared.body.includes('href="?view=play&amp;frame=home"'), "Play is a plain link to the first slide");
});

test("a deck's ?frame deep link picks the slide and its counter", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "deck", query: "?embed=1&frame=checkout", bearer: true });
  assert.equal(reply.status, 200);
  const document = srcdocOf(reply.body);
  assert.equal(
    document,
    renderSceneDocument(
      scene,
      "checkout",
      { origin: "http://localhost", artifactId: ARTIFACT_ID, digests: new Set() },
      [],
      "deck",
    ),
  );
  assert.ok(document.includes('aria-live="polite">2 / 2</p>'), document);
  assert.ok(frameTag(document, "home").includes("hidden"));
  assert.equal(frameTag(document, "checkout").includes("hidden"), false);
});

test("the canvas path still passes its kind and keeps the index strip and no counter", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  const document = srcdocOf(reply.body);
  assert.equal(document, servedScene(), "the canvas document is the same document it served before the deck");
  assert.equal(document.includes('class="scene-counter"'), false);
  assert.equal(/<nav class="scene-index"[^>]*hidden/.test(document), false, "the canvas index strip stays visible");
});

test("a canvas whose stored bytes are not a scene is refused instead of rendered blank", async () => {
  const owner = await ownerView({ bytes: new TextEncoder().encode("not a scene"), kind: "canvas", bearer: true });
  assert.deepEqual([owner.status, owner.body], [500, JSON.stringify({ error: "artifact_unavailable" })]);
  const shared = await shareView({ bytes: new TextEncoder().encode("not a scene"), kind: "canvas" });
  assert.deepEqual([shared.status, shared.body], [404, NOT_FOUND_PAGE]);
});

test("PRESERVE: an embedded html artifact keeps its stored bytes in the sandboxed frame", async () => {
  const bytes = new TextEncoder().encode(HTML_SOURCE);
  const reply = await ownerView({
    bytes,
    kind: "html",
    query: "?embed=1",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.csp, VIEWER_CSP);
  assert.equal(reply.body.includes('id="scene-stage"'), false, "no canvas chrome on an html page");
  assert.equal(srcdocOf(reply.body).startsWith(HTML_SOURCE), true, "the stored bytes still reach the frame");
  assert.equal(srcdocOf(reply.body).includes("data-artiflow-bridge"), false, "embed ships no comment bridge");
});

test("PRESERVE: a structured Doc artifact renders inline with its one policy", async () => {
  const bytes = new TextEncoder().encode(MARKDOWN_SOURCE);
  const reply = await ownerView({ bytes, kind: "doc", bearer: true });
  assert.equal(reply.status, 200);
  assert.equal(/<iframe/.test(reply.body), false, "the Doc viewer keeps rendering inline");
  assert.equal(reply.csp, DOCUMENT_CSP, "the Doc page serves its one policy in the response");
  assert.ok(reply.body.includes("Notas"), "the structured heading reaches the page");
  assert.ok(reply.body.includes("negrita"), "the structured paragraph reaches the page");
});
test("a canvas still renders when the comment store cannot be read", async () => {
  const reply = await ownerView({ bytes: SCENE_BYTES, kind: "canvas", bearer: true });
  assert.equal(reply.status, 200);
  const document = srcdocOf(reply.body);
  assert.equal(document.includes('class="scene-pin"'), false, "no pins without threads");
  assert.equal(document.includes('class="scene-orphans"'), false, "and no list either");
  assert.ok(document.includes('id="frame-home"'), "the scene itself still renders");
});

test("the canvas page allows images from its own origin and exactly this instance's origin", async () => {
  const reply = await ownerView({
    bytes: imageSceneBytes(),
    kind: "canvas",
    assetResults: [[{ sha256: IMAGE_DIGEST }]],
    bearer: true,
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.csp, SCENE_PAGE_POLICY, "the icon and the one image source, every other directive unchanged");
  assert.equal((reply.csp?.match(/img-src/g) ?? []).length, 1);
  for (const widened of ["img-src *", "data:", "blob:", "https:"]) assert.equal(reply.csp?.includes(widened), false);
  assert.equal(
    metaPolicyOf(srcdocOf(reply.body)),
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src http://localhost; base-uri 'none'; form-action 'none'",
    "the rendered document carries the same single image source",
  );
  assert.equal(reply.queries, 3, "the reference table is read once, beside the artifact and the comment access row");
});

test("a trailing-slash image origin produces one policy, not two", () => {
  const origin = "http://localhost/";
  const document = renderSceneDocument(scene, undefined, { origin, artifactId: ARTIFACT_ID, digests: new Set() });
  assert.equal(
    metaPolicyOf(document),
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src http://localhost; base-uri 'none'; form-action 'none'",
    "the frame names the origin, never the spelling it arrived in",
  );
  assert.equal(
    sceneHeaders(origin)["content-security-policy"],
    SCENE_PAGE_POLICY,
    "the response header names the same origin the frame does",
  );
});

test("PRESERVE: html keeps its exact policy string and markdown keeps that list without a frame", async () => {
  assert.equal(
    VIEWER_CSP,
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'self'",
    "the viewer policy is byte for byte the one it was before the canvas gained images",
  );
  const html = await ownerView({
    bytes: new TextEncoder().encode(HTML_SOURCE),
    kind: "html",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(html.csp, VIEWER_CSP, "the html page keeps the viewer policy");
  const markdown = await ownerView({
    bytes: new TextEncoder().encode(MARKDOWN_SOURCE),
    kind: "doc",
    bearer: true,
  });
  assert.equal(markdown.csp, DOCUMENT_CSP, "the markdown page serves its one policy in the response");
  assert.equal(
    DOCUMENT_CSP,
    VIEWER_CSP.replace(" frame-src 'self';", ""),
    "which is the viewer list without the frame source, as the meta and header together allowed",
  );
});

test("the owner viewer emits the delivery url for a referenced asset and no share token", async () => {
  const reply = await ownerView({
    bytes: imageSceneBytes(),
    kind: "canvas",
    assetResults: [[{ sha256: IMAGE_DIGEST }]],
    bearer: true,
  });
  const document = srcdocOf(reply.body);
  const tags = imageTagsOf(document);
  assert.equal(tags.length, 1, document);
  const tag = tags[0] ?? "";
  assert.equal(
    tag,
    `<img class="node node-image node-image-asset" data-node-id="shot" alt="shot" src="http://localhost/artifact/${ARTIFACT_ID}/asset/${IMAGE_DIGEST}" style="left:10px;top:20px;width:200px;height:120px;object-fit:contain">`,
    "one image, at the delivery route, in the node's box",
  );
  assert.equal(document.includes("token="), false, "the owner page never embeds a link's token");
  assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(document), false, "the image carries no event handler");
});

test("the public link renders images the same token can fetch", async () => {
  const shared = await shareView({
    bytes: imageSceneBytes(),
    kind: "canvas",
    assetResults: [[{ sha256: IMAGE_DIGEST }]],
  });
  assert.equal(shared.status, 200);
  assert.equal(shared.csp, SCENE_PAGE_POLICY);
  const document = srcdocOf(shared.body);
  const tags = imageTagsOf(document);
  assert.equal(tags.length, 1, document);
  assert.ok(
    (tags[0] ?? "").includes(
      `src="http://localhost/artifact/${ARTIFACT_ID}/asset/${IMAGE_DIGEST}?token=${SHARE_TOKEN}"`,
    ),
    tags[0] ?? "",
  );
});

test("an image the artifact does not reference stays a labelled placeholder on both viewers", async () => {
  const owner = await ownerView({ bytes: imageSceneBytes(), kind: "canvas", assetResults: [[]], bearer: true });
  const shared = await shareView({ bytes: imageSceneBytes(), kind: "canvas", assetResults: [[]] });
  for (const document of [srcdocOf(owner.body), srcdocOf(shared.body)]) {
    assert.deepEqual(imageTagsOf(document), [], "no bytes are fetched for an unreferenced digest");
    assert.ok(document.includes(`<code class="node-image-id">${IMAGE_DIGEST}</code>`), "the placeholder named it");
    assert.ok(document.includes('class="node node-image"'));
  }
});

const ARTBOARD_HTML = "<!doctype html>\n<html><body><h1>Proposal</h1></body></html>";

const artboardScene = (frames: readonly SceneV2["frames"][number][] = [artboardFrame]): SceneV2 => ({
  formatVersion: 2,
  pages: [{ id: "page-one", name: "One" }],
  frames: [...frames],
});

const artboardFrame = {
  id: "hero",
  name: "Hero",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  mode: "fluid" as const,
  page: "page-one",
  html: ARTBOARD_HTML,
};

const nodeFrame = {
  id: "hero",
  name: "Hero",
  x: 0,
  y: 0,
  w: 390,
  h: 640,
  page: "page-one",
  nodes: [rect("hero-card", 10)],
};

const artboardSceneBytes = (frames?: readonly SceneV2["frames"][number][]): Uint8Array =>
  new TextEncoder().encode(canonicalScene(artboardScene(frames)));

const frameSourcesOf = (policy: string): string[] =>
  (/(?:^|;)\s*frame-src ([^;]+)/.exec(policy)?.[1] ?? "").trim().split(/\s+/).filter(Boolean).sort();

const effectiveFrameSources = (...policies: readonly string[]): string[] => {
  const parsed = policies.map(frameSourcesOf).filter((sources) => sources.length > 0);
  if (parsed.length === 0) return [];
  const allowed = parsed.reduce((left, right) => left.filter((source) => right.includes(source)));
  return allowed.length === 1 && allowed[0] === "'none'" ? [] : allowed;
};

test("a v2 scene frames its artboards from data: urls, so the wrapper it inherits must allow them", async () => {
  const reply = await ownerView({
    bytes: artboardSceneBytes(),
    kind: "canvas",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(reply.status, 200);
  const document = srcdocOf(reply.body);
  assert.ok(
    document.includes('src="data:text/html;charset=utf-8;base64,'),
    "the scene document frames each artboard from a data: url",
  );
  assert.deepEqual(
    effectiveFrameSources(reply.csp ?? ""),
    ["'self'", "data:"],
    "the header names the wrapper's own frame and the data: frames the document inside needs",
  );
  assert.deepEqual(
    effectiveFrameSources(reply.csp ?? "", metaPolicyOf(document)),
    ["data:"],
    "both policies together leave the artboard frames allowed; before the header carried data: the lists met at nothing",
  );
  assert.equal(effectiveFrameSources(reply.csp ?? "").includes("*"), false, "no wildcard source joins the exception");
  assert.ok(reply.body.includes(`sandbox="${SANDBOX}"`), "the wrapper frame stays sandboxed without same origin");
  assert.equal(reply.body.includes("allow-same-origin"), false, "the artboard never gains a real origin");
  assert.ok(document.includes('sandbox="allow-scripts"'), "each artboard frame is sandboxed the same way");
});

test("a v1 scene and a v2 scene without artboards keep the exact frame source they had", async () => {
  const v1 = await ownerView({
    bytes: SCENE_BYTES,
    kind: "canvas",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(v1.status, 200);
  assert.equal(v1.csp, SCENE_PAGE_POLICY, "a node scene serves the policy it always served");
  const nodesOnly = await ownerView({
    bytes: artboardSceneBytes([nodeFrame]),
    kind: "canvas",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(nodesOnly.status, 200);
  assert.equal(nodesOnly.csp, SCENE_PAGE_POLICY, "a v2 scene that frames nothing keeps the same policy");
  assert.equal(srcdocOf(nodesOnly.body).includes("data:text/html"), false, "and frames nothing from data:");
});

test("the other wrappers keep their policy: html and markdown frame nothing new, a shared design carries the same exception", async () => {
  const html = await ownerView({
    bytes: new TextEncoder().encode(HTML_SOURCE),
    kind: "html",
    bearer: true,
    commentResults: [[{ access: "owner" }], []],
  });
  assert.equal(html.csp, VIEWER_CSP, "a saved html artifact keeps the viewer policy");
  const markdown = await ownerView({
    bytes: new TextEncoder().encode(MARKDOWN_SOURCE),
    kind: "doc",
    bearer: true,
  });
  assert.equal(markdown.csp, DOCUMENT_CSP, "markdown still frames nothing at all");
  const shared = await shareView({ bytes: artboardSceneBytes(), kind: "canvas" });
  assert.equal(shared.status, 200);
  assert.ok(
    srcdocOf(shared.body).includes("data:text/html"),
    "a shared design carries its inline artboards in the scene itself",
  );
  assert.deepEqual(
    effectiveFrameSources(shared.csp ?? "", metaPolicyOf(srcdocOf(shared.body))),
    ["data:"],
    "and its page allows exactly the frames it serves, with no origin for them either",
  );
  const sharedNodes = await shareView({ bytes: artboardSceneBytes([nodeFrame]), kind: "canvas" });
  assert.equal(sharedNodes.status, 200);
  assert.deepEqual(frameSourcesOf(sharedNodes.csp ?? ""), ["'self'"], "a shared node scene widens nothing");
});

test("an asset id that is not a digest degrades to the placeholder, never to a url", async () => {
  const hostile = `"><script>alert(1)</script>`;
  const reply = await ownerView({
    bytes: imageSceneBytes(hostile),
    kind: "canvas",
    assetResults: [[{ sha256: hostile }]],
    bearer: true,
  });
  const document = srcdocOf(reply.body);
  assert.deepEqual(imageTagsOf(document), []);
  assert.ok(document.includes('class="node node-image"'), document);
  assert.equal(document.includes("<script>alert(1)</script>"), false);
});

test("alt text taken from the scene is escaped on the served page", async () => {
  const hostile = `"><script>alert(1)</script>`;
  const reply = await ownerView({
    bytes: imageSceneBytes(IMAGE_DIGEST, hostile),
    kind: "canvas",
    assetResults: [[{ sha256: IMAGE_DIGEST }]],
    bearer: true,
  });
  const document = srcdocOf(reply.body);
  const tag = imageTagsOf(document)[0] ?? "";
  assert.ok(tag.includes('alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'), tag);
  assert.equal(document.includes(hostile), false);
});
