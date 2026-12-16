import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import type { Scene } from "@artiflow/domain/scene";

import { publicShell } from "../apps/api/src/viewer/chrome/bar.ts";
import { PANEL_CSS } from "../apps/api/src/viewer/chrome/panel.ts";
import type { ShellFacts } from "../apps/api/src/viewer/chrome/shell-cells.ts";
import { SHELL_CSS, VIEWER_TOKENS } from "../apps/api/src/viewer/chrome/theme.ts";
import { escapeAttribute, wrapperPage } from "../apps/api/src/viewer/html.ts";
import { markdownViewerPage } from "../apps/api/src/viewer/markdown.ts";
import { renderMarkdownFragment } from "../apps/api/src/viewer/markdown.ts";
import { SCENE_TOKENS } from "../apps/api/src/viewer/chrome/theme.ts";
import { renderSceneDocument } from "../apps/api/src/viewer/scene.ts";
import { shellScript } from "../apps/api/src/viewer/shell-script.ts";
import { sceneNavOf, type SceneNav } from "../apps/api/src/viewer/views/scene-links.ts";

const REFRESH = { plan: { kind: "none" as const }, revisionNumber: 3, sha256: "abc" };

const CANVAS: Scene = {
  formatVersion: 2,
  pages: [
    { id: "web", name: "Web" },
    { id: "mobile", name: "Mobile" },
  ],
  frames: [
    {
      id: "home",
      name: "Home",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      html: "<!doctype html><html><body>Home content</body></html>",
      mode: "fluid",
      page: "web",
    },
    {
      id: "checkout",
      name: "Checkout",
      x: 420,
      y: 0,
      w: 400,
      h: 300,
      html: "<!doctype html><html><body>Checkout content</body></html>",
      mode: "fixed",
      page: "web",
    },
    {
      id: "mobile-home",
      name: "Mobile home",
      x: 0,
      y: 0,
      w: 390,
      h: 844,
      html: "<!doctype html><html><body>Mobile content</body></html>",
      mode: "fluid",
      page: "mobile",
    },
  ],
} as unknown as Scene;

const DECK: Scene = {
  formatVersion: 2,
  pages: [{ id: "deck", name: "Deck" }],
  frames: [
    { id: "one", name: "One", x: 0, y: 0, w: 390, h: 844, nodes: [], page: "deck" },
    { id: "two", name: "Two", x: 420, y: 0, w: 390, h: 844, nodes: [], page: "deck" },
  ],
} as unknown as Scene;

const canvasNav = (playing = false): SceneNav =>
  sceneNavOf({ scene: CANVAS, kind: "canvas", frameId: "home", pageId: "web", playing, width: 390 });

const deckNav = (playing = false, frameId = "one"): SceneNav =>
  sceneNavOf({ scene: DECK, kind: "deck", frameId, playing });

const factsOf = (overrides: Partial<ShellFacts> = {}): ShellFacts => ({
  kind: "html",
  title: "Pricing page",
  revisionNumber: 3,
  comments: false,
  openThreads: 0,
  scene: null,
  playing: false,
  ...overrides,
});

const shellFor = (facts: ShellFacts, content = "<p>Content</p>"): string => publicShell({ facts, content });

const barOf = (html: string): string => /<header class="vbar">[\s\S]*?<\/header>/.exec(html)?.[0] ?? "";

const toolsOf = (html: string, name: "normal" | "play"): string =>
  new RegExp(`<div class="vtools[^"]*" data-tools="${name}"[\\s\\S]*?<\\/div>`).exec(html)?.[0] ?? "";

const docksOf = (html: string): string => {
  const found = html.match(/<div class="vdock [^"]*"[\s\S]*?<\/div>/g) ?? [];
  return found.join("\n");
};

const controlsOf = (markup: string): string[] =>
  [...markup.matchAll(/data-control="([A-Za-z-]+)"/g)].map((match) => match[1] ?? "");

const anchorOf = (markup: string, control: string): string =>
  new RegExp(`<a [^>]*data-control="${control}"[^>]*>`).exec(markup)?.[0] ?? "";

test("the public shell draws the shared top bar for every kind, with Comments only where the option is on", () => {
  for (const [kind, scene] of [
    ["markdown", null],
    ["html", null],
    ["canvas", canvasNav()],
    ["deck", deckNav()],
  ] as const) {
    const html = shellFor(factsOf({ kind, comments: kind === "markdown" || kind === "html", openThreads: 2, scene }));
    const bar = barOf(html);
    assert.ok(bar.includes('<span class="vlogo">'), `${kind} carries the logo`);
    assert.ok(bar.includes("<span>artiflow</span>"), `${kind} names the brand`);
    assert.ok(bar.includes('data-control="menu"'), `${kind} carries the title menu`);
    assert.ok(bar.includes('<span class="vtxt">Pricing page</span>'), `${kind} shows the title`);
    assert.ok(bar.includes('data-control="status"'), `${kind} carries the status`);
    assert.ok(bar.includes('aria-label="You can view"'), `${kind} names the status`);
    assert.ok(bar.includes('<span class="vfact" data-version="3">v3</span>'), `${kind} renders the version as a fact`);
    assert.equal(
      bar.includes('<button type="button" class="vb" data-control="version"'),
      false,
      `${kind} has no version button`,
    );
    assert.ok(bar.includes('href="/login"'), `${kind} links Sign in to the login page`);
    assert.equal(controlsOf(bar).includes("comments"), kind === "markdown" || kind === "html", `${kind} comments cell`);
    const sceneKind = kind === "canvas" || kind === "deck";
    assert.deepEqual(
      controlsOf(bar),
      sceneKind ? ["menu", "status", "signIn", "play"] : ["menu", "status", "comments", "signIn", "play", "exit"],
      `${kind} bar cell order`,
    );
    if (kind === "markdown" || kind === "html") {
      assert.ok(bar.includes('data-control="comments"'), `${kind} shows Comments when the option is on`);
      assert.ok(bar.includes('<span class="vtxt">2</span>'), `${kind} counts the open threads`);
      assert.ok(bar.includes('<span class="vtxt">Pricing page</span>'), `${kind} keeps the title beside Comments`);
    }
    assert.equal(/Rename|Export|Delete/.test(html), false, `${kind} menu offers no edit rows to a visitor`);
  }
  const noComments = shellFor(factsOf({ kind: "html", comments: false }));
  assert.equal(
    noComments.includes('data-control="comments"'),
    false,
    "a page link without the option shows no Comments",
  );
  assert.equal(noComments.includes('id="vcomments-panel"'), false, "and mounts no panel");
  const withComments = shellFor(factsOf({ kind: "html", comments: true }));
  assert.equal((withComments.match(/id="vcomments-panel"/g) ?? []).length, 1, "one comments panel, never two");
  assert.equal((withComments.match(/id="viewer-comments"/g) ?? []).length, 1, "one comments host inside it");
  assert.ok(withComments.includes('aria-label="Comments"'), "the panel names itself");
  assert.ok(withComments.includes(">Comments</h2>"), "the panel heading reads Comments");
  assert.ok(withComments.includes('data-control="comments-close"'), "the panel carries its Close button");
});

test("the shell carries the popups, toast and dismiss veil by attribute, with the approved texts", () => {
  const html = shellFor(factsOf({ kind: "html", comments: true }));
  assert.ok(html.includes('data-popup="menu" role="menu"'), "the menu popup is addressed by attribute");
  assert.ok(html.includes('data-popup="status"'), "the status popup is addressed by attribute");
  assert.ok(html.includes('data-popup="shortcuts"'), "the shortcuts popup is addressed by attribute");
  assert.ok(html.includes(">You can view</h2>"), "the status popup names the role");
  assert.ok(html.includes(">To comment or edit, sign in.</p>"), "the public status copy replaces the app wording");
  assert.ok(html.includes("Copy link to this artifact"), "the menu copies the link");
  assert.ok(html.includes(">Reload</span>"), "the menu reloads");
  assert.ok(html.includes(">Shortcuts</span>"), "the menu opens shortcuts");
  assert.ok(html.includes('class="vtoast" role="status"'), "the toast is a status region");
  assert.ok(html.includes('data-action="dismiss"'), "the veil dismisses the popup");
});

test("tools and docks follow the kind and the play state", () => {
  const doc = shellFor(factsOf({ kind: "markdown" }));
  assert.equal(doc.includes('class="vtools'), false, "a doc link shows no floating tools");
  assert.equal(doc.includes('class="vdock l"'), false, "a doc link has no left dock");
  assert.deepEqual(
    controlsOf(docksOf(doc)),
    ["zoom-out", "zoom-reset", "zoom-in", "zoom-fit"],
    "a doc link keeps zoom",
  );
  assert.ok(barOf(doc).includes('data-action="full"'), "Read full screen toggles the document in place");

  const page = shellFor(factsOf({ kind: "html" }));
  assert.deepEqual(controlsOf(toolsOf(page, "normal")), ["reloadPage"], "a page link reloads");
  assert.deepEqual(controlsOf(toolsOf(page, "play")), ["reloadPage", "fullScreen"], "and adds full screen in play");
  assert.ok(page.includes('class="vdock l" role="toolbar" aria-label="Tools"'), "the page left dock is Shortcuts");
  assert.deepEqual(
    controlsOf(page.match(/<div class="vdock l"[\s\S]*?<\/div>/)?.[0] ?? ""),
    ["shortcuts"],
    "shortcuts rides the dock",
  );
  assert.deepEqual(
    controlsOf(page.match(/<div class="vdock r"[\s\S]*?<\/div>/)?.[0] ?? ""),
    ["zoom-out", "zoom-reset", "zoom-in", "zoom-fit"],
    "the right dock zooms",
  );
  assert.ok(page.includes('data-control="shortcuts"'), "Shortcuts is addressed by attribute");

  const canvas = shellFor(factsOf({ kind: "canvas", scene: canvasNav() }));
  assert.deepEqual(controlsOf(toolsOf(canvas, "normal")), ["select", "pan"], "a canvas link selects and pans");
  assert.ok(canvas.includes('aria-label="Pages and layers"'), "the canvas left dock keeps the label");
  assert.ok(canvas.includes('href="?page=web"'), "the canvas dock links the pages");
  assert.ok(canvas.includes('href="?page=mobile"'), "each page is a plain link");

  const canvasPlay = shellFor(factsOf({ kind: "canvas", scene: canvasNav(true), playing: true }));
  assert.deepEqual(
    controlsOf(toolsOf(canvasPlay, "play")),
    ["restart", "previous", "next", "width-phone", "width-desktop", "fullScreen"],
    "canvas play tools",
  );
  assert.ok(canvasPlay.includes(">1 / 2</span>"), "canvas play counts the playable screens");
  assert.ok(canvasPlay.includes('class="docshell play"'), "canvas play marks the root");
  assert.equal(canvasPlay.includes('class="vdock'), false, "canvas play hides the docks");
  assert.equal(controlsOf(barOf(canvasPlay)).includes("play"), false, "Exit replaces Play while playing");
  assert.equal(controlsOf(barOf(canvasPlay)).includes("exit"), true, "Exit rides the bar in play");

  const deck = shellFor(factsOf({ kind: "deck", scene: deckNav() }));
  assert.deepEqual(controlsOf(toolsOf(deck, "normal")), ["previous", "next"], "a deck link steps slides");
  assert.ok(deck.includes(">1 / 2</span>"), "a deck shows its counter");
  assert.ok(deck.includes('aria-label="Slides"'), "the deck left dock is Slides");
  assert.ok(deck.includes('href="?frame=two"'), "next slide is a plain link");
  assert.equal(deck.includes('data-control="width-phone"'), false, "a deck has no width controls");
  assert.ok(anchorOf(barOf(deck), "play").includes("?view=play&amp;frame=one"), "deck Play links to the first slide");

  const deckPlay = shellFor(factsOf({ kind: "deck", scene: deckNav(true), playing: true }));
  assert.deepEqual(
    controlsOf(toolsOf(deckPlay, "play")),
    ["previous", "next", "fullScreen"],
    "deck play keeps steps and adds full screen",
  );
  assert.ok(deckPlay.includes('href="?view=play&amp;frame=two"'), "deck play steps keep the play view");
  assert.equal(deckPlay.includes('class="vdock'), false, "deck play hides the docks");
});

test("the nav popup rows borrow Shell's artboard and rect icons for pages and slides", () => {
  const navOf = (html: string): string => /<div class="vnav"[\s\S]*?<\/div>/.exec(html)?.[0] ?? "";
  const canvas = navOf(shellFor(factsOf({ kind: "canvas", scene: canvasNav() })));
  assert.ok(
    canvas.includes('<path d="M8 3v18M16 3v18M3 8h18M3 16h18"></path>'),
    "canvas page rows carry the artboard icon",
  );
  assert.equal(canvas.includes('<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4 M8 8h8v8h-8z"></path>'), false);
  const deck = navOf(shellFor(factsOf({ kind: "deck", scene: deckNav() })));
  assert.ok(deck.includes('<path d="M4 6h16v12h-16z"></path>'), "deck slide rows carry the rect icon");
  assert.equal(deck.includes('<path d="M3 8h18v12h-18z M6 4h12"></path>'), false);
});

test("blocked controls stay grey with their single-sourced reason and absent ones draw nothing", () => {
  const emptyCanvas = shellFor(
    factsOf({
      kind: "canvas",
      scene: sceneNavOf({
        scene: { formatVersion: 2, pages: [{ id: "p", name: "P" }], frames: [] } as unknown as Scene,
        kind: "canvas",
        playing: false,
      }),
    }),
  );
  assert.ok(barOf(emptyCanvas).includes('aria-disabled="true"'), "Play is grey with nothing to play");
  assert.ok(barOf(emptyCanvas).includes("Nothing to show yet"), "and says why");
  assert.equal(anchorOf(barOf(emptyCanvas), "play"), "", "a blocked Play is not a link");

  const deckFirst = shellFor(factsOf({ kind: "deck", scene: deckNav(false, "one") }));
  assert.ok(toolsOf(deckFirst, "normal").includes("This is the first one"), "the first slide blocks Previous");
  assert.ok(toolsOf(deckFirst, "normal").includes('aria-disabled="true"'), "and renders it grey");
  assert.ok(toolsOf(deckFirst, "normal").includes('href="?frame=two"'), "Next stays a link");

  const deckLast = shellFor(factsOf({ kind: "deck", scene: deckNav(false, "two") }));
  assert.ok(toolsOf(deckLast, "normal").includes("This is the last one"), "the last slide blocks Next");
  assert.ok(toolsOf(deckLast, "normal").includes('href="?frame=one"'), "Previous stays a link");

  const fixedNav = sceneNavOf({
    scene: CANVAS,
    kind: "canvas",
    frameId: "checkout",
    pageId: "web",
    playing: true,
    width: 1280,
  });
  const fixed = shellFor(factsOf({ kind: "canvas", scene: fixedNav, playing: true }));
  assert.ok(
    toolsOf(fixed, "play").includes("This screen has a fixed width"),
    "a fixed screen blocks the width controls",
  );
  assert.ok(toolsOf(fixed, "play").includes('data-control="width-phone"'), "the width control stays present");
  assert.equal(/<a [^>]*data-control="width-phone"/.test(toolsOf(fixed, "play")), false, "and is not a link");
  const deckEmpty = shellFor(
    factsOf({
      kind: "deck",
      scene: sceneNavOf({
        scene: { formatVersion: 2, pages: [], frames: [] } as unknown as Scene,
        kind: "deck",
        playing: false,
      }),
    }),
  );
  assert.ok(barOf(deckEmpty).includes("Nothing to show yet"), "a deck with no slides blocks Play with the same reason");
  assert.equal(fixed.includes('data-control="comments"'), false, "scene links never show Comments");
});

test("scene links spell every page, slide, play, restart and width as server links", () => {
  const canvas = canvasNav(false);
  assert.deepEqual(
    canvas.items.map((item) => [item.id, item.href, item.current]),
    [
      ["web", "?page=web", true],
      ["mobile", "?page=mobile", false],
    ],
    "canvas pages link with ?page=",
  );
  assert.equal(canvas.playHref, "?page=web&view=play&frame=home", "Play links to the first artboard frame");
  assert.equal(canvas.step, null, "a canvas at rest carries no step");
  assert.equal(canvas.previousHref, null, "nor a previous link");
  assert.equal(canvas.restartHref, null, "nor a restart link");

  const play = canvasNav(true);
  assert.equal(play.restartHref, "?page=web&view=play&frame=home", "Restart returns to the first screen in play");
  assert.equal(play.previousHref, null, "the first screen has no previous link");
  assert.equal(play.nextHref, "?page=web&view=play&frame=checkout&width=390", "Next keeps page, view, frame and width");
  assert.deepEqual(
    play.widths.map((width) => [width.width, width.href, width.current]),
    [
      [390, "?page=web&view=play&frame=home&width=390", true],
      [1280, "?page=web&view=play&frame=home&width=1280", false],
    ],
    "width links carry both widths",
  );
  assert.equal(play.fixedWidth, false, "a fluid screen accepts both widths");
  assert.equal(play.exitHref, "?page=web&frame=home", "Exit drops the play view");

  const fixed = sceneNavOf({
    scene: CANVAS,
    kind: "canvas",
    frameId: "checkout",
    pageId: "web",
    playing: true,
    width: 1280,
  });
  assert.equal(fixed.fixedWidth, true, "a fixed screen reports its fixed width");
  assert.equal(
    fixed.previousHref,
    "?page=web&view=play&frame=home&width=1280",
    "Previous links to the neighbouring screen",
  );

  const deck = deckNav(false);
  assert.deepEqual(
    deck.items.map((item) => [item.id, item.href, item.current]),
    [
      ["one", "?frame=one", true],
      ["two", "?frame=two", false],
    ],
    "slides link with ?frame=",
  );
  assert.equal(deck.playHref, "?view=play&frame=one", "deck Play links to the first slide");
  assert.equal(deck.nextHref, "?frame=two", "Next links to the neighbouring slide");
  assert.equal(deck.previousHref, null, "the first slide has no previous link");
  assert.equal(deck.exitHref, "?frame=one", "deck Exit returns to the single-slide link");

  const deckPlay = deckNav(true);
  assert.equal(deckPlay.nextHref, "?view=play&frame=two", "deck play keeps the play view in its slide links");
  assert.equal(deckPlay.items[1]?.href, "?view=play&frame=two", "and in its slide list");

  const deckLast = deckNav(false, "two");
  assert.equal(deckLast.previousHref, "?frame=one", "Previous links to the previous slide");
  assert.equal(deckLast.nextHref, null, "the last slide has no next link");

  const nodeOnly = sceneNavOf({ scene: DECK, kind: "canvas", playing: false });
  assert.equal(nodeOnly.playHref, null, "a canvas with no artboard frame has nothing to play");
  assert.equal(nodeOnly.playable, false, "and reports it");
  const emptyDeck = sceneNavOf({
    scene: { formatVersion: 2, pages: [], frames: [] } as unknown as Scene,
    kind: "deck",
    playing: false,
  });
  assert.equal(emptyDeck.step, null, "an empty deck has no step");
  assert.equal(emptyDeck.playable, false, "and cannot play");
  assert.equal(
    sceneNavOf({ scene: DECK, kind: "html", playing: false }).kind,
    "canvas",
    "a non-scene kind falls back to an empty nav",
  );
});

test("the public link stays readable without scripts and keeps its links server-side", () => {
  const markdown = markdownViewerPage(
    renderMarkdownFragment("# Notas\n\nTexto de la guía\n"),
    "anonymous",
    REFRESH,
    undefined,
    undefined,
    {
      kind: "markdown",
      title: "Guía",
      revisionNumber: 3,
      comments: false,
      openThreads: 0,
      scene: null,
      playing: false,
    },
  ).html;
  const document = /<main class="mdpage" id="document">([\s\S]*?)<\/main>/.exec(markdown)?.[1] ?? "";
  assert.ok(document.includes("Notas"), "the document text is server-rendered");
  assert.ok(document.includes("Texto de la guía"), "and readable with JavaScript off");
  assert.equal(/<script/i.test(document), false, "the content carries no script");
  assert.ok(markdown.includes('href="/login"'), "Sign in is a plain link");
  assert.ok(markdown.includes('data-action="full"'), "Read full screen is a control by attribute");
  assert.ok(markdown.includes("zoom:var(--vzoom,1)"), "the document scales with the shell zoom variable");
  assert.equal(markdown.includes("--vzoom:1.2"), false, "the page ships at 100% zoom");

  const page = wrapperPage(escapeAttribute("<!doctype html><h1>Pinned</h1>"), "anonymous", REFRESH);
  assert.ok(
    page.includes('srcdoc="&lt;!doctype html&gt;&lt;h1&gt;Pinned&lt;/h1&gt;"'),
    "the page bytes travel in the sandboxed frame",
  );
  assert.ok(page.includes('href="/login"'), "page Sign in is a plain link");
  assert.ok(page.includes('data-control="reloadPage"'), "Reload page rides the tools");
  assert.ok(page.includes("width:calc(100% / var(--vzoom,1))"), "the page frame scales with the zoom variable");
  assert.equal(page.includes("transform:scale("), true, "and scales by transform");
  assert.equal(page.includes('style="--vzoom'), false, "no inline zoom is set on the page at rest");

  const sceneDocument = renderSceneDocument(
    CANVAS,
    "home",
    undefined,
    [],
    "canvas",
    {},
    { kind: "canvas" },
    undefined,
    "web",
    true,
  );
  const frameSource = /src="data:text\/html;charset=utf-8;base64,([^"]+)"/.exec(sceneDocument)?.[1] ?? "";
  assert.ok(
    Buffer.from(frameSource, "base64").toString("utf8").includes("Home content"),
    "the scene artboard content renders in the frame",
  );
  assert.equal(sceneDocument.includes('class="scene-tools"'), false, "the scene ships no in-scene tools to the link");
  assert.equal(sceneDocument.includes('id="frame-index"'), false, "and no in-scene index");
  assert.ok(sceneDocument.includes(SCENE_TOKENS), "the scene frame carries the shell tokens");
  assert.ok(sceneDocument.includes("@media(prefers-color-scheme:light)"), "following the OS preference only");
  assert.equal(sceneDocument.includes("data-theme"), false, "the sandboxed scene reads no stored theme");
  assert.equal(sceneDocument.includes("localStorage"), false, "and no browser storage");

  const sceneShell = shellFor(factsOf({ kind: "canvas", scene: canvasNav() }), '<iframe srcdoc="x"></iframe>');
  assert.ok(
    anchorOf(sceneShell, "play").includes('href="?page=web&amp;view=play&amp;frame=home"'),
    "scene Play is a plain link",
  );
  assert.ok(
    sceneShell.includes('<a class="vmi" href="?page=web" aria-current="page">'),
    "the pages list holds plain links",
  );
  assert.ok(sceneShell.includes("Home content") === false, "the wrapper does not duplicate the scene content");
  const scenePlay = shellFor(
    factsOf({ kind: "canvas", scene: canvasNav(true), playing: true }),
    '<iframe srcdoc="x"></iframe>',
  );
  assert.ok(
    anchorOf(scenePlay, "width-phone").includes('href="?page=web&amp;view=play&amp;frame=home&amp;width=390"'),
    "Phone width is a plain link",
  );
  assert.ok(
    anchorOf(scenePlay, "width-desktop").includes('href="?page=web&amp;view=play&amp;frame=home&amp;width=1280"'),
    "Desktop width is a plain link",
  );
  assert.equal(
    /<button[^>]*data-control="width-phone"/.test(scenePlay),
    false,
    "the width control is a link, not a button",
  );
  assert.match(sceneDocument, /class="scene-surface"[^>]*data-active-frame="home"/, "the scene surface draws at rest");
  assert.equal(
    /class="scene-surface"[^>]*style="[^"]*transform/.test(sceneDocument),
    false,
    "with no inline zoom transform at 100%",
  );
});

test("the shell CSS keeps the 390px rules and takes every colour from tokens", () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(SHELL_CSS), false, "the shell CSS carries no raw hex");
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(PANEL_CSS), false, "the panel CSS carries no raw hex");
  assert.ok(SHELL_CSS.includes("outline:2px solid var(--accent)"), "focus uses the accent outline");
  assert.ok(SHELL_CSS.includes("@container (max-width:680px)"), "the shell has a 390px container query");
  assert.ok(
    SHELL_CSS.includes(".docshell .vbar .vb{min-width:40px;height:44px;padding:0 6px}"),
    "narrow bar targets are 40 by 44",
  );
  assert.ok(
    SHELL_CSS.includes(".vtools,.docshell.comments-visible .vtools{left:76px;right:12px"),
    "narrow tools move beside the dock",
  );
  assert.ok(SHELL_CSS.includes(".vdock.r{display:none}"), "the right dock hides when narrow");
  assert.ok(SHELL_CSS.includes(".vdock.l{left:12px}"), "the left dock sits at 12px");
  assert.ok(SHELL_CSS.includes(".vtools .wd,.vtools .vsep.wd{display:none}"), "width controls leave the narrow bar");
  assert.ok(
    PANEL_CSS.includes(".docshell.comments-visible .vpanel{top:45%"),
    "the comments panel becomes a sheet from 45%",
  );
  assert.ok(
    SHELL_CSS.includes(".vtools{position:absolute;bottom:16px;left:50%"),
    "the floating tools sit bottom centred",
  );
  assert.ok(SHELL_CSS.includes(".vb.exit{background:var(--fg);color:var(--bg)}"), "Exit uses the ink fill");
  assert.ok(SHELL_CSS.includes('.docshell .vb[data-control="exit"]{display:none}'), "Exit stays hidden until playing");
  assert.ok(
    SHELL_CSS.includes('.docshell.play .vb[data-control="play"]{display:none}'),
    "Play steps aside for Exit while playing",
  );
  assert.ok(
    SHELL_CSS.includes("font-variant-numeric:tabular-nums;min-width:44px"),
    "the zoom percentage reads as a counter",
  );
  assert.ok(VIEWER_TOKENS.includes("--accent:#fa5a1e"), "the tokens still come from the shared palette");
});

class FakeEvent {
  readonly type: string;
  readonly detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

const VOID_TAGS = new Set(["input", "img", "br", "hr", "meta", "link", "circle"]);

const decodeEntities = (value: string): string =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const parseAttributes = (text: string): Array<[string, string]> =>
  [...text.matchAll(/([^\s=]+)(?:="([^"]*)")?/g)]
    .filter((match) => match[1] !== undefined && match[1] !== "/")
    .map((match) => [match[1] ?? "", decodeEntities(match[2] ?? "")]);

const matchesSimple = (element: FakeElement, selector: string): boolean => {
  const value = selector.trim();
  if (value === "") return false;
  const parts = value.match(/^[a-zA-Z][\w-]*|\.[^.#\[]+|\[[^\]]+\]/g);
  if (parts === null || parts.join("") !== value) return false;
  for (const part of parts) {
    if (part.startsWith(".")) {
      if (!element.classList.contains(part.slice(1))) return false;
      continue;
    }
    if (part.startsWith("[")) {
      const found = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]"']*)))?\]$/.exec(part);
      if (found === null) return false;
      const name = found[1] ?? "";
      const expected = found[2] ?? found[3] ?? found[4];
      if (expected === undefined) {
        if (!element.hasAttribute(name)) return false;
      } else if (element.getAttribute(name) !== expected) return false;
      continue;
    }
    if (element.tag !== part.toLowerCase()) return false;
  }
  return true;
};

class FakeElement {
  readonly tag: string;
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  readonly classList: {
    contains: (name: string) => boolean;
    add: (name: string) => void;
    remove: (name: string) => void;
    toggle: (name: string, force?: boolean) => boolean;
  };
  readonly style: { setProperty: (name: string, value: string) => void; values: Record<string, string> };
  parent: FakeElement | null = null;
  textContent = "";
  hidden: boolean;
  scrollTop = 0;
  focused = false;
  isConnected = true;
  contentWindow: { postMessage: (payload: unknown, target: string) => void } | null = null;
  readonly setAttributeLog: Array<[string, string]> = [];

  constructor(tag: string, attrs = "") {
    this.tag = tag.toLowerCase();
    const classes = new Set<string>();
    for (const [name, value] of parseAttributes(attrs)) {
      this.attributes.set(name, value);
      if (name === "class") for (const item of value.split(/\s+/).filter((part) => part !== "")) classes.add(item);
    }
    this.hidden = this.attributes.has("hidden");
    this.classList = {
      contains: (name) => classes.has(name),
      add: (name) => {
        classes.add(name);
      },
      remove: (name) => {
        classes.delete(name);
      },
      toggle: (name, force) => {
        const next = force === undefined ? !classes.has(name) : force;
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
    };
    const values: Record<string, string> = {};
    this.style = {
      values,
      setProperty: (name, value) => {
        values[name] = value;
      },
    };
  }

  get tagName(): string {
    return this.tag.toUpperCase();
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    this.setAttributeLog.push([name, String(value)]);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  addEventListener(type: string, listener: (event: Record<string, unknown>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, event: Record<string, unknown> = {}): void {
    const payload = { preventDefault: () => {}, ...event };
    for (const listener of this.listeners.get(type) ?? []) listener(payload);
  }

  focus(): void {
    this.focused = true;
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => matchesSimple(this, part));
  }

  closest(selector: string): FakeElement | null {
    let current: FakeElement | null = this;
    while (current !== null) {
      if (current.matches(selector)) return current;
      current = current.parent;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

const parseTree = (html: string): FakeElement => {
  const root = new FakeElement("#document");
  const stack: FakeElement[] = [root];
  const tagPattern = /<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g;
  let match = tagPattern.exec(html);
  while (match !== null) {
    const closing = match[1] === "/";
    const tag = match[2] ?? "";
    const attrs = match[3] ?? "";
    if (closing) {
      if (stack.length > 1) stack.pop();
    } else {
      const element = new FakeElement(tag, attrs);
      const parent = stack[stack.length - 1] ?? root;
      element.parent = parent;
      parent.children.push(element);
      if (!/\/\s*$/.test(attrs) && !VOID_TAGS.has(tag.toLowerCase())) stack.push(element);
    }
    match = tagPattern.exec(html);
  }
  return root;
};

type ShellRun = {
  root: FakeElement;
  document: { emitted: FakeEvent[] };
  window: FakeElement;
  location: { href: string; reloaded: number };
  storage: Map<string, string>;
  posts: Array<{ payload: unknown; target: string }>;
  frame: FakeElement | null;
  click: (element: FakeElement) => void;
  key: (key: string, init?: Record<string, unknown>) => void;
  timers: Array<() => void>;
};

const runShell = (html: string, options: { storage?: Record<string, string>; clipboard?: boolean } = {}): ShellRun => {
  const tree = parseTree(html);
  const docshell = tree.querySelectorAll("[id]").find((element) => element.getAttribute("id") === "docshell") ?? tree;
  const frame = docshell.querySelector("iframe");
  const posts: Array<{ payload: unknown; target: string }> = [];
  if (frame !== null)
    frame.contentWindow = {
      postMessage: (payload, target) => {
        posts.push({ payload, target });
      },
    };
  const timers: Array<() => void> = [];
  const storage = new Map<string, string>(Object.entries(options.storage ?? {}));
  const documentListeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const emitted: FakeEvent[] = [];
  const location = { href: "https://example.test/share/token", reloaded: 0, reload: () => {} };
  const windowFake = new FakeElement("window");
  const documentFake = {
    getElementById: (id: string) => (id === "docshell" ? docshell : null),
    addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
      documentListeners.set(type, [...(documentListeners.get(type) ?? []), listener]);
    },
    dispatchEvent: (event: FakeEvent) => {
      emitted.push(event);
      return true;
    },
  };
  const context = {
    document: documentFake,
    window: windowFake,
    location,
    navigator: options.clipboard === true ? { clipboard: { writeText: async () => {} } } : {},
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, String(value));
      },
    },
    matchMedia: () => ({ matches: false }),
    CustomEvent: FakeEvent,
    setTimeout: (run: () => void) => {
      timers.push(run);
      return timers.length;
    },
    clearTimeout: () => {},
    console,
  };
  vm.createContext(context);
  new vm.Script(shellScript(), { filename: "shell-script.js" }).runInContext(context);
  const click = (element: FakeElement): void => {
    docshell.emit("click", { target: element });
  };
  const key = (value: string, init: Record<string, unknown> = {}): void => {
    const event = {
      key: value,
      target: new FakeElement("#target"),
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      preventDefault: () => {},
      ...init,
    };
    for (const listener of documentListeners.get("keydown") ?? []) listener(event);
  };
  return {
    root: docshell,
    document: { emitted },
    window: windowFake,
    location,
    storage,
    posts,
    frame,
    click,
    key,
    timers,
  };
};

const controlOf = (run: ShellRun, name: string): FakeElement => {
  const element = run.root.querySelector(`[data-control="${name}"]`);
  assert.ok(element !== null, `the shell has a ${name} control`);
  return element;
};

const popupOf = (run: ShellRun, name: string): FakeElement => {
  const element = run.root.querySelector(`[data-popup="${name}"]`);
  assert.ok(element !== null, `the shell has a ${name} popup`);
  return element;
};

test("the shell script opens popups, returns focus, and closes one layer per Escape", () => {
  const run = runShell(shellFor(factsOf({ kind: "html", comments: true })));
  const menu = controlOf(run, "menu");
  run.click(menu);
  assert.equal(popupOf(run, "menu").hidden, false, "the menu opens");
  assert.equal(menu.getAttribute("aria-expanded"), "true", "the opener reports its popup open");
  const firstRow = popupOf(run, "menu").querySelector("button");
  assert.ok(firstRow !== null && firstRow.focused, "focus moves into the popup");
  run.key("Escape");
  assert.equal(popupOf(run, "menu").hidden, true, "Escape closes the menu");
  assert.equal(menu.getAttribute("aria-expanded"), "false", "the opener reports its popup closed");
  assert.equal(menu.focused, true, "focus returns to the button that opened it");

  const status = controlOf(run, "status");
  run.click(status);
  assert.equal(popupOf(run, "status").hidden, false, "the status popup opens");
  run.click(run.root.querySelector('[data-action="dismiss"]') ?? run.root);
  assert.equal(popupOf(run, "status").hidden, true, "an outside click closes the popup");
  assert.equal(status.focused, true, "the veil also returns focus to the opener");

  run.key("?");
  assert.equal(popupOf(run, "shortcuts").hidden, false, "the question mark opens Shortcuts");
  run.key("Escape");
  assert.equal(popupOf(run, "shortcuts").hidden, true, "Escape closes Shortcuts");

  run.click(menu);
  run.key("Escape");
  assert.equal(popupOf(run, "menu").hidden, true, "Escape leaves the popup");

  run.click(menu);
  const typing = new FakeElement("input");
  run.key("Escape", { target: typing });
  assert.equal(popupOf(run, "menu").hidden, false, "no key acts while typing in a field");
  run.key("Escape");
  assert.equal(popupOf(run, "menu").hidden, true, "and Escape closes the popup once focus leaves the field");
});

test("the shell script toggles the comments panel, persists it and announces it to the island", () => {
  const run = runShell(shellFor(factsOf({ kind: "html", comments: true })));
  const comments = controlOf(run, "comments");
  assert.equal(run.root.classList.contains("comments-visible"), true, "the panel starts open like the island default");
  assert.equal(comments.getAttribute("aria-pressed"), "true", "the control reports pressed at start");
  run.click(comments);
  assert.equal(run.root.classList.contains("comments-visible"), false, "Comments closes the panel");
  assert.equal(comments.getAttribute("aria-pressed"), "false", "the control reports not pressed");
  assert.equal(run.storage.get("artiflow:comments-visible"), "hidden", "the choice is stored");
  assert.deepEqual(
    run.document.emitted.map((event) => [event.type, (event.detail as { visible?: boolean } | undefined)?.visible]),
    [
      ["artiflow-comments", true],
      ["artiflow-comments", false],
    ],
    "the island hears the shell open at start and the toggle",
  );
  run.click(comments);
  assert.equal(run.root.classList.contains("comments-visible"), true, "Comments opens the panel again");
  assert.equal(run.storage.get("artiflow:comments-visible"), "shown", "and stores the open choice");
  const close = controlOf(run, "comments-close");
  run.click(close);
  assert.equal(run.root.classList.contains("comments-visible"), false, "Close hides the panel");
  assert.equal(run.storage.get("artiflow:comments-visible"), "hidden", "and stores the closed choice");
  assert.equal(comments.focused, true, "focus returns to the Comments button");

  const hidden = runShell(shellFor(factsOf({ kind: "html", comments: true })), {
    storage: { "artiflow:comments-visible": "hidden" },
  });
  assert.equal(
    hidden.root.classList.contains("comments-visible"),
    false,
    "a stored hidden choice keeps the panel closed",
  );
  const opened = runShell(shellFor(factsOf({ kind: "html", comments: true })), {
    storage: { "artiflow:comments-visible": "shown" },
  });
  assert.equal(opened.root.classList.contains("comments-visible"), true, "a stored shown choice opens the panel");
});

test("the shell script zooms within 50 to 150 percent and keeps the fit and reset keys", () => {
  const run = runShell(shellFor(factsOf({ kind: "html" })));
  const reset = controlOf(run, "zoom-reset");
  const label = reset.querySelector(".vtxt");
  assert.ok(label !== null, "the zoom percentage is a labelled span");
  assert.equal(label.textContent, "100%", "zoom starts at 100%");
  run.click(controlOf(run, "zoom-in"));
  assert.equal(label.textContent, "110%", "Zoom in steps by ten");
  assert.equal(run.root.style.values["--vzoom"], "1.1", "the shell sets the zoom variable");
  for (let step = 0; step < 8; step += 1) run.click(controlOf(run, "zoom-in"));
  assert.equal(label.textContent, "150%", "zoom stops at 150%");
  assert.equal(run.root.style.values["--vzoom"], "1.5", "and publishes 1.5");
  for (let step = 0; step < 12; step += 1) run.click(controlOf(run, "zoom-out"));
  assert.equal(label.textContent, "50%", "zoom stops at 50%");
  run.click(reset);
  assert.equal(label.textContent, "100%", "the percentage returns to 100%");
  run.key("-", { metaKey: true });
  assert.equal(label.textContent, "90%", "hiding the command key steps down");
  run.key("1");
  assert.equal(label.textContent, "100%", "the fit key returns to 100%");
  run.click(controlOf(run, "zoom-fit"));
  run.key("+", { metaKey: true });
  assert.equal(label.textContent, "110%", "the command plus steps up");
  run.key("1");
  assert.equal(label.textContent, "100%", "fit returns to 100% again");

  const doc = runShell(shellFor(factsOf({ kind: "markdown" })));
  const stage = doc.root.querySelector(".vstage");
  assert.ok(stage !== null, "the document scrolls inside its stage");
  stage.scrollTop = 200;
  doc.click(controlOf(doc, "zoom-in"));
  assert.equal(Math.round(stage.scrollTop), 220, "zooming the document keeps the reading position proportional");
  doc.click(controlOf(doc, "zoom-fit"));
  assert.equal(Math.round(stage.scrollTop), 200, "fit brings the position back proportionally");
});

test("the shell script posts the scene zoom and tool mode to the sandboxed frame", () => {
  const run = runShell(shellFor(factsOf({ kind: "canvas", scene: canvasNav() }), '<iframe srcdoc="x"></iframe>'));
  const postAt = (index: number): Record<string, unknown> =>
    JSON.parse(JSON.stringify(run.posts[index]?.payload ?? null)) as Record<string, unknown>;
  assert.deepEqual(
    postAt(0),
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 1 },
    "the frame starts at 100%",
  );
  assert.equal(run.posts[0]?.target, "*", "targets any origin because the frame is opaque");
  run.click(controlOf(run, "zoom-in"));
  assert.deepEqual(
    postAt(1),
    { channel: "artiflow-viewer", version: 1, kind: "zoom", zoom: 1.1 },
    "zoom posts the factor",
  );
  run.click(controlOf(run, "pan"));
  assert.deepEqual(
    postAt(2),
    { channel: "artiflow-viewer", version: 1, kind: "mode", mode: "pan" },
    "Move around posts the mode",
  );
  assert.equal(controlOf(run, "pan").getAttribute("aria-pressed"), "true", "the tool reports pressed");
  assert.equal(controlOf(run, "select").getAttribute("aria-pressed"), "false", "the other tool reports not pressed");
  run.click(controlOf(run, "select"));
  assert.deepEqual(
    postAt(3),
    { channel: "artiflow-viewer", version: 1, kind: "mode", mode: "select" },
    "Select posts the mode back",
  );
});

test("the shell script follows the Escape cascade from full screen to play to the comments panel", () => {
  const page = runShell(shellFor(factsOf({ kind: "html", comments: true })));
  page.click(controlOf(page, "play"));
  assert.equal(page.root.classList.contains("play"), true, "Play enters the page play state");
  page.click(controlOf(page, "fullScreen"));
  assert.equal(page.root.classList.contains("full"), true, "Full screen adds the full state");
  assert.equal(page.root.classList.contains("comments-visible"), true, "Comments starts open");
  page.key("Escape");
  assert.equal(page.root.classList.contains("full"), false, "the first Escape leaves full screen");
  assert.equal(page.root.classList.contains("play"), true, "and keeps Play");
  assert.equal(page.root.classList.contains("comments-visible"), true, "and leaves the comments panel open");
  page.key("Escape");
  assert.equal(page.root.classList.contains("play"), false, "the next Escape leaves Play");
  assert.equal(page.root.classList.contains("comments-visible"), true, "still leaving the panel for last");
  page.key("Escape");
  assert.equal(page.root.classList.contains("comments-visible"), false, "the last Escape closes the comments panel");

  const doc = runShell(shellFor(factsOf({ kind: "markdown" })));
  doc.click(controlOf(doc, "play"));
  assert.equal(doc.root.classList.contains("play"), true, "Read full screen marks the document playing");
  assert.equal(doc.root.classList.contains("full"), true, "and full");
  doc.key("Escape");
  assert.equal(doc.root.classList.contains("full"), false, "Escape leaves a document full screen in one step");
  assert.equal(doc.root.classList.contains("play"), false, "and returns to the link");

  const deck = runShell(shellFor(factsOf({ kind: "deck", scene: deckNav() })));
  deck.key("ArrowRight");
  assert.equal(deck.location.href, "?frame=two", "the right arrow follows the Next slide link");
  deck.key("ArrowLeft");
  assert.equal(deck.location.href, "?frame=two", "a blocked Previous link goes nowhere");
});

test("the shell script activates Play, Reload and the tool keys by shortcut", () => {
  const page = runShell(shellFor(factsOf({ kind: "html" }), '<iframe srcdoc="&lt;p&gt;x&lt;/p&gt;"></iframe>'));
  page.key("p");
  assert.equal(page.root.classList.contains("play"), true, "P enters Play");
  if (page.frame !== null) page.frame.setAttributeLog.length = 0;
  page.key("r");
  assert.ok(
    page.frame?.setAttributeLog.some(([name]) => name === "srcdoc"),
    "R reloads the frame in play",
  );
  page.key("f");
  assert.equal(page.root.classList.contains("full"), true, "F toggles full screen in play");

  const canvas = runShell(shellFor(factsOf({ kind: "canvas", scene: canvasNav() }), '<iframe srcdoc="x"></iframe>'));
  canvas.key("v");
  assert.equal(
    canvas.posts[canvas.posts.length - 1]?.payload &&
      (canvas.posts[canvas.posts.length - 1]?.payload as { mode?: string }).mode,
    "select",
    "V selects",
  );
  canvas.key("h");
  assert.equal((canvas.posts[canvas.posts.length - 1]?.payload as { mode?: string }).mode, "pan", "H moves around");

  const scenePlay = runShell(
    shellFor(factsOf({ kind: "canvas", scene: canvasNav(true), playing: true }), '<iframe srcdoc="x"></iframe>'),
  );
  scenePlay.key("ArrowRight");
  assert.equal(
    scenePlay.location.href,
    "?page=web&view=play&frame=checkout&width=390",
    "arrow keys follow the play screen links",
  );
  scenePlay.key("Escape");
  assert.equal(scenePlay.location.href, "?page=web&frame=home", "Escape leaves Play through its Exit link");
});

test("the shell script copies the link to the status toast", () => {
  const run = runShell(shellFor(factsOf({ kind: "html" })));
  run.click(controlOf(run, "menu"));
  const copy = popupOf(run, "menu").querySelector('[data-action="copy"]');
  assert.ok(copy !== null, "the menu carries Copy link");
  run.click(copy);
  const toast = run.root.querySelector(".vtoast");
  const label = run.root.querySelector("[data-toast-text]");
  assert.ok(toast !== null && label !== null, "the toast and its label are in the shell");
  assert.equal(toast.hidden, false, "copying shows the toast");
  assert.equal(label.textContent, "Link copied", "with the approved text");
  assert.equal(popupOf(run, "menu").hidden, true, "copying closes the menu");
});
