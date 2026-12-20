import {
  DOC_V2_FORMAT_VERSION,
  DOC_V2_KIND,
  DOC_V2_SCHEMA_VERSION,
  validateDocV2State,
  type DocV2BulletListNode,
  type DocV2BlockNode,
  type DocV2IndexConfig,
  type DocV2InlineNode,
  type DocV2ListItemNode,
  type DocV2ParagraphNode,
  type DocV2State,
} from "./doc-v2.ts";
import { applyDocV2Operations, type DocV2Anchor, type DocV2TabOperation } from "./doc-v2-operations.ts";

type LooseNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: unknown[];
  text?: string;
  marks?: unknown[];
};

const isLooseNode = (value: unknown): value is LooseNode =>
  typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as LooseNode).type === "string";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const nodeIdOf = (node: LooseNode): string | null =>
  typeof node.attrs?.nodeId === "string" ? (node.attrs.nodeId as string) : null;

const collapseSpaces = (value: string): string => value.replace(/\s+/g, " ").trim();

export const docV2PlainTextOf = (node: unknown): string => {
  if (!isLooseNode(node)) return "";
  if (node.type === "text") return typeof node.text === "string" ? node.text : "";
  if (node.type === "hardBreak") return " ";
  if (node.type === "internalRef") {
    const label = node.attrs?.label;
    return typeof label === "string" ? label : "";
  }
  if (node.type === "mathInline") {
    const source = node.attrs?.source;
    return typeof source === "string" ? source : "";
  }
  if (!Array.isArray(node.content)) return "";
  return node.content.map((child) => docV2PlainTextOf(child)).join("");
};

export type DocV2OutlineEntry = {
  nodeId: string;
  level: number;
  title: string;

  path: readonly number[];

  topLevelIndex: number;
};

const BLOCK_CONTAINERS = new Set([
  "doc",
  "blockquote",
  "listItem",
  "taskItem",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
  "bulletList",
  "orderedList",
  "taskList",
]);

const walkWithContext = (
  nodes: readonly unknown[],
  path: readonly number[],
  visit: (node: LooseNode, path: readonly number[]) => void,
): void => {
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!isLooseNode(node)) continue;
    const childPath = [...path, index];
    visit(node, childPath);
    if (Array.isArray(node.content) && BLOCK_CONTAINERS.has(node.type)) {
      walkWithContext(node.content, childPath, visit);
    }
  }
};

export function docV2Outline(state: DocV2State): DocV2OutlineEntry[] {
  const entries: DocV2OutlineEntry[] = [];
  const content = state.doc.content as unknown[];
  walkWithContext(content, [], (node, path) => {
    if (node.type !== "heading") return;
    const nodeId = nodeIdOf(node);
    const level = node.attrs?.level;
    if (nodeId === null || typeof level !== "number") return;
    entries.push({
      nodeId,
      level,
      title: collapseSpaces(docV2PlainTextOf(node)),
      path,
      topLevelIndex: path[0] ?? 0,
    });
  });
  return entries;
}

export type DocV2Section = {
  headingNodeId: string;
  level: number;
  title: string;
  startIndex: number;

  endIndex: number;
  blockNodeIds: readonly string[];
};

export function docV2Sections(state: DocV2State): DocV2Section[] {
  const blocks = state.doc.content as unknown[];
  const sections: DocV2Section[] = [];
  for (let index = 0; index < blocks.length; index += 1) {
    const node = blocks[index];
    if (!isLooseNode(node) || node.type !== "heading") continue;
    const headingNodeId = nodeIdOf(node);
    const level = node.attrs?.level;
    if (headingNodeId === null || typeof level !== "number") continue;
    let endIndex = blocks.length;
    for (let next = index + 1; next < blocks.length; next += 1) {
      const candidate = blocks[next];
      if (!isLooseNode(candidate) || candidate.type !== "heading") continue;
      const nextLevel = candidate.attrs?.level;
      if (typeof nextLevel === "number" && nextLevel <= level) {
        endIndex = next;
        break;
      }
    }
    const blockNodeIds: string[] = [];
    for (let blockIndex = index; blockIndex < endIndex; blockIndex += 1) {
      const block = blocks[blockIndex];
      if (!isLooseNode(block)) continue;
      const id = nodeIdOf(block);
      if (id !== null) blockNodeIds.push(id);
    }
    sections.push({
      headingNodeId,
      level,
      title: collapseSpaces(docV2PlainTextOf(node)),
      startIndex: index,
      endIndex,
      blockNodeIds,
    });
  }
  return sections;
}

export function docV2Section(state: DocV2State, headingNodeId: string): DocV2Section | null {
  return docV2Sections(state).find((section) => section.headingNodeId === headingNodeId) ?? null;
}

const sectionParentOf = (sections: readonly DocV2Section[], target: DocV2Section): DocV2Section | null => {
  let parent: DocV2Section | null = null;
  for (const candidate of sections) {
    if (candidate.startIndex >= target.startIndex) break;
    if (candidate.level < target.level && (parent === null || candidate.startIndex >= parent.startIndex))
      parent = candidate;
  }
  return parent;
};

const siblingSectionsOf = (sections: readonly DocV2Section[], target: DocV2Section): DocV2Section[] => {
  const parent = sectionParentOf(sections, target);
  return sections.filter((candidate) => {
    if (candidate.level !== target.level) return false;
    if (parent !== null && (candidate.startIndex <= parent.startIndex || candidate.startIndex >= parent.endIndex))
      return false;
    return sectionParentOf(sections, candidate)?.headingNodeId === parent?.headingNodeId;
  });
};

export function docV2SectionOrderAfterMove(
  state: DocV2State,
  headingNodeId: string,
  direction: "up" | "down",
): string[] | null {
  const blocks = state.doc.content as unknown[];
  const sections = docV2Sections(state);
  const current = sections.find((section) => section.headingNodeId === headingNodeId);
  if (current === undefined) return null;
  const siblings = siblingSectionsOf(sections, current);
  const index = siblings.findIndex((section) => section.headingNodeId === headingNodeId);
  if (index === -1) return null;
  const sibling = siblings[direction === "up" ? index - 1 : index + 1];
  if (sibling === undefined) return null;
  const ids = blocks.map((block) => (isLooseNode(block) ? nodeIdOf(block) : null));
  if (ids.some((id) => id === null)) return null;
  const orderedIds = ids as string[];
  const first = Math.min(current.startIndex, sibling.startIndex);
  const last = Math.max(current.endIndex, sibling.endIndex);
  const before = orderedIds.slice(0, first);
  const after = orderedIds.slice(last);
  const currentIds = orderedIds.slice(current.startIndex, current.endIndex);
  const siblingIds = orderedIds.slice(sibling.startIndex, sibling.endIndex);
  const middle = direction === "up" ? [...currentIds, ...siblingIds] : [...siblingIds, ...currentIds];
  return [...before, ...middle, ...after];
}

export function docV2SectionMoveOperations(
  state: DocV2State,
  headingNodeId: string,
  direction: "up" | "down",
): { ok: true; operations: DocV2TabOperation[] } | { ok: false; reason: string } {
  const target = docV2SectionOrderAfterMove(state, headingNodeId, direction);
  if (target === null) return { ok: false, reason: "section_boundary" };
  const current = (state.doc.content as unknown[]).map((block) => (isLooseNode(block) ? nodeIdOf(block) : null));
  if (current.some((id) => id === null)) return { ok: false, reason: "section_identity_missing" };
  const work = current as string[];
  const operations: DocV2TabOperation[] = [];
  for (let index = 0; index < target.length; index += 1) {
    const wanted = target[index] as string;
    if (work[index] === wanted) continue;
    const from = work.indexOf(wanted);
    if (from === -1) return { ok: false, reason: "section_node_missing" };
    operations.push({
      op: "move_node",
      node: { nodeId: wanted },
      destination: { parent: "doc", index },
    });
    work.splice(from, 1);
    work.splice(index, 0, wanted);
  }
  return { ok: true, operations };
}

export type DocV2MoveSectionResult =
  | { ok: true; value: DocV2State; operations: DocV2TabOperation[]; movedNodeIds: readonly string[] }
  | { ok: false; reason: string };

export function moveDocV2Section(
  state: DocV2State,
  headingNodeId: string,
  direction: "up" | "down",
  options: { tabId?: string; anchors?: readonly DocV2Anchor[] } = {},
): DocV2MoveSectionResult {
  const planned = docV2SectionMoveOperations(state, headingNodeId, direction);
  if (!planned.ok) return planned;
  const applied = applyDocV2Operations(state, planned.operations, {
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    ...(options.anchors === undefined ? {} : { anchors: options.anchors }),
  });
  if (!applied.ok) return { ok: false, reason: applied.error.reason };
  const moved = docV2Section(state, headingNodeId)?.blockNodeIds ?? [];
  return { ok: true, value: applied.value.state, operations: planned.operations, movedNodeIds: moved };
}

export type DocV2HeadingTarget = {
  nodeId: string;
  level: number;
  title: string;
  tabId?: string;
};

export function docV2HeadingTargets(
  tabs: readonly { tabId: string; state: DocV2State }[],
): Map<string, DocV2HeadingTarget> {
  const targets = new Map<string, DocV2HeadingTarget>();
  for (const tab of tabs) {
    for (const entry of docV2Outline(tab.state)) {
      if (entry.title === "" && entry.level === 1) continue;
      targets.set(entry.nodeId, {
        nodeId: entry.nodeId,
        level: entry.level,
        title: entry.title === "" ? "Untitled section" : entry.title,
        tabId: tab.tabId,
      });
    }
  }
  return targets;
}

export type DocV2IndexEntry = DocV2HeadingTarget;

export type DocV2IndexScopeOptions = {
  tabId?: string;
  tabs?: readonly { tabId: string; state: DocV2State }[];
};

export function docV2IndexEntries(
  state: DocV2State,
  config: DocV2IndexConfig,
  options: DocV2IndexScopeOptions = {},
): DocV2IndexEntry[] {
  const levels = new Set(config.levels);
  const sources =
    config.scope === "document" && options.tabs !== undefined && options.tabs.length > 0
      ? options.tabs
      : [{ tabId: options.tabId ?? "main", state }];
  const entries: DocV2IndexEntry[] = [];
  for (const source of sources) {
    for (const entry of docV2Outline(source.state)) {
      if (!levels.has(entry.level)) continue;
      entries.push({
        nodeId: entry.nodeId,
        level: entry.level,
        title: entry.title === "" ? "Untitled section" : entry.title,
        tabId: source.tabId,
      });
    }
  }
  return entries;
}

export type DocV2IndexBlockInput = {
  nodeId: string;
  config: DocV2IndexConfig;
  entries: readonly DocV2IndexEntry[];
  mintNodeId: () => string;
};

export function createDocV2IndexBlock(input: DocV2IndexBlockInput): DocV2BulletListNode {
  const root: DocV2BulletListNode = {
    type: "bulletList",
    attrs: { nodeId: input.nodeId, index: { levels: [...input.config.levels], scope: input.config.scope } },
    content: [],
  };
  const stack: { level: number; item: DocV2ListItemNode }[] = [];
  let currentList: DocV2BulletListNode = root;
  for (const entry of input.entries) {
    while (stack.length > 0 && (stack[stack.length - 1] as { level: number }).level >= entry.level) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent === undefined) {
      currentList = root;
    } else {
      const last = parent.item.content[parent.item.content.length - 1];
      if (last !== undefined && last.type === "bulletList") {
        currentList = last;
      } else {
        const nested: DocV2BulletListNode = {
          type: "bulletList",
          attrs: { nodeId: input.mintNodeId() },
          content: [],
        };
        parent.item.content.push(nested);
        currentList = nested;
      }
    }
    const ref: DocV2InlineNode = {
      type: "internalRef",
      attrs: { nodeId: input.mintNodeId(), targetNodeId: entry.nodeId, label: entry.title },
    };
    const paragraph: DocV2ParagraphNode = {
      type: "paragraph",
      attrs: { nodeId: input.mintNodeId() },
      content: [ref],
    };
    const item: DocV2ListItemNode = {
      type: "listItem",
      attrs: { nodeId: input.mintNodeId() },
      content: [paragraph],
    };
    currentList.content.push(item);
    stack.push({ level: entry.level, item });
  }
  if (root.content.length === 0) {
    const placeholder: DocV2ListItemNode = {
      type: "listItem",
      attrs: { nodeId: input.mintNodeId() },
      content: [{ type: "paragraph", attrs: { nodeId: input.mintNodeId() }, content: [] }],
    };
    root.content.push(placeholder);
  }
  return root;
}

export function indexConfigOf(node: unknown): DocV2IndexConfig | null {
  if (!isLooseNode(node) || node.type !== "bulletList") return null;
  const index = node.attrs?.index;
  if (typeof index !== "object" || index === null || Array.isArray(index)) return null;
  const record = index as Record<string, unknown>;
  if (!Array.isArray(record.levels)) return null;
  if (record.scope !== "tab" && record.scope !== "document") return null;
  const levels = record.levels.filter((level): level is number => typeof level === "number" && Number.isInteger(level));
  if (levels.length === 0) return null;
  return { levels, scope: record.scope };
}

export type DocV2InternalRefState = {
  nodeId: string;
  targetNodeId: string;
  label: string;
  tabId: string;
  state: "resolved" | "missing" | "out-of-scope";
  targetTabId?: string;
  targetTitle?: string;
};

export function docV2InternalRefStates(
  tabs: readonly { tabId: string; state: DocV2State }[],
  options: { allowedTabIds?: readonly string[] } = {},
): DocV2InternalRefState[] {
  const targets = docV2HeadingTargets(tabs);
  const allowed = options.allowedTabIds === undefined ? null : new Set(options.allowedTabIds);
  const results: DocV2InternalRefState[] = [];
  for (const tab of tabs) {
    const content = tab.state.doc.content as unknown[];
    walkWithContext(content, [], (node) => {
      if (node.type !== "paragraph" && node.type !== "heading") return;
      const nodeId = nodeIdOf(node);
      if (nodeId === null || !Array.isArray(node.content)) return;
      for (const child of node.content) {
        if (!isLooseNode(child) || child.type !== "internalRef") continue;
        const refNodeId = nodeIdOf(child);
        const targetNodeId = child.attrs?.targetNodeId;
        const label = typeof child.attrs?.label === "string" ? child.attrs.label : "";
        if (refNodeId === null || typeof targetNodeId !== "string") continue;
        const target = targets.get(targetNodeId);
        if (target === undefined) {
          results.push({ nodeId: refNodeId, targetNodeId, label, tabId: tab.tabId, state: "missing" });
          continue;
        }
        if (allowed !== null && !allowed.has(target.tabId ?? tab.tabId)) {
          results.push({ nodeId: refNodeId, targetNodeId, label, tabId: tab.tabId, state: "out-of-scope" });
          continue;
        }
        results.push({
          nodeId: refNodeId,
          targetNodeId,
          label,
          tabId: tab.tabId,
          state: "resolved",
          ...(target.tabId === undefined ? {} : { targetTabId: target.tabId }),
          ...(target.title === undefined ? {} : { targetTitle: target.title }),
        });
      }
    });
  }
  return results;
}

export type DocV2SearchMatch = {
  tabId?: string;
  blockNodeId: string;
  blockType: string;
  start: number;
  end: number;
  text: string;
  locked: boolean;
};

export type DocV2SearchOptions = {
  caseSensitive?: boolean;
  includeLocked?: boolean;
  tabId?: string;
  lockedNodeIds?: readonly string[];
};

const inlineTextOf = (inlines: readonly unknown[]): string =>
  inlines
    .map((child) => {
      if (!isLooseNode(child)) return "";
      if (child.type === "text") return typeof child.text === "string" ? child.text : "";
      if (child.type === "hardBreak") return "\n";
      return "\uFFFC";
    })
    .join("");

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const findRanges = (haystack: string, needle: string, caseSensitive: boolean): { start: number; end: number }[] => {
  if (needle === "") return [];
  const pattern = new RegExp(escapeRegExp(needle), caseSensitive ? "g" : "gi");
  const ranges: { start: number; end: number }[] = [];
  for (const match of haystack.matchAll(pattern)) {
    const start = match.index ?? 0;
    const text = match[0];
    if (text.length === 0) continue;
    ranges.push({ start, end: start + text.length });
  }
  return ranges;
};

const lockedSetOf = (value: unknown): Set<string> =>
  new Set(Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

export function searchDocV2(state: DocV2State, query: string, options: DocV2SearchOptions = {}): DocV2SearchMatch[] {
  if (query === "") return [];
  const caseSensitive = options.caseSensitive === true;
  const locked = lockedSetOf(options.lockedNodeIds);
  const matches: DocV2SearchMatch[] = [];
  const content = state.doc.content as unknown[];
  const visit = (nodes: readonly unknown[], ancestorLocked: boolean): void => {
    for (const node of nodes) {
      if (!isLooseNode(node)) continue;
      const id = nodeIdOf(node);
      const nodeLocked = ancestorLocked || (id !== null && locked.has(id));
      if ((node.type === "paragraph" || node.type === "heading") && Array.isArray(node.content)) {
        const text = inlineTextOf(node.content);
        for (const range of findRanges(text, query, caseSensitive)) {
          if (nodeLocked && options.includeLocked !== true) continue;
          matches.push({
            ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
            blockNodeId: id ?? "",
            blockType: node.type,
            start: range.start,
            end: range.end,
            text: text.slice(range.start, range.end),
            locked: nodeLocked,
          });
        }
        continue;
      }
      if (Array.isArray(node.content)) visit(node.content, nodeLocked);
    }
  };
  visit(content, false);
  return matches;
}

export type DocV2ReplaceInput = {
  query: string;
  replacement: string;
  caseSensitive?: boolean;
  lockedNodeIds?: readonly string[];
};

export type DocV2ReplaceValue = {
  state: DocV2State;
  replacements: number;
  skippedLocked: number;
  affectedNodeIds: readonly string[];
};

export type DocV2ReplaceResult = { ok: true; value: DocV2ReplaceValue } | { ok: false; reason: string };

const replaceInTextRuns = (
  inlines: readonly unknown[],
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { content: unknown[]; count: number } => {
  const ranges = findRanges(inlineTextOf(inlines), query, caseSensitive);
  if (ranges.length === 0) return { content: [...inlines], count: 0 };
  const segments: { node: LooseNode; start: number; end: number }[] = [];
  let offset = 0;
  for (const child of inlines) {
    if (!isLooseNode(child)) {
      offset += 1;
      continue;
    }
    if (child.type === "text") {
      const text = typeof child.text === "string" ? child.text : "";
      segments.push({ node: child, start: offset, end: offset + text.length });
      offset += text.length;
    } else if (child.type === "hardBreak") {
      offset += 1;
    } else {
      offset += 1;
    }
  }
  const out: unknown[] = [];
  const consumed = new Set<number>();
  let cursor = 0;
  for (const child of inlines) {
    if (!isLooseNode(child) || child.type !== "text") {
      out.push(child);
      continue;
    }
    const text = typeof child.text === "string" ? child.text : "";
    const start = cursor;
    const end = cursor + text.length;
    cursor = end;
    let result = "";
    let local = start;
    for (let index = 0; index < ranges.length; index += 1) {
      const range = ranges[index] as { start: number; end: number };
      if (range.end <= start || range.start >= end) continue;
      const cutStart = Math.max(range.start, start);
      const cutEnd = Math.min(range.end, end);
      result += text.slice(local - start, cutStart - start);
      if (range.start >= start && !consumed.has(index)) {
        result += replacement;
        consumed.add(index);
      }
      local = cutEnd;
    }
    result += text.slice(local - start);
    if (result === "") continue;
    const copy: LooseNode = { ...child, text: result };
    delete copy.content;
    out.push(copy);
  }
  void segments;
  return { content: out, count: consumed.size };
};

export function replaceAllDocV2(state: DocV2State, input: DocV2ReplaceInput): DocV2ReplaceResult {
  if (input.query === "") return { ok: false, reason: "empty_query" };
  const caseSensitive = input.caseSensitive === true;
  const locked = lockedSetOf(input.lockedNodeIds);
  let replacements = 0;
  let skippedLocked = 0;
  const affected = new Set<string>();
  const rewrite = (nodes: readonly unknown[], ancestorLocked: boolean): unknown[] => {
    const out: unknown[] = [];
    for (const node of nodes) {
      if (!isLooseNode(node)) {
        out.push(node);
        continue;
      }
      const id = nodeIdOf(node);
      const nodeLocked = ancestorLocked || (id !== null && locked.has(id));
      if ((node.type === "paragraph" || node.type === "heading") && Array.isArray(node.content)) {
        if (nodeLocked) {
          const found = findRanges(inlineTextOf(node.content), input.query, caseSensitive).length;
          skippedLocked += found;
          out.push(node);
          continue;
        }
        const replaced = replaceInTextRuns(node.content, input.query, input.replacement, caseSensitive);
        if (replaced.count === 0) {
          out.push(node);
          continue;
        }
        replacements += replaced.count;
        if (id !== null) affected.add(id);
        out.push({ ...node, content: replaced.content });
        continue;
      }
      if (Array.isArray(node.content)) {
        out.push({ ...node, content: rewrite(node.content, nodeLocked) });
        continue;
      }
      out.push(node);
    }
    return out;
  };
  const content = rewrite(state.doc.content as unknown[], false);
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_V2_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return {
    ok: true,
    value: {
      state: validated.value,
      replacements,
      skippedLocked,
      affectedNodeIds: [...affected],
    },
  };
}

export type DocV2TabSearchReplace = {
  tabId: string;
  state: DocV2State;
  lockedNodeIds?: readonly string[];
};

export type DocV2TabsReplaceValue = {
  tabs: { tabId: string; state: DocV2State; changed: boolean; replacements: number }[];
  replacements: number;
  skippedLocked: number;
  affectedTabIds: readonly string[];
};

export type DocV2TabsReplaceResult = { ok: true; value: DocV2TabsReplaceValue } | { ok: false; reason: string };

export function replaceAllDocV2Tabs(
  tabs: readonly DocV2TabSearchReplace[],
  input: Omit<DocV2ReplaceInput, "lockedNodeIds">,
): DocV2TabsReplaceResult {
  if (input.query === "") return { ok: false, reason: "empty_query" };
  const nextTabs: DocV2TabsReplaceValue["tabs"] = [];
  let replacements = 0;
  let skippedLocked = 0;
  const affected: string[] = [];
  for (const tab of tabs) {
    const result = replaceAllDocV2(tab.state, {
      ...input,
      ...(tab.lockedNodeIds === undefined ? {} : { lockedNodeIds: tab.lockedNodeIds }),
    });
    if (!result.ok) return result;
    replacements += result.value.replacements;
    skippedLocked += result.value.skippedLocked;
    if (result.value.replacements > 0) affected.push(tab.tabId);
    nextTabs.push({
      tabId: tab.tabId,
      state: result.value.state,
      changed: result.value.replacements > 0,
      replacements: result.value.replacements,
    });
  }
  return { ok: true, value: { tabs: nextTabs, replacements, skippedLocked, affectedTabIds: affected } };
}

export function cloneDocV2WithFreshIds(
  state: DocV2State,
  mintNodeId: () => string,
): { ok: true; value: DocV2State } | { ok: false; reason: string } {
  const copy = clone(state.doc) as LooseNode;
  const idMap = new Map<string, string>();
  const assign = (node: unknown): void => {
    if (!isLooseNode(node)) return;
    if (node.attrs !== undefined && typeof node.attrs.nodeId === "string") {
      const previous = node.attrs.nodeId;
      const next = mintNodeId();
      idMap.set(previous, next);
      node.attrs = { ...node.attrs, nodeId: next };
    }
    if (!Array.isArray(node.content)) return;
    for (const child of node.content) assign(child);
  };
  assign(copy);
  const rewriteRefs = (node: unknown): void => {
    if (!isLooseNode(node)) return;
    if (node.type === "internalRef" && node.attrs !== undefined && typeof node.attrs.targetNodeId === "string") {
      const mapped = idMap.get(node.attrs.targetNodeId);
      if (mapped !== undefined) node.attrs = { ...node.attrs, targetNodeId: mapped };
    }
    if (!Array.isArray(node.content)) return;
    for (const child of node.content) rewriteRefs(child);
  };
  rewriteRefs(copy);
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: copy,
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return { ok: true, value: validated.value };
}

const indexSignature = (entries: readonly { nodeId: string; title: string; level: number }[]): string => {
  const shape: [string, string, number][] = [];
  const stack: number[] = [];
  for (const entry of entries) {
    while (stack.length > 0 && (stack[stack.length - 1] as number) >= entry.level) stack.pop();
    const depth = stack.length;
    stack.push(entry.level);
    shape.push([entry.nodeId, entry.title, depth]);
  }
  return JSON.stringify(shape);
};

const materializedIndexSignature = (node: LooseNode): string => {
  const shape: [string, string, number][] = [];
  const visit = (block: LooseNode, depth: number): void => {
    if (!Array.isArray(block.content)) return;
    for (const rawItem of block.content) {
      if (!isLooseNode(rawItem) || !Array.isArray(rawItem.content)) continue;
      for (const child of rawItem.content) {
        if (!isLooseNode(child)) continue;
        if (child.type === "bulletList") {
          visit(child, depth + 1);
          continue;
        }
        if (child.type !== "paragraph" || !Array.isArray(child.content)) continue;
        for (const inline of child.content) {
          if (!isLooseNode(inline) || inline.type !== "internalRef") continue;
          shape.push([
            typeof inline.attrs?.targetNodeId === "string" ? inline.attrs.targetNodeId : "",
            typeof inline.attrs?.label === "string" ? inline.attrs.label : "",
            depth,
          ]);
        }
      }
    }
  };
  visit(node, 0);
  return JSON.stringify(shape);
};

let localIdCounter = 0;
const mintLocalId = (): string => {
  localIdCounter += 1;
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = (localIdCounter + index * 31) & 0xff;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `n_${hex}`;
};

const collectIdsInOrder = (node: LooseNode, out: string[]): void => {
  if (node.attrs !== undefined && typeof node.attrs.nodeId === "string") out.push(node.attrs.nodeId);
  if (!Array.isArray(node.content)) return;
  for (const child of node.content) if (isLooseNode(child)) collectIdsInOrder(child, out);
};

export function refreshDocV2IndexBlocks(
  state: DocV2State,
  options: DocV2IndexScopeOptions = {},
): { value: DocV2State; changed: boolean } | { error: string } {
  let changed = false;
  const refreshBlock = (block: DocV2BlockNode): DocV2BlockNode => {
    if (!isLooseNode(block) || block.type !== "bulletList") return block;
    const config = indexConfigOf(block);
    if (config === null) return block;
    const entries = docV2IndexEntries(state, config, options);
    if (materializedIndexSignature(block) === indexSignature(entries)) return block;
    const existingIds: string[] = [];
    collectIdsInOrder(block, existingIds);
    const ownId = nodeIdOf(block);
    const pool = existingIds.filter((value) => value !== ownId);
    let cursor = 0;
    const mint = (): string => {
      const reused = pool[cursor];
      cursor += 1;
      if (reused !== undefined) return reused;
      let candidate = mintLocalId();
      while (existingIds.includes(candidate)) candidate = mintLocalId();
      existingIds.push(candidate);
      return candidate;
    };
    const rebuilt = createDocV2IndexBlock({ nodeId: ownId ?? mint(), config, entries, mintNodeId: mint });
    changed = true;
    return rebuilt;
  };
  const content = state.doc.content.map((block) => refreshBlock(block));
  if (!changed) return { value: state, changed: false };
  const validated = validateDocV2State({
    formatVersion: DOC_V2_FORMAT_VERSION,
    kind: DOC_V2_KIND,
    doc: { ...state.doc, content },
  });
  if (!validated.ok) return { error: validated.error.reason };
  return { value: validated.value, changed: true };
}
