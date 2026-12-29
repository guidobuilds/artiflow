import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, createRef, type ComponentType, type ReactNode } from "react";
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
  assert.doesNotMatch(html, /<h2[^>]*tabindex/i);
  assert.doesNotMatch(html, /<div[^>]*class="[^"]*\bsticky\b/);
  assert.ok(html.indexOf('aria-label="Close"') < html.indexOf("overflow-y-auto"), "Close stays out of the scroller");
  assert.ok(html.indexOf("overflow-y-auto") < html.indexOf("panel-body"));
  assert.match(html, /motion-reduce:animate-none/);
});

test("ArtifactPanel can focus its title, stick its head and sit above the keyboard", () => {
  const plain = renderPanel();
  const plainTitle = /<h2[^>]*>/.exec(plain)?.[0] ?? "";
  assert.equal(plainTitle.includes("tabindex"), false, "a title without a ref stays out of the tab order");
  assert.doesNotMatch(plain, /<div[^>]*class="[^"]*\bsticky\b/);
  assert.doesNotMatch(plain, /<aside[^>]*style=/);
  const focused = renderPanel({ titleRef: createRef<HTMLHeadingElement>() });
  assert.match(focused, /<h2[^>]*tabindex="-1"[^>]*>Comments<\/h2>/i);
  const sticky = renderPanel({ stickyTitle: true, bottomInset: 240 });
  assert.match(sticky, /<div[^>]*class="[^"]*\bsticky\b[^"]*"/);
  assert.match(sticky, /-top-2/);
  assert.match(sticky, /h-\[52px\]/);
  assert.match(sticky, /<aside[^>]*style="bottom:240px"/);
  const zeroInset = renderPanel({ bottomInset: 0 });
  assert.doesNotMatch(zeroInset, /<aside[^>]*style=/);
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
