import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Hono } from "hono";

import {
  ARTIFACT_KINDS,
  editsDocumentInApp,
  editsSceneInApp,
  presentsSlides,
  rendersSandboxedHtml,
  rendersScene,
  type ArtifactKind,
} from "@artiflow/domain/kinds";
import { canonicalScene, type Scene } from "@artiflow/domain/scene";
import { canonicalDocBytes, type DocState } from "@artiflow/domain/doc";

import {
  artifactAssets,
  artifactComments,
  artifactPublicLinks,
  artifactRevisions,
  artifactShares,
} from "../apps/api/src/adapters/postgres/db/artifact-schema.ts";
import type { AppDb, Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import { newRevisionStorageKey } from "../apps/api/src/application/storage/artifact-store.ts";
import { seededStore } from "./helpers/storage-fakes.ts";
import { createLibraryApp, type LibraryOptions } from "../apps/api/src/routes/library.ts";
import { createShareViewerApp } from "../apps/api/src/routes/sharing.ts";
import { sceneCsp, VIEWER_CSP } from "../apps/api/src/viewer/html.ts";
import { DOCUMENT_CSP } from "../apps/api/src/viewer/artifact.ts";
import type { ViewerActions, ViewerAudience, ViewerChrome, ViewerModel } from "../apps/api/src/viewer/model.ts";
import { prepareViewer, type ViewerRequest } from "../apps/api/src/viewer/prepare.ts";
import { renderDocReading } from "@artiflow/domain/doc-render";
import { docSpecializedRenderOptions } from "@artiflow/domain/doc-specialized";

const ARTIFACT_ID = "artifact-one";
const OWNER_ID = "user-owner";
const VIEWER_ID = "user-viewer";
const TOKEN = "a".repeat(43);
const REVISION_ID = "55555555-5555-4555-8555-555555555555";
const REVISION_NUMBER = 3;
const TITLE = "Pricing artifact";
const DOC_NODE_ID = "n_00000000000000000000000000000002";
const MARKDOWN_SOURCE = JSON.stringify({
  formatVersion: 2,
  kind: "doc",
  doc: {
    type: "doc",
    attrs: { schemaVersion: 1 },
    content: [
      {
        type: "heading",
        attrs: { nodeId: "n_00000000000000000000000000000001", level: 1 },
        content: [{ type: "text", text: "Pricing" }],
      },
      {
        type: "paragraph",
        attrs: { nodeId: DOC_NODE_ID },
        content: [{ type: "text", text: "The second paragraph target text." }],
      },
    ],
  },
});
const HTML_SOURCE = `<!doctype html><html><body><h1>Pinned</h1><p>body</p></body></html>`;
const ORIGIN = "http://localhost";
const SCENE: Scene = {
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      page: "page-1",
      nodes: [{ id: "n1", type: "rect", x: 10, y: 10, w: 40, h: 20, fill: "#ffffff" }],
    },
  ],
} as unknown as Scene;

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const bytesOf = (kind: ArtifactKind): Uint8Array =>
  kind === "doc"
    ? canonicalDocBytes(JSON.parse(MARKDOWN_SOURCE) as DocState)
    : new TextEncoder().encode(kind === "html" ? HTML_SOURCE : canonicalScene(SCENE));

const docFragmentOf = (): string => {
  const rendered = renderDocReading(JSON.parse(MARKDOWN_SOURCE), { mode: "screen", ...docSpecializedRenderOptions() });
  assert.equal(rendered.ok, true);
  if (!rendered.ok) throw new Error("the Doc fixture must render");
  return rendered.value.html;
};

const anchorOf = (kind: ArtifactKind): unknown =>
  kind === "html"
    ? { kind: "element", selector: "#hero", textHint: "Hero", point: { x: 0.5, y: 0.5 }, viewportWidth: 1200 }
    : kind === "doc"
      ? {
          kind: "doc",
          tabId: "main",
          nodeId: DOC_NODE_ID,
          targetKind: "block",
          quotedText: "The second paragraph target text.",
        }
      : kind === "canvas"
        ? { kind: "board-point", boardId: "home", nodeId: "n1", x: 0.5, y: 0.5 }
        : { kind: "slide-point", slideId: "home", nodeId: "n1", x: 0.5, y: 0.5 };

const commentOf = (kind: ArtifactKind) => ({
  id: "comment-one",
  artifactId: ARTIFACT_ID,
  authorId: OWNER_ID,
  authorName: "Owner",
  authorImage: null,
  parentId: null,
  anchor: anchorOf(kind),
  body: "please check the wording",
  resolvedAt: null,
  resolvedBy: null,
  revisionId: REVISION_ID,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
});

type Seat = "owner" | "reader" | "commenter" | "editor" | "bearer" | "public-on" | "public-off" | "embed";
const SEATS: readonly Seat[] = ["owner", "reader", "commenter", "editor", "bearer", "public-on", "public-off", "embed"];

const accessOf = (seat: Seat): string | null => {
  if (seat === "public-on" || seat === "public-off") return null;
  if (seat === "owner") return "owner";
  if (seat === "bearer" || seat === "embed") return "commenter";
  return seat;
};
const ownsArtifact = (seat: Seat): boolean => seat === "owner";
const isPublic = (seat: Seat): boolean => seat === "public-on" || seat === "public-off";
const isBearer = (seat: Seat): boolean => seat === "bearer" || seat === "embed";
const appSurfaceOf = (seat: Seat, kind: ArtifactKind): string | null => {
  if (isPublic(seat) || seat === "bearer" || seat === "embed") return null;
  const id = encodeURIComponent(ARTIFACT_ID);
  if (editsSceneInApp(kind)) return `/canvas/${id}?view=canvas`;
  if (presentsSlides(kind)) return `/deck/${id}?view=canvas`;
  if (rendersSandboxedHtml(kind)) return `/view/${id}`;
  if (editsDocumentInApp(kind)) return `/edit/${id}`;
  return null;
};
const showsComments = (seat: Seat): boolean => seat === "public-on";

type Rights = { canComment: boolean; canResolve: boolean; threadCanDelete: boolean; threadCanResolve: boolean };
const RIGHTS: Record<Seat, Rights> = {
  owner: { canComment: true, canResolve: true, threadCanDelete: true, threadCanResolve: true },
  reader: { canComment: false, canResolve: false, threadCanDelete: false, threadCanResolve: false },
  commenter: { canComment: true, canResolve: true, threadCanDelete: false, threadCanResolve: true },
  editor: { canComment: true, canResolve: true, threadCanDelete: false, threadCanResolve: true },
  bearer: { canComment: true, canResolve: true, threadCanDelete: false, threadCanResolve: true },
  "public-on": { canComment: false, canResolve: false, threadCanDelete: false, threadCanResolve: false },
  "public-off": { canComment: false, canResolve: false, threadCanDelete: false, threadCanResolve: false },
  embed: { canComment: true, canResolve: true, threadCanDelete: false, threadCanResolve: true },
};
const CHROME: Record<Seat, ViewerChrome> = {
  owner: "none",
  reader: "none",
  commenter: "none",
  editor: "none",
  bearer: "none",
  "public-on": "anonymous",
  "public-off": "anonymous",
  embed: "embed",
};

const actionsOf = (seat: Seat): ViewerActions =>
  isPublic(seat)
    ? { comment: false, resolve: false, deleteOwn: false, deleteAny: false }
    : {
        comment: RIGHTS[seat].canComment,
        resolve: RIGHTS[seat].canResolve,
        deleteOwn: true,
        deleteAny: ownsArtifact(seat),
      };

const audienceOf = (seat: Seat): ViewerAudience =>
  isPublic(seat)
    ? { kind: "public", showComments: showsComments(seat) }
    : isBearer(seat)
      ? { kind: "bearer", viewerId: VIEWER_ID }
      : { kind: "session", viewerId: VIEWER_ID, access: accessOf(seat) ?? "owner" };

const planKindOf = (seat: Seat, kind: ArtifactKind): "page" | "document" | "none" =>
  isBearer(seat)
    ? "none"
    : rendersScene(kind)
      ? isPublic(seat)
        ? "none"
        : "document"
      : isPublic(seat) && !showsComments(seat)
        ? "none"
        : "page";

const metaUrlOf = (seat: Seat): string => (isPublic(seat) ? `/share/${TOKEN}?meta=1` : `/api/artifacts/${ARTIFACT_ID}`);

const commentsFlagOf = (seat: Seat, kind: ArtifactKind): boolean =>
  isPublic(seat) && showsComments(seat) && !rendersScene(kind);

type Row = {
  id: string;
  artifactId: string;
  ownerId: string;
  title: string;
  kind: string;
  revisionId: string;
  revisionNumber: number;
  sha256: string;
  sizeBytes: number;
  storageKey: string;
  showComments: boolean;
  formatVersion?: number;
};

const rowOf = (seat: Seat, kind: ArtifactKind): Row => {
  const bytes = bytesOf(kind);
  return {
    id: ARTIFACT_ID,
    artifactId: ARTIFACT_ID,
    ownerId: ownsArtifact(seat) ? VIEWER_ID : OWNER_ID,
    title: TITLE,
    kind,
    revisionId: REVISION_ID,
    revisionNumber: REVISION_NUMBER,
    sha256: digestOf(bytes),
    sizeBytes: bytes.length,
    storageKey: newRevisionStorageKey(),
    showComments: showsComments(seat),
  };
};

type Query = Promise<unknown[]> & {
  from: (table: unknown) => Query;
  leftJoin: (table: unknown) => Query;
  innerJoin: (table: unknown) => Query;
  where: () => Query;
  orderBy: () => Query;
  limit: () => Query;
  for: () => Query;
  $dynamic: () => Query;
};

const fakeDb = (row: Row, access: string | null, comments: readonly unknown[], onQuery: () => void): AppDb => {
  const rowsFor = (tables: ReadonlySet<unknown>): unknown[] => {
    if (tables.has(artifactPublicLinks)) return [{ ...row }];
    if (tables.has(artifactShares))
      return access === null ? [] : [{ id: row.id, ownerId: row.ownerId, kind: row.kind, deletedAt: null, access }];
    if (tables.has(artifactComments)) return [...comments];
    if (tables.has(artifactAssets)) return [];
    if (tables.has(artifactRevisions)) return [{ ...row }];
    return [];
  };
  const select = (): Query => {
    const tables = new Set<unknown>();
    const chain = (): Query => query;
    const query: Query = Object.assign(
      Promise.resolve().then(() => {
        onQuery();
        return rowsFor(tables);
      }),
      {
        from: (table: unknown) => {
          tables.add(table);
          return chain();
        },
        leftJoin: (table: unknown) => {
          tables.add(table);
          return chain();
        },
        innerJoin: (table: unknown) => {
          tables.add(table);
          return chain();
        },
        where: chain,
        orderBy: chain,
        limit: chain,
        for: chain,
        $dynamic: chain,
      },
    ) as unknown as Query;
    return query;
  };
  return { select } as unknown as AppDb;
};

const SESSION_AUTH = {
  api: { getSession: async () => ({ user: { id: VIEWER_ID } }) },
} as unknown as LibraryOptions["auth"];

const BEARER: NonNullable<LibraryOptions["bearerVerifier"]> = async (request, handler) =>
  handler(request, { userId: VIEWER_ID, scopes: ["artifacts:read"] });

type Cell = { status: number; page: string; headers: Headers; model: ViewerModel; queries: number };

const requestOf = (seat: Seat): ViewerRequest =>
  isPublic(seat)
    ? { kind: "public", token: TOKEN, showComments: showsComments(seat) }
    : isBearer(seat)
      ? { kind: "bearer", viewerId: VIEWER_ID }
      : { kind: "session", viewerId: VIEWER_ID };

const cellOf = async (seat: Seat, kind: ArtifactKind, grant: string | null = accessOf(seat)): Promise<Cell> => {
  const row = rowOf(seat, kind);
  const comments = [commentOf(kind)];
  const bytes = bytesOf(kind);
  let queries = 0;
  const database = { db: fakeDb(row, grant, comments, () => (queries += 1)) } as unknown as Database;
  const app = new Hono();
  if (isPublic(seat)) app.route("/", createShareViewerApp({ database, store: seededStore(row.storageKey, bytes) }));
  else
    app.route(
      "/",
      createLibraryApp({
        database,
        store: seededStore(row.storageKey, bytes),
        auth: SESSION_AUTH,
        ...(isBearer(seat) ? { bearerVerifier: BEARER } : {}),
      }),
    );
  const query =
    seat === "embed"
      ? "?embed=1"
      : seat === "bearer"
        ? ""
        : editsSceneInApp(kind) || editsDocumentInApp(kind) || presentsSlides(kind)
          ? "?view=canvas"
          : "";
  const response = isPublic(seat)
    ? await app.request(`/share/${TOKEN}`)
    : await app.request(`/artifact/${ARTIFACT_ID}${query}`, {
        headers: isBearer(seat) ? { authorization: "Bearer one" } : { cookie: "session=one" },
      });
  const page = await response.text();
  const model = await prepareViewer({
    db: fakeDb(row, grant, comments, () => undefined),
    artifact: row,
    request: requestOf(seat),
    embed: seat === "embed",
    source: kind === "doc" ? MARKDOWN_SOURCE : null,
    ...(rendersScene(kind) ? { publishedScene: async () => SCENE } : {}),
  });
  return { status: response.status, page, headers: response.headers, model, queries };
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
  return attribute === null ? "" : unescapeAttribute(attribute[1] ?? "");
};

const islandOf = (page: string): Record<string, unknown> | null => {
  const raw = /<script type="application\/json" id="viewer-comments-data">([\s\S]*?)<\/script>/.exec(page)?.[1];
  return raw === undefined ? null : (JSON.parse(raw) as Record<string, unknown>);
};

const barOf = (page: string): string | null => /<header class="vbar">([\s\S]*?)<\/header>/.exec(page)?.[1] ?? null;

const policyOf = (kind: ArtifactKind): string =>
  kind === "doc" ? DOCUMENT_CSP : rendersScene(kind) ? sceneCsp(ORIGIN) : VIEWER_CSP;

const publicBarControls = (seat: Seat, kind: ArtifactKind): string[] => [
  "menu",
  "status",
  ...(showsComments(seat) && !rendersScene(kind) ? ["comments"] : []),
  "signIn",
  "play",
  ...(kind === "doc" || kind === "html" ? ["exit"] : []),
];

const barRegionsOf = (bar: string): Record<string, unknown> => ({
  identity: bar.includes('<span class="vlogo">') && bar.includes("<span>artiflow</span>"),
  controls: [...bar.matchAll(/data-control="([A-Za-z-]+)"/g)].map((match) => match[1]),
});

const refreshFieldsOf = (page: string): Record<string, string> => {
  const raw = /const refresh = \{([^}]*)\};/.exec(page)?.[1] ?? "";
  const fields: Record<string, string> = {};
  for (const match of raw.matchAll(/(\w+):("[^"]*"|[^,]+)/g)) {
    const value = match[2] ?? "";
    fields[match[1] ?? ""] = value.startsWith('"') ? value.slice(1, -1) : value;
  }
  return fields;
};

const threadAt = (island: Record<string, unknown>): Record<string, unknown> => {
  const thread = ((island.threads ?? []) as Record<string, unknown>[])[0];
  assert.ok(thread !== undefined, "the island carries the stored thread");
  return thread;
};

const keysOf = (value: object): string[] => Object.keys(value).sort();

test("no response carries the owner id outside the thread it authored", async () => {
  for (const seat of SEATS) {
    for (const kind of ARTIFACT_KINDS) {
      const label = `${seat} x ${kind}`;
      const href = appSurfaceOf(seat, kind);
      const { page, headers, model } = await cellOf(seat, kind);
      if (href !== null) {
        assert.equal(headers.get("location"), href, `${label} is sent to the app`);
        assert.equal(page.includes(OWNER_ID), false, `${label} redirect carries no owner id`);
        continue;
      }
      for (const value of headers.values()) assert.equal(value.includes(OWNER_ID), false, `${label} header`);
      const island = JSON.stringify(islandOf(page) ?? {});
      assert.equal(
        page.split(OWNER_ID).length - 1,
        island.split(OWNER_ID).length - 1,
        `${label} the id reaches the page only through the island`,
      );
      assert.equal(
        island.split(OWNER_ID).length - 1,
        planKindOf(seat, kind) === "page" ? 1 : 0,
        `${label} the island carries the author it read, and nothing else`,
      );
      assert.equal(
        model.comments.kind === "none" || model.comments.config.threads[0]?.author.id === OWNER_ID,
        true,
        `${label} the plan keeps the author the store reported`,
      );
    }
  }
});

test("the page path reads the artifact, the access and the threads once; a public page reads no access", async () => {
  for (const seat of SEATS) {
    for (const kind of ARTIFACT_KINDS) {
      const expected =
        appSurfaceOf(seat, kind) !== null
          ? 1
          : isPublic(seat)
            ? kind === "doc"
              ? showsComments(seat)
                ? 3
                : 2
              : showsComments(seat) && !rendersScene(kind)
                ? 2
                : 1
            : isBearer(seat)
              ? 2
              : 3;
      assert.equal((await cellOf(seat, kind)).queries, expected, `${seat} x ${kind} query count`);
    }
  }
});

test("the owner seat resolves its access from the projected owner, not from the share table", async () => {
  for (const kind of ARTIFACT_KINDS) {
    const { model } = await cellOf("owner", kind, null);
    assert.deepEqual(
      model.audience,
      { kind: "session", viewerId: VIEWER_ID, access: "owner" },
      `${kind} owner without a share row`,
    );
    assert.deepEqual(model.actions, { comment: false, resolve: false, deleteOwn: true, deleteAny: false });
  }
  for (const seat of ["reader", "commenter", "editor"] as const) {
    const { model } = await cellOf(seat, "html", null);
    assert.deepEqual(
      model.audience,
      { kind: "session", viewerId: VIEWER_ID, access: null },
      `${seat} without a share row has no role to report`,
    );
  }
});

test("the audience matrix: each seat receives only what its grant prepares", async () => {
  for (const seat of SEATS) {
    for (const kind of ARTIFACT_KINDS) {
      const label = `${seat} x ${kind}`;
      const href = appSurfaceOf(seat, kind);
      const { model, page, status, headers } = await cellOf(seat, kind);
      if (href !== null) {
        assert.equal(status, 302, `${label} is sent to the app`);
        assert.equal(headers.get("location"), href, `${label} keeps the viewer parameters`);
        continue;
      }
      assert.equal(status, 200, `${label} serves a page`);

      const digest = digestOf(bytesOf(kind));
      assert.equal(model.id, ARTIFACT_ID, `${label} names its artifact`);
      assert.equal(model.kind, kind, `${label} names its kind`);
      assert.deepEqual(
        model.revision,
        { id: isPublic(seat) ? null : REVISION_ID, number: REVISION_NUMBER, sha256: digest },
        `${label} names the revision of record, and no public page learns its id`,
      );
      assert.deepEqual(model.audience, audienceOf(seat), `${label} records who is reading`);
      assert.equal(model.chrome, CHROME[seat], `${label} decides the chrome`);
      assert.equal(model.title, TITLE, `${label} names its title`);
      assert.equal(model.embed, seat === "embed", `${label} embed marks the embed page alone`);
      assert.deepEqual(
        model.actions,
        actionsOf(seat),
        `${label} records exactly the actions the grant allows and no management entitlement`,
      );
      assert.deepEqual(keysOf(model.actions), ["comment", "deleteAny", "deleteOwn", "resolve"]);
      assert.deepEqual(
        refreshFieldsOf(page),
        {
          metaUrl: metaUrlOf(seat),
          revisionNumber: String(REVISION_NUMBER),
          sha256: digest,
          ...(isPublic(seat) ? { comments: String(commentsFlagOf(seat, kind)) } : {}),
        },
        `${label} refresh plan`,
      );
      assert.deepEqual(model.refresh.plan, { kind: "reload", metaUrl: metaUrlOf(seat) }, `${label} model refresh plan`);
      assert.equal(model.refresh.revisionNumber, REVISION_NUMBER, `${label} refresh revision`);
      assert.equal(model.refresh.sha256, digest, `${label} refresh digest`);
      assert.equal(
        model.refresh.comments,
        isPublic(seat) ? commentsFlagOf(seat, kind) : undefined,
        `${label} refresh comment flag`,
      );

      assert.equal(
        headers.get("content-security-policy"),
        policyOf(kind),
        `${label} serves the one policy its page builder emitted`,
      );
      assert.equal(
        /<meta[^>]+http-equiv/i.test(page),
        false,
        `${label} ships no meta policy that could contradict the header`,
      );
      assert.equal(headers.get("x-content-type-options"), "nosniff", `${label} nosniff`);
      assert.equal(headers.get("cache-control"), "no-store", `${label} no-store`);
      assert.equal(headers.get("x-robots-tag"), isPublic(seat) ? "noindex" : null, `${label} indexability`);

      const bar = barOf(page);
      const embedBar = /<header class="vembed-bar">([\s\S]*?)<\/header>/.exec(page)?.[1] ?? null;
      if (model.chrome === "embed") {
        assert.equal(bar, null, `${label} the embed page draws no anonymous bar`);
        assert.notEqual(embedBar, null, `${label} renders the embed bar`);
        assert.ok((embedBar ?? "").includes('<span class="vembed-logo">artiflow</span>'), `${label} wordmark`);
        assert.ok((embedBar ?? "").includes(`>${TITLE}<`), `${label} title`);
        assert.ok((embedBar ?? "").includes(">You can view<"), `${label} viewer status`);
        assert.ok((embedBar ?? "").includes(`>v${REVISION_NUMBER}<`), `${label} version`);
        assert.ok(
          (embedBar ?? "").includes(`<a class="vembed-open" href="/artifact/${ARTIFACT_ID}"`),
          `${label} Open in Artiflow link`,
        );
        assert.ok((embedBar ?? "").includes(">Open in Artiflow<"), `${label} link label`);
        assert.equal((embedBar ?? "").includes("vbar-"), false, `${label} no anonymous bar class`);
        assert.equal((embedBar ?? "").includes("Share"), false, `${label} no Share`);
        assert.equal((embedBar ?? "").includes("Back to library"), false, `${label} no Back to library`);
        assert.equal(/<button/.test(embedBar ?? ""), false, `${label} the embed bar mounts no button`);
        assert.equal(/<[a-z][^>]*\sdata-control=/.test(page), false, `${label} embed renders no control`);
        for (const [name, needle] of [
          ["comments host", 'id="viewer-comments"'],
          ["comments config", 'id="viewer-comments-data"'],
          ["comments bundle", '<script type="module"'],
          ["bridge", "data-artiflow-bridge"],
          ["pins", "let PINS"],
          ["comments shell class", "comments-available"],
        ] as const)
          assert.equal(page.includes(needle), false, `${label} embed ships no ${name}`);
        if (kind === "html")
          assert.equal(srcdocOf(page), HTML_SOURCE, `${label} embed hands the frame the stored bytes`);
        if (kind === "doc")
          assert.equal(
            /<main class="mdpage" id="document">([\s\S]*?)<\/main>/.exec(page)?.[1],
            docFragmentOf(),
            `${label} embed renders the document and nothing else`,
          );
      } else if (model.chrome === "none") {
        assert.equal(bar, null, `${label} embed renders no bar`);
        assert.equal(/<[a-z][^>]*\sdata-control=/.test(page), false, `${label} embed renders no control`);
        for (const [name, needle] of [
          ["comments host", 'id="viewer-comments"'],
          ["comments config", 'id="viewer-comments-data"'],
          ["comments bundle", '<script type="module"'],
          ["bridge", "data-artiflow-bridge"],
          ["pins", "let PINS"],
          ["comments shell class", "comments-available"],
        ] as const)
          assert.equal(page.includes(needle), false, `${label} embed ships no ${name}`);
        if (kind === "html")
          assert.equal(srcdocOf(page), HTML_SOURCE, `${label} embed hands the frame the stored bytes`);
        if (kind === "doc")
          assert.equal(
            /<main class="mdpage" id="document">([\s\S]*?)<\/main>/.exec(page)?.[1],
            docFragmentOf(),
            `${label} embed renders the document and nothing else`,
          );
      } else {
        assert.notEqual(bar, null, `${label} renders the shell bar`);
        assert.deepEqual(
          barRegionsOf(bar ?? ""),
          { identity: true, controls: publicBarControls(seat, kind) },
          `${label} the bar cells follow the kind and the comments option`,
        );
        assert.ok((bar ?? "").includes(TITLE), `${label} the bar names the artifact`);
        assert.ok((bar ?? "").includes(`data-version="${REVISION_NUMBER}"`), `${label} the version is a fact`);
        assert.ok((bar ?? "").includes('data-control="signIn"'), `${label} Sign in is a bar cell`);
        assert.equal(/vbar-focus/.test(page), false, `${label} no control is addressed by a class`);
      }
      if (model.chrome === "none") {
        assert.equal(page.match(/<a /g)?.length ?? 0, 0, `${label} embed links nowhere`);
        assert.equal(page.includes(TITLE), false, `${label} the artifact title reaches no bar-less page`);
      } else if (model.chrome === "embed") {
        assert.equal(page.match(/<a /g)?.length ?? 0, 1, `${label} only the embed bar links anywhere`);
        assert.ok(page.includes(TITLE), `${label} the embed bar names the artifact`);
      } else {
        assert.ok(
          page.includes('<a class="vb" href="/login" data-control="signIn"'),
          `${label} Sign in is a plain link`,
        );
        assert.ok(page.includes(TITLE), `${label} the public shell names the artifact`);
      }

      const plan = model.comments;
      assert.equal(plan.kind, planKindOf(seat, kind), `${label} comment plan`);
      assert.equal(page.includes('data-island="actions"'), false, `${label} no seat mounts a management island`);
      assert.equal(page.includes('id="viewer-management-data"'), false, `${label} no seat ships a menu config`);
      assert.equal(islandOf(page) !== null, plan.kind === "page", `${label} island only where the plan mounts it`);
      assert.equal(page.includes('id="viewer-comments"'), plan.kind === "page", `${label} margin host`);
      assert.equal(/<script type="module"/.test(page), plan.kind === "page", `${label} bundle`);
      if (!rendersScene(kind))
        assert.equal(page.includes("comments-available"), plan.kind === "page", `${label} shell class`);

      if (plan.kind === "page") {
        const island = islandOf(page) ?? {};
        assert.equal(island.canComment, RIGHTS[seat].canComment, `${label} island canComment`);
        assert.equal(island.canResolve, RIGHTS[seat].canResolve, `${label} island canResolve`);
        assert.equal(threadAt(island).canDelete, RIGHTS[seat].threadCanDelete, `${label} island thread canDelete`);
        assert.equal(threadAt(island).canResolve, RIGHTS[seat].threadCanResolve, `${label} island thread canResolve`);
        assert.equal(island.canComment, plan.config.canComment, `${label} island and model agree on canComment`);
        assert.equal(island.canResolve, plan.config.canResolve, `${label} island and model agree on canResolve`);
        assert.deepEqual(island.endpoints, plan.config.endpoints, `${label} island and model agree on endpoints`);
        assert.equal(
          keysOf(island).includes("revisionId"),
          !isPublic(seat),
          `${label} only a session viewer learns the revision id`,
        );
        assert.deepEqual(
          plan.config.endpoints,
          isPublic(seat)
            ? { comments: `/share/${TOKEN}/comments`, resolve: "", deleteComment: "" }
            : {
                comments: `/api/artifacts/${ARTIFACT_ID}/comments`,
                resolve: `/api/artifacts/${ARTIFACT_ID}/comments`,
                deleteComment: `/api/artifacts/${ARTIFACT_ID}/comments`,
                list: `/artifact/${ARTIFACT_ID}/comments`,
              },
          `${label} endpoints come from the audience`,
        );
      }
      if (plan.kind !== "none")
        assert.equal(plan.config.threads.length, 1, `${label} the stored thread reaches the plan`);

      if (kind === "doc") assert.equal(/<iframe/.test(page), false, `${label} markdown mounts no frame`);
      else assert.equal((page.match(/<iframe /g) ?? []).length, 1, `${label} one frame`);
      if (kind !== "doc") {
        assert.ok(page.includes('sandbox="allow-scripts"'), `${label} script sandbox`);
        assert.equal(/allow-same-origin|allow-forms|allow-popups|allow-top-navigation/.test(page), false);
      }
      if (kind === "html")
        assert.equal(
          srcdocOf(page).includes("data-artiflow-bridge"),
          plan.kind === "page",
          `${label} the bridge rides the payload only where the margin mounts`,
        );
      if (rendersScene(kind))
        assert.equal(
          (srcdocOf(page).match(/data-thread-id="comment-one"/g) ?? []).length,
          plan.kind === "document" ? 1 : 0,
          `${label} scene pins follow the document plan`,
        );
    }
  }
});

test("the audience vocabulary is the audience the routes pass through", async () => {
  assert.deepEqual(keysOf((await cellOf("bearer", "html")).model.audience), ["kind", "viewerId"]);
  assert.deepEqual(keysOf((await cellOf("reader", "html")).model.audience), ["access", "kind", "viewerId"]);
  assert.deepEqual(keysOf((await cellOf("public-on", "html")).model.audience), ["kind", "showComments"]);
});

const sourceOf = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const librarySource = sourceOf("../apps/api/src/routes/library.ts");
const sharingSource = sourceOf("../apps/api/src/routes/sharing.ts");
const libraryQueriesSource = sourceOf("../apps/api/src/adapters/postgres/artifact-library.ts");
const publicLinksSource = sourceOf("../apps/api/src/adapters/postgres/public-links.ts");
const prepareSource = sourceOf("../apps/api/src/viewer/prepare.ts");
const modelSource = sourceOf("../apps/api/src/viewer/model.ts");
const htmlSource = sourceOf("../apps/api/src/viewer/html.ts");
const barSource = sourceOf("../apps/api/src/viewer/chrome/bar.ts");
const artifactSource = sourceOf("../apps/api/src/viewer/artifact.ts");
const islandSource = sourceOf("../apps/dashboard/src/viewer-comments.tsx");

test("one shell for the four formats: the chrome decides whether it is drawn, the cell lists decide the rest", () => {
  const barSource = sourceOf("../apps/api/src/viewer/chrome/bar.ts");
  const cellsSource = sourceOf("../apps/api/src/viewer/chrome/shell-cells.ts");
  assert.equal(
    /artifactControlsOf|canComment|deleteAny|deleteOwn|resolve/.test(barSource),
    false,
    "the shell renderer decides no state",
  );
  for (const field of ["facts", "content"])
    assert.match(barSource, new RegExp(`readonly ${field}`), `the shell reads ${field}`);
  for (const caller of [artifactSource, sourceOf("../apps/api/src/viewer/views/markdown.ts")])
    assert.match(caller, /publicShell\(\{/, "every format takes its shell from the one builder");
  assert.equal(
    [...artifactSource.matchAll(/publicShell\(\{/g)].length +
      [...sourceOf("../apps/api/src/viewer/views/markdown.ts").matchAll(/publicShell\(\{/g)].length,
    2,
    "there is no second shell builder",
  );
  assert.equal(/<header/.test(artifactSource + barSource), true, "the header markup lives in the shell");
  assert.equal(/<header/.test(sourceOf("../apps/api/src/viewer/views/markdown.ts")), false, "not in a view");
  assert.equal(barSource.includes("kinds.ts"), false, "the shell renderer imports no kind vocabulary");
  assert.match(
    cellsSource,
    /artifactControlsOf\(\{/,
    "the cell lists take the state of every control from the domain model",
  );
  assert.match(cellsSource, /access: "reader"/, "as the reader of a link");
  assert.match(cellsSource, /entry: "link"/, "entered from the public link");
  assert.match(cellsSource, /phase: phaseOf\(facts\)/, "the phase follows the content the link has");
});

test("one bar for the four formats: the chrome decides whether it is drawn, and the kind decides nothing", () => {
  assert.match(barSource, /props\.chrome === "none"/, "the model's chrome is the only reason to draw nothing");
  assert.match(barSource, /props\.chrome === "embed"/, "the embed chrome draws its own read-only bar");
  for (const field of ["chrome", "control", "artifactId", "kind", "title", "revisionNumber"])
    assert.match(barSource, new RegExp(`readonly ${field}`), `the bar reads ${field}`);
  for (const retired of ["backHref", "meta", "management", "versions"])
    assert.equal(barSource.includes(retired), false, `the bar reads no ${retired} any more`);
  const markdownSource = sourceOf("../apps/api/src/viewer/views/markdown.ts");
  for (const caller of [artifactSource, markdownSource])
    assert.match(caller, /artifactBar\(/, "every format takes its header from the one bar");
  assert.equal(
    [...artifactSource.matchAll(/artifactBar\(/g)].length + [...markdownSource.matchAll(/artifactBar\(/g)].length,
    2,
    "there is no second header builder",
  );
  assert.equal(/<header/.test(artifactSource + barSource), true, "the header markup lives in the bar");
  assert.equal(/<header/.test(markdownSource), false, "not in a view");
});

test("controls are addressed by data-control, so no lookup depends on a class", () => {
  const shellScriptSource = sourceOf("../apps/api/src/viewer/shell-script.ts");
  for (const [name, source] of [
    ["the shell script", shellScriptSource],
    ["the shell renderer", barSource],
    ["the comments island", islandSource],
  ] as const) {
    assert.equal(/vbar-focus/.test(source), false, `${name} never names the focus class`);
    assert.equal(/vbar-actions/.test(source), false, `${name} never names the actions class`);
  }
  assert.match(shellScriptSource, /\[data-control="/, "the shell script finds its controls by attribute");
  assert.match(
    barSource,
    /data-control="\$\{escapeAttribute\(value\.id\)\}"/,
    "every cell carries its own data-control",
  );
  assert.equal(
    /querySelector<HTMLElement>\('\[data-control="actions"\]'\)/.test(islandSource),
    false,
    "nothing mounts into the bar's action slot",
  );
  assert.equal(
    /dataset\.control|\[data-control="actions"\]/.test(islandSource),
    false,
    "the shared page mounts no control into the bar, because it offers no write action",
  );
  assert.equal(/className = "vbar-/.test(islandSource), false, "the comment controls borrow no control class");
});

test("one authorized preparation: both routes call prepareViewer and decide none of it themselves", () => {
  for (const [name, source] of [
    ["library", librarySource],
    ["sharing", sharingSource],
  ] as const) {
    assert.match(source, /await prepareViewer\(\{/, `${name} prepares the page through the one entry point`);
    for (const derived of [
      /loadViewerComments[<(]/,
      /commentDocument\(/,
      /viewerCommentsConfig\(/,
      /bridgeNonce\(/,
      /bridgePins\(/,
      /htmlBridgeScript\(/,
      /refreshPlan\(/,
      /viewerCommentsAssets\(/,
      /bridgeComments\(/,
      /marginalComments\(/,
    ])
      assert.equal(derived.test(source), false, `${name} derives nothing itself: ${String(derived)}`);
    assert.match(source, /markdownView\(model, /, `${name} still calls the markdown builder with model values`);
    assert.match(source, /htmlView\(model, /, `${name} still calls the html builder with model values`);
    assert.match(source, /sceneView\(model, /, `${name} still calls the scene builder with model values`);
  }
  for (const owned of [
    /loadViewerComments[<(]/,
    /commentDocument\(/,
    /listComments\(/,
    /viewerCommentsConfig\(/,
    /bridgeNonce\(/,
    /refreshPlan\(/,
    /viewerCommentsAssets\(/,
  ])
    assert.match(prepareSource, owned, `prepare owns ${String(owned)}`);
  assert.equal(
    [...prepareSource.matchAll(/refreshPlan\(/g)].length,
    2,
    "both audiences' refresh plans are built here, and nowhere else",
  );
  assert.match(prepareSource, /refreshPlan\(`\/api\/artifacts\/\$\{artifact\.id\}`\)/, "the session poll target");
  assert.match(
    prepareSource,
    /refreshPlan\(input\.refreshMetaUrl \?\? `\/share\/\$\{request\.token\}\?meta=1`\)/,
    "the public poll target keeps the base meta URL and accepts the tab-scoped override",
  );
  assert.match(sharingSource, /refreshMetaUrl/, "the public route supplies the tab-scoped meta URL");
});

test("ownership is projected, not inferred from the reader", () => {
  assert.match(libraryQueriesSource, /ownerId: artifacts\.ownerId,/, "the artifact projection carries its owner");
  assert.match(publicLinksSource, /ownerId: artifacts\.ownerId,/, "so does the public one");
  const signature = /const viewerPage = async \(([^)]*)\)/.exec(librarySource)?.[1] ?? "";
  assert.match(signature, /viewerId: string/, "the page parameter that receives the reader is named for the reader");
  assert.equal(/ownerId/.test(signature), false, "no page parameter calls the reader an owner");
  assert.match(librarySource, /kind: "bearer", viewerId/, "the bearer audience is built from the reader");
  assert.match(librarySource, /kind: "session", viewerId/, "the session audience is built from the reader");
  assert.match(sharingSource, /kind: "public", token, showComments/, "the public audience is built from the link");
  assert.match(modelSource, /export type ViewerChrome = "anonymous" \| "none" \| "embed"/, "the chrome vocabulary");
  assert.match(modelSource, /readonly title: string;/, "the model carries the title the embed bar shows");
  assert.match(
    modelSource,
    /export type RefreshPlan = \{ kind: "reload"; metaUrl: string \} \| \{ kind: "none" \}/,
    "the refresh plan lives in the viewer model",
  );
  assert.match(htmlSource, /export type \{ RefreshPlan \} from "\.\/model\.ts"/, "and is re-exported where it was");
  assert.equal(/^export type RefreshPlan =/m.test(htmlSource), false, "html no longer declares it");
});

test("library pages render Docs through the shared reader and refuse unknown revisions typed", async () => {
  const doc = JSON.stringify({
    formatVersion: 2,
    kind: "doc",
    doc: {
      type: "doc",
      attrs: { schemaVersion: 1 },
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: "n_0123456789abcdef0123456789abcdef" },
          content: [{ type: "text", text: "Contenido <script>alert(1)</script>" }],
        },
        {
          type: "image",
          attrs: {
            nodeId: "n_00112233445566778899aabbccddeeff",
            kind: "asset",
            sha256: "c".repeat(64),
            alt: "Imagen sin autorización",
            caption: null,
            width: null,
            alignment: null,
          },
        },
      ],
    },
  });
  const pageFor = async (formatVersion: number) => {
    const bytes = new TextEncoder().encode(doc);
    const base = rowOf("bearer", "doc");
    const row: Row = {
      ...base,
      sha256: digestOf(bytes),
      sizeBytes: bytes.length,
      formatVersion,
    };
    const database = { db: fakeDb(row, "commenter", [], () => undefined) } as unknown as Database;
    const app = new Hono().route(
      "/",
      createLibraryApp({
        database,
        store: seededStore(row.storageKey, bytes),
        auth: SESSION_AUTH,
        bearerVerifier: BEARER,
      }),
    );
    return app.request(`/artifact/${ARTIFACT_ID}`, {
      headers: { authorization: "Bearer one", accept: "application/json" },
    });
  };
  const documentPage = await pageFor(2);
  assert.equal(documentPage.status, 200);
  const html = await documentPage.text();
  assert.match(html, /<main class="mdpage" id="document"><article class="doc" data-format-version="2"/);
  assert.match(html, /Contenido &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.equal(/<script>alert\(1\)<\/script>/.test(html), false);
  assert.match(html, /@media print/, "the shared reading styles travel with the Doc viewer");
  assert.equal(html.includes("<img"), false, "an unauthorised Doc image stays unmaterialised");
  assert.match(html, /Imagen sin autorización/);
  const unknown = await pageFor(3);
  assert.equal(unknown.status, 409);
  assert.deepEqual(await unknown.json(), { error: "unsupported_document_version", formatVersion: 3 });
});
