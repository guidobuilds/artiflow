import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { test } from "node:test";

import type { SceneFrame } from "@artiflow/domain/scene";

register("./helpers/canvas-hook-loader.mjs", import.meta.url);

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;

type Viewport = {
  readonly scale: number;
  readonly view: { readonly x: number; readonly y: number };
  readonly fitted: boolean;
  readonly hasSurface: boolean;
};

type Runtime = {
  readonly mount: (component: (props: unknown) => unknown, props: unknown) => unknown;
  readonly invalidate: () => void;
  readonly unmount: () => void;
  readonly cells: unknown[];
  render: () => void;
};

const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };

const { useViewport } = (await import(
  new URL("../apps/dashboard/src/canvas/hooks/useViewport.ts", import.meta.url).href
)) as { useViewport: (input: unknown) => Viewport };

const frame: SceneFrame = { id: "frame-1", name: "Home", x: 0, y: 0, w: 800, h: 600, nodes: [] };

const withGlobals = async (run: () => Promise<void> | void) => {
  const globals = globalThis as Record<string, unknown>;
  const previous = {
    ResizeObserver: globals.ResizeObserver,
    window: globals.window,
    Element: globals.Element,
  };
  globals.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globals.Element = class {};
  globals.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  try {
    await run();
  } finally {
    globals.ResizeObserver = previous.ResizeObserver;
    globals.window = previous.window;
    globals.Element = previous.Element;
  }
};

const transformOf = (value: string): { x: number; y: number; scale: number } => {
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+)\)/.exec(value);
  if (match === null) throw new Error(`unexpected transform ${value}`);
  return { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) };
};

test("space pan ignores a select trigger", () => {
  const source = readFileSync(new URL("../apps/dashboard/src/canvas/hooks/useViewport.ts", import.meta.url), "utf8");
  assert.match(source, /input, textarea, select, \[role="combobox"\], \[contenteditable\]/);
});

test("a burst of wheel and pan events mutates the surface without rendering until it settles once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await withGlobals(() => {
    const handlers = new Map<string, (event: Record<string, unknown>) => void>();
    const surface = { style: { transform: "" } };
    const stage = {
      current: {
        clientWidth: 1000,
        clientHeight: 800,
        addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
          handlers.set(type, listener);
        },
        removeEventListener: (type: string) => {
          handlers.delete(type);
        },
        querySelector: (selector: string) => (selector === ".canvas-surface" ? surface : null),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }),
      },
    };
    let renders = 0;
    let latest: Viewport | null = null;
    const harness = (props: unknown): Viewport => {
      renders += 1;
      latest = useViewport(props);
      return latest;
    };
    canvasHookRuntime.mount(harness, { stage, frames: [frame], visibleNotes: [] });
    assert.equal(renders > 0, true);
    const initial = latest as unknown as Viewport;
    assert.equal(initial.hasSurface, true);
    assert.equal(initial.fitted, true, "a fresh canvas starts fitted");
    renders = 0;
    const wheel = handlers.get("wheel");
    assert.ok(wheel, "the viewport listens to the wheel on the stage");
    const spin = (count: number) => {
      for (let index = 0; index < count; index += 1) {
        wheel({
          target: null,
          deltaX: 0,
          deltaY: 6,
          deltaMode: 0,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          clientX: 0,
          clientY: 0,
          preventDefault: () => {},
        });
      }
    };
    spin(1);
    const first = transformOf(surface.style.transform);
    assert.equal(first.scale, initial.scale, "a plain wheel keeps the scale");
    spin(23);
    assert.equal(renders, 0, "no React render happens per wheel event during the burst");
    const during = transformOf(surface.style.transform);
    assert.equal(during.x, first.x, "vertical wheel pans vertically");
    assert.equal(during.y, first.y - 23 * 6, "the surface follows the whole burst directly");
    assert.equal(during.scale, first.scale);

    t.mock.timers.tick(140);
    assert.equal(renders, 3, "the settle commits the three state values of one view once, not per event");
    const settled = latest as unknown as Viewport;
    assert.equal(settled.fitted, false, "the settled view leaves the fitted mode");
    assert.equal(settled.view.y, during.y, "the committed view is the one painted during the burst");
    assert.equal(settled.view.x, during.x);

    renders = 0;
    for (let index = 0; index < 12; index += 1) {
      wheel({
        target: null,
        deltaX: 0,
        deltaY: -10,
        deltaMode: 0,
        shiftKey: false,
        ctrlKey: true,
        metaKey: false,
        clientX: 500,
        clientY: 400,
        preventDefault: () => {},
      });
    }
    assert.equal(renders, 0, "a ctrl-wheel zoom burst stays off React until it settles");
    const zoomed = transformOf(surface.style.transform);
    assert.notEqual(zoomed.scale, during.scale, "the scale changes transiently");
    t.mock.timers.tick(140);
    assert.equal(renders, 2, "the zoom burst commits one settle, never per event");
    canvasHookRuntime.unmount();
  });
});
