import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { SCENE_FORMAT_VERSION, type Scene } from "@artiflow/domain/scene";

import * as artifact from "../apps/api/src/viewer/artifact.ts";
import * as assets from "../apps/api/src/viewer/assets.ts";
import * as bar from "../apps/api/src/viewer/chrome/bar.ts";
import type { ShellFacts } from "../apps/api/src/viewer/chrome/shell-cells.ts";
import * as panel from "../apps/api/src/viewer/chrome/panel.ts";
import * as theme from "../apps/api/src/viewer/chrome/theme.ts";
import * as htmlPath from "../apps/api/src/viewer/html.ts";
import * as markdownPath from "../apps/api/src/viewer/markdown.ts";
import * as model from "../apps/api/src/viewer/model.ts";
import { prepareViewer } from "../apps/api/src/viewer/prepare.ts";
import * as scenePath from "../apps/api/src/viewer/scene.ts";
import * as htmlView from "../apps/api/src/viewer/views/html.ts";
import * as markdownView from "../apps/api/src/viewer/views/markdown.ts";
import * as sceneView from "../apps/api/src/viewer/views/scene.ts";

const sourceOf = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const OLD_PATHS = [
  ["html", "../apps/api/src/viewer/html.ts"],
  ["markdown", "../apps/api/src/viewer/markdown.ts"],
  ["scene", "../apps/api/src/viewer/scene.ts"],
] as const;

const VIEWS = [
  ["html", "../apps/api/src/viewer/views/html.ts"],
  ["markdown", "../apps/api/src/viewer/views/markdown.ts"],
  ["scene", "../apps/api/src/viewer/views/scene.ts"],
] as const;

const RE_EXPORT = /export\s+(?:type\s+)?(?:\*(?:\s+as\s+\w+)?|\{[^}]*\}|[\w$]+)\s+from\s+"[^"]*";?/g;

test("the old module paths are re-export surfaces carrying no behaviour", () => {
  for (const [name, path] of OLD_PATHS) {
    const source = sourceOf(path);
    assert.equal(source.replace(RE_EXPORT, "").trim(), "", `${name} holds nothing but re-exports`);
    assert.equal(/`/.test(source), false, `${name} renders no document`);
    assert.equal(/<[a-z!/]/i.test(source), false, `${name} ships no markup`);
  }
});

const FROM_THEME = [
  "accessPage",
  "escapeAttribute",
  "FAVICON_LINK",
  "FAVICON_PATH",
  "missingTargetPage",
  "NOT_FOUND_CSP",
  "NOT_FOUND_HEADERS",
  "NOT_FOUND_PAGE",
  "THEME_BOOTSTRAP",
  "VIEWER_CHROME_CSS",
  "VIEWER_TOKENS",
  "WRAPPER_CSP",
] as const;
const FROM_ARTIFACT = [
  "artifactView",
  "DOCUMENT_CSP",
  "DOCUMENT_HEADERS",
  "originOf",
  "SANDBOX",
  "sceneCsp",
  "sceneDocumentCsp",
  "sceneHeaders",
  "VIEWER_CSP",
  "VIEWER_HEADERS",
  "viewerRefreshScript",
  "wrapperPage",
] as const;

test("the old html path re-exports the values the new modules own", () => {
  for (const name of FROM_THEME) assert.equal(htmlPath[name], theme[name], `html re-exports theme's ${name}`);
  for (const name of FROM_ARTIFACT) assert.equal(htmlPath[name], artifact[name], `html re-exports artifact's ${name}`);
  assert.equal(htmlPath.refreshPlan, model.refreshPlan, "and the plan builder the model owns");
  for (const key of Object.keys(htmlPath))
    assert.ok(
      key in theme || key in artifact || key in model,
      `html exposes no binding of its own: ${key} is not owned by any module it re-exports`,
    );
});

test("the old markdown and scene paths re-export exactly what their view owns", () => {
  for (const [name, barrel, owner] of [
    ["markdown", markdownPath, markdownView],
    ["scene", scenePath, sceneView],
  ] as const) {
    const keys = Object.keys(barrel).sort();
    assert.deepEqual(keys, Object.keys(owner).sort(), `${name} exposes exactly the view's surface`);
    for (const key of keys)
      assert.equal(
        (barrel as Record<string, unknown>)[key],
        (owner as Record<string, unknown>)[key],
        `${name}.${key} is the view's own binding, not a copy`,
      );
  }
});

const ARTIFACT_ROW = {
  id: "artifact-one",
  ownerId: "user-owner",
  kind: "canvas",
  title: "A canvas",
  revisionId: "revision-one",
  revisionNumber: 2,
  sha256: "a".repeat(64),
};

const publicModel = () =>
  prepareViewer({
    db: {} as never,
    artifact: ARTIFACT_ROW,
    request: { kind: "public", token: "t".repeat(43), showComments: false },
    embed: false,
    source: null,
  });

test("the artifact composition reads the artifact, never the reader's identity or grants", async () => {
  const base = await publicModel();
  const page = artifact.artifactView(base, { srcdoc: "<p>x</p>" });
  const other = artifact.artifactView(
    {
      ...base,
      id: "somebody-elses-artifact",
      audience: { kind: "bearer", viewerId: "user-other" },
      actions: { comment: true, resolve: true, deleteOwn: false, deleteAny: true },
    },
    { srcdoc: "<p>x</p>" },
  );
  assert.equal(other.html, page.html, "the same artifact and the same slots render the same document");
  assert.deepEqual(other.headers, page.headers, "and carry the same policy");
  const source = sourceOf("../apps/api/src/viewer/artifact.ts");
  for (const unread of ["audience", "actions", "viewerId", "ownerId", "permission", "kinds"])
    assert.equal(source.includes(unread), false, `the composition never reads ${unread}`);
});

const FACTS: ShellFacts = {
  kind: "html",
  title: "Pricing",
  revisionNumber: 3,
  comments: false,
  openThreads: 0,
  scene: null,
  playing: false,
};

const LIVE_LINK = {
  snapshotUrl: "/api/share/t/generation/snapshot",
  eventsUrl: "/api/share/t/generation/events",
  fragmentUrl: "/api/share/t/generation/fragment",
  metaUrl: "/api/share/t",
};

test("the live bar rides inside the shell stage and stays a sibling without a shell", async () => {
  const base = await publicModel();
  const shell = artifact.artifactView(base, { srcdoc: "<p>x</p>", live: LIVE_LINK });
  const stage = shell.html.indexOf('<main class="vstage" id="vstage">');
  const live = shell.html.indexOf('<div class="share-live" id="share-live" hidden>');
  const frame = shell.html.indexOf("<iframe");
  assert.ok(
    stage >= 0 && live > stage && live < frame,
    "the public link live bar sits inside the stage, below the top bar",
  );
  const bare = artifact.artifactView({ ...base, chrome: "none" }, { srcdoc: "<p>x</p>", live: LIVE_LINK });
  const bareShell = bare.html.indexOf('<div class="docshell');
  const bareLive = bare.html.indexOf('<div class="share-live" id="share-live" hidden>');
  assert.ok(bareLive > bareShell, "without a shell the live bar stays a sibling after the docshell");
  assert.equal(bare.html.includes('<main class="vstage"'), false, "a chrome of none draws no stage");
});

test("the embed bar builds the embed header and mounts no dialog", () => {
  assert.equal(bar.artifactBar({ chrome: "none", control: "x" }), "", "a chrome of none draws no bar at all");
  assert.equal(bar.artifactBar({ chrome: "anonymous", control: "x" }), "", "the public shell owns the anonymous bar");
  const source = sourceOf("../apps/api/src/viewer/chrome/bar.ts");
  assert.equal(source.includes("kinds.ts"), false, "the bar does not import the kind vocabulary");
  assert.equal(/canComment|deleteAny|deleteOwn|resolve/.test(source), false, "the bar decides no permission");
  assert.equal(/audience|permission|ownerId|viewerId/.test(source), false, "and nothing in it reads an audience");
  const embed = bar.artifactBar({
    chrome: "embed",
    artifactId: "a1",
    kind: "canvas",
    title: "Café <b>",
    revisionNumber: 2,
  });
  assert.equal(embed.startsWith('<header class="vembed-bar">'), true, "the embed chrome draws the design bar");
  assert.equal(/dialog/i.test(embed), false, "no dialog is mounted in the embed bar");
  assert.equal(embed.includes('role="'), false, "the embed bar declares no interactive role of its own");
  assert.ok(embed.includes('<span class="vembed-logo">artiflow</span>'), "the wordmark is plain text");
  assert.ok(embed.includes(">You can view<"), "the bar carries the viewer status");
  assert.ok(embed.includes('class="vembed-version">v2<'), "the version is plain text");
  assert.ok(embed.includes('href="/artifact/a1"'), "Open in Artiflow points at the artifact");
  assert.ok(embed.includes('title="Open in Artiflow"'), "the link carries its tooltip");
  assert.ok(embed.includes("Café &lt;b&gt;"), "the title is escaped");
  assert.equal(embed.includes("vbar-"), false, "the embed bar reuses no anonymous bar class");
  assert.equal(/<button/.test(embed), false, "nothing in the embed bar is a fake button");
  assert.equal(embed.includes("Share"), false, "no Share control rides the embed bar");
  assert.equal(embed.includes("Back to library"), false, "and no Back to library");
  assert.ok(embed.includes('class="vembed-status-text">You can view<'), "the status carries its own text span");
});

test("the shell draws one header from the cell lists it receives and decides no kind or permission", async () => {
  const markup = bar.publicShell({ facts: FACTS, content: "<p>x</p>" });
  assert.ok(markup.startsWith('<div class="docshell"'), "the shell root is the docshell");
  assert.ok(markup.includes('<header class="vbar">'), "the bar is the header region");
  assert.ok(markup.includes('data-control="menu"'), "the title menu is a cell by attribute");
  assert.ok(markup.includes('data-control="signIn"'), "Sign in is a cell by attribute");
  assert.equal(markup.includes("artifact-title"), false, "no second header builder");
  const view = artifact.artifactView({ ...(await publicModel()), chrome: "none" }, { srcdoc: "<p>x</p>" });
  assert.equal(view.html.includes('<header class="vbar">'), false, "a chrome of none draws no shell at all");
  const source = sourceOf("../apps/api/src/viewer/chrome/bar.ts");
  assert.equal(/from "@artiflow\/domain\/kinds"/.test(source), false, "the shell never imports the kind vocabulary");
  assert.equal(/canComment|deleteAny|deleteOwn|resolve/.test(source), false, "the shell decides no permission");
  assert.equal(/controlsOf\(|artifactControlsOf\(/.test(source), false, "the cells module computes the control states");
  const cells = sourceOf("../apps/api/src/viewer/chrome/shell-cells.ts");
  assert.match(cells, /artifactControlsOf\(\{/, "the cells take their states from the one domain model");
  assert.match(cells, /access: "reader"/, "as the reader of a link");
  assert.match(cells, /entry: "link"/, "entering from a public link");
  assert.match(cells, /kind === "doc" \? "Read full screen" : "Play"/, "the two play flavours");
});

test("the theme imports only the pure access definitions and embed bridge, and the panel imports only its icons", () => {
  const themeSource = sourceOf("../apps/api/src/viewer/chrome/theme.ts");
  const imports = [...themeSource.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(
    imports,
    ["@artiflow/domain/artifact-access", "../embed-bridge.ts"],
    "the theme reads only the pure screen definitions and the embed bridge, never app or view code",
  );
  assert.deepEqual(
    imports.filter((name) => name.startsWith(".")),
    ["../embed-bridge.ts"],
    "the theme's only local import is the embed bridge",
  );
  const panelSource = sourceOf("../apps/api/src/viewer/chrome/panel.ts");
  const panelImports = [...panelSource.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(panelImports, ["./icons.ts"], "the panel borrows only its icon set, no app or view code");
});

test("no view imports another view, and none reaches back through an old path", () => {
  for (const [name, path] of VIEWS) {
    const source = sourceOf(path);
    for (const other of ["html", "markdown", "scene"] as const) {
      if (other === name) continue;
      assert.equal(source.includes(`"../views/${other}.ts"`), false, `${name} does not import views/${other}`);
      assert.equal(source.includes(`"./${other}.ts"`), false, `${name} does not import ./${other}`);
    }
    assert.equal(
      /from "\.\.\/(?:html|markdown|scene)\.ts"/.test(source),
      false,
      `${name} does not reach the old paths for a base to build on`,
    );
  }
});

const SCENE: Scene = {
  formatVersion: SCENE_FORMAT_VERSION,
  frames: [{ id: "home", name: "Home", x: 0, y: 0, w: 400, h: 300, nodes: [] }],
};

const ARTBOARD_SCENE = {
  formatVersion: 2,
  pages: [{ id: "page-one", name: "One" }],
  frames: [
    {
      id: "hero",
      name: "Hero",
      x: 0,
      y: 0,
      w: 390,
      h: 640,
      mode: "fluid",
      page: "page-one",
      html: "<!doctype html>\n<html><body><h1>Proposal</h1></body></html>",
    },
  ],
} as unknown as Scene;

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

const metaPolicyOf = (document: string): string =>
  /content-security-policy" content="([^"]*)"/.exec(document)?.[1] ?? "";

const imageSourceOf = (policy: string): string => /img-src ([^;]+)/.exec(policy)?.[1] ?? "";

test("a scene with no image origin still lets its wrapper frame the artboards it serves", async () => {
  const rendered = sceneView.sceneView(await publicModel(), { scene: ARTBOARD_SCENE, kind: "canvas" });
  const policy = rendered.headers["content-security-policy"] ?? "";
  assert.equal(policy.includes("frame-src 'self' data:;"), true, "the fallback header carries the data: source too");
  assert.equal(imageSourceOf(policy), "'self'", "and the image source stays the one the fallback names");
  assert.ok(
    srcdocOf(rendered.html).includes("data:text/html;charset=utf-8;base64,"),
    "the document frames its artboard",
  );
});

test("the scene header and the frame policy name the same image origin", async () => {
  const rendered = sceneView.sceneView(await publicModel(), {
    scene: SCENE,
    images: { origin: "https://canvas.test/", artifactId: ARTIFACT_ROW.id, digests: new Set() },
    kind: "canvas",
  });
  const header = imageSourceOf(rendered.headers["content-security-policy"] ?? "");
  const frame = imageSourceOf(metaPolicyOf(srcdocOf(rendered.html)));
  assert.equal(header, "'self' https://canvas.test", "the header names the same-origin icon and the resolved origin");
  assert.equal(frame, "https://canvas.test", "and the framed document keeps the origin alone");
  assert.equal(header.split(" ").at(-1), frame, "one origin, one policy");
});

test("the html view hands the artifact document the escaped bytes and nothing else", async () => {
  const rendered = htmlView.htmlView(await publicModel(), `<p class="x">a & b</p>`);
  assert.equal(rendered.html.includes(`srcdoc="&lt;p class=&quot;x&quot;&gt;a &amp; b&lt;/p&gt;"`), true);
  assert.deepEqual(rendered.headers, { ...artifact.VIEWER_HEADERS }, "and the viewer policy it carries");
  assert.equal(markdownView.markdownView(await publicModel(), "<h1>x</h1>").html.includes("<iframe"), false);
  assert.equal(panel.commentsHost(false), "");
});

test("the server never asks for the bundle it no longer mounts", () => {
  const root = new URL("../apps/api/src/", import.meta.url);
  const sources = (readdirSync(root, { recursive: true }) as string[]).filter((name) => name.endsWith(".ts"));
  assert.ok(sources.length > 50, "the whole server tree is scanned");
  const offenders = sources.filter((name) => readFileSync(new URL(name, root), "utf8").includes("viewer-actions"));
  assert.deepEqual(offenders, [], "no server template asks for the retired actions bundle");
  assert.equal(
    Object.keys(assets).some((name) => name.startsWith("viewerActions")),
    false,
    "and the asset table resolves only the comments bundle",
  );
});
