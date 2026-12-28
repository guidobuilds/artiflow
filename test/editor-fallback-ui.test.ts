import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

type FallbackProps = {
  artifactId: string;
  tabId: string;
  title: string;
  role: ArtifactAccess;
  controls: ReturnType<typeof artifactControlsOf>;
  pinnedRevision: string | null;
  failure: { readonly code: string } | null;
  particular: boolean;
  error: string;
  onOpenRevision: (next: string | null) => void;
  onRetry: () => void;
  reading?: boolean;
  onReadingChange?: (next: boolean) => void;
  embed?: boolean;
};

let fallback: ComponentType<FallbackProps>;
try {
  const module = await server.ssrLoadModule("/src/doc/EditorPage.tsx");
  fallback = module.EditorFallback as ComponentType<FallbackProps>;
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const GENERIC_TYPE_ERROR = "This document type is not supported by the document editor.";

const render = (overrides: Partial<FallbackProps>): string => {
  const props: FallbackProps = {
    artifactId: "artifact-1",
    tabId: "main",
    title: "Checkout relaunch plan",
    role: "owner",
    controls: artifactControlsOf({
      access: "owner",
      artifact: "doc",
      entry: "app",
      phase: "ready",
      playing: false,
      agentWorking: false,
      step: null,
      fixedWidth: false,
    }),
    pinnedRevision: null,
    failure: { code: "wrong_kind" },
    particular: true,
    error: GENERIC_TYPE_ERROR,
    onOpenRevision: () => {},
    onRetry: () => {},
    ...overrides,
  };
  return renderToStaticMarkup(createElement(fallback, props));
};

test("unsupported document kinds render the generic error with its exits", () => {
  const html = render({});
  assert.ok(html.includes('role="alert"'), "the unsupported-type error is announced");
  assert.ok(html.includes(GENERIC_TYPE_ERROR), "the generic unsupported-type message is shown");
  assert.ok(html.includes("Back to library"), "the library exit is offered");
  assert.ok(html.includes("Open viewer"), "the viewer exit is offered");
  assert.equal(html.includes("legacy Markdown"), false, "no legacy Markdown wording remains");
  assert.equal(html.includes("HTML artifacts use the viewer"), false, "no kind-specific HTML fallback remains");
  assert.equal(html.includes("Designs and decks"), false, "no kind-specific canvas or deck fallback remains");
  assert.equal(html.includes("Back to current"), false, "no revision exit without a pinned revision");
});

test("a pinned revision failure can return to the current version", () => {
  const html = render({ pinnedRevision: "rev-7" });
  assert.ok(html.includes(GENERIC_TYPE_ERROR));
  assert.ok(html.includes("Back to current"), "a pinned revision offers the way back");
});

test("non-particular failures render the access failure screen instead of the type error", () => {
  const html = render({ failure: { code: "not_found" }, particular: false, error: "" });
  assert.equal(html.includes(GENERIC_TYPE_ERROR), false);
  assert.ok(html.includes("<h1"), "the access failure screen renders its heading");
  assert.ok(html.includes("Back to library"), "the access screen offers the library exit");
});

test("a document that is not a structured Doc renders the generic unsupported message", () => {
  const html = render({
    failure: null,
    particular: true,
    error: "This document uses a format the editor does not support.",
  });
  assert.ok(html.includes("This document uses a format the editor does not support."));
  assert.equal(html.includes("legacy Markdown"), false);
  assert.ok(html.includes("Open viewer"));
});
