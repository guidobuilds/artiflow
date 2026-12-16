import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

let pageModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
try {
  pageModule = await server.ssrLoadModule("/src/EditorPage.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const EditorFallback = pageModule.EditorFallback as ComponentType<Record<string, unknown>>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;

const loadingControls = artifactControlsOf({
  access: "reader",
  artifact: "markdown",
  entry: "app",
  phase: "loading",
  playing: false,
  agentWorking: false,
  step: null,
  fixedWidth: false,
});

const renderFallback = (patch: Record<string, unknown> = {}) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        TooltipProvider,
        null,
        createElement(
          ToastProvider,
          null,
          createElement(EditorFallback, {
            artifactId: "artifact-1",
            tabId: "main",
            title: "Opening guide",
            role: "reader",
            controls: loadingControls,
            pinnedRevision: null,
            failure: null,
            particular: false,
            error: "",
            onOpenRevision: () => {},
            onRetry: () => {},
            ...patch,
          }),
        ),
      ),
    ),
  );

test("a failure that is not particular opens the shared failure screen before anything else", () => {
  const missing = renderFallback({ failure: { code: "not_found" } });
  assert.match(missing, /This artifact doesn’t exist/);
  assert.match(missing, /Go to library/);
  assert.equal(missing.includes("doc-skeleton"), false, "the loading column never shows over the failure screen");
  assert.equal(missing.includes('role="alert"'), false, "the inline error never shows over the failure screen");
  const prioritized = renderFallback({
    failure: { code: "not_found" },
    error: "Could not load this document.",
  });
  assert.match(prioritized, /This artifact doesn’t exist/, "the failure screen wins over a leftover error");
  const pinned = renderFallback({ failure: { code: "not_found" }, pinnedRevision: "rev-1" });
  assert.match(pinned, /That version doesn’t exist/);
  assert.match(pinned, /Open the current version/);
});

test("a particular failure shows the inline error with the viewer link and the way back to the current version", () => {
  const wrongKind = renderFallback({
    artifactId: "art/1",
    failure: { code: "wrong_kind" },
    particular: true,
    error: "HTML artifacts use the viewer, not the markdown editor.",
  });
  assert.match(wrongKind, />Back to library</);
  assert.match(wrongKind, /role="alert"/);
  assert.match(wrongKind, /HTML artifacts use the viewer, not the markdown editor\./);
  assert.match(wrongKind, /href="\/artifact\/art%2F1"/);
  assert.match(wrongKind, />Open viewer</);
  assert.equal(wrongKind.includes("Back to current"), false, "there is no pinned version to leave");
  assert.equal(wrongKind.includes("Loading document…"), false, "the loading copy is gone from the error section");
  assert.equal(wrongKind.includes('role="status"'), false, "the message is always an alert, never a status");
  assert.equal(wrongKind.includes("aria-busy"), false, "the error section is never busy");
  assert.equal(wrongKind.includes("doc-skeleton"), false, "the loading column never shows with an error");
  const pinned = renderFallback({
    failure: { code: "forbidden" },
    particular: true,
    error: "Read-only: this document is not available for editing.",
    pinnedRevision: "rev-9",
  });
  assert.match(pinned, /Read-only: this document is not available for editing\./);
  assert.match(pinned, />Back to current</);
  assert.match(pinned, />Open viewer</);
});

test("with no failure and no error the loading frame carries the bar, the tools bar and the skeleton column", () => {
  const loading = renderFallback();
  assert.match(loading, /data-artifact-frame/);
  assert.match(loading, /aria-label="Tools"/);
  assert.match(loading, /id="editor-title"[^>]*>\s*Opening guide/);
  assert.match(loading, /aria-label="Loading"/);
  assert.match(loading, /aria-busy="true"/);
  assert.match(loading, /role="status"[^>]*>\s*Loading document…/);
  assert.equal((loading.match(/doc-skeleton/g) ?? []).length, 6, "the loading column draws its six blocks");
  assert.equal(loading.includes("Tabs"), false, "the tab button waits until the document is known");
});
