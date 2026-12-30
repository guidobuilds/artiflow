import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mock } from "bun:test";

import type { InteriorSnapshot } from "../packages/domain/src/html/interior-protocol.ts";

type Runtime = {
  readonly mount: (component: (props: never) => unknown, props: unknown) => unknown;
  readonly render: () => void;
  readonly unmount: () => void;
  props: unknown;
  value: unknown;
};

const RUNTIME = new URL("./helpers/canvas-hook-runtime.mjs", import.meta.url).href;
const runtime = (await import(RUNTIME)) as Record<string, unknown>;
const activeRoot: { current: unknown } = { current: null };
const reactRuntime = {
  ...runtime,
  createElement: (type: unknown, props: Record<string, unknown> | null) => {
    if (type === "ul" && props !== null && typeof props.ref === "object" && props.ref !== null) {
      (props.ref as { current: unknown }).current = activeRoot.current;
    }
    return null;
  },
};
const tooltipPath = new URL("../apps/dashboard/src/components/ui/tooltip.tsx", import.meta.url).pathname;
const iconPath = new URL("../apps/dashboard/src/components/ui/icon.tsx", import.meta.url).pathname;
mock.module(tooltipPath, () => ({
  Tooltip: () => null,
  TooltipTrigger: () => null,
  TooltipContent: () => null,
}));
mock.module(iconPath, () => ({ Icon: () => null }));
mock.module("react", () => reactRuntime);

const LAYERS = new URL("../apps/dashboard/src/canvas/interior-layers.ts", import.meta.url).href;
const { canvasHookRuntime } = (await import(RUNTIME)) as { canvasHookRuntime: Runtime };
const { InteriorLayers } = (await import(LAYERS)) as { InteriorLayers: (props: unknown) => unknown };

const snapshot: InteriorSnapshot = {
  digest: "digest",
  truncation: [],
  root: {
    id: "0",
    tag: "body",
    role: "column",
    box: { x: 0, y: 0, width: 100, height: 100 },
    text: "",
    styles: {},
    inline: "",
    children: [
      {
        id: "0/0",
        tag: "p",
        role: "text",
        box: { x: 0, y: 0, width: 100, height: 30 },
        text: "Hello",
        styles: {},
        inline: "",
        naming: { text: "Hello", hasText: true },
        children: [],
      },
    ],
  },
} as unknown as InteriorSnapshot;

const propsOf = (selectedNodeId: string | null, narrow: boolean) => ({
  snapshot,
  selectedNodeId,
  artboardName: "Board",
  narrow,
  onSelectNode: () => {},
  artboardSelected: false,
});

const withRowMetrics = (
  run: (state: { readonly scrolled: unknown[]; readonly focused: () => number }) => void,
  height: number,
  minHeight: number,
) => {
  const scrolled: unknown[] = [];
  let focused = 0;
  const inner = {
    getBoundingClientRect: () => ({ height }),
  };
  const target = {
    querySelector: (selector: string) => (selector === ".canvas-interior-row" ? inner : null),
    scrollIntoView: (options: unknown) => {
      scrolled.push(options);
    },
    focus: () => {
      focused += 1;
    },
  };
  const root = {
    querySelector: (selector: string) => (selector === '[role="treeitem"][aria-selected="true"]' ? target : null),
  };
  activeRoot.current = root;
  type StyleHost = {
    getComputedStyle?: (element: unknown) => { getPropertyValue?: (name: string) => string };
  };
  const host = globalThis as StyleHost;
  const previous = host.getComputedStyle;
  host.getComputedStyle = () => ({ getPropertyValue: (name) => (name === "min-height" ? `${minHeight}px` : "") });
  try {
    run({ scrolled, focused: () => focused });
  } finally {
    if (previous === undefined) delete host.getComputedStyle;
    else host.getComputedStyle = previous;
    activeRoot.current = null;
  }
};

afterEach(() => canvasHookRuntime.unmount());

test("a tall selected row is revealed when the tree mounts with a selection", () => {
  withRowMetrics(
    ({ scrolled, focused }) => {
      canvasHookRuntime.mount(InteriorLayers as never, propsOf("0/0", true));
      assert.equal(scrolled.length, 1);
      assert.deepEqual(scrolled[0], { block: "nearest", inline: "nearest", behavior: "smooth" });
      assert.equal(focused(), 0);
    },
    60,
    26,
  );
});

test("a short selected row is not revealed when the tree mounts wide or narrow", () => {
  withRowMetrics(
    ({ scrolled }) => {
      canvasHookRuntime.mount(InteriorLayers as never, propsOf("0/0", true));
      assert.equal(scrolled.length, 0);
    },
    26,
    26,
  );
});

test("mounting with no selected row does not reveal", () => {
  withRowMetrics(
    ({ scrolled }) => {
      canvasHookRuntime.mount(InteriorLayers as never, propsOf(null, true));
      assert.equal(scrolled.length, 0);
    },
    60,
    26,
  );
});
