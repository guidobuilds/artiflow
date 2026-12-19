import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { test } from "node:test";
import { compileFunction } from "node:vm";

import { readingKeyAction, writingTarget } from "../apps/dashboard/src/components/editor/document-keys.ts";
import { documentBarItems } from "../apps/dashboard/src/components/editor/document-bar-items.ts";
import { DISMISS_LEVEL, createDismissStack } from "../apps/dashboard/src/components/ui/dismiss-stack.ts";
import {
  documentEditorPhase,
  documentEffectiveEditing,
  documentIdleActive,
  documentPanelShown,
  readingNavigation,
} from "../apps/dashboard/src/components/editor/document-reading.ts";
import { createDocumentShellHarness } from "./helpers/document-harness.ts";

register("./helpers/canvas-hook-loader.mjs", import.meta.url);
const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as {
  canvasHookRuntime: {
    mount: (component: (props: { active: boolean }) => unknown, props: { active: boolean }) => unknown;
    render: () => void;
    unmount: () => void;
    props: { active: boolean } | null;
    value: { idle: boolean; wake: () => void };
  };
};
const idleModule = (await import("../apps/dashboard/src/components/chrome/use-idle-bars.ts")) as {
  IDLE_BARS_DELAY_MS: number;
  idleBarsBlocked: (blockers: {
    active: boolean;
    panel: boolean;
    menu: boolean;
    window: boolean;
    composer: boolean;
    focusInBars: boolean;
    selection: boolean;
  }) => boolean;
  idleBarsIdle: (input: {
    lastActivity: number;
    now: number;
    blockers: {
      active: boolean;
      panel: boolean;
      menu: boolean;
      window: boolean;
      composer: boolean;
      focusInBars: boolean;
      selection: boolean;
    };
  }) => boolean;
  useIdleBars: (props: { active: boolean }) => { idle: boolean; wake: () => void };
};

const read = (path: string): string => readFileSync(new URL(`../apps/dashboard/src/${path}`, import.meta.url), "utf8");

const clear = {
  active: true,
  panel: false,
  menu: false,
  window: false,
  composer: false,
  focusInBars: false,
  selection: false,
};

const effectBody = (source: string, marker: string, endMarker: string): string => {
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, `found ${marker}`);
  const start = source.lastIndexOf("useEffect(() => {", at);
  assert.notEqual(start, -1, `found the effect around ${marker}`);
  const end = source.indexOf(endMarker, at);
  assert.notEqual(end, -1, `found ${endMarker}`);
  return source.slice(start + "useEffect(() => {".length, end);
};

test("the bars become idle only after 2600 ms without activity and any activity restarts the clock", () => {
  assert.equal(idleModule.IDLE_BARS_DELAY_MS, 2600);
  assert.equal(idleModule.idleBarsBlocked(clear), false);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 1000, now: 3599, blockers: clear }), false);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 1000, now: 3600, blockers: clear }), true);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 1000, now: 3601, blockers: clear }), true);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 2000, now: 4599, blockers: clear }), false);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 2000, now: 4600, blockers: clear }), true);
});

test("no blocker ever lets the bars rest", () => {
  for (const blocker of ["panel", "menu", "window", "composer", "focusInBars", "selection"] as const) {
    const state = { ...clear, [blocker]: true };
    assert.equal(idleModule.idleBarsBlocked(state), true, `${blocker} blocks idle`);
    assert.equal(idleModule.idleBarsIdle({ lastActivity: 0, now: 10_000, blockers: state }), false);
  }
  const inactive = { ...clear, active: false };
  assert.equal(idleModule.idleBarsBlocked(inactive), true);
  assert.equal(idleModule.idleBarsIdle({ lastActivity: 0, now: 10_000, blockers: inactive }), false);
});

const fakeHookEnv = (options: { earlyMs?: number; floorDelay?: boolean } = {}) => {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const listeners = new Map<string, Set<() => void>>();
  const selection = { text: "" };
  const query = new Map<string, unknown>();
  const active = { current: null as { closest: (selector: string) => unknown } | null };
  const win = {
    addEventListener(type: string, listener: () => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    setTimeout(run: () => void, timeout = 0) {
      const id = ++nextTimer;
      const delay = options.floorDelay === true ? Math.floor(timeout) : timeout;
      timers.set(id, { at: now + Math.max(0, delay - (options.earlyMs ?? 0)), run });
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
    getSelection: () => ({ toString: () => selection.text }),
  };
  const doc = {
    get activeElement() {
      return active.current;
    },
    querySelector: (selector: string) => query.get(selector) ?? null,
  };
  const globals = globalThis as { window?: unknown; document?: unknown; performance?: unknown };
  const original = {
    window: globals.window,
    document: globals.document,
    performance: globals.performance,
  };
  globals.window = win;
  globals.document = doc;
  globals.performance = { now: () => now };
  const advance = (ms: number) => {
    now += ms;
    let guard = 0;
    while (guard < 1000) {
      guard += 1;
      const due = [...timers.entries()].find(([, timer]) => timer.at <= now);
      if (due === undefined) break;
      timers.delete(due[0]);
      due[1].run();
    }
  };
  const dispatch = (type: string) => {
    for (const listener of Array.from(listeners.get(type) ?? [])) listener();
  };
  const restore = () => {
    globals.window = original.window;
    globals.document = original.document;
    globals.performance = original.performance;
  };
  return {
    advance,
    dispatch,
    listeners,
    timers,
    selection,
    query,
    active,
    restore,
    setActive: (next: boolean) => {
      canvasHookRuntime.props = { active: next };
      canvasHookRuntime.render();
    },
  };
};

test("the idle hook fades, wakes on every activity, stops at blockers, deactivates and cleans up", () => {
  const env = fakeHookEnv();
  try {
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    assert.equal(canvasHookRuntime.value.idle, false);
    assert.equal(env.timers.size, 1);
    env.advance(2599);
    assert.equal(canvasHookRuntime.value.idle, false);
    env.advance(1);
    assert.equal(canvasHookRuntime.value.idle, true);
    assert.equal(env.timers.size, 0, "no timer remains after the bars become idle");
    for (const event of ["mousemove", "keydown", "touchstart", "touchmove", "wheel", "focusin", "focusout"]) {
      env.dispatch(event);
      assert.equal(canvasHookRuntime.value.idle, false, `${event} wakes the bars`);
      assert.equal(env.timers.size, 1, `${event} starts a fresh delay`);
      env.advance(2600);
      assert.equal(canvasHookRuntime.value.idle, true);
    }
    env.dispatch("mousemove");
    canvasHookRuntime.value.wake();
    assert.equal(canvasHookRuntime.value.idle, false);
    env.advance(2600);
    assert.equal(canvasHookRuntime.value.idle, true);
    env.setActive(false);
    assert.equal(canvasHookRuntime.value.idle, false);
    assert.equal(env.timers.size, 0);
    assert.equal(
      [...env.listeners.values()].every((set) => set.size === 0),
      true,
    );
    env.dispatch("mousemove");
    env.advance(10_000);
    assert.equal(canvasHookRuntime.value.idle, false, "deactivation stops the clock");
    env.setActive(true);
    assert.equal(env.timers.size, 1);
    env.advance(2599);
    assert.equal(canvasHookRuntime.value.idle, false, "reactivation starts a fresh delay");
    env.advance(1);
    assert.equal(canvasHookRuntime.value.idle, true);
    env.setActive(false);
    env.setActive(true);
    env.selection.text = "selected";
    env.advance(5000);
    assert.equal(canvasHookRuntime.value.idle, false, "selected text keeps the bars");
    env.selection.text = "";
    env.active.current = { closest: (selector: string) => (selector.includes("data-artifact-bar") ? {} : null) };
    env.dispatch("keydown");
    env.advance(2600);
    assert.equal(canvasHookRuntime.value.idle, false, "focus inside the bar keeps the bars");
    env.active.current = null;
    env.dispatch("keydown");
    env.advance(2600);
    assert.equal(canvasHookRuntime.value.idle, true);
    canvasHookRuntime.unmount();
    assert.equal(env.timers.size, 0);
    assert.equal(
      [...env.listeners.values()].every((set) => set.size === 0),
      true,
    );
  } finally {
    env.restore();
  }
});

test("an early timer rounds up, re-arms without resetting activity, and deactivation cancels it", () => {
  const fractional = fakeHookEnv({ floorDelay: true });
  try {
    fractional.advance(0.3);
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    fractional.advance(2599.7);
    assert.equal(canvasHookRuntime.value.idle, false, "a fractional start still waits the full 2600 ms");
    assert.equal(fractional.timers.size, 1);
    fractional.advance(0.3);
    assert.equal(canvasHookRuntime.value.idle, true);
    assert.equal(fractional.timers.size, 0);
    canvasHookRuntime.unmount();
  } finally {
    fractional.restore();
  }
  const early = fakeHookEnv({ earlyMs: 0.5 });
  try {
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    early.advance(2599.5);
    assert.equal(canvasHookRuntime.value.idle, false, "an early timer does not fade before the deadline");
    assert.equal(early.timers.size, 1, "the early callback re-arms for the remaining time");
    early.advance(0.5);
    assert.equal(canvasHookRuntime.value.idle, true, "the deadline is not reset by the early callback");
    assert.equal(early.timers.size, 0);
    canvasHookRuntime.unmount();
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    early.advance(2599.5);
    assert.equal(early.timers.size, 1, "the replacement timer is armed after early delivery");
    canvasHookRuntime.props = { active: false };
    canvasHookRuntime.render();
    assert.equal(early.timers.size, 0, "deactivation cancels the replacement timer");
    canvasHookRuntime.unmount();
    assert.equal(early.timers.size, 0);
    assert.equal(
      [...early.listeners.values()].every((set) => set.size === 0),
      true,
    );
  } finally {
    early.restore();
  }
});

test("the bars fade with focus on the reading area and no other action", () => {
  const env = fakeHookEnv();
  try {
    env.active.current = { closest: () => null };
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    env.advance(2599);
    assert.equal(canvasHookRuntime.value.idle, false);
    env.advance(1);
    assert.equal(canvasHookRuntime.value.idle, true, "focus on the reading area lets the bars fade");
    canvasHookRuntime.unmount();
  } finally {
    env.restore();
  }
});

test("a window that opens after idle deactivates the hook and closing it starts a fresh delay", () => {
  const env = fakeHookEnv();
  try {
    canvasHookRuntime.mount(idleModule.useIdleBars, { active: true });
    env.advance(2600);
    assert.equal(canvasHookRuntime.value.idle, true);
    env.setActive(false);
    assert.equal(canvasHookRuntime.value.idle, false, "an open overlay reveals the bars without input");
    assert.equal(env.timers.size, 0);
    env.setActive(true);
    env.advance(2599);
    assert.equal(canvasHookRuntime.value.idle, false, "closing the overlay starts a fresh 2600 ms delay");
    env.advance(1);
    assert.equal(canvasHookRuntime.value.idle, true);
    canvasHookRuntime.unmount();
  } finally {
    env.restore();
  }
});

const eventOf = (patch: Record<string, unknown> = {}) => {
  const event = {
    key: "f",
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: { isContentEditable: false, closest: () => null },
    prevented: 0,
    preventDefault() {
      event.prevented += 1;
    },
    ...patch,
  };
  return event;
};

test("writing targets and the F decision handle fields, text, modifiers, IME and repeat", () => {
  const textTarget = { isContentEditable: true, closest: () => null };
  const fieldTarget = {
    isContentEditable: false,
    closest: (selector: string) => (selector.includes("input") ? {} : null),
  };
  const comboboxTarget = {
    isContentEditable: false,
    closest: (selector: string) => (selector.includes("combobox") ? {} : null),
  };
  const plain = { isContentEditable: false, closest: () => null };
  assert.equal(writingTarget(textTarget), true);
  assert.equal(writingTarget(fieldTarget), true);
  assert.equal(writingTarget(comboboxTarget), true);
  assert.equal(writingTarget(plain), false);
  assert.equal(writingTarget(null), false);
  for (const modifier of ["metaKey", "ctrlKey", "altKey", "shiftKey"]) {
    assert.equal(
      readingKeyAction(eventOf({ [modifier]: true }), { writing: false, reading: false, canPlay: true }),
      null,
    );
  }
  assert.equal(
    readingKeyAction(eventOf({ isComposing: true }), { writing: false, reading: false, canPlay: true }),
    null,
  );
  assert.equal(readingKeyAction(eventOf({ repeat: true }), { writing: false, reading: false, canPlay: true }), null);
  assert.equal(
    readingKeyAction(eventOf({ defaultPrevented: true }), { writing: false, reading: false, canPlay: true }),
    null,
  );
  assert.equal(readingKeyAction(eventOf(), { writing: true, reading: false, canPlay: true }), null);
  assert.equal(readingKeyAction(eventOf(), { writing: false, reading: false, canPlay: false }), null);
  assert.equal(readingKeyAction(eventOf(), { writing: false, reading: false, canPlay: true }), "enter");
  assert.equal(readingKeyAction(eventOf(), { writing: false, reading: true, canPlay: false }), "exit");
  assert.equal(readingKeyAction(eventOf({ key: "F" }), { writing: false, reading: false, canPlay: true }), "enter");
});

test("the installed F key handler ignores writing targets, modifiers, IME and repeat events", () => {
  const page = read("EditorPage.tsx");
  const start = page.indexOf("const onKey = (event: KeyboardEvent) => {", page.indexOf("const fitZoom"));
  const end = page.indexOf('\n    };\n    window.addEventListener("keydown", onKey);', start);
  assert.ok(start >= 0 && end > start, "found the document key handler");
  const body = page
    .slice(start + "const onKey = (event: KeyboardEvent) => {".length, end)
    .replace(/: KeyboardEvent/g, "");
  const handlerFor = (options: { reading: boolean; canPlay: boolean }) => {
    const calls: boolean[] = [];
    const handler = compileFunction(`return (event) => {${body}}`, [
      "writingTarget",
      "readingKeyAction",
      "reading",
      "onReadingChange",
      "pageZoom",
      "onPageZoomChange",
      "nextPageZoom",
      "fitZoom",
      "commentShortcut",
      "controls",
    ])(
      writingTarget,
      readingKeyAction,
      options.reading,
      (next: boolean) => calls.push(next),
      1,
      () => {},
      (zoom: number) => zoom,
      () => {},
      { current: () => false },
      { play: { kind: options.canPlay ? "enabled" : "blocked", reason: "Nothing to show yet" } },
    ) as (event: unknown) => void;
    return { handler, calls };
  };
  const normal = handlerFor({ reading: false, canPlay: true });
  const enter = eventOf();
  normal.handler(enter);
  assert.deepEqual(normal.calls, [true]);
  assert.equal(enter.prevented, 1);
  const writing = eventOf({
    target: { isContentEditable: false, closest: (s: string) => (s.includes("textarea") ? {} : null) },
  });
  normal.handler(writing);
  assert.deepEqual(normal.calls, [true]);
  assert.equal(writing.prevented, 0);
  for (const patch of [
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { shiftKey: true },
    { isComposing: true },
    { repeat: true },
    { defaultPrevented: true },
  ]) {
    const event = eventOf(patch);
    normal.handler(event);
    assert.deepEqual(normal.calls, [true], JSON.stringify(patch));
    assert.equal(event.prevented, 0, JSON.stringify(patch));
  }
  const blocked = handlerFor({ reading: false, canPlay: false });
  blocked.handler(eventOf());
  assert.deepEqual(blocked.calls, [], "an empty document cannot enter reading");
  const reading = handlerFor({ reading: true, canPlay: false });
  const exit = eventOf();
  reading.handler(exit);
  assert.deepEqual(reading.calls, [false]);
  assert.equal(exit.prevented, 1);
});

test("the installed read-only comment shortcut reruns between shared editing and reading", () => {
  const page = read("EditorPage.tsx");
  const body = effectBody(
    page,
    "if (editor === null || editing || !canCreateComment || editRefused) return;",
    "  }, [canCreateComment, editRefused, editor, editing]);",
  ).replace(/: KeyboardEvent/g, "");
  const effect = compileFunction(
    `return (editor, editing, canCreateComment, editRefused, commentShortcut, writingTarget, window) => {${body}\n}`,
    [],
  )() as (
    editor: unknown,
    editing: boolean,
    canCreateComment: boolean,
    editRefused: boolean,
    commentShortcut: { current: () => boolean },
    writeTarget: typeof writingTarget,
    win: {
      addEventListener: (type: string, listener: (event: unknown) => void) => void;
      removeEventListener: (type: string, listener: (event: unknown) => void) => void;
    },
  ) => (() => void) | undefined;
  let listeners: ((event: unknown) => void)[] = [];
  const win = {
    addEventListener(_type: string, listener: (event: unknown) => void) {
      listeners = [...listeners, listener];
    },
    removeEventListener(_type: string, listener: (event: unknown) => void) {
      listeners = listeners.filter((entry) => entry !== listener);
    },
  };
  let comments = 0;
  const shortcut = {
    current: () => {
      comments += 1;
      return true;
    },
  };
  assert.equal(effect({}, true, true, false, shortcut, writingTarget, win), undefined, "editing installs nothing");
  assert.equal(listeners.length, 0);
  const cleanup = effect({}, false, true, false, shortcut, writingTarget, win);
  assert.equal(listeners.length, 1, "reading installs the window shortcut");
  const press = (target: unknown) => {
    const event = {
      defaultPrevented: false,
      isComposing: false,
      altKey: true,
      metaKey: true,
      code: "KeyM",
      target,
      prevented: 0,
      preventDefault() {
        event.prevented += 1;
      },
    };
    for (const listener of Array.from(listeners)) listener(event);
    return event;
  };
  const accepted = press({ closest: () => null });
  assert.equal(comments, 1);
  assert.equal(accepted.prevented, 1);
  press({ closest: (selector: string) => (selector.includes("input") ? {} : null) });
  assert.equal(comments, 1, "typing targets ignore the shortcut");
  cleanup?.();
  assert.equal(listeners.length, 0, "leaving the non-editing mode removes the shortcut");
});

test("the reading panel rule hides suggestions while comments and history stay available", () => {
  assert.equal(documentPanelShown("suggestions", false), true);
  assert.equal(documentPanelShown("suggestions", true), false);
  assert.equal(documentPanelShown("comments", true), true);
  assert.equal(documentPanelShown("history", true), true);
  const page = read("EditorPage.tsx");
  const body = effectBody(
    page,
    'if (reading && panel.panel === "suggestions") panel.close();',
    "  }, [panel, reading]);",
  );
  const close = compileFunction(`return (reading, panel) => {${body}\n}`, [])() as (
    reading: boolean,
    panel: { panel: string; close: () => void },
  ) => void;
  let closed = 0;
  const panel = { panel: "suggestions", close: () => (closed += 1) };
  close(false, panel);
  assert.equal(closed, 0);
  close(true, { panel: "comments", close: () => (closed += 1) });
  close(true, { panel: "history", close: () => (closed += 1) });
  assert.equal(closed, 0);
  close(true, panel);
  assert.equal(closed, 1, "entering or navigating into reading closes Suggestions");
});

test("the phase, idle and editing decisions share loading, old versions, emptiness and overlays", () => {
  assert.equal(documentEditorPhase({ loading: true, pinned: false, empty: false }), "loading");
  assert.equal(documentEditorPhase({ loading: false, pinned: true, empty: true }), "old-version");
  assert.equal(documentEditorPhase({ loading: false, pinned: false, empty: true }), "empty");
  assert.equal(documentEditorPhase({ loading: false, pinned: false, empty: false }), "ready");
  assert.equal(documentEffectiveEditing({ readOnly: true, reading: false }), false);
  assert.equal(documentEffectiveEditing({ readOnly: false, reading: true }), false);
  assert.equal(documentEffectiveEditing({ readOnly: false, reading: false }), true);
  const base = {
    reading: true,
    panelOpen: false,
    menuOpen: false,
    hasSelection: false,
    commentSelection: false,
    overlayOpen: false,
  };
  assert.equal(documentIdleActive(base), true);
  for (const key of ["reading", "panelOpen", "menuOpen", "hasSelection", "commentSelection", "overlayOpen"] as const) {
    assert.equal(documentIdleActive({ ...base, [key]: key === "reading" ? false : true }), false, `${key} stops idle`);
  }
});

test("reading navigation keeps the non-default tab and pinned revision, pushes enter and replaces exit", () => {
  const tab = "notes";
  const revision = "0f6a3c1e-2f6a-4a3f-9f3e-8f1c2b4d5e6a";
  const enter = readingNavigation({ tabId: tab, revision, next: true });
  assert.deepEqual(enter, {
    search: { tab, revision, view: "read" },
    replace: false,
    resetScroll: false,
  });
  const exit = readingNavigation({ tabId: tab, revision, next: false });
  assert.deepEqual(exit, {
    search: { tab, revision },
    replace: true,
    resetScroll: false,
  });
  assert.equal("view" in exit.search, false, "exiting drops only the reading view");
});

test("reading keeps the tab, revision and scroll while the same editor keeps text, undo and pending save", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const saved: {
    args: [string, string, string | null, number | undefined, string];
    resolve: (value: { ok: true; value: { revisionId: string; revisionNumber: number; seq: number } }) => void;
  }[] = [];
  const globals = globalThis as { window?: unknown };
  const original = { window: globals.window };
  globals.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (handler: () => void, timeout?: number) => globalThis.setTimeout(handler, timeout),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    requestAnimationFrame: (handler: () => void) => globalThis.setTimeout(handler, 0),
  };
  const initial = {
    artifactId: "artifact-1",
    title: "Guide",
    kind: "markdown",
    revisionId: "r1",
    revisionNumber: 1,
    text: "# Start\n\nBody",
    seq: 1,
    publishedSeq: 1,
  };
  const baseProps = {
    initial,
    tabId: "notes",
    tabs: [],
    canEdit: true,
    role: "owner",
    canDelete: true,
    currentRevisionId: "r1",
    currentRevisionNumber: 1,
    pinnedRevision: null,
    onOpenRevision: () => {},
    collab: null,
    fallback: null,
    ready: true,
    reading: false,
    onReadingChange: () => {},
  };
  const harness = createDocumentShellHarness({
    props: baseProps,
    tabId: "notes",
    onSave: (artifactId, text, revision, expectedSeq, tabId) =>
      new Promise((resolve) => {
        saved.push({ args: [artifactId, text, revision, expectedSeq, tabId], resolve });
      }),
  });
  try {
    const editor = harness.editor();
    const scroller = harness.scroller();
    const autosave = harness.autosave();
    assert.ok(editor, "the shell mounted the editor");
    assert.ok(scroller, "the shell mounted its scroller");
    assert.ok(autosave, "the shell attached its autosave");
    const childKey = harness.childKey();
    assert.equal(harness.childProps()?.tabId, "notes");
    assert.equal(editor.isEditable, true);
    scroller.scrollTop = 137;
    editor.view.dispatch(editor.state.tr.insertText("Edited ", 1));
    const edited = editor.getMarkdown();
    assert.match(edited, /Edited/);
    t.mock.timers.tick(1500);
    await Promise.resolve();
    assert.equal(saved.length, 1, "the attached save began before reading");
    assert.equal(saved[0]?.args[1], edited);
    assert.equal(saved[0]?.args[4], "notes");
    assert.equal(autosave.state.status, "saving");

    harness.setProps({ ...baseProps, reading: true });
    assert.equal(harness.childKey(), childKey, "the editor key does not include the reading mode");
    assert.equal(harness.editor(), editor, "the editor instance survives entering reading");
    assert.equal(harness.scroller(), scroller, "the scroller survives entering reading");
    assert.equal(harness.autosave(), autosave, "the autosave survives entering reading");
    assert.equal(harness.childProps()?.tabId, "notes");
    assert.equal(scroller.scrollTop, 137, "entering reading does not reset the scroll");
    assert.equal(editor.isEditable, false);
    assert.equal(editor.getMarkdown(), edited);

    saved[0]?.resolve({ ok: true, value: { revisionId: "r2", revisionNumber: 2, seq: 2 } });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(autosave.state.status, "saved", "the pending save finishes during reading");
    assert.equal(autosave.state.text, edited);

    harness.setProps({ ...baseProps, reading: false });
    assert.equal(harness.childKey(), childKey);
    assert.equal(harness.editor(), editor, "the editor instance survives leaving reading");
    assert.equal(harness.scroller(), scroller, "the scroller survives leaving reading");
    assert.equal(harness.autosave(), autosave);
    assert.equal(harness.childProps()?.tabId, "notes");
    assert.equal(scroller.scrollTop, 137, "leaving reading keeps the scroll position");
    assert.equal(editor.isEditable, true);
    assert.equal(editor.getMarkdown(), edited);
    assert.equal(editor.can().undo(), true, "undo history survives the round trip");
    assert.equal(editor.commands.undo(), true);
    assert.notEqual(editor.getMarkdown(), edited, "undo still reverts the earlier edit");
  } finally {
    harness.unmount();
    globals.window = original.window;
  }
});
const focusWindow = () => {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const win = {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: (event: unknown) => void) => {
      listeners.get(type)?.delete(listener);
    },
    setTimeout: (handler: () => void, timeout?: number) => globalThis.setTimeout(handler, timeout),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id),
    requestAnimationFrame: (handler: () => void) => globalThis.setTimeout(handler, 0),
  };
  const dispatch = (type: string, event: unknown) => {
    for (const listener of Array.from(listeners.get(type) ?? [])) listener(event);
  };
  return { win, dispatch };
};

const focusProps = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  initial: {
    artifactId: "artifact-1",
    title: "Guide",
    kind: "markdown",
    revisionId: "r1",
    revisionNumber: 1,
    text: "# Start\n\nBody",
    seq: 1,
    publishedSeq: 1,
  },
  tabId: "notes",
  tabs: [],
  canEdit: true,
  role: "owner",
  canDelete: true,
  currentRevisionId: "r1",
  currentRevisionNumber: 1,
  pinnedRevision: null,
  onOpenRevision: () => {},
  collab: null,
  fallback: null,
  ready: true,
  reading: false,
  onReadingChange: () => {},
  ...overrides,
});

test("the reading area takes focus by button, by F and by address without moving its scroll", () => {
  const savedStates: unknown[] = [];
  const focusChecks = (scroller: Record<string, unknown>) => {
    assert.deepEqual(scroller.focusCalls, [{ preventScroll: true }]);
    assert.equal(scroller.scrollTop, 137, "focusing the reading area leaves its scroll position alone");
  };
  const globals = globalThis as { window?: unknown };
  const original = globals.window;

  const address = focusWindow();
  globals.window = address.win;
  const byAddress = createDocumentShellHarness({
    props: focusProps({ reading: true }),
    tabId: "notes",
    initialScrollTop: 137,
    onSave: () => Promise.resolve({ ok: false }),
  });
  try {
    const scroller = byAddress.scroller();
    assert.ok(scroller);
    focusChecks(scroller);
    assert.deepEqual(byAddress.scrollerAttributes(), { tabIndex: -1, ariaLabel: "Document content" });
    assert.equal(byAddress.childProps()?.reading, true);
  } finally {
    byAddress.unmount();
  }

  const button = focusWindow();
  globals.window = button.win;
  const buttonProps = focusProps();
  let byButton!: ReturnType<typeof createDocumentShellHarness>;
  buttonProps.onReadingChange = (next: boolean) => byButton.setProps({ ...buttonProps, reading: next });
  byButton = createDocumentShellHarness({
    props: buttonProps,
    tabId: "notes",
    initialScrollTop: 137,
    onSave: () => Promise.resolve({ ok: false }),
  });
  try {
    let scroller = byButton.scroller();
    assert.ok(scroller);
    const bar = byButton.childProps()?.bar as { props: { onPlay?: () => void; playing?: boolean } };
    assert.equal(bar.props.playing, false);
    bar.props.onPlay?.();
    scroller = byButton.scroller();
    assert.ok(scroller);
    assert.equal(byButton.childProps()?.reading, true);
    focusChecks(scroller);
    assert.deepEqual(byButton.scrollerAttributes(), { tabIndex: -1, ariaLabel: "Document content" });
  } finally {
    byButton.unmount();
  }

  const key = focusWindow();
  globals.window = key.win;
  const keyProps = focusProps();
  let byKey!: ReturnType<typeof createDocumentShellHarness>;
  keyProps.onReadingChange = (next: boolean) => byKey.setProps({ ...keyProps, reading: next });
  byKey = createDocumentShellHarness({
    props: keyProps,
    tabId: "notes",
    initialScrollTop: 137,
    onSave: () => Promise.resolve({ ok: false }),
  });
  try {
    let scroller = byKey.scroller();
    assert.ok(scroller);
    key.dispatch("keydown", {
      key: "f",
      defaultPrevented: false,
      isComposing: false,
      repeat: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      preventDefault: () => {},
    });
    scroller = byKey.scroller();
    assert.ok(scroller);
    assert.equal(byKey.childProps()?.reading, true);
    focusChecks(scroller);
    assert.deepEqual(byKey.scrollerAttributes(), { tabIndex: -1, ariaLabel: "Document content" });
    savedStates.push(byKey.autosave());
  } finally {
    byKey.unmount();
    globals.window = original;
  }
  assert.equal(savedStates.length, 1);
});
test("exiting returns focus to Read full screen and entering never focuses Exit", () => {
  const bar = read("components/chrome/artifact-top-bar.tsx");
  const body = effectBody(
    bar,
    "if (!playing && wasPlaying.current) playRef.current?.focus({ preventScroll: true });",
    "  }, [playing]);",
  );
  const effect = compileFunction(`return (playing, wasPlaying, playRef, exitRef) => {${body}\n}`, [])() as (
    playing: boolean,
    wasPlaying: { current: boolean },
    playRef: { current: { focus: (options: { preventScroll: boolean }) => void } | null },
    exitRef: { current: { focus: (options: { preventScroll: boolean }) => void } | null },
  ) => void;
  const focused: { name: string; preventScroll?: boolean }[] = [];
  const button = (name: string) => ({
    focus: (options: { preventScroll: boolean }) => focused.push({ name, ...options }),
  });
  const playRef = { current: button("play") };
  const exitRef = { current: button("exit") };
  const wasPlaying = { current: false };
  effect(true, wasPlaying, playRef, exitRef);
  assert.deepEqual(focused, [], "entering does not focus Exit or its tooltip");
  assert.equal(wasPlaying.current, true);
  effect(false, wasPlaying, playRef, exitRef);
  assert.deepEqual(focused, [{ name: "play", preventScroll: true }], "exiting focuses Read full screen");
  effect(false, wasPlaying, playRef, exitRef);
  assert.equal(focused.length, 1, "staying outside reading does not steal focus again");
});

const readingProps = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  initial: {
    artifactId: "artifact-1",
    title: "Guide",
    kind: "markdown",
    revisionId: "r1",
    revisionNumber: 1,
    text: "# Start\n\nBody",
    seq: 1,
    publishedSeq: 1,
  },
  tabId: "notes",
  tabs: [],
  canEdit: true,
  role: "owner",
  canDelete: true,
  currentRevisionId: "r1",
  currentRevisionNumber: 1,
  pinnedRevision: null,
  onOpenRevision: () => {},
  collab: null,
  fallback: null,
  ready: true,
  reading: true,
  onReadingChange: () => {},
  ...overrides,
});

test("reading behaves as Play: X exits, the frame goes full with idle bars and tools reduce to Add comment", () => {
  const globals = globalThis as { window?: unknown };
  const original = globals.window;
  globals.window = focusWindow().win;
  const idleState = { idle: false };
  const readingCalls: boolean[] = [];
  const harness = createDocumentShellHarness({
    props: readingProps({ onReadingChange: (next: boolean) => readingCalls.push(next) }),
    tabId: "notes",
    onSave: () => Promise.resolve({ ok: false }),
    idleState,
  });
  try {
    const frame = harness.frameProps();
    assert.ok(frame, "the reading frame renders");
    assert.equal(frame.mode, "full");
    assert.equal(frame.idle, false, "bars are awake while the reader is active");
    const bar = frame.bar as { props: { playing?: boolean; onExit?: () => void } };
    assert.equal(bar.props.playing, true, "the top bar carries the X exit while reading");
    bar.props.onExit?.();
    assert.deepEqual(readingCalls, [false], "X leaves reading");
    const tools = frame.tools as { props: { controls: Parameters<typeof documentBarItems>[0]["controls"] } };
    const controls = tools.props.controls;
    assert.equal(controls.edit.kind, "absent");
    assert.equal(controls.suggestions.kind, "absent");
    assert.equal(controls.zoom.kind, "absent");
    assert.equal(controls.comment.kind, "enabled");
    assert.deepEqual(
      documentBarItems({
        controls,
        blockLabel: "Text",
        active: {},
        suggestionsOpen: false,
        suggestionCount: 0,
        hasSelection: true,
        editRefused: false,
      }).map((item) => item.id),
      ["comment"],
      "the tools bar keeps only Add comment",
    );
    idleState.idle = true;
    harness.render();
    assert.equal(harness.frameProps()?.idle, true, "idle hides the top bar and the tools");
    idleState.idle = false;
    harness.setProps(readingProps({ reading: false }));
    const normal = harness.frameProps();
    assert.equal(normal?.mode, "normal");
    assert.equal(normal?.idle, false);
    const playBar = normal?.bar as { props: { playing?: boolean } };
    assert.equal(playBar.props.playing, false, "outside reading the top bar offers Read full screen again");
  } finally {
    harness.unmount();
    globals.window = original;
  }
});

test("Esc leaves reading through the Play dismiss level after inner layers close", () => {
  const stack = createDismissStack();
  const harness = createDocumentShellHarness({
    props: { artifactId: "artifact-1" },
    tabId: "notes",
    reading: true,
    page: true,
    dismissStack: stack,
    onSave: () => Promise.resolve({ ok: false }),
  });
  const escape = {
    key: "Escape",
    preventDefault: () => {},
    stopPropagation: () => {},
  };
  try {
    let innerClosed = 0;
    const releaseInner = stack.register(DISMISS_LEVEL.panel, () => {
      innerClosed += 1;
    });
    assert.equal(stack.handleKey(escape), true);
    assert.equal(innerClosed, 1, "an inner layer closes first");
    assert.equal(harness.navigations().length, 0, "reading stays while an inner layer is open");
    releaseInner();
    assert.equal(stack.handleKey(escape), true);
    assert.equal(harness.navigations().length, 1);
    const navigation = harness.navigations()[0] as { search?: Record<string, unknown>; replace?: boolean };
    assert.deepEqual(navigation.search, { tab: "notes" });
    assert.equal(navigation.replace, true, "leaving reading replaces the address");
  } finally {
    harness.unmount();
  }
  const outsideStack = createDismissStack();
  const outside = createDocumentShellHarness({
    props: { artifactId: "artifact-1" },
    tabId: "main",
    reading: false,
    page: true,
    dismissStack: outsideStack,
    onSave: () => Promise.resolve({ ok: false }),
  });
  try {
    assert.equal(outsideStack.handleKey(escape), false, "reading is not registered outside Play");
    assert.equal(outside.navigations().length, 0);
  } finally {
    outside.unmount();
  }
});
