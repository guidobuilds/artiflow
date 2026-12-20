import assert from "node:assert/strict";
import { test } from "node:test";

import {
  captureReaderScroll,
  planReaderScrollAnchor,
  planReaderScrollTop,
  restoreReaderScroll,
} from "../apps/dashboard/src/doc-v2/doc-v2-reader-scroll.ts";

type FakeBlock = {
  id: string;
  top: number;
  height: number;
};

const blocksOf = (entries: readonly FakeBlock[]) =>
  entries.map((entry) => ({
    id: entry.id,
    top: entry.top,
    bottom: entry.top + entry.height,
  }));

const fakeSurface = (input: {
  scrollerTop: number;
  clientHeight: number;
  initialScrollTop: number;
  blocks: readonly FakeBlock[];
}) => {
  const scroller = {
    scrollTop: input.initialScrollTop,
    clientHeight: input.clientHeight,
    getBoundingClientRect: () => ({
      top: input.scrollerTop,
      bottom: input.scrollerTop + input.clientHeight,
      height: input.clientHeight,
    }),
  };
  const content = {
    children: input.blocks.map((block) => ({
      getAttribute: (name: string) => (name === "data-node-id" ? block.id : null),
      getBoundingClientRect: () => {
        const top = input.scrollerTop + block.top - scroller.scrollTop;
        return { top, bottom: top + block.height };
      },
    })),
  };
  return { scroller, content };
};

test("reader scroll anchors to the first visible stable block and records its offset", () => {
  const blocks = blocksOf([
    { id: "above", top: -120, height: 100 },
    { id: "anchor", top: -10, height: 80 },
    { id: "deleted", top: 80, height: 40 },
    { id: "next", top: 130, height: 40 },
  ]);
  const anchor = planReaderScrollAnchor({ blocks, viewportHeight: 300, stableIds: new Set(["anchor", "next"]) });
  assert.deepEqual(anchor, { blockId: "anchor", offset: -10, index: 1 });
  const withoutAnchor = planReaderScrollAnchor({
    blocks,
    viewportHeight: 300,
    stableIds: new Set(["deleted", "next"]),
  });
  assert.deepEqual(withoutAnchor, { blockId: "deleted", offset: 80, index: 2 });
  const skippingDeleted = planReaderScrollAnchor({
    blocks,
    viewportHeight: 300,
    stableIds: new Set(["next"]),
  });
  assert.deepEqual(skippingDeleted, { blockId: "next", offset: 130, index: 3 });
});

test("reader scroll compensates insertions and deletions above the anchored block", () => {
  const anchor = { blockId: "anchor", offset: 12, index: 2 };
  const afterInsertion = blocksOf([
    { id: "above-1", top: -108, height: 80 },
    { id: "above-2", top: -20, height: 80 },
    { id: "anchor", top: 112, height: 60 },
  ]);
  assert.equal(
    planReaderScrollTop({ anchor, blocks: afterInsertion, scrollTop: 200 }),
    300,
    "inserting 100px above raises scrollTop by 100px",
  );
  const afterDeletion = blocksOf([{ id: "anchor", top: -50, height: 60 }]);
  assert.equal(
    planReaderScrollTop({ anchor, blocks: afterDeletion, scrollTop: 200 }),
    138,
    "deleting content above lowers scrollTop to keep the offset",
  );
});

test("reader scroll uses the current manual viewport and falls back when the anchor block is gone", () => {
  const blocksAtFirstPosition = blocksOf([
    { id: "one", top: -5, height: 100 },
    { id: "two", top: 110, height: 100 },
  ]);
  const first = planReaderScrollAnchor({ blocks: blocksAtFirstPosition, viewportHeight: 200 });
  assert.equal(first?.blockId, "one");
  const blocksAfterManualScroll = blocksOf([
    { id: "one", top: -210, height: 100 },
    { id: "two", top: -105, height: 100 },
    { id: "three", top: -5, height: 100 },
  ]);
  const manual = planReaderScrollAnchor({ blocks: blocksAfterManualScroll, viewportHeight: 200 });
  assert.deepEqual(manual, { blockId: "three", offset: -5, index: 2 });
  const deletedAnchor = planReaderScrollTop({
    anchor: { blockId: "three", offset: -5, index: 2 },
    blocks: blocksOf([
      { id: "one", top: -210, height: 100 },
      { id: "two", top: -105, height: 100 },
      { id: "four", top: -5, height: 100 },
    ]),
    scrollTop: 300,
  });
  assert.equal(deletedAnchor, 300, "missing anchor falls back to the same block index");
});

test("reader scroll capture and restore work against block elements and respect a changed viewport", () => {
  const firstSurface = fakeSurface({
    scrollerTop: 40,
    clientHeight: 300,
    initialScrollTop: 500,
    blocks: [
      { id: "one", top: 380, height: 100 },
      { id: "two", top: 490, height: 80 },
      { id: "three", top: 590, height: 90 },
    ],
  });
  const anchor = captureReaderScroll({
    scroller: firstSurface.scroller,
    content: firstSurface.content,
    stableIds: new Set(["two", "three"]),
  });
  assert.deepEqual(anchor, { blockId: "two", offset: -10, index: 1 });
  const grownSurface = fakeSurface({
    scrollerTop: 40,
    clientHeight: 300,
    initialScrollTop: 500,
    blocks: [
      { id: "inserted", top: 380, height: 100 },
      { id: "one", top: 480, height: 100 },
      { id: "two", top: 590, height: 80 },
      { id: "three", top: 680, height: 90 },
    ],
  });
  const restored = restoreReaderScroll({
    scroller: grownSurface.scroller,
    content: grownSurface.content,
    anchor,
  });
  assert.equal(restored, 600);
  assert.equal(restoreReaderScroll({ scroller: grownSurface.scroller, content: grownSurface.content, anchor }), 600);
  grownSurface.scroller.scrollTop = 700;
  const manualSurface = fakeSurface({
    scrollerTop: 40,
    clientHeight: 300,
    initialScrollTop: 700,
    blocks: [
      { id: "inserted", top: 380, height: 100 },
      { id: "one", top: 490, height: 100 },
      { id: "two", top: 590, height: 80 },
      { id: "three", top: 700, height: 90 },
    ],
  });
  const manualAnchor = captureReaderScroll({
    scroller: manualSurface.scroller,
    content: manualSurface.content,
    stableIds: new Set(["three"]),
  });
  assert.deepEqual(manualAnchor, { blockId: "three", offset: 0, index: 3 });
  assert.equal(
    restoreReaderScroll({ scroller: manualSurface.scroller, content: manualSurface.content, anchor: null }),
    null,
  );
});
