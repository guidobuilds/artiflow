import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import {
  fetchArtifacts,
  formatBytes,
  getPublicClient,
  parseArtifactList,
} from "../apps/dashboard/src/lib/auth-client.ts";
import { createManualArtifact, parseManualArtifact } from "../apps/dashboard/src/lib/artifact-api.ts";
import { labelFor, editsDocumentInApp, editsSceneInApp } from "@artiflow/domain/kinds";
import { safeInternalPath } from "../apps/dashboard/src/lib/utils.ts";
import { dashboardCss } from "./helpers/dashboard-css.ts";

type Call = { url: string; init: RequestInit };
const realFetch = globalThis.fetch;

function useFetch(reply: (call: Call, index: number) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const call: Call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return reply(call, calls.length - 1);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const artifact = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Artifact ${id}`,
  createdAt: "2026-10-19T08:30:00.000Z",
  updatedAt: "2026-10-19T09:00:00.000Z",
  observedSizeBytes: 1536,
  revisionCount: 2,
  revisionNumber: 3,
  currentRevisionId: "rev-2",
  sha256: "a".repeat(64),
  ...extra,
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("SPA 404 shows the safely rendered requested path in a terminal sample", () => {
  const page = source("../apps/dashboard/src/components/app/NotFoundPage.tsx");
  assert.match(page, /const requestedPath = window\.location\.pathname/);
  assert.match(page, /<Terminal\b[\s\S]*GET \{requestedPath\}[\s\S]*<\/Terminal>/);
  assert.match(page, /className="caret"/);
  assert.doesNotMatch(page, /dangerouslySetInnerHTML/);
  assert.match(page, /<a\s+href="\/"[^>]*>\s*Back to your library\s*<\/a>/);
  const css = dashboardCss();
  assert.match(css, /\.caret\s*\{/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  const guards = source("../apps/dashboard/src/auth/route-guards.ts");
  assert.match(guards, /export function loginTarget\(/);
  assert.match(source("../apps/dashboard/src/router.tsx"), /beforeLoad: requireSession/);
});

test("authorization states remain perceivable without decorative status tags", () => {
  const login = source("../apps/dashboard/src/auth/LoginPage.tsx");
  const consent = source("../apps/dashboard/src/auth/ConsentPage.tsx");
  for (const page of [login, consent]) {
    assert.doesNotMatch(page, /<Tag\b/);
    assert.match(page, /aria-busy=/);
    assert.match(page, /role="alert"/);
    assert.match(page, /disabled=\{busy\}/);
  }
  assert.match(login, /Checking your account…/);
  assert.match(login, /Continuing authorization…/);
  assert.match(consent, /Loading the requesting application/);
});

test("ordinary authorization links use neutral underlined styling", () => {
  for (const path of ["library/LibraryPage.tsx", "auth/LoginPage.tsx", "auth/ConsentPage.tsx"]) {
    const links = source(`../apps/dashboard/src/${path}`).match(/<a\s[^>]*>/g) ?? [];
    for (const link of links) {
      assert.doesNotMatch(link, /accent/);
      assert.match(link, /text-fg(?:-muted)?\b/);
      assert.match(link, /underline/);
    }
  }
});

test("the public link copies when known and offers a selectable address when the clipboard refuses", () => {
  const share = source("../apps/dashboard/src/share/share-content.tsx");
  const publicLink = source("../apps/dashboard/src/share/public-link.ts");
  assert.match(publicLink, /copyAddress/);
  assert.match(publicLink, /toast\.toast\("Link copied"\)/);
  assert.match(
    publicLink,
    /Renew the link to copy it: the address is only shown once/,
    "an unknown address cannot be copied and says why",
  );
  assert.match(share, /knownUrl === null \? LINK_COPY_REASON : undefined/);
  assert.match(share, /urlField && knownUrl !== null \? \(/);
  assert.match(share, /readOnly/);
  assert.match(share, /Link options/);
  assert.match(share, /aria-expanded=\{linkOptionsOpen\}/);
  assert.match(share, /Follow the latest publication/);
  assert.match(share, /Stay on one version/);
  assert.match(share, /Renew link/);
  assert.match(share, /Renew this link\? The current address stops working for everyone who has it\./);
  assert.match(share, /Turn off this link\? It stops working right away for everyone who has it\./);
  assert.match(share, /Turn off/);
  assert.match(share, /Keep it/);
});

test("library and sign-in omit development copy while polling remains wired", () => {
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  assert.doesNotMatch(library, /VIEWER_NOTE|REFRESH_NOTE|Refreshing…|>Refresh</);
  assert.match(library, /useQuery\(libraryOwnedQuery\)/);
  assert.match(library, /useQuery\(librarySharedQuery\)/);
  assert.match(library, /invalidateLibrary\(/);
  assert.match(source("../apps/dashboard/src/query/library.ts"), /refetchInterval: LIBRARY_POLL_MS/);
  assert.match(source("../apps/dashboard/src/query/library.ts"), /refetchIntervalInBackground: true/);
  assert.doesNotMatch(
    source("../apps/dashboard/src/auth/LoginPage.tsx"),
    /local account|127\.0\.0\.1|No email is sent/,
  );
  const html = source("../apps/dashboard/index.html");
  assert.match(html, /<title>Artiflow<\/title>/);
  assert.doesNotMatch(html, /name="description"/);
});

test("authorization section labels use sentence case and preserve technical acronyms", () => {
  assert.match(source("../apps/dashboard/src/auth/LoginPage.tsx"), />\s*Sign in to continue\s*</);
  assert.match(source("../apps/dashboard/src/auth/ConsentPage.tsx"), />\s*It will be able to\s*</);
  assert.match(
    source("../apps/dashboard/src/library/LibraryPage.tsx"),
    /label: labelFor\(/,
    "the page takes its kind labels from the registry instead of naming them itself",
  );
  assert.equal(labelFor("html"), "Page");
});

test("the delete dialog takes exactly the three fields it shows, and the library hands it those", () => {
  const modal = source("../apps/dashboard/src/library/DeleteModal.tsx");
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  assert.match(modal, /artifact: \{ id: string; title: string; kind: string \}/, "three fields, no more");
  assert.equal(/sizeLabel|versionsLabel/.test(modal), false, "no count or size reaches the dialog");
  assert.match(modal, /labelFor\(artifact\.kind\)/, "the kind it is handed is the kind it shows");
  assert.match(
    library,
    /<DeleteModal\s+artifact=\{\{\s*id: active\.artifact\.id,\s*title: active\.artifact\.title,\s*kind: active\.artifact\.kind,?\s*\}\}/,
    "the library hands it exactly those three",
  );
});

test("the list payload maps to only what the page renders, in same-origin links", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-19T11:00:00.000Z") });
  useFetch(() =>
    json({
      artifacts: [
        artifact("art-1", { kind: "html" }),
        artifact("art-2", { title: "  ", observedSizeBytes: null, revisionCount: 1 }),
        artifact("art-3", { observedSizeBytes: 0, revisionCount: 0, revisionNumber: null }),
      ],
    }),
  );
  const result = await fetchArtifacts();
  assert.equal(result.ok, true);
  const rows = result.ok ? result.value : [];
  assert.deepEqual(rows[0], {
    id: "art-1",
    title: "Artifact art-1",
    kind: "html",
    createdLabel: "2026-10-19",
    createdAt: "2026-10-19T08:30:00.000Z",
    updatedAt: "2026-10-19T09:00:00.000Z",
    sizeLabel: "1.5 KB",
    versionsLabel: "2 versions",
    verLabel: "v3",
    relLabel: "2h",
    viewerHref: "/artifact/art-1",
  });
  assert.deepEqual(
    [rows[1]?.title, rows[1]?.sizeLabel, rows[1]?.versionsLabel],
    ["Untitled artifact", "size unknown", "1 version"],
  );
  assert.deepEqual([rows[2]?.sizeLabel, rows[2]?.versionsLabel, rows[2]?.verLabel], ["0 B", "no version yet", ""]);
  assert.deepEqual(
    rows.map((row) => /^\/artifact\/[^/]+$/.test(row.viewerHref)),
    [true, true, true],
  );
});

test("a canvas row opens in the canvas editor while a document row keeps the markdown editor", () => {
  const rows = parseArtifactList({
    artifacts: [artifact("canvas-1", { kind: "canvas", title: "Board" }), artifact("doc-1", { kind: "doc" })],
  });
  const canvas = rows?.[0];
  const doc = rows?.[1];
  assert.equal(canvas?.kind, "canvas");
  assert.equal(doc?.kind, "doc");
  assert.equal(editsSceneInApp(canvas?.kind ?? ""), true, "the canvas row is routed by the registry, not by a name");
  assert.equal(editsSceneInApp(doc?.kind ?? ""), false);
  assert.equal(editsDocumentInApp(doc?.kind ?? ""), true, "a doc still needs the text gate before the markdown editor");
  assert.equal(editsDocumentInApp(canvas?.kind ?? ""), false);
  assert.equal(canvas?.viewerHref, "/artifact/canvas-1", "the read-only viewer stays addressable for every row");
});

test("kind rides the summary: a known kind stays itself and an unrecognised one degrades to unknown", () => {
  const rows = parseArtifactList({
    artifacts: [
      artifact("doc", { kind: "doc" }),
      artifact("page", { kind: "html" }),
      artifact("legacy", {}),
      artifact("foreign", { kind: "pptx" }),
    ],
  });
  assert.deepEqual(
    rows?.map(({ kind }) => kind),
    ["doc", "html", "unknown", "unknown"],
    "a kind this build cannot explain is reported as unknown instead of being claimed as html",
  );
});

test("raw library timestamps preserve strings and map other values to null", () => {
  const rows = parseArtifactList({
    artifacts: [artifact("a", { createdAt: null, updatedAt: 42 }), artifact("b", { updatedAt: undefined })],
  });
  assert.deepEqual(
    rows?.map(({ createdAt, updatedAt, createdLabel }) => ({ createdAt, updatedAt, createdLabel })),
    [
      { createdAt: null, updatedAt: null, createdLabel: "date unknown" },
      { createdAt: "2026-10-19T08:30:00.000Z", updatedAt: null, createdLabel: "2026-10-19" },
    ],
  );
});

test("short updated labels cover minute, hour, day and calendar boundaries with created fallback", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-25T12:00:00.000Z") });
  const times = [
    "2026-10-25T12:00:00.000Z",
    "2026-10-25T11:01:00.000Z",
    "2026-10-25T11:00:00.000Z",
    "2026-10-24T13:00:00.000Z",
    "2026-10-24T12:00:00.000Z",
    "2026-10-19T12:00:00.000Z",
    "2026-10-18T12:00:00.000Z",
  ];
  const rows = parseArtifactList({
    artifacts: [
      ...times.map((updatedAt) => artifact(updatedAt, { updatedAt })),
      artifact("fallback", { updatedAt: null, createdAt: "2026-10-25T10:00:00.000Z", revisionNumber: undefined }),
      artifact("unknown", { updatedAt: "invalid", createdAt: null }),
    ],
  });
  assert.deepEqual(
    rows?.map(({ relLabel }) => relLabel),
    ["now", "59m", "1h", "23h", "1d", "6d", "Oct 18", "2h", "date unknown"],
  );
  assert.equal(rows?.[7]?.verLabel, "");
  assert.equal(
    parseArtifactList({ artifacts: [artifact("valid"), {}] }),
    null,
    "one invalid row still unverifies the entire list",
  );
});

test("sizes are human readable and never guessed for a missing value", () => {
  assert.deepEqual([0, 1023, 1536, 16 * 1024 * 1024].map(formatBytes), ["0 B", "1023 B", "1.5 KB", "16 MB"]);
  assert.deepEqual([null, Number.NaN].map(formatBytes), ["size unknown", "size unknown"]);
});

test("return paths allow only internal paths without whitespace or backslashes", () => {
  for (const value of ["/", "/library?x=1", "/consent?client_id=x&scope=openid%20email"]) {
    assert.equal(safeInternalPath(value), value);
  }
  for (const value of ["", "//evil.com", "/\\evil", "https://x", " /x", "/x y", "/x\n", "/\tevil.com", "/x\\y"]) {
    assert.equal(safeInternalPath(value), null, JSON.stringify(value));
  }
});

test("only the consent screen still replaces the route when the request needs a session", () => {
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  const consent = source("../apps/dashboard/src/auth/ConsentPage.tsx");
  assert.match(
    consent,
    /window\.location\.replace\(loginHref\(window\.location\.pathname, window\.location\.search\)\)/,
  );
  assert.match(consent, /redirecting/);
  assert.match(consent, /return null/);
  assert.doesNotMatch(library, /window\.location\.replace/);
  assert.doesNotMatch(library, /redirecting/);
  assert.match(library, /if \(view\.kind === "loading"\) return null;/);
  const auth = source("../apps/dashboard/src/auth/AuthScreen.tsx");
  assert.match(auth, /safeInternalPath\(new URLSearchParams\(search\)\.get\("return"\) \?\? ""\) \?\? "\/"/);
  assert.match(auth, /window\.location\.assign\(returnPath\)/);
});

test("consent read distinguishes a missing session from retryable errors", async () => {
  useFetch(() => json({ error: "unauthorized" }, 401));
  assert.deepEqual(await getPublicClient("client"), {
    ok: false,
    error: "This browser has no signed-in account, so nothing can be approved. Sign in first.",
    signInRequired: true,
  });
  useFetch(() => json({}, 500));
  const failed = await getPublicClient("client");
  assert.equal(failed.ok === false && failed.signInRequired, false);
});

test("no session signals navigation instead of an empty library", async () => {
  const calls = useFetch(() => json({ error: "unauthorized" }, 401));
  const result = await fetchArtifacts();
  assert.equal(result.ok === false && result.signInRequired, true);
  assert.equal(result.ok === false && /sign in/i.test(result.error), true);
  assert.deepEqual(
    [calls[0]?.url, calls[0]?.init.method, calls[0]?.init.cache, calls[0]?.init.credentials],
    ["/api/artifacts", "GET", "no-store", "same-origin"],
  );
});

test("a failing or unreadable list is a generic error, never server text or an empty list", async () => {
  useFetch(() => json({ message: "db password secret-value" }, 500));
  const failed = await fetchArtifacts();
  assert.equal(failed.ok === false && failed.error.includes("secret-value"), false);
  assert.equal(failed.ok === false && failed.signInRequired, false);
  useFetch(() => json({ artifacts: "not-a-list" }));
  assert.equal((await fetchArtifacts()).ok, false);
  assert.equal(parseArtifactList({ artifacts: [{}] }), null);
  assert.deepEqual(parseArtifactList({ artifacts: [] }), []);
  globalThis.fetch = (async () => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:8787");
  }) as typeof fetch;
  const offline = await fetchArtifacts();
  assert.equal(offline.ok === false && offline.error.includes("ECONNREFUSED"), false);
});

test("refresh refetches the list instead of reusing the previous answer", async () => {
  const calls = useFetch((_call, index) => json({ artifacts: index === 0 ? [] : [artifact("art-1")] }));
  assert.deepEqual(await fetchArtifacts(), { ok: true, value: [] });
  const second = await fetchArtifacts();
  assert.equal(second.ok === true && second.value.length, 1);
  assert.equal(calls.length, 2);
});

test("the connect overlay is a labelled dialog with product tabs and per-method steps", () => {
  const dialog = source("../apps/dashboard/src/components/app/ConnectDialog.tsx");
  assert.match(dialog, /<DialogTitle\b[^>]*>Connect an agent<\/DialogTitle>/);
  assert.match(dialog, /role="tablist"[\s\S]*?aria-label="Agent"/);
  assert.match(dialog, /role="tabpanel"[\s\S]*?aria-labelledby=\{`\$\{id\}-tab-\$\{clientIndex\}`\}/);
  assert.match(dialog, /const PLUGIN_STEPS = \["Install plugin", "Approve", "Try it"\] as const;/);
  assert.match(dialog, /const MCP_STEPS = \["Add server", "Approve", "Try it"\] as const;/);
  assert.match(dialog, /role="radiogroup"[\s\S]*?aria-label="Connection method"/);
  assert.match(dialog, /aria-current=\{index === step \? "step" : undefined\}/);
  assert.match(dialog, /opencode plugin add artiflow-opencode-plugin/);
  assert.match(dialog, /\/artiflow-setup/);
  const figure = dialog.match(/<figure\b[\s\S]*?<\/figure>/)?.[0];
  assert.ok(figure);
  assert.doesNotMatch(figure, /<button\b|<Button\b/);
  assert.match(dialog, /artifactCount !== undefined \? \(\s*<p role="status"/);
  const router = source("../apps/dashboard/src/router.tsx");
  assert.match(router, /path: "\/connect"/);
  assert.match(router, /<LibraryPage connect \/>/);
});

test("the connect dialog offers every product in the canonical order with plugin defaults", () => {
  const dialog = source("../apps/dashboard/src/components/app/ConnectDialog.tsx");
  const products = dialog.slice(dialog.indexOf("const PRODUCTS"), dialog.indexOf("const PLUGIN_STEPS"));
  assert.deepEqual(
    [...products.matchAll(/^    name: "([^"]+)",$/gm)].map((match) => match[1]),
    [
      "OpenCode",
      "OpenWork",
      "Claude Code",
      "Codex",
      "Cursor",
      "VS Code",
      "Gemini CLI",
      "Windsurf",
      "Zed",
      "Kiro",
      "Amp",
      "Warp",
      "Cline",
      "Claude",
      "ChatGPT",
      "Other client",
    ],
  );
  assert.match(products, /kind: "plugin",\s*label: "Plugin",\s*recommended: true,/);
  assert.equal((products.match(/recommended: true/g) ?? []).length, 2);
});

test("the library offers manual doc and design creation in the header and in the empty state", () => {
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  const menu = source("../apps/dashboard/src/library/new-artifact-menu.tsx");
  assert.equal(
    (library.match(/<NewArtifactMenu \/>/g) ?? []).length,
    2,
    "the header and the empty state both render the New menu",
  );
  const header = library.slice(library.indexOf("action={"), library.indexOf("{isEmpty ? null : ("));
  assert.match(header, /<NewArtifactMenu \/>/);
  assert.ok(
    header.indexOf("<NewArtifactMenu />") < header.indexOf("Start from an example"),
    "New leads the header as the primary action",
  );
  assert.match(header, /Start from an example/);
  assert.match(header, /Copy agent setup prompt/);
  const items = menu.slice(menu.indexOf("const ITEMS"), menu.indexOf("export function NewArtifactMenu"));
  assert.match(items, /kind: "doc", label: "New document", icon: "doc"/);
  assert.match(items, /kind: "canvas", label: "New design", icon: "artboard"/);
  assert.match(menu, /<Icon name="plus"/);
  assert.match(menu, /Creating…/);
  assert.match(menu, /aria-busy=/);
  assert.match(menu, /disabled={busy}/);
  assert.match(menu, /inFlight\.current/, "a double click cannot create two artifacts");
  assert.match(menu, /createManualArtifact\(kind\)/);
  assert.match(menu, /ownArtifactOpenHref\(result\.value\.kind, result\.value\.artifactId\)/);
  assert.match(menu, /window\.location\.assign\(/);
  assert.match(menu, /toast\(result\.error\)/);
});

test("the empty state leads with creation and no longer claims agents are the only source", () => {
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  const empty = library.slice(library.indexOf("empty-heading"));
  assert.match(empty, />\s*Nothing here yet\s*</);
  assert.match(
    empty,
    /Start a new document or design, open an example, or connect your agent and ask it to make something\./,
  );
  assert.doesNotMatch(library, /Artifacts appear when an agent publishes one/);
  assert.match(empty, /<NewArtifactMenu \/>/);
  assert.match(empty, /Copy prompt/);
  assert.match(empty, /Start from an example/);
  assert.match(empty, /Set up step by step/);
  assert.match(empty, /\{setupPrompt\(\)\}/);
});

test("the creation answer is parsed strictly and only a complete answer counts", () => {
  const answer = { artifactId: "art-1", kind: "canvas", title: "Untitled design", revisionId: "rev-1" };
  assert.deepEqual(parseManualArtifact(answer), answer);
  const refused = [
    null,
    {},
    "doc",
    { ...answer, artifactId: "" },
    { ...answer, revisionId: "" },
    { ...answer, title: "" },
    { ...answer, artifactId: 5 },
    { ...answer, kind: "deck" },
    { ...answer, kind: "html" },
  ];
  for (const body of refused) assert.equal(parseManualArtifact(body), null, JSON.stringify(body));
});

test("creating a manual artifact posts the kind in JSON and returns only the confirmed fields", async () => {
  const calls = useFetch(() =>
    json({ artifactId: "art-1", kind: "doc", title: "Untitled document", revisionId: "rev-1" }, 201),
  );
  const created = await createManualArtifact("doc");
  assert.deepEqual(created, {
    ok: true,
    value: { artifactId: "art-1", kind: "doc", title: "Untitled document", revisionId: "rev-1" },
  });
  const call = calls[0];
  assert.deepEqual(
    [call?.url, call?.init.method, call?.init.credentials],
    ["/api/artifacts/new", "POST", "same-origin"],
  );
  assert.deepEqual(JSON.parse(String(call?.init.body)), { kind: "doc" });
  const headers = (call?.init.headers ?? {}) as Record<string, string>;
  assert.match(headers["content-type"] ?? "", /application\/json/);
});

test("a refused creation names the reason and never presents an artifact as created", async () => {
  const cases: [number, string, RegExp][] = [
    [401, "unauthorized", /Sign in to create an artifact/],
    [403, "origin_not_allowed", /not opened from the app's own address/],
    [415, "json_content_type_required", /not a JSON one/],
    [400, "invalid_kind", /cannot be created here/],
    [500, "boom", /nothing was created/],
  ];
  for (const [status, error, expected] of cases) {
    useFetch(() => json({ error }, status));
    const result = await createManualArtifact("canvas");
    assert.equal(result.ok, false, `${status} ${error}`);
    assert.match(result.ok === false ? result.error : "", expected);
  }
  useFetch(() => json({ artifactId: "art-1", kind: "canvas", title: "Untitled design" }));
  const incomplete = await createManualArtifact("canvas");
  assert.equal(incomplete.ok, false, "an answer without a revision is not a creation");
  assert.match(incomplete.ok === false ? incomplete.error : "", /nothing was created/);
});

test("sidebar recent titles truncate inside the fixed column and keep the full text on hover", () => {
  const shell = source("../apps/dashboard/src/components/app/app-shell.tsx");
  const recent = shell.match(/<section\s+aria-labelledby="recent-heading"[\s\S]*?<\/section>/)?.[0];
  assert.ok(recent);
  assert.match(recent, /grid-cols-\[minmax\(0,1fr\)\]/);
  assert.match(recent, /onClick=\{item\.onOpen\}\s*title=\{item\.title\}/);
  assert.match(recent, /className="flex h-8 min-w-0 cursor-pointer/);
  assert.match(recent, /<span className="min-w-0 flex-1 truncate">\{item\.title\}<\/span>/);
});

test("closing the library share window returns focus to the row's More actions button", () => {
  const page = source("../apps/dashboard/src/library/LibraryPage.tsx");
  assert.match(page, /const actionButtons = useRef\(new Map<string, HTMLButtonElement>\(\)\);/);
  assert.match(page, /const shareReturnFocus = useRef<HTMLButtonElement>\(null\);/);
  assert.match(page, /shareReturnFocus\.current = actionButtons\.current\.get\(artifact\.id\) \?\? null;/);
  assert.match(page, /<ShareModal[\s\S]*?returnFocus=\{shareReturnFocus\}/);
  const share = source("../apps/dashboard/src/share/ShareModal.tsx");
  assert.match(share, /onCloseAutoFocus=\{\(event\) => \{/);
  assert.match(share, /event\.preventDefault\(\);/);
  assert.match(share, /target\.focus\(\{ preventScroll: true \}\);/);
});

test("the sort control uses the shared Select in the quiet filter-bar style", () => {
  const library = source("../apps/dashboard/src/library/LibraryPage.tsx");
  assert.match(library, /label="Sort artifacts"/);
  assert.match(library, /align="end"/);
  assert.match(library, /icon="sort"/);
  assert.match(library, /value=\{sort\}/);
  assert.match(library, /options=\{SORTS\}/);
  assert.match(library, /w-auto/);
  assert.match(library, /border-0 bg-transparent/);
  assert.match(library, /h-\[30px\]/);
  assert.match(library, /max-\[681px\]:h-11/);
  assert.match(library, /enabled:hover:bg-hover enabled:hover:text-fg/);
  assert.match(library, /\[role="combobox"\]\[aria-expanded="true"\]/);
  assert.match(library, /\[role="combobox"\], \[contenteditable\]/);
  assert.doesNotMatch(library, /label="Sort artifacts"\s+trigger=/);
});

test("the library clears its selection on any view change, including back and forward", () => {
  const page = source("../apps/dashboard/src/library/LibraryPage.tsx");
  assert.match(page, /const viewKey = `\$\{filter\}\|\$\{kind\}\|\$\{sort\}\|\$\{layout\}`;/);
  assert.match(page, /const \[previousViewKey, setPreviousViewKey\] = useState\(viewKey\);/);
  assert.match(
    page,
    /if \(previousViewKey !== viewKey\) \{\s*setPreviousViewKey\(viewKey\);\s*setSelectedHref\(null\);\s*\}/,
  );
  assert.doesNotMatch(page, /\[filter, kind, sort, layout\]/);
  assert.match(page, /const selectFilter = \(next: LibraryFilter\) => \{\s*setSelectedHref\(null\);/);
  assert.match(page, /const selectKind = \(next: Kind\) => \{\s*setSelectedHref\(null\);/);
});
