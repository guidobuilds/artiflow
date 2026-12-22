export type ReaderScrollBlock = {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
};

export type ReaderScrollAnchor = {
  readonly blockId: string;
  readonly offset: number;
  readonly index: number;
};

type ReaderRect = {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
};

type ReaderBlockElement = {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { readonly top: number; readonly bottom: number };
};

type ReaderContentLike = {
  readonly children: ArrayLike<ReaderBlockElement>;
};

type ReaderScrollerLike = {
  scrollTop: number;
  readonly clientHeight: number;
  getBoundingClientRect(): ReaderRect;
};

const blockIsVisible = (block: ReaderScrollBlock, viewportHeight: number): boolean =>
  block.bottom > 0.5 && block.top < viewportHeight - 0.5;

export function planReaderScrollAnchor(input: {
  readonly blocks: readonly ReaderScrollBlock[];
  readonly viewportHeight: number;
  readonly stableIds?: ReadonlySet<string>;
}): ReaderScrollAnchor | null {
  const { blocks, viewportHeight, stableIds } = input;
  if (blocks.length === 0 || !(viewportHeight > 0)) return null;
  const stable = (block: ReaderScrollBlock): boolean => stableIds === undefined || stableIds.has(block.id);
  const firstVisible = blocks.findIndex((block) => blockIsVisible(block, viewportHeight));
  if (firstVisible === -1) {
    const first = blocks[0];
    if (first === undefined) return null;
    if (first.top >= viewportHeight) {
      for (let index = 0; index < blocks.length; index += 1) {
        const block = blocks[index];
        if (block !== undefined && stable(block)) return { blockId: block.id, offset: block.top, index };
      }
      return null;
    }
    for (let index = blocks.length - 1; index >= 0; index -= 1) {
      const block = blocks[index];
      if (block !== undefined && stable(block)) return { blockId: block.id, offset: block.top, index };
    }
    return null;
  }
  for (let index = firstVisible; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block !== undefined && blockIsVisible(block, viewportHeight) && stable(block)) {
      return { blockId: block.id, offset: block.top, index };
    }
  }
  for (let index = firstVisible; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block !== undefined && stable(block)) return { blockId: block.id, offset: block.top, index };
  }
  for (let index = firstVisible - 1; index >= 0; index -= 1) {
    const block = blocks[index];
    if (block !== undefined && stable(block)) return { blockId: block.id, offset: block.top, index };
  }
  return null;
}

export function planReaderScrollTop(input: {
  readonly anchor: ReaderScrollAnchor | null;
  readonly blocks: readonly ReaderScrollBlock[];
  readonly scrollTop: number;
}): number | null {
  const { anchor, blocks, scrollTop } = input;
  if (anchor === null || blocks.length === 0) return null;
  const exact = blocks.find((block) => block.id === anchor.blockId);
  const fallbackIndex = Math.min(Math.max(anchor.index, 0), blocks.length - 1);
  const block = exact ?? blocks[fallbackIndex];
  if (block === undefined) return null;
  return scrollTop + (block.top - anchor.offset);
}

const readerBlocksOf = (scroller: ReaderScrollerLike, content: ReaderContentLike): ReaderScrollBlock[] => {
  const scrollerTop = scroller.getBoundingClientRect().top;
  const blocks: ReaderScrollBlock[] = [];
  for (let index = 0; index < content.children.length; index += 1) {
    const element = content.children[index];
    if (element === undefined) continue;
    const id = element.getAttribute("data-node-id");
    if (id === null || id === "") continue;
    const rect = element.getBoundingClientRect();
    blocks.push({ id, top: rect.top - scrollerTop, bottom: rect.bottom - scrollerTop });
  }
  return blocks;
};

export function captureReaderScroll(input: {
  readonly scroller: ReaderScrollerLike;
  readonly content: ReaderContentLike;
  readonly stableIds?: ReadonlySet<string>;
}): ReaderScrollAnchor | null {
  const viewportHeight = input.scroller.clientHeight || input.scroller.getBoundingClientRect().height;
  const blocks = readerBlocksOf(input.scroller, input.content);
  if (input.stableIds === undefined) return planReaderScrollAnchor({ blocks, viewportHeight });
  return planReaderScrollAnchor({ blocks, viewportHeight, stableIds: input.stableIds });
}

export function restoreReaderScroll(input: {
  readonly scroller: ReaderScrollerLike;
  readonly content: ReaderContentLike;
  readonly anchor: ReaderScrollAnchor | null;
}): number | null {
  const target = planReaderScrollTop({
    anchor: input.anchor,
    blocks: readerBlocksOf(input.scroller, input.content),
    scrollTop: input.scroller.scrollTop,
  });
  if (target === null) return null;
  input.scroller.scrollTop = target;
  return input.scroller.scrollTop;
}
