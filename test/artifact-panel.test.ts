import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let panelModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  panelModule = await server.ssrLoadModule("/src/components/chrome/artifact-panel.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const ArtifactPanel = panelModule.ArtifactPanel as ComponentType<Record<string, unknown>>;
const ArtifactFloatingPanel = panelModule.ArtifactFloatingPanel as ComponentType<Record<string, unknown>>;
const keyboardInsetOf = panelModule.keyboardInsetOf as (
  layout: number,
  visible: number,
  offset: number,
  scale?: number,
) => number;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const renderPanel = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ArtifactPanel, {
        id: "comments-panel",
        title: "Comments",
        onClose: () => {},
        children: createElement("p", null, "panel-body"),
        ...patch,
      }),
    ),
  );

test("ArtifactPanel draws its labelled aside, title, head action and close control", () => {
  assert.equal("window" in globalThis, false);
  const html = renderPanel({ actions: createElement("button", { type: "button" }, "action"), busy: true });
  assert.match(html, /<aside[^>]*id="comments-panel"/);
  assert.match(html, /<aside[^>]*aria-label="Comments"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /<h2[^>]*>Comments<\/h2>/);
  assert.match(html, />action</);
  assert.match(html, /aria-label="Close"/);
  assert.match(html, /panel-body/);
  const labelled = renderPanel({ label: "Text properties", title: "Text" });
  assert.match(labelled, /aria-label="Text properties"/);
});

test("ArtifactFloatingPanel is a labelled region with a fixed head and one scrolling body, not a dialog", () => {
  const html = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(ArtifactFloatingPanel, {
        id: "canvas-properties",
        label: "Properties",
        title: "Orders",
        panelRef: { current: null },
        onClose: () => {},
        children: createElement("p", null, "panel-body"),
      }),
    ),
  );
  assert.match(html, /^<section[^>]*id="canvas-properties"/);
  assert.match(html, /<section[^>]*tabindex="-1"[^>]*aria-label="Properties"/i);
  assert.doesNotMatch(html, /role="dialog"|aria-modal/);
  assert.match(html, /<h2[^>]*>Orders<\/h2>/);
  assert.ok(html.indexOf('aria-label="Close"') < html.indexOf("overflow-y-auto"), "Close stays out of the scroller");
  assert.ok(html.indexOf("overflow-y-auto") < html.indexOf("panel-body"));
  assert.match(html, /motion-reduce:animate-none/);
});

test("the on-screen keyboard inset is only what the keyboard hides", () => {
  assert.equal(keyboardInsetOf(844, 844, 0), 0);
  assert.equal(keyboardInsetOf(844, 508, 0), 336);
  assert.equal(keyboardInsetOf(844, 508, 100), 236, "a scrolled visual viewport hides less");
  assert.equal(keyboardInsetOf(844, 400, 0, 2), 0, "a pinch zoom is not a keyboard");
  assert.equal(keyboardInsetOf(844, 900, 0), 0);
});

test("ArtifactPanel exposes the panel position and its narrow container rules", () => {
  const source = readFileSync(
    new URL("../apps/dashboard/src/components/chrome/artifact-panel.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /right-0/);
  assert.match(source, /w-\[320px\]/);
  assert.match(source, /@max-\[681px\]:top-\[45%\]/);
  assert.match(source, /useDismissLayer\(true, onClose, DISMISS_LEVEL\.panel\)/);
});
