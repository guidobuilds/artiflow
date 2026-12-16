import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FAVICON_LINK, NOT_FOUND_PAGE, SANDBOX, WRAPPER_CSP, wrapperPage } from "../apps/api/src/viewer/html.ts";
import { markdownViewerPage, renderMarkdownFragment } from "../apps/api/src/viewer/markdown.ts";
import type { ViewerChrome } from "../apps/api/src/viewer/model.ts";
import { hasHtmlTag, scriptTags } from "./helpers/html-scan.ts";

const REFRESH = { plan: { kind: "reload" as const, metaUrl: "/api/artifacts/1111" }, revisionNumber: 4, sha256: "bbb" };
const page = (fragment = "<p>x</p>", chrome: ViewerChrome = "none"): string =>
  markdownViewerPage(fragment, chrome, REFRESH).html;

test("renderMarkdownFragment renders headings, emphasis and GFM tables", () => {
  const fragment = renderMarkdownFragment("# Título\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
  assert.ok(fragment.includes("<h1>Título</h1>"), fragment);
  assert.ok(fragment.includes("<table>"), fragment);
  assert.ok(fragment.includes("<td>2</td>"), fragment);
});

test("raw HTML is escaped, never rendered, and script or event content cannot survive", () => {
  const fragment = renderMarkdownFragment("<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n");
  assert.equal(hasHtmlTag(fragment, "script"), false);
  assert.equal(hasHtmlTag(fragment, "img"), false);
  assert.ok(fragment.includes("&lt;script&gt;"), fragment);
  assert.ok(fragment.includes("&lt;img"), fragment);
});

test("link schemes are validated: javascript urls never reach the fragment as hrefs", () => {
  const fragment = renderMarkdownFragment("[click](javascript:alert(1))\n\n[ok](https://example.com)\n");
  assert.equal(/href="javascript:/i.test(fragment), false);
  assert.ok(fragment.includes('href="https://example.com"'), fragment);
});

test("markdownViewerPage renders the fragment in the page itself, without a script-free iframe", () => {
  const html = page("<h1>Hola</h1>");
  assert.equal(html.includes("<iframe"), false, "the fragment is no longer isolated in a second frame");
  assert.ok(
    html.includes('<main class="mdpage" id="document"><h1>Hola</h1></main>'),
    "the sanitized fragment is inline",
  );
  assert.equal(/http-equiv="content-security-policy"/i.test(html), false, "the page declares no policy of its own");
  assert.equal(/srcdoc="/.test(html), false, "no srcdoc attribute survives");
});

test("a chromeless document keeps a scrollable, padded stage", () => {
  const html = page("<p>x</p>", "none");
  assert.ok(
    html.includes(
      '<div class="docshell solo" id="docshell"><div class="doc-stage"><main class="mdpage" id="document">',
    ),
    "the solo document sits inside its scroll stage",
  );
  assert.ok(
    html.includes(".doc-stage{position:absolute;inset:0;overflow:auto;padding:52px 0 120px}"),
    "the stage owns the document scroll",
  );
  assert.ok(
    html.includes(".docshell.solo .doc-stage{position:absolute;inset:0;padding-top:32px}"),
    "solo keeps its own padding instead of the bar's",
  );
});

const parsedPolicy = (policy: string): Record<string, string[]> => {
  const directives: Record<string, string[]> = {};
  for (const entry of policy.split(";")) {
    const [name, ...sources] = entry.trim().split(/\s+/).filter(Boolean);
    if (name !== undefined) directives[name] = [...sources].sort();
  }
  return directives;
};

const sourcesFor = (policy: Record<string, string[]>, name: string): string[] =>
  policy[name] ?? policy["default-src"] ?? [];

const allowed = (sources: readonly string[]): string[] =>
  sources.length === 0 || (sources.length === 1 && sources[0] === "'none'") ? [] : [...sources].sort();

const ALL_DIRECTIVES = [
  "base-uri",
  "connect-src",
  "default-src",
  "form-action",
  "frame-src",
  "img-src",
  "script-src",
  "style-src",
];

const effectiveOf = (...policies: readonly string[]): Record<string, string[]> => {
  const parsed = policies.map(parsedPolicy);
  const names = [...new Set([...ALL_DIRECTIVES, ...parsed.flatMap((policy) => Object.keys(policy))])].sort();
  return Object.fromEntries(
    names.map((name) => [
      name,
      allowed(
        parsed
          .map((policy) => sourcesFor(policy, name))
          .reduce((left, right) => left.filter((source) => right.includes(source))),
      ),
    ]),
  );
};

const TODAY_HEADER =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'self'";
const TODAY_META =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; base-uri 'none'; form-action 'none'; connect-src 'self'";

test("the markdown page ships one policy: today's meta and header intersect to the stricter list", () => {
  const rendered = markdownViewerPage("<p>x</p>", "anonymous", REFRESH);
  assert.equal(
    /http-equiv="content-security-policy"/i.test(rendered.html),
    false,
    "no meta policy survives to contradict the header",
  );
  const single = rendered.headers["content-security-policy"] ?? "";
  assert.ok(single.length > 0, "the response carries the one policy");
  assert.deepEqual(
    effectiveOf(single),
    effectiveOf(TODAY_HEADER, TODAY_META),
    "the single policy is the intersection of the two it shipped before, as parsed directives",
  );
  assert.equal(
    (parsedPolicy(single)["img-src"] ?? []).includes("https:"),
    false,
    "the wider image list the meta allowed never reaches the response",
  );
  assert.deepEqual(
    effectiveOf(single)["frame-src"],
    [],
    "frames stay impossible, as the two policies together made them",
  );
});

test("raw HTML in the markdown stays escaped in the rendered page", () => {
  const fragment = renderMarkdownFragment("<script>alert(1)</script>\n\n<b onclick=x>bold</b>\n");
  const html = page(fragment);
  assert.equal(
    scriptTags(html).some((tag) => tag.body.includes("alert(1)")),
    false,
    "an injected script never reaches the page",
  );
  assert.ok(html.includes("&lt;script&gt;"), "it is rendered as text");
  assert.equal(html.toLowerCase().includes("<b onclick"), false);
});

test("the document page never links back to a library it does not offer", () => {
  for (const chrome of ["none", "anonymous"] as const)
    assert.equal(page("<p>x</p>", chrome).includes('href="/"'), false, `chrome ${chrome} offers no link`);
});

test("the document styles travel with the page instead of inside a frame", () => {
  const html = page();
  assert.ok(html.includes(".mdpage{"), "the document stylesheet is inline in the page head");
  assert.equal(/srcdoc="/.test(html), false);
});

test("a comments mount adds the data island, the container and the module bundle", () => {
  const withComments = markdownViewerPage("<p>x</p>", "anonymous", REFRESH, {
    config: {
      artifactId: "a1",
      mode: "text",
      canComment: true,
      canResolve: true,
      threads: [
        {
          id: "t1",
          author: { id: "u1", name: "Ann", image: null },
          quotedText: "x",
          body: "hello",
          createdAt: "2026-01-01T00:00:00.000Z",
          resolvedAt: null,
          stale: false,
          occurrence: 0,
          canDelete: true,
          canResolve: true,
          replies: [],
        },
      ],
      endpoints: {
        comments: "/api/artifacts/a1/comments",
        resolve: "/api/artifacts/a1/comments",
        deleteComment: "/api/artifacts/a1/comments",
      },
    },
    assets: { script: "/assets/viewer-comments-abc.js", styles: [], dev: false },
  }).html;
  assert.ok(withComments.includes('<div id="viewer-comments"'), withComments);
  assert.ok(withComments.includes('type="application/json" id="viewer-comments-data"'));
  assert.ok(withComments.includes('type="module" src="/assets/viewer-comments-abc.js"'));
  assert.ok(withComments.includes("&quot;") === false && withComments.includes("\\u003c") === false);
  assert.equal(page("<p>x</p>").includes("viewer-comments-data"), false, "no comments island without comments");
});

test("the comments island escapes markup so the data cannot break out", () => {
  const html = markdownViewerPage("<p>x</p>", "anonymous", REFRESH, {
    config: {
      artifactId: "a1",
      mode: "text",
      canComment: false,
      canResolve: false,
      threads: [],
      endpoints: { comments: "/share/t/comments", resolve: "", deleteComment: "" },
    },
    assets: { script: "/assets/viewer-comments-abc.js", styles: [], dev: false },
  }).html;
  const island = html.match(/<script type="application\/json" id="viewer-comments-data">([^<]*)<\/script>/)?.[1] ?? "";
  assert.ok(island.length > 0, "the island exists");
  assert.equal(island.includes("<"), false, "no raw angle bracket can close the tag early");
});

const luminance = (hex: string): number => {
  const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset + 1, offset + 3), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string): number => {
  const [lighter = 0, darker = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
};

const docCss = (): string => page("<p>x</p>").match(/<style id="doc-styles">([^]*?)<\/style>/)?.[1] ?? "";

const parseTokens = (body: string): Record<string, string> =>
  Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map(([, name, value]) => [name ?? "", (value ?? "").trim()]),
  );

test("the document canvas wears the shell palette, never a palette of its own", () => {
  const css = docCss();
  assert.equal(/--doc-/.test(css), false, "no private document tokens");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, "no raw hex in the document styles");
  for (const token of ["--fg", "--fg-muted", "--surface", "--line", "--line-strong", "--accent-text"])
    assert.ok(css.includes(`var(${token})`), `the document reads ${token}`);
  assert.ok(css.includes("width:660px"), "the column is 660 wide");
  assert.ok(css.includes("max-width:calc(100% - 48px)"), "and never wider than the stage");
});

test("document text contrast meets WCAG on both theme sides", () => {
  const tokens = readFileSync(new URL("../apps/dashboard/src/styles/tokens.css", import.meta.url), "utf8");
  const dark = parseTokens(tokens.slice(0, tokens.indexOf("@media")));
  const light = parseTokens(tokens.slice(tokens.lastIndexOf(':root[data-theme="light"]')));
  for (const block of [dark, light]) {
    const bg = block["bg"] ?? "";
    assert.ok(contrast(block["fg"] ?? "", bg) >= 7, "body text: AAA on both sides");
    assert.ok(contrast(block["fg-muted"] ?? "", bg) >= 4.5, "muted text: AA");
    assert.ok(contrast(block["accent-text"] ?? "", bg) >= 4.5, "links: AA");
  }
});

const barOf = (text: string): string => text.match(/<header class="vbar">([\s\S]*?)<\/header>/)?.[1] ?? "";

test("the document page draws the public shell, and the chrome alone decides whether it is drawn", () => {
  assert.equal(/<header class="vbar">/.test(page()), false, "chrome none draws no bar");
  const anonymous = page("<p>x</p>", "anonymous");
  const bar = barOf(anonymous);
  assert.ok(bar.includes("artiflow"), "the shell carries the brand");
  assert.ok(bar.includes('data-control="menu"'), "the title menu is a control by attribute");
  assert.ok(bar.includes('data-control="status"'), "the status cell");
  assert.ok(bar.includes('data-control="signIn"'), "Sign in");
  assert.ok(bar.includes('href="/login"'), "Sign in is a plain link");
  assert.ok(bar.includes('data-control="play"'), "Read full screen");
  assert.ok(bar.includes('data-version="4"'), "the version is a fact");
  assert.equal(bar.includes("vbar-note"), false);
  const framed = wrapperPage("x", "anonymous", REFRESH);
  assert.equal(barOf(framed).includes('data-control="menu"'), true, "the wrapper draws the same shell");
  assert.ok(page("<p>x</p>", "anonymous").includes('id="docshell"'), "the shell root is docshell");
  assert.equal(
    page("<p>x</p>", "anonymous").includes("comments-available"),
    false,
    "no comments class without comments",
  );
});

test("one bar serves both pages, and the chrome alone decides whether it is drawn", () => {
  const framed: Record<ViewerChrome, string> = {
    none: wrapperPage("x", "none", REFRESH),
    anonymous: wrapperPage("x", "anonymous", REFRESH),
    embed: wrapperPage("x", "embed", REFRESH),
  };
  assert.equal(/<header/.test(framed.none), false, "chrome none draws no bar on the framed page");
  assert.equal(barOf(framed.anonymous).includes('data-control="menu"'), true, "the framed page draws the shell bar");
  assert.equal(framed.embed.startsWith("<!doctype html>"), true);
  assert.match(framed.embed, /<header class="vembed-bar">/, "chrome embed draws the design bar on the framed page");
  assert.equal(framed.embed.includes('class="vbar"'), false, "and never the anonymous bar");
  const embeddedDocument = markdownViewerPage("<p>x</p>", "embed", REFRESH, undefined, undefined, {
    artifactId: "a1",
    kind: "markdown",
    title: "Notes",
    revisionNumber: 2,
  }).html;
  assert.match(embeddedDocument, /<header class="vembed-bar">/, "the embedded document carries the bar");
  assert.ok(embeddedDocument.includes('class="vembed-title-text">Notes<'), "the bar names the document");
  assert.ok(embeddedDocument.includes('vembed-version">v2<'), "and its version");
  assert.ok(embeddedDocument.includes('href="/artifact/a1"'), "and links Open in Artiflow");
  assert.equal(embeddedDocument.includes('id="viewer-comments"'), false, "and mounts no comments");
  assert.equal(/<header class="vbar">/.test(embeddedDocument), false, "and no anonymous bar");
  assert.ok(embeddedDocument.includes('class="docshell solo"'), "the embedded document keeps its solo stage");
});

test("neither page carries a sandbox note or a document label", () => {
  for (const viewer of [wrapperPage("x", "anonymous", REFRESH), page("<p>x</p>", "anonymous")]) {
    assert.equal(viewer.includes("vbar-note"), false);
    assert.doesNotMatch(viewer, /Sandboxed:|Rendered document:/);
    assert.equal(viewer.includes("Focus mode"), false, "the link gives Focus away");
  }
});

test("the HTML viewer keeps the sandbox and its policy, and draws the public shell", () => {
  const html = wrapperPage("x", "anonymous", REFRESH);
  assert.ok(html.includes(`sandbox="${SANDBOX}"`));
  assert.equal(SANDBOX, "allow-scripts");
  assert.equal(
    WRAPPER_CSP,
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'",
  );
  assert.equal(html.includes('data-control="comments"'), false, "no comments button without the option");
  const withComments = wrapperPage("x", "anonymous", REFRESH, {
    nonce: "n1",
    bridge: "",
    config: { threads: [] },
    assets: { script: "", styles: [], dev: false },
  });
  assert.ok(withComments.includes('data-control="comments"'), "the page offers comments when the option is on");
  assert.ok(withComments.includes('id="vcomments-panel"'), "inside the one right panel");
  assert.ok(html.includes('data-control="reloadPage"'), "Reload page rides the floating tools");
  assert.ok(html.includes('aria-label="Reload page"'));
  assert.equal(/@font-face|https?:\/\//.test(html), false, "no external request");
  assert.deepEqual(
    html.match(/<(?:link|img)\b[^>]*>/g) ?? [],
    [FAVICON_LINK],
    "the page loads its own icon and nothing else",
  );
});

test("the server 404 is one static page with no script and no external request", () => {
  assert.equal(/<script|https?:\/\/|<iframe/.test(NOT_FOUND_PAGE), false);
  assert.ok(NOT_FOUND_PAGE.includes('<a class="cta p" href="/library">Go to library</a>'));
});
