import assert from "node:assert/strict";
import test from "node:test";
import type { AssociationEvent } from "@artiflow/plugin-core/associations";
import { createAssociationOpener } from "../plugins/opencode/src/association-open.ts";

const event: AssociationEvent = {
  sessionID: "s",
  artifactId: "artifact-1",
  title: "Informe",
  kind: "markdown",
  action: "created",
};

function harness(guiAttached: () => boolean = () => false) {
  const emitted: AssociationEvent[] = [];
  const opened: string[] = [];
  const opener = createAssociationOpener({
    isGuiAttached: guiAttached,
    emitEvent: async (value) => {
      emitted.push(value);
    },
    openExternal: async (url) => {
      opened.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${encodeURIComponent(artifactId)}`,
  });
  return { opener, emitted, opened };
}

test("an attached GUI opens the artifact panel and never also opens the system browser", async () => {
  const h = harness(() => true);
  assert.equal(await h.opener(event), "gui");
  assert.deepEqual(h.emitted, [event]);
  assert.deepEqual(h.opened, []);
});

test("without a GUI the artifact URL opens in the system browser", async () => {
  const h = harness();
  assert.equal(await h.opener(event), "browser");
  assert.deepEqual(h.opened, ["https://artifacts.example/artifact/artifact-1"]);
  assert.deepEqual(h.emitted, [event]);
});

test("updating an existing artifact records the association without opening a browser tab", async () => {
  const h = harness();
  const updated = { ...event, action: "updated" as const };
  assert.equal(await h.opener(updated), "none");
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.emitted, [updated]);
});

test("an attached GUI receives update events without opening the browser", async () => {
  const h = harness(() => true);
  const updated = { ...event, action: "updated" as const };
  assert.equal(await h.opener(updated), "gui");
  assert.deepEqual(h.emitted, [updated]);
  assert.deepEqual(h.opened, []);
});

test("a failing GUI event emit falls back to opening the browser URL on creation", async () => {
  const opened: string[] = [];
  const opener = createAssociationOpener({
    isGuiAttached: () => true,
    emitEvent: async () => {
      throw new Error("gui unavailable");
    },
    openExternal: async (url) => {
      opened.push(url);
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
  });
  assert.equal(await opener(event), "browser");
  assert.deepEqual(opened, ["https://artifacts.example/artifact/artifact-1"]);
});

test("a browser open failure never fails the artifact tool call", async () => {
  const opener = createAssociationOpener({
    isGuiAttached: () => false,
    emitEvent: async () => {},
    openExternal: async () => {
      throw new Error("no browser");
    },
    viewerUrl: (artifactId) => `https://artifacts.example/artifact/${artifactId}`,
  });
  assert.equal(await opener(event), "browser");
});
