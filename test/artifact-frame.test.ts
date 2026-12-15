import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import {
  ACTIVATION_HANDLER_KEYS,
  withoutActivationHandlers,
} from "../apps/dashboard/src/components/ui/toolbar-activation.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let frameModule: Record<string, unknown>;
let barModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
try {
  frameModule = await server.ssrLoadModule("/src/components/chrome/artifact-frame.tsx");
  barModule = await server.ssrLoadModule("/src/components/chrome/action-bar.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const ArtifactFrame = frameModule.ArtifactFrame as ComponentType<Record<string, unknown>>;
const ActionBar = barModule.ActionBar as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;

const node = (marker: string) => createElement("span", null, marker);
const withProvider = (markup: ReactNode) => createElement(TooltipProvider, null, markup);

const frameMarkup = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    withProvider(
      createElement(ArtifactFrame, {
        labelledBy: "artifact-title",
        topLeft: node("top-left"),
        topRight: node("top-right"),
        children: node("stage-content"),
        ...patch,
      }),
    ),
  );

test("ArtifactFrame renders on the server without a window", () => {
  assert.equal("window" in globalThis, false);
  const html = frameMarkup();
  assert.match(html, /<section[^>]*aria-labelledby="artifact-title"/);
  assert.match(html, /data-artifact-frame/);
  assert.match(html, /data-mode="normal"/);
  assert.match(html, /class="[^"]*@container/);
});

test("ArtifactFrame places top left, top right, stage, left dock, tools, right dock and panel in order", () => {
  const html = frameMarkup({
    dockLeft: node("dock-left-content"),
    dockRight: node("dock-right-content"),
    tools: node("tools-content"),
    panel: node("panel-content"),
    notice: node("notice-content"),
    mode: "normal",
  });
  const order = [
    "top-left",
    "top-right",
    "stage-content",
    "dock-left-content",
    "tools-content",
    "dock-right-content",
    "notice-content",
    "panel-content",
  ];
  let previous = -1;
  for (const marker of order) {
    const at = html.indexOf(marker);
    assert.notEqual(at, -1, `${marker} is rendered`);
    assert.ok(at > previous, `${marker} comes after the previous cell`);
    previous = at;
  }
  assert.match(html, /<aside[^>]*>[\s\S]*panel-content[\s\S]*<\/aside>/);
});

test("ArtifactFrame does not render docks in play or full", () => {
  for (const mode of ["play", "full"] as const) {
    const html = frameMarkup({
      mode,
      dockLeft: node("dock-left-content"),
      dockRight: node("dock-right-content"),
    });
    assert.equal(html.includes("dock-left-content"), false, `${mode} hides the left dock`);
    assert.equal(html.includes("dock-right-content"), false, `${mode} hides the right dock`);
    assert.match(html, new RegExp(`data-mode="${mode}"`));
  }
});

test("ArtifactFrame exposes panel, idle and fewTools state as data attributes", () => {
  const html = frameMarkup({ panel: node("panel-content"), idle: true, fewTools: true });
  assert.match(html, /data-panel="true"/);
  assert.match(html, /data-idle="true"/);
  assert.match(html, /data-few="true"/);
  const plain = frameMarkup();
  assert.match(plain, /data-panel="false"/);
  assert.match(plain, /data-idle="false"/);
  assert.match(plain, /data-few="false"/);
});

test("ActionBar renders nothing when it has nothing to show", () => {
  assert.equal(
    renderToStaticMarkup(withProvider(createElement(ActionBar, { label: "Tools", items: [], placement: "float" }))),
    "",
  );
  assert.equal(
    renderToStaticMarkup(
      withProvider(
        createElement(ActionBar, {
          label: "Tools",
          items: [
            { type: "text", id: "count", text: "3" },
            { type: "separator", id: "sep" },
            { type: "action", id: "gone", control: { kind: "absent" }, value: { label: "Gone" } },
          ],
          placement: "float",
        }),
      ),
    ),
    "",
  );
});

test("ActionBar renders blocked buttons with aria-disabled and no disabled attribute", () => {
  const html = renderToStaticMarkup(
    withProvider(
      createElement(ActionBar, {
        label: "Tools",
        items: [
          {
            type: "action",
            id: "play",
            control: { kind: "blocked", reason: "One moment" },
            value: { label: "Play", icon: "play" },
          },
          { type: "separator", id: "sep" },
          { type: "action", id: "next", control: { kind: "enabled" }, value: { label: "Next", icon: "right" } },
        ],
        placement: "float",
      }),
    ),
  );
  assert.match(html, /role="toolbar"/);
  assert.match(html, /aria-label="Tools"/);
  assert.match(html, /aria-label="Play"/);
  assert.match(html, /aria-disabled="true"/);
  assert.doesNotMatch(html, /\sdisabled(?:\s|=|>)/);
  assert.match(html, /aria-label="Next"/);
});

test("ActionBar renders inside ArtifactFrame with TooltipProvider", () => {
  const html = frameMarkup({
    tools: createElement(ActionBar, {
      label: "Tools",
      items: [
        {
          type: "action",
          id: "play",
          control: { kind: "blocked", reason: "One moment" },
          value: { label: "Play", icon: "play" },
        },
      ],
      placement: "float",
    }),
  });
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /role="toolbar"/);
});

test("blocked toolbar buttons drop every activation handler received in props", () => {
  const calls: string[] = [];
  const props = {
    onClick: () => calls.push("onClick"),
    onPointerDown: () => calls.push("onPointerDown"),
    onMouseDown: () => calls.push("onMouseDown"),
    onKeyDown: () => calls.push("onKeyDown"),
    onKeyUp: () => calls.push("onKeyUp"),
    onPointerUp: () => calls.push("onPointerUp"),
    "aria-label": "Play",
    className: "custom",
    "data-state": "closed",
  };
  const forwarded = withoutActivationHandlers(props);
  for (const key of ACTIVATION_HANDLER_KEYS) {
    assert.equal(key in forwarded, false, `${key} is removed`);
  }
  assert.equal(forwarded["aria-label"], "Play");
  assert.equal(forwarded.className, "custom");
  assert.equal(forwarded["data-state"], "closed");
  assert.equal(typeof props.onClick, "function");
  const toolbar = readFileSync(new URL("../apps/dashboard/src/components/ui/toolbar.tsx", import.meta.url), "utf8");
  assert.ok(toolbar.includes("const forwardedProps = blocked ? withoutActivationHandlers("));
});
