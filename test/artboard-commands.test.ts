import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { ArtifactAccess } from "@artiflow/domain/comment-permissions";
import type { SceneFrame } from "@artiflow/domain/scene";

import { ARTBOARD_LOCKED_REASON } from "../apps/dashboard/src/canvas/canvas-lock.ts";
import type { CanvasPreviewStatus } from "../apps/dashboard/src/canvas/canvas-access.ts";
import type { ArtboardCommands } from "../apps/dashboard/src/canvas/hooks/useArtboardCommands.ts";

await import("./helpers/register-hook-runtime.ts");

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const CANVAS = new URL("../apps/dashboard/src/canvas/", import.meta.url);
const canvasModule = async <T>(file: string): Promise<T> => (await import(new URL(file, CANVAS).href)) as T;

const { useArtboardCommands } = await canvasModule<{
  useArtboardCommands: (props: unknown) => ArtboardCommands;
}>("hooks/useArtboardCommands.ts");

const OLD_VERSION_REASON = "You’re viewing an old version";

const globals = globalThis as unknown as Record<string, unknown>;
const realWindow = globals.window;
const realNavigator = globals.navigator;

afterEach(() => {
  globals.window = realWindow;
  Object.defineProperty(globalThis, "navigator", { value: realNavigator, configurable: true });
  canvasHookRuntime.unmount();
});

const frameOf = (patch: Partial<SceneFrame> = {}): SceneFrame =>
  ({
    id: "frame-1",
    name: "Board",
    x: 0,
    y: 0,
    w: 640,
    h: 420,
    page: "page-1",
    html: "<!doctype html><html><body><p>Hi</p></body></html>",
    mode: "fixed",
    ...patch,
  }) as unknown as SceneFrame;

const previewsOf = (
  status: CanvasPreviewStatus = "ready",
  key: string | null = "key-1",
): Readonly<Record<string, { readonly status: CanvasPreviewStatus; readonly key: string | null }>> => ({
  "frame-1": { status, key },
});

type Calls = {
  readonly locks: string[];
  readonly moves: { readonly pageId: string; readonly frameId: string }[];
  readonly exports: readonly unknown[];
};

const mountCommands = (input: {
  readonly frame?: SceneFrame | null;
  readonly access?: ArtifactAccess;
  readonly oldVersion?: boolean;
  readonly editLocked?: boolean;
  readonly pages?: readonly { readonly id: string; readonly name: string }[];
  readonly pageId?: string;
  readonly revisionId?: string | null;
  readonly previews?: Readonly<Record<string, { readonly status: CanvasPreviewStatus; readonly key: string | null }>>;
  readonly previewKey?: string | null;
  readonly activeArtboardId?: string | null;
  readonly snapshotReady?: boolean;
  readonly pending?: boolean;
  readonly notice?: string | null;
  readonly error?: string | null;
}) => {
  const calls: Calls & { locks: string[]; moves: { pageId: string; frameId: string }[]; exports: unknown[] } = {
    locks: [],
    moves: [],
    exports: [],
  };
  const props = {
    frame: input.frame === undefined ? frameOf() : input.frame,
    access: input.access ?? "editor",
    oldVersion: input.oldVersion ?? false,
    editLocked: input.editLocked ?? false,
    pages: input.pages ?? [
      { id: "page-1", name: "Page 1" },
      { id: "page-2", name: "Page 2" },
    ],
    pageId: input.pageId ?? "page-1",
    revisionId: input.revisionId === undefined ? null : input.revisionId,
    previews: input.previews ?? previewsOf(),
    previewKey: input.previewKey === undefined ? "key-1" : input.previewKey,
    activeArtboardId: input.activeArtboardId === undefined ? "frame-1" : input.activeArtboardId,
    snapshotReady: input.snapshotReady ?? true,
    exportState: {
      pending: input.pending ?? false,
      notice: input.notice ?? null,
      error: input.error ?? null,
    },
    onToggleLock: (frameId: string) => calls.locks.push(frameId),
    onMoveToPage: (pageId: string, frameId: string) => calls.moves.push({ pageId, frameId }),
    onExport: (request: unknown) => calls.exports.push(request),
  };
  const Harness = (given: typeof props) => useArtboardCommands(given);
  canvasHookRuntime.mount(Harness as never, props);
  return {
    commands: () => canvasHookRuntime.value as ArtboardCommands,
    calls,
    rerender: (patch: Partial<typeof props>) => {
      canvasHookRuntime.props = { ...props, ...patch };
      canvasHookRuntime.render();
    },
  };
};

const stubClipboard = () => {
  const written: string[] = [];
  globals.window = {
    location: { href: "https://artiflow.test/canvas/design-1?view=canvas#frag" },
  };
  Object.defineProperty(globalThis, "navigator", {
    value: {
      clipboard: {
        writeText: async (text: string) => {
          written.push(text);
        },
      },
    },
    configurable: true,
  });
  return written;
};

test("there are no commands without a selected artboard or frame", () => {
  const run = mountCommands({ frame: null });
  assert.equal(run.commands(), null);
});

test("an editor on the current version gets every command", async () => {
  const written = stubClipboard();
  const run = mountCommands({});
  const commands = run.commands();
  assert.notEqual(commands, null);
  if (commands === null) return;
  assert.equal(commands.frameId, "frame-1");
  assert.deepEqual(commands.lock.control, { kind: "enabled" });
  assert.equal(commands.lock.pressed, false);
  assert.deepEqual(commands.move.control, { kind: "enabled" });
  assert.equal(commands.move.pageId, "page-1");
  assert.deepEqual(commands.move.pages, [
    { id: "page-1", name: "Page 1" },
    { id: "page-2", name: "Page 2" },
  ]);
  assert.deepEqual(commands.copyLink.control, { kind: "enabled" });
  assert.deepEqual(commands.download.control, { kind: "enabled" });
  commands.lock.run();
  commands.move.run("page-2");
  commands.download.run(2);
  await commands.copyLink.run();
  assert.deepEqual(run.calls.locks, ["frame-1"]);
  assert.deepEqual(run.calls.moves, [{ pageId: "page-2", frameId: "frame-1" }]);
  assert.deepEqual(run.calls.exports, [{ target: "artboard", scale: 2 }]);
  assert.equal(written.length, 1);
  assert.match(written[0] ?? "", /frame=frame-1/);
  assert.match(written[0] ?? "", /page=page-1/);
  assert.equal(run.commands()?.copyLink.notice, "Link copied");
});

test("a locked frame blocks move with the artboard reason while lock stays enabled to unlock", () => {
  const run = mountCommands({ frame: frameOf({ locked: true }) });
  const commands = run.commands();
  assert.notEqual(commands, null);
  if (commands === null) return;
  assert.deepEqual(commands.move.control, { kind: "blocked", reason: ARTBOARD_LOCKED_REASON });
  assert.deepEqual(commands.lock.control, { kind: "enabled" });
  assert.equal(commands.lock.pressed, true);
  commands.move.run("page-2");
  assert.deepEqual(run.calls.moves, []);
  commands.lock.run();
  assert.deepEqual(run.calls.locks, ["frame-1"]);
});

test("an old version blocks lock and move with the old version reason", () => {
  const run = mountCommands({ oldVersion: true });
  const commands = run.commands();
  assert.notEqual(commands, null);
  if (commands === null) return;
  assert.deepEqual(commands.lock.control, { kind: "blocked", reason: OLD_VERSION_REASON });
  assert.deepEqual(commands.move.control, { kind: "blocked", reason: OLD_VERSION_REASON });
  commands.lock.run();
  commands.move.run("page-2");
  assert.deepEqual(run.calls.locks, []);
  assert.deepEqual(run.calls.moves, []);
  assert.deepEqual(commands.copyLink.control, { kind: "enabled" });
  assert.deepEqual(commands.download.control, { kind: "enabled" });
});

test("readers and commenters get lock and move absent and keep copy link and download", async () => {
  for (const access of ["reader", "commenter"] as const) {
    const written = stubClipboard();
    const run = mountCommands({ access });
    const commands = run.commands();
    assert.notEqual(commands, null);
    if (commands === null) continue;
    assert.deepEqual(commands.lock.control, { kind: "absent" });
    assert.deepEqual(commands.move.control, { kind: "absent" });
    commands.lock.run();
    commands.move.run("page-2");
    assert.deepEqual(run.calls.locks, []);
    assert.deepEqual(run.calls.moves, []);
    assert.deepEqual(commands.copyLink.control, { kind: "enabled" });
    assert.deepEqual(commands.download.control, { kind: "enabled" });
    await commands.copyLink.run();
    commands.download.run(1);
    assert.equal(written.length, 1);
    assert.deepEqual(run.calls.exports, [{ target: "artboard", scale: 1 }]);
    canvasHookRuntime.unmount();
  }
});

test("download follows the preview and snapshot rules for every access", () => {
  for (const access of ["editor", "reader", "commenter"] as const) {
    const loading = mountCommands({ access, previews: previewsOf("loading") });
    assert.deepEqual(loading.commands()?.download.control, {
      kind: "blocked",
      reason: "Still loading",
    });
    loading.commands()?.download.run(2);
    assert.deepEqual(loading.calls.exports, []);
    canvasHookRuntime.unmount();

    const unavailable = mountCommands({ access, previews: previewsOf("unavailable") });
    assert.deepEqual(unavailable.commands()?.download.control, {
      kind: "blocked",
      reason: "This artboard could not be rendered here; open it with Play.",
    });
    canvasHookRuntime.unmount();

    const waiting = mountCommands({ access, snapshotReady: false });
    assert.deepEqual(waiting.commands()?.download.control, {
      kind: "blocked",
      reason: "Still loading",
    });
    canvasHookRuntime.unmount();
  }
});

test("download is absent for a native frame and blocked until its artboard is active", () => {
  const native = mountCommands({ frame: frameOf({ html: undefined } as unknown as Partial<SceneFrame>) });
  assert.deepEqual(native.commands()?.download.control, { kind: "absent" });
  canvasHookRuntime.unmount();
  const notActive = mountCommands({ activeArtboardId: "other" });
  assert.deepEqual(notActive.commands()?.download.control, { kind: "blocked", reason: "Not ready yet" });
});

test("copy link reports a failed clipboard write without claiming success", async () => {
  globals.window = { location: { href: "https://artiflow.test/canvas/design-1" } };
  Object.defineProperty(globalThis, "navigator", {
    value: { clipboard: { writeText: async () => Promise.reject(new Error("no clipboard")) } },
    configurable: true,
  });
  const run = mountCommands({});
  await run.commands()?.copyLink.run();
  assert.equal(run.commands()?.copyLink.notice, "Couldn’t copy the link");
});

test("the copy link notice clears when the frame target changes", async () => {
  stubClipboard();
  const run = mountCommands({});
  await run.commands()?.copyLink.run();
  assert.equal(run.commands()?.copyLink.notice, "Link copied");
  run.rerender({ frame: frameOf({ id: "frame-2" }), activeArtboardId: "frame-2", previewKey: "key-2" });
  assert.equal(run.commands()?.copyLink.notice, null);
});
