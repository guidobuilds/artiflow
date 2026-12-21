import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { getSchema } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { docV2EditorExtensions } from "../apps/dashboard/src/doc-v2/doc-v2-extensions.ts";
import { buildDocV2SuggestionDecorations } from "../apps/dashboard/src/doc-v2/doc-v2-suggestion-marks.ts";
import { localPresenceAtSelection } from "../apps/dashboard/src/doc-v2/doc-v2-presence-marks.ts";
import { createDocV2SyncClient } from "../apps/dashboard/src/doc-v2-sync-client.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const schema = getSchema(docV2EditorExtensions({ undo: () => {}, redo: () => {}, link: () => {} }));
const paragraphDoc = (text: string) =>
  schema.node("doc", null, [schema.node("paragraph", { nodeId: "n04" }, [schema.text(text)])]);

test("local presence omits an empty selection and reports offsets for a non-empty one", () => {
  const doc = paragraphDoc("Synthetic paragraph for Docs v2 verification.");
  const collapsed = TextSelection.create(doc, 1 + 10, 1 + 10);
  const collapsedPresence = localPresenceAtSelection({
    isDestroyed: false,
    state: { selection: collapsed },
  } as never);
  assert.deepEqual(collapsedPresence?.cursor, { nodeId: "n04", offset: 10 });
  assert.equal(collapsedPresence?.selection, null);

  const selected = TextSelection.create(doc, 1 + 10, 1 + 19);
  const selectedPresence = localPresenceAtSelection({
    isDestroyed: false,
    state: { selection: selected },
  } as never);
  assert.deepEqual(selectedPresence?.selection, {
    anchorNodeId: "n04",
    anchorOffset: 10,
    headNodeId: "n04",
    headOffset: 19,
  });
});

test("remote presence updates are broadcast after the socket is open", () => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    readyState = 0;
    binaryType = "";
    sent: Uint8Array[] = [];
    private listeners = new Map<string, ((event: unknown) => void)[]>();
    readonly url: string;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type: string, listener: (event: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }
    send(data: Uint8Array): void {
      this.sent.push(new Uint8Array(data));
    }
    close(): void {
      this.readyState = 3;
      this.emit("close", {});
    }
    open(): void {
      this.readyState = 1;
      this.emit("open", {});
    }
    private emit(type: string, event: unknown): void {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
  }
  const client = createDocV2SyncClient({
    origin: "http://127.0.0.1:5173",
    artifactId: "11111111-1111-4111-8111-111111111111",
    tabId: "main",
    user: { id: "user-1", name: "Owner", kind: "person", surface: "web" },
    websocket: FakeSocket,
    autoReconnect: false,
  });
  client.connect();
  const socket = sockets[0];
  assert.ok(socket);
  socket.open();
  socket.sent = [];
  client.setLocalPresence({
    cursor: { nodeId: "n04", offset: 19 },
    selection: {
      anchorNodeId: "n04",
      anchorOffset: 10,
      headNodeId: "n04",
      headOffset: 19,
    },
  });
  assert.equal(
    socket.sent.some((bytes) => bytes[0] === 1),
    true,
    "a local awareness change sends an awareness frame",
  );
  client.setLocalPresence(null);
  const frames = socket.sent.filter((bytes) => bytes[0] === 1);
  assert.equal(frames.length >= 2, true, "clearing presence is broadcast too");
  client.close();
});

test("suggestion text marks highlight the existing original range even when the proposal differs", () => {
  const doc = paragraphDoc("Synthetic paragraph for Docs v2 verification.");
  const decorations = buildDocV2SuggestionDecorations(doc, [
    {
      id: "sgv_1",
      status: "open",
      diverged: false,
      original: [
        {
          nodeId: "n04",
          exists: true,
          text: "Synthetic paragraph for Docs v2 verification.",
        },
      ],
      proposed: [
        {
          nodeId: "n04",
          exists: true,
          text: "Revised paragraph for Docs v2 verification.",
        },
      ],
    },
  ]);
  const inline = decorations
    .find()
    .filter((decoration) => decoration.type.attrs?.class?.toString().includes("docv2-suggestion-text") === true);
  assert.equal(inline.length, 1);
  assert.equal(inline[0]?.from, 1);
  assert.equal(inline[0]?.to, doc.content.size - 1);
});

test("rapid Suggesting keystrokes coalesce per block, undo steps back and rejection keeps order", async () => {
  const { DocV2SuggestionCoalescer } = await import("../apps/dashboard/src/doc-v2/doc-v2-suggest-coalescer.ts");
  const scheduled: { fn: () => void; id: number; cancelled: boolean }[] = [];
  let nextId = 1;
  const submits: { key: string; ops: unknown[] }[] = [];
  const coalescer = new DocV2SuggestionCoalescer({
    delayMs: 50,
    submit: (draft) => {
      submits.push({ key: draft.key, ops: [...draft.ops] });
    },
    schedule: (fn: () => void) => {
      const entry = { fn, id: nextId++, cancelled: false };
      scheduled.push(entry);
      return entry.id;
    },
    cancel: (handle: unknown) => {
      const entry = scheduled.find((candidate) => candidate.id === handle);
      if (entry !== undefined) entry.cancelled = true;
    },
  });
  const runScheduled = (): void => {
    const entry = scheduled.find((candidate) => !candidate.cancelled);
    assert.ok(entry);
    entry.cancelled = true;
    entry.fn();
  };
  for (const text of ["S", "Su", "Sug", "Sugg", "Sugge", "Sugges", "Suggest"]) {
    coalescer.push("n04", [{ op: "replace_range", text }]);
  }
  assert.equal(submits.length, 0, "no submit happens before the quiet delay");
  runScheduled();
  assert.deepEqual(submits, [{ key: "n04", ops: [{ op: "replace_range", text: "Suggest" }] }]);

  // Undo before the delay returns to the previous typed prefix, not to an empty draft.
  coalescer.push("n04", [{ op: "replace_range", text: "Suge" }]);
  coalescer.push("n04", [{ op: "replace_range", text: "Sugex" }]);
  coalescer.undo();
  runScheduled();
  assert.equal(submits.length, 2);
  assert.deepEqual(submits[1], { key: "n04", ops: [{ op: "replace_range", text: "Suge" }] });
  coalescer.push("n04", [{ op: "replace_range", text: "Suge" }]);
  coalescer.undo();
  coalescer.flush();
  assert.equal(submits.length, 2, "undoing the first pending edit cancels the proposal");

  // Switching blocks flushes the first block before starting the second, keeping order.
  coalescer.push("n04", [{ op: "replace_range", text: "A" }]);
  coalescer.push("n05", [{ op: "replace_range", text: "B" }]);
  assert.deepEqual(submits[2], { key: "n04", ops: [{ op: "replace_range", text: "A" }] });
  runScheduled();
  assert.deepEqual(submits[3], { key: "n05", ops: [{ op: "replace_range", text: "B" }] });

  // A rejected submission can be restored without reordering or losing the intention.
  const restored = coalescer.pendingDraft;
  assert.equal(restored, null);
  coalescer.restore({ key: "n05", ops: [{ op: "replace_range", text: "B" }] });
  runScheduled();
  assert.deepEqual(submits[4], { key: "n05", ops: [{ op: "replace_range", text: "B" }] });
  coalescer.cancel();
});

test("Escape closes an overlay table panel first and the page wires focus restoration", async () => {
  const { docV2EscapeIntent } = await import("../apps/dashboard/src/doc-v2/doc-v2-escape.ts");
  assert.equal(
    docV2EscapeIntent({
      tablePanelOpen: true,
      linkOpen: false,
      dialogOpen: false,
      tableMenuOpen: false,
      slashOpen: false,
      selectionCount: 0,
      handleMenuOpen: false,
      sidePanelOpen: true,
    }),
    "tablePanel",
  );
  assert.equal(
    docV2EscapeIntent({
      tablePanelOpen: false,
      linkOpen: true,
      dialogOpen: false,
      tableMenuOpen: false,
      slashOpen: false,
      selectionCount: 0,
      handleMenuOpen: false,
      sidePanelOpen: true,
    }),
    "link",
  );
  assert.equal(
    docV2EscapeIntent({
      tablePanelOpen: false,
      linkOpen: false,
      dialogOpen: false,
      tableMenuOpen: false,
      slashOpen: false,
      selectionCount: 0,
      handleMenuOpen: false,
      sidePanelOpen: true,
    }),
    "sidePanel",
  );
  const page = read("../apps/dashboard/src/doc-v2/doc-v2-editor-page.tsx");
  assert.match(page, /const closeTablePanel = useCallback/);
  assert.match(page, /const closeLinkEditor = useCallback/);
  assert.match(page, /docV2EscapeIntent\(/);
  assert.match(page, /focusVisibleToggle\("Table data"\)/);
  assert.match(page, /focusVisibleToggle\("Link"\)/);
});
