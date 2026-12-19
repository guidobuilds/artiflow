import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { ArtifactKind } from "@artiflow/domain/kinds";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let barModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
try {
  barModule = await server.ssrLoadModule("/src/components/chrome/artifact-top-bar.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const ArtifactTopBar = barModule.ArtifactTopBar as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;

const STATUS = {
  state: "saved",
  icon: "check",
  hot: false,
  title: "Saved and published",
  text: "Everyone with access sees this version.",
  actions: [],
  opensItself: false,
};

const ROLES: readonly ArtifactAccess[] = ["owner", "editor", "commenter", "reader"];
const KINDS: readonly ArtifactKind[] = ["markdown", "canvas", "html", "deck"];

const controlsFor = (access: ArtifactAccess, kind: ArtifactKind) =>
  artifactControlsOf({
    access,
    artifact: kind,
    entry: "app",
    phase: "ready",
    playing: false,
    agentWorking: false,
    step: null,
    fixedWidth: false,
  });

const renderBar = (patch: Record<string, unknown> = {}) => {
  const client = new QueryClient();
  const props = {
    artifactId: "artifact-1",
    kind: "markdown" as ArtifactKind,
    title: "Opening guide",
    titleId: "artifact-title",
    controls: controlsFor("owner", "markdown"),
    canDelete: true,
    status: STATUS,
    version: { number: 2, old: false, open: false, onToggle: () => {}, onReturn: () => {} },
    onReload: () => {},
    onRenamed: () => {},
    ...patch,
  };
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(TooltipProvider, null, createElement(ToastProvider, null, createElement(ArtifactTopBar, props))),
    ),
  );
};

test("the shortcuts key treats a select trigger as typing", () => {
  const source = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/artifact-top-bar.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /input, textarea, select, \[role="combobox"\]/);
});

test("ArtifactTopBar renders on the server without a window", () => {
  assert.equal("window" in globalThis, false);
  const html = renderBar();
  assert.match(html, /<header/);
  assert.match(html, /data-artifact-bar/);
  assert.match(html, /@container/);
});

test("the bar keeps its shared accessible names, container and live status region", () => {
  const html = renderBar();
  assert.match(
    html,
    /href="\/library"[^>]*aria-label="Back to library"|aria-label="Back to library"[^>]*href="\/library"/,
  );
  assert.match(html, /aria-label="Menu: Opening guide"/);
  assert.match(html, /id="artifact-title"/);
  assert.match(html, /aria-label="Saved and published"/);
  const statusButton = /<button[^>]*aria-label="Saved and published"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(statusButton, /aria-haspopup="dialog"/);
  assert.match(statusButton, /aria-expanded="false"/);
  assert.equal(statusButton.includes("aria-controls"), false, "a closed status window is not referenced");
  assert.match(html, /role="status" aria-live="polite"[^>]*>Saved and published<\/span>/);
  assert.match(html, /aria-label="Version history\. Current: v2"/);
  assert.match(html, />v2</);
});

test("version labels cover current, old and never published", () => {
  const current = renderBar({ version: { number: 3, old: false, open: true, onToggle: () => {}, onReturn: () => {} } });
  assert.match(current, /aria-label="Version history\. Current: v3"/);
  assert.match(current, /aria-pressed="true"/);
  const old = renderBar({
    controls: artifactControlsOf({
      access: "owner",
      artifact: "markdown",
      entry: "app",
      phase: "old-version",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    version: { number: 1, old: true, open: false, onToggle: () => {}, onReturn: () => {} },
  });
  assert.match(old, /aria-label="Viewing version 1\. Open the history"/);
  assert.match(old, /aria-label="Back to the current version"/);
  assert.match(old, />v1</);
  const oldVersionButton = /<button[^>]*aria-label="Viewing version 1\. Open the history"[^>]*>/.exec(old)?.[0] ?? "";
  assert.match(oldVersionButton, /bg-accent-wash/, "an old version button is hot");
  assert.match(oldVersionButton, /aria-pressed="false"/, "the history button is not pressed while its panel is closed");
  const oldOpen = renderBar({
    controls: artifactControlsOf({
      access: "owner",
      artifact: "markdown",
      entry: "app",
      phase: "old-version",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    version: { number: 1, old: true, open: true, onToggle: () => {}, onReturn: () => {} },
  });
  assert.match(
    oldOpen,
    /aria-label="Viewing version 1\. Open the history"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="Viewing version 1\. Open the history"/,
  );
  const unpublished = renderBar({
    version: { number: null, old: false, open: false, onToggle: () => {}, onReturn: () => {} },
  });
  assert.match(unpublished, /aria-label="Version history"/);
  assert.doesNotMatch(unpublished, />v\d+</);
});

test("every role and kind follows the control table for the buttons it shows", () => {
  for (const kind of KINDS) {
    for (const role of ROLES) {
      const controls = controlsFor(role, kind);
      const html = renderBar({
        kind,
        controls,
        canDelete: role === "owner",
        comments: { open: false, count: 0, controls: "document-comments", onToggle: () => {} },
        onPlay: () => {},
        people: kind === "markdown" ? [{ id: "u1", name: "Ada" }] : undefined,
      });
      assert.match(html, /aria-label="Back to library"/, `${role}/${kind} keeps Back`);
      assert.match(html, new RegExp(`aria-label="Menu: Opening guide"`), `${role}/${kind} keeps the title menu`);
      assert.match(html, /aria-label="Saved and published"/, `${role}/${kind} keeps the status`);
      assert.match(html, /aria-label="Version history\. Current: v2"/, `${role}/${kind} keeps the version`);
      assert.equal(html.includes('aria-label="Share"'), controls.share.kind !== "absent", `${role}/${kind} Share`);
      assert.equal(html.includes('aria-label="Comments"'), true, `${role}/${kind} Comments`);
      const playLabel = kind === "markdown" ? "Read full screen" : "Play";
      assert.equal(
        html.includes(`aria-label="${playLabel}"`),
        controls.play.kind !== "absent",
        `${role}/${kind} ${playLabel}`,
      );
      if (kind === "markdown") {
        assert.equal(html.includes('aria-label="Play"'), false, `${role}/${kind} no Play on a document`);
      } else {
        assert.equal(html.includes('aria-label="Read full screen"'), false, `${role}/${kind} no reading on ${kind}`);
      }
      assert.equal(html.includes('aria-label="Ada is here"'), kind === "markdown", `${role}/${kind} people`);
      assert.equal(html.includes(">1<"), false, "a zero comment count renders no text");
    }
  }
});

test("absent controls and missing slots are not rendered, and blocked Play carries its reason", () => {
  const html = renderBar({
    kind: "deck",
    controls: artifactControlsOf({
      access: "reader",
      artifact: "deck",
      entry: "app",
      phase: "empty",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    canDelete: false,
    onPlay: () => {},
    status: { ...STATUS, title: "Loading", state: "loading", icon: "refresh", text: "This takes a moment." },
  });
  assert.equal(html.includes('aria-label="Share"'), false);
  assert.equal(html.includes('aria-label="Comments"'), false, "comments are not rendered without the slot");
  assert.equal(html.includes('aria-label="Play"'), true);
  assert.match(html, /aria-label="Play"[^>]*aria-disabled="true"/);
  assert.doesNotMatch(html, /\sdisabled(?:\s|=|>)/);
  assert.match(html, /aria-label="Loading"/);
  const comments = renderBar({
    comments: { open: true, count: 4, controls: "document-comments", onToggle: () => {} },
  });
  assert.match(comments, /aria-label="Comments"/);
  assert.match(comments, />4</);
  assert.match(comments, /aria-pressed="true"/);
});

test("the play action picks its label and icon by kind and turns into Exit while playing", () => {
  const markdown = renderBar({ onPlay: () => {} });
  const markdownButton = /<button[^>]*aria-label="Read full screen"[^>]*>/.exec(markdown)?.[0] ?? "";
  assert.ok(markdownButton, "a document offers Read full screen");
  assert.match(markdownButton, /aria-label="Read full screen"/);
  assert.match(markdown, /d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/, "Read full screen uses the max icon");
  assert.equal(markdownButton.includes("aria-disabled"), false);
  for (const kind of ["canvas", "html", "deck"] as const) {
    const html = renderBar({ kind, controls: controlsFor("owner", kind), onPlay: () => {} });
    assert.match(html, /aria-label="Play"/, `${kind} keeps Play`);
    assert.equal(html.includes('aria-label="Read full screen"'), false, `${kind} has no reading label`);
    assert.match(html, /d="M7 4\.5v15L19 12z"/, `${kind} keeps the play icon`);
  }
  const blocked = renderBar({
    controls: artifactControlsOf({
      access: "owner",
      artifact: "markdown",
      entry: "app",
      phase: "loading",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    onPlay: () => {},
  });
  assert.match(blocked, /aria-label="Read full screen"[^>]*aria-disabled="true"/);
  const playing = renderBar({
    playing: true,
    onExit: () => {},
    controls: artifactControlsOf({
      access: "owner",
      artifact: "markdown",
      entry: "app",
      phase: "ready",
      playing: true,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
  });
  const exitButton = /<button[^>]*aria-label="Exit"[^>]*>/.exec(playing)?.[0] ?? "";
  assert.ok(exitButton, "playing shows Exit");
  assert.match(exitButton, /aria-label="Exit"/);
  assert.match(exitButton, /bg-fg/);
  assert.match(exitButton, /text-bg/);
  assert.match(exitButton, /hover:opacity-\[0\.85\]/);
  assert.match(exitButton, /hover:bg-fg/);
  assert.equal(exitButton.includes("aria-disabled"), false);
  assert.equal(playing.includes('aria-label="Read full screen"'), false);
  assert.match(playing, /d="M6 6l12 12M18 6 6 18"/, "Exit uses the x icon");
});

test("comments and play follow their own presence, not the kind", () => {
  const html = renderBar({ kind: "canvas", controls: controlsFor("owner", "canvas") });
  assert.equal(html.includes('aria-label="Comments"'), false);
  assert.equal(html.includes('aria-label="Play"'), false);
  const withComments = renderBar({
    kind: "canvas",
    controls: controlsFor("owner", "canvas"),
    comments: { open: false, count: 2, controls: "document-comments", onToggle: () => {} },
  });
  assert.match(withComments, /aria-label="Comments"/);
});

test("people names are joined for the accessible label and capped at three circles", () => {
  const one = renderBar({ people: [{ id: "1", name: "Ada" }] });
  assert.match(one, /aria-label="Ada is here"/);
  const two = renderBar({
    people: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Grace" },
    ],
  });
  assert.match(two, /aria-label="Ada and Grace are here"/);
  const four = renderBar({
    people: [
      { id: "1", name: "Ada" },
      { id: "2", name: "Grace" },
      { id: "3", name: "Linus" },
      { id: "4", name: "Rita" },
    ],
  });
  assert.match(four, /aria-label="Ada, Grace, Linus and Rita are here"/);
  assert.match(four, />\+1</);
  assert.equal((four.match(/border-bg/g) ?? []).length, 4, "three initials and one +N circle");
});

test("embed renders the wordmark, the open-in link and the viewer status instead of owner chrome", () => {
  for (const kind of KINDS) {
    const html = renderBar({
      embed: true,
      kind,
      controls: controlsFor("reader", kind),
      canDelete: false,
      comments: { open: false, count: 2, controls: "document-comments", onToggle: () => {} },
      people: [{ id: "u1", name: "Ada" }],
      onPlay: () => {},
    });
    assert.match(html, />artiflow</, `${kind} draws the wordmark`);
    assert.match(
      html,
      /href="\/artifact\/artifact-1"[^>]*aria-label="Open in Artiflow"|aria-label="Open in Artiflow"[^>]*href="\/artifact\/artifact-1"/,
      `${kind} links Open in Artiflow`,
    );
    assert.match(html, />You can view</, `${kind} shows the viewer status`);
    assert.equal(html.includes('aria-label="Back to library"'), false, `${kind} drops Back to library`);
    assert.equal(html.includes('aria-label="Share"'), false, `${kind} drops Share`);
    assert.equal(html.includes('aria-label="Ada is here"'), false, `${kind} drops the people avatars`);
    assert.equal(html.includes("Saved and published"), false, `${kind} drops the owner status`);
  }
});

test("the menu blocks Export for every kind that cannot export and opens a submenu for documents", () => {
  const menuSource = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/artifact-menu.tsx", import.meta.url),
    "utf8",
  );
  assert.match(menuSource, /Copy link to this artifact/);
  assert.match(menuSource, /extraMenu/);
  const order: [string, RegExp][] = [
    ["Rename", />\s*Rename\b/],
    ["Copy link", />\s*Copy link to this artifact\b/],
    ["Export", />\s*Export\b/],
    ["Reload", />\s*Reload\b/],
    ["Shortcuts", />\s*Shortcuts\b/],
    ["extraMenu", /\{extraMenu\}/],
    ["Delete", />\s*Delete\b/],
  ];
  let previous = -1;
  for (const [label, pattern] of order) {
    const at = menuSource.search(pattern);
    assert.notEqual(at, -1, `the menu lists ${label}`);
    assert.ok(at > previous, `${label} comes in order`);
    previous = at;
  }
  assert.match(menuSource, /EXPORT_OFFERINGS\.map/);
  assert.match(menuSource, /Not available for this type yet/);
  for (const kind of ["html", "deck"] as const)
    assert.deepEqual(controlsFor("owner", kind).export, {
      kind: "blocked",
      reason: "Not available for this type yet",
    });
  assert.deepEqual(controlsFor("owner", "canvas").export, { kind: "absent" });
  assert.deepEqual(controlsFor("owner", "markdown").export, { kind: "enabled" });
});
