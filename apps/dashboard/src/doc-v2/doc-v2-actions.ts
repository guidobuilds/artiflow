import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  generateDocV2NodeId,
  isDocV2NodeId,
  validateDocV2State,
  type DocV2Column,
  type DocV2IndexConfig,
  type DocV2Mark,
  type DocV2State,
} from "@artiflow/domain/doc-v2";
import { createDocV2IndexBlock, docV2IndexEntries } from "@artiflow/domain/doc-v2-navigation";

type LooseRecord = Record<string, unknown>;
type LooseNode = LooseRecord & { type: string; attrs?: LooseRecord; content?: LooseNode[] };

export type BlockActionKind =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "heading4"
  | "heading5"
  | "heading6"
  | "quote"
  | "code"
  | "bulletList"
  | "orderedList"
  | "taskList";

export type BlockInsertKind = BlockActionKind | "divider" | "table" | "mermaid" | "math" | "index";

export type BlockActionResult =
  { ok: true; value: DocV2State; newNodeId?: string; focusNodeId?: string } | { ok: false; reason: string };

const headingLevelOf = (kind: BlockActionKind): number | null => {
  const match = /^heading([1-6])$/.exec(kind);
  return match === null ? null : Number(match[1]);
};

const record = (value: unknown): value is LooseRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const collectIds = (node: unknown, out: Set<string>): Set<string> => {
  if (!record(node)) return out;
  if (record(node.attrs) && typeof node.attrs.nodeId === "string") out.add(node.attrs.nodeId);
  if (Array.isArray(node.content)) {
    for (const child of node.content) collectIds(child, out);
  }
  return out;
};

export function stateNodeIds(state: DocV2State): Set<string> {
  return collectIds(state.doc, new Set());
}

export const createDocV2NodeMint = (state?: DocV2State): (() => string) => {
  const taken = state === undefined ? new Set<string>() : stateNodeIds(state);
  return (): string => {
    for (let attempt = 0; attempt < 10_000; attempt += 1) {
      const candidate = generateDocV2NodeId();
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
    throw new Error("doc-v2 node id space exhausted");
  };
};

const finish = (content: LooseNode[]): BlockActionResult => {
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
  });
  return validated.ok ? { ok: true, value: validated.value } : { ok: false, reason: validated.error.reason };
};

const topBlocks = (state: DocV2State): LooseNode[] => clone(state.doc.content) as LooseNode[];

const idOf = (node: LooseNode): string | undefined =>
  record(node.attrs) && typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : undefined;

const selectedIndexes = (blocks: readonly LooseNode[], nodeIds: readonly string[]): number[] => {
  const wanted = new Set(nodeIds);
  const indexes: number[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const id = idOf(blocks[index] as LooseNode);
    if (id !== undefined && wanted.has(id)) indexes.push(index);
  }
  return indexes;
};

const groupContiguous = (indexes: readonly number[]): number[][] => {
  const groups: number[][] = [];
  for (const index of [...indexes].sort((left, right) => left - right)) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last[last.length - 1] === index - 1) last.push(index);
    else groups.push([index]);
  }
  return groups;
};

const textContent = (node: LooseNode): string => {
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return "\n";
  if (Array.isArray(node.content)) return node.content.map((child) => textContent(child)).join("");
  return "";
};

const inlineFromText = (text: string): LooseNode[] => {
  if (text === "") return [];
  const pieces = text.split("\n");
  const out: LooseNode[] = [];
  pieces.forEach((piece, index) => {
    if (piece !== "") out.push({ type: "text", text: piece });
    if (index < pieces.length - 1) out.push({ type: "hardBreak" });
  });
  return out;
};

const inlineContentOf = (node: LooseNode): LooseNode[] => {
  if (node.type === "paragraph" || node.type === "heading") return clone(node.content ?? []);
  if (node.type === "codeBlock") {
    const first = Array.isArray(node.content) ? node.content[0] : undefined;
    const text = record(first) && typeof first.text === "string" ? first.text : "";
    return inlineFromText(text);
  }
  return inlineFromText(textContent(node));
};

const convertTextBlock = (
  node: LooseNode,
  kind: "paragraph" | "code" | "heading" | `heading${number}`,
  level?: number,
): LooseNode => {
  const id = idOf(node) ?? generateDocV2NodeId();
  if (kind === "code") {
    const text = textContent(node);
    return {
      type: "codeBlock",
      attrs: { nodeId: id, language: null },
      content: text === "" ? [] : [{ type: "text", text }],
    };
  }
  const content = inlineContentOf(node);
  if (kind === "paragraph") return { type: "paragraph", attrs: { nodeId: id }, content };
  const resolved = level ?? headingLevelOf(kind as BlockActionKind) ?? 2;
  return {
    type: "heading",
    attrs: {
      nodeId: id,
      level: resolved,
      ...(node.type === "heading" && node.attrs?.titleLink === true ? { titleLink: true } : {}),
    },
    content,
  };
};

const isTextContainer = (type: string): boolean =>
  type === "paragraph" ||
  type === "heading" ||
  type === "codeBlock" ||
  type === "blockquote" ||
  type === "bulletList" ||
  type === "orderedList" ||
  type === "taskList";

const wrapInList = (
  nodes: LooseNode[],
  kind: "bulletList" | "orderedList" | "taskList",
  mint: () => string,
): LooseNode => {
  const items: LooseNode[] = nodes.map((node) => {
    const child =
      node.type === "paragraph" || node.type === "heading"
        ? node.type === "heading"
          ? { ...node, type: "paragraph", attrs: { nodeId: idOf(node) ?? mint() }, content: clone(node.content ?? []) }
          : node
        : { type: "paragraph", attrs: { nodeId: mint() }, content: inlineContentOf(node) };
    if (kind === "taskList") return { type: "taskItem", attrs: { nodeId: mint(), checked: false }, content: [child] };
    return { type: "listItem", attrs: { nodeId: mint() }, content: [child] };
  });
  if (kind === "bulletList") return { type: "bulletList", attrs: { nodeId: mint() }, content: items };
  if (kind === "orderedList") return { type: "orderedList", attrs: { nodeId: mint(), start: 1 }, content: items };
  return { type: "taskList", attrs: { nodeId: mint() }, content: items };
};

const unwrapList = (node: LooseNode): LooseNode[] => {
  if (!Array.isArray(node.content)) return [];
  const out: LooseNode[] = [];
  for (const item of node.content) {
    if (!record(item) || !Array.isArray(item.content)) continue;
    for (const child of item.content) out.push(child as LooseNode);
  }
  return out.length > 0 ? out : [{ type: "paragraph", attrs: { nodeId: generateDocV2NodeId() }, content: [] }];
};

const listKindOf = (type: string): "bulletList" | "orderedList" | "taskList" | null =>
  type === "bulletList" || type === "orderedList" || type === "taskList" ? type : null;

export function setBlocksType(state: DocV2State, nodeIds: readonly string[], kind: BlockActionKind): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const mint = createDocV2NodeMint(state);
  let blocks = topBlocks(state);
  const indexes = selectedIndexes(blocks, nodeIds);
  if (indexes.length === 0) return { ok: false, reason: "selection_missing" };
  const headingLevel = headingLevelOf(kind);
  if (kind === "paragraph" || headingLevel !== null || kind === "code") {
    for (const index of indexes) {
      const node = blocks[index] as LooseNode;
      if (kind === "code") {
        if (node.type === "codeBlock") continue;
        if (!isTextContainer(node.type)) continue;
        blocks[index] = convertTextBlock(node, "code");
        continue;
      }
      if (node.type === "codeBlock" || node.type === "paragraph" || node.type === "heading") {
        blocks[index] =
          headingLevel === null ? convertTextBlock(node, "paragraph") : convertTextBlock(node, "heading", headingLevel);
      }
    }
    return finish(blocks);
  }
  if (kind === "quote") {
    const selected = indexes.map((index) => blocks[index] as LooseNode);
    if (selected.every((node) => node.type === "blockquote")) {
      const replacement: LooseNode[] = [];
      blocks = blocks.flatMap((node, index) => {
        if (!indexes.includes(index)) return [node];
        return Array.isArray(node.content) && node.content.length > 0 ? (node.content as LooseNode[]) : [];
      });
      if (blocks.length === 0) replacement.push({ type: "paragraph", attrs: { nodeId: mint() }, content: [] });
      return finish(blocks.length > 0 ? blocks : replacement);
    }
    const groups = groupContiguous(indexes.filter((index) => blocks[index]?.type !== "blockquote"));
    const next = [...blocks];
    for (const group of groups.toReversed()) {
      const groupNodes = group.map((index) => next[index] as LooseNode);
      const quote: LooseNode = {
        type: "blockquote",
        attrs: { nodeId: mint() },
        content: groupNodes,
      };
      next.splice(group[0] as number, group.length, quote);
    }
    return finish(next);
  }
  const listKind = listKindOf(kind);
  if (listKind === null) return { ok: false, reason: "unsupported_type" };
  const selectedNodes = indexes.map((index) => blocks[index] as LooseNode);
  if (selectedNodes.every((node) => node.type === listKind)) {
    const next: LooseNode[] = [];
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index] as LooseNode;
      if (!indexes.includes(index)) {
        next.push(block);
        continue;
      }
      next.push(...unwrapList(block));
    }
    return finish(next);
  }
  if (selectedNodes.every((node) => listKindOf(node.type) !== null)) {
    for (const index of indexes) {
      const node = blocks[index] as LooseNode;
      if (node.type === listKind) continue;
      const existingKind = listKindOf(node.type);
      if (existingKind === null) continue;
      if (listKind === "bulletList" || listKind === "orderedList") {
        if (existingKind === "taskList") {
          const items = (node.content ?? []).map((item) => {
            const copy = clone(item) as LooseNode;
            return { type: "listItem", attrs: { nodeId: idOf(copy) ?? mint() }, content: copy.content ?? [] };
          });
          blocks[index] = {
            type: listKind,
            attrs:
              listKind === "orderedList"
                ? { nodeId: idOf(node) ?? mint(), start: 1 }
                : { nodeId: idOf(node) ?? mint() },
            content: items,
          };
        } else {
          blocks[index] = {
            type: listKind,
            attrs:
              listKind === "orderedList"
                ? { nodeId: idOf(node) ?? mint(), start: 1 }
                : { nodeId: idOf(node) ?? mint() },
            content: clone(node.content ?? []),
          };
        }
      } else {
        const items = (node.content ?? []).map((item) => {
          const copy = clone(item) as LooseNode;
          return {
            type: "taskItem",
            attrs: { nodeId: idOf(copy) ?? mint(), checked: false },
            content: copy.content ?? [],
          };
        });
        blocks[index] = { type: "taskList", attrs: { nodeId: idOf(node) ?? mint() }, content: items };
      }
    }
    return finish(blocks);
  }
  const groups = groupContiguous(indexes);
  const next = [...blocks];
  for (const group of groups.toReversed()) {
    const groupNodes = group.map((index) => next[index] as LooseNode);
    const list = wrapInList(groupNodes, listKind, mint);
    next.splice(group[0] as number, group.length, list);
  }
  return finish(next);
}

const buildInsertNode = (
  kind: BlockInsertKind | "callout" | "toggle",
  mint: () => string,
  options: {
    callout?: { kind: string; title: string | null };
    toggle?: { title: string; open: boolean };
  } = {},
): LooseNode => {
  const paragraph = (): LooseNode => ({ type: "paragraph", attrs: { nodeId: mint() }, content: [] });
  if (kind === "paragraph") return paragraph();
  const headingLevel = headingLevelOf(kind as BlockActionKind);
  if (headingLevel !== null) return { type: "heading", attrs: { nodeId: mint(), level: headingLevel }, content: [] };
  if (kind === "quote") return { type: "blockquote", attrs: { nodeId: mint() }, content: [paragraph()] };
  if (kind === "callout") {
    return {
      type: "callout",
      attrs: {
        nodeId: mint(),
        kind: options.callout?.kind ?? "info",
        title: options.callout?.title ?? null,
      },
      content: [paragraph()],
    };
  }
  if (kind === "toggle") {
    return {
      type: "toggle",
      attrs: { nodeId: mint(), open: options.toggle?.open ?? true, title: options.toggle?.title ?? "Toggle" },
      content: [paragraph()],
    };
  }
  if (kind === "code") return { type: "codeBlock", attrs: { nodeId: mint(), language: null }, content: [] };
  if (kind === "mermaid") return { type: "mermaidBlock", attrs: { nodeId: mint(), source: "" } };
  if (kind === "math") return { type: "mathBlock", attrs: { nodeId: mint(), source: "" } };
  if (kind === "divider") return { type: "horizontalRule", attrs: { nodeId: mint() } };
  if (kind === "table") {
    const columns: DocV2Column[] = [
      { key: "col_a", label: "Columna A", type: "text", formula: null },
      { key: "col_b", label: "Columna B", type: "text", formula: null },
    ];
    const header = (label: string): LooseNode => ({
      type: "tableHeader",
      attrs: { nodeId: mint() },
      content: [{ type: "paragraph", attrs: { nodeId: mint() }, content: [{ type: "text", text: label }] }],
    });
    const cell = (): LooseNode => ({ type: "tableCell", attrs: { nodeId: mint() }, content: [paragraph()] });
    return {
      type: "table",
      attrs: { nodeId: mint(), columns },
      content: [
        { type: "tableRow", attrs: { nodeId: mint() }, content: [header("Columna A"), header("Columna B")] },
        { type: "tableRow", attrs: { nodeId: mint() }, content: [cell(), cell()] },
      ],
    };
  }
  if (kind === "bulletList" || kind === "orderedList" || kind === "taskList") {
    return wrapInList([paragraph()], kind, mint);
  }
  throw new Error(`unsupported insert kind: ${kind}`);
};

const isEmptyParagraph = (node: LooseNode | undefined): boolean =>
  node !== undefined && node.type === "paragraph" && textContent(node) === "" && (node.content?.length ?? 0) === 0;

const insertPreparedNode = (
  state: DocV2State,
  afterNodeId: string | null,
  node: LooseNode | LooseNode[],
  options: { replaceEmpty?: boolean } = {},
): BlockActionResult => {
  const blocks = topBlocks(state);
  const nodes = Array.isArray(node) ? node : [node];
  let insertAt = blocks.length;
  let replace = false;
  if (afterNodeId !== null) {
    const index = blocks.findIndex((block) => idOf(block) === afterNodeId);
    if (index === -1) insertAt = blocks.length;
    else if (options.replaceEmpty === true && isEmptyParagraph(blocks[index])) {
      insertAt = index;
      replace = true;
    } else insertAt = index + 1;
  }
  const newNodeId = idOf(nodes[0] as LooseNode);
  if (replace) blocks.splice(insertAt, 1, ...nodes);
  else blocks.splice(insertAt, 0, ...nodes);
  const result = finish(blocks);
  return result.ok && newNodeId !== undefined ? { ...result, newNodeId } : result;
};

export function insertBlockAfter(
  state: DocV2State,
  afterNodeId: string | null,
  kind: BlockInsertKind | "callout" | "toggle",
  options: {
    replaceEmpty?: boolean;
    callout?: { kind: string; title: string | null };
    toggle?: { title: string; open: boolean };
  } = {},
): BlockActionResult {
  const mint = createDocV2NodeMint(state);
  const node: LooseNode =
    kind === "index"
      ? createDocV2IndexBlock({
          nodeId: mint(),
          config: { levels: [1, 2, 3], scope: "tab" },
          entries: docV2IndexEntries(state, { levels: [1, 2, 3], scope: "tab" }),
          mintNodeId: mint,
        })
      : buildInsertNode(kind, mint, options);
  return insertPreparedNode(state, afterNodeId, node, options);
}

export function insertReferenceAfter(
  state: DocV2State,
  afterNodeId: string | null,
  targetNodeId: string,
  label: string,
): BlockActionResult {
  const mint = createDocV2NodeMint(state);
  const blocks = topBlocks(state);
  let insertAt = blocks.length;
  if (afterNodeId !== null) {
    const index = blocks.findIndex((block) => idOf(block) === afterNodeId);
    insertAt = index === -1 ? blocks.length : index + 1;
  }
  const ref = {
    type: "internalRef",
    attrs: { nodeId: mint(), targetNodeId, label },
  };
  const paragraph = {
    type: "paragraph",
    attrs: { nodeId: mint() },
    content: [ref],
  };
  const newNodeId = idOf(paragraph);
  blocks.splice(insertAt, 0, paragraph);
  const result = finish(blocks);
  return result.ok && newNodeId !== undefined ? { ...result, newNodeId } : result;
}

export function insertIndexAfter(
  state: DocV2State,
  afterNodeId: string | null,
  config: DocV2IndexConfig,
  options: { replaceEmpty?: boolean; tabs?: readonly { tabId: string; state: DocV2State }[]; tabId?: string } = {},
): BlockActionResult {
  const mint = createDocV2NodeMint(state);
  const entries = docV2IndexEntries(state, config, {
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    ...(options.tabs === undefined ? {} : { tabs: options.tabs }),
  });
  const node: LooseNode = createDocV2IndexBlock({
    nodeId: mint(),
    config,
    entries,
    mintNodeId: mint,
  });
  const paragraph: LooseNode = { type: "paragraph", attrs: { nodeId: mint() }, content: [] };
  const result = insertPreparedNode(state, afterNodeId, [node, paragraph], options);
  const focusNodeId = idOf(paragraph);
  return result.ok && focusNodeId !== undefined ? { ...result, focusNodeId } : result;
}

export function insertImageBlockAfter(
  state: DocV2State,
  afterNodeId: string | null,
  image: { sha256: string; alt: string },
  options: { replaceEmpty?: boolean } = {},
): BlockActionResult {
  const mint = createDocV2NodeMint(state);
  return insertPreparedNode(
    state,
    afterNodeId,
    {
      type: "image",
      attrs: {
        nodeId: mint(),
        kind: "asset",
        sha256: image.sha256,
        alt: image.alt,
        caption: null,
        width: null,
        alignment: null,
      },
    },
    options,
  );
}

const remapCopy = (node: LooseNode, mint: () => string, map: Map<string, string>): LooseNode => {
  const copy = clone(node);
  const visit = (current: LooseNode): void => {
    if (record(current.attrs) && typeof current.attrs.nodeId === "string") {
      const next = mint();
      map.set(current.attrs.nodeId, next);
      current.attrs.nodeId = next;
      if (current.attrs.titleLink === true) delete current.attrs.titleLink;
    }
    if (Array.isArray(current.content)) {
      for (const child of current.content) if (record(child)) visit(child as LooseNode);
    }
  };
  visit(copy);
  const rewrite = (current: LooseNode): void => {
    if (current.type === "internalRef" && record(current.attrs) && typeof current.attrs.targetNodeId === "string") {
      const next = map.get(current.attrs.targetNodeId);
      if (next !== undefined) current.attrs.targetNodeId = next;
    }
    if (Array.isArray(current.content))
      for (const child of current.content) if (record(child)) rewrite(child as LooseNode);
  };
  rewrite(copy);
  return copy;
};

export function duplicateBlocks(state: DocV2State, nodeIds: readonly string[]): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const mint = createDocV2NodeMint(state);
  const blocks = topBlocks(state);
  const indexes = selectedIndexes(blocks, nodeIds);
  if (indexes.length === 0) return { ok: false, reason: "selection_missing" };
  const copies: LooseNode[] = [];
  const map = new Map<string, string>();
  for (const index of indexes) {
    const block = blocks[index] as LooseNode;
    copies.push(remapCopy(block, mint, map));
  }
  const insertAt = (indexes[indexes.length - 1] as number) + 1;
  blocks.splice(insertAt, 0, ...copies);
  return finish(blocks);
}

export function deleteBlocks(state: DocV2State, nodeIds: readonly string[]): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const blocks = topBlocks(state);
  const indexes = new Set(selectedIndexes(blocks, nodeIds));
  if (indexes.size === 0) return { ok: false, reason: "selection_missing" };
  const remaining = blocks.filter((_, index) => !indexes.has(index));
  if (remaining.length === 0) {
    const mint = createDocV2NodeMint(state);
    remaining.push({ type: "paragraph", attrs: { nodeId: mint() }, content: [] });
  }
  return finish(remaining);
}

export function moveBlocks(state: DocV2State, nodeIds: readonly string[], direction: -1 | 1): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const blocks = topBlocks(state);
  const indexes = selectedIndexes(blocks, nodeIds);
  if (indexes.length === 0) return { ok: false, reason: "selection_missing" };
  const groups = groupContiguous(indexes);
  const next = [...blocks];
  if (direction === -1) {
    const first = indexes[0] as number;
    if (first === 0) return { ok: true, value: state };
    for (const group of groups) {
      if ((group[0] as number) === 0) continue;
      const before = (group[0] as number) - 1;
      const groupNodes = next.splice(group[0] as number, group.length);
      next.splice(before, 0, ...groupNodes);
    }
  } else {
    const last = indexes[indexes.length - 1] as number;
    if (last === blocks.length - 1) return { ok: true, value: state };
    for (const group of groups.toReversed()) {
      const start = group[0] as number;
      const end = (group[group.length - 1] as number) + 1;
      const groupNodes = next.splice(start, group.length);
      next.splice(end, 0, ...groupNodes);
    }
  }
  return finish(next);
}

export function moveBlocksToIndex(
  state: DocV2State,
  nodeIds: readonly string[],
  insertionIndex: number,
): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const blocks = topBlocks(state);
  const indexes = new Set(selectedIndexes(blocks, nodeIds));
  if (indexes.size === 0) return { ok: false, reason: "selection_missing" };
  const moving = blocks.filter((_, index) => indexes.has(index));
  const remaining = blocks.filter((_, index) => !indexes.has(index));
  const beforeRemoved = blocks.slice(0, Math.max(0, Math.min(insertionIndex, blocks.length))).length;
  const removedBefore = [...indexes].filter((index) => index < beforeRemoved).length;
  const target = Math.max(0, Math.min(remaining.length, beforeRemoved - removedBefore));
  remaining.splice(target, 0, ...moving);
  return finish(remaining);
}

const addMarkToNode = (node: LooseNode, mark: DocV2Mark, enabled: boolean): void => {
  if (node.type === "codeBlock") return;
  if (node.type === "text") {
    const existing = Array.isArray(node.marks) ? (node.marks as DocV2Mark[]) : [];
    const filtered = existing.filter((entry) => entry.type !== mark.type);
    const next = enabled ? [...filtered, mark] : filtered;
    if (next.length === 0) delete node.marks;
    else node.marks = next;
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) if (record(child)) addMarkToNode(child as LooseNode, mark, enabled);
  }
};

const clearMarksFromNode = (node: LooseNode): void => {
  if (node.type === "text") {
    delete node.marks;
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) if (record(child)) clearMarksFromNode(child as LooseNode);
  }
};

export function formatBlocks(
  state: DocV2State,
  nodeIds: readonly string[],
  mark: DocV2Mark | "clear",
): BlockActionResult {
  if (nodeIds.length === 0) return { ok: false, reason: "selection_required" };
  const blocks = topBlocks(state);
  const indexes = selectedIndexes(blocks, nodeIds);
  if (indexes.length === 0) return { ok: false, reason: "selection_missing" };
  for (const index of indexes) {
    const block = blocks[index] as LooseNode;
    if (mark === "clear") clearMarksFromNode(block);
    else {
      const already = blockHasMark(block, mark.type);
      addMarkToNode(block, mark, !already);
    }
  }
  return finish(blocks);
}

const blockHasMark = (node: LooseNode, type: string): boolean => {
  if (node.type === "text") {
    return Array.isArray(node.marks) && (node.marks as DocV2Mark[]).some((entry) => entry.type === type);
  }
  if (Array.isArray(node.content))
    return node.content.some((child) => record(child) && blockHasMark(child as LooseNode, type));
  return false;
};

export function blockPlainText(state: DocV2State, nodeIds: readonly string[]): string {
  const blocks = topBlocks(state);
  const indexes = selectedIndexes(blocks, nodeIds);
  return indexes
    .map((index) => textContent(blocks[index] as LooseNode).trim())
    .filter((text) => text !== "")
    .join("\n\n");
}

export function setBlockPlainText(state: DocV2State, nodeId: string, text: string): BlockActionResult {
  const blocks = topBlocks(state);
  const index = blocks.findIndex((block) => idOf(block) === nodeId);
  if (index === -1) return { ok: false, reason: "selection_missing" };
  const node = blocks[index] as LooseNode;
  if (node.type !== "paragraph" && node.type !== "heading") return { ok: false, reason: "unsupported_type" };
  blocks[index] = { ...node, content: inlineFromText(text) };
  return finish(blocks);
}

export function isValidBlockId(value: unknown): value is string {
  return isDocV2NodeId(value);
}
