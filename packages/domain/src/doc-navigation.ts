import {
  DOC_FORMAT_VERSION,
  DOC_KIND,
  DOC_SCHEMA_VERSION,
  validateDocState,
  type DocBulletListNode,
  type DocBlockNode,
  type DocIndexConfig,
  type DocInlineNode,
  type DocListItemNode,
  type DocParagraphNode,
  type DocState,
} from "./doc.ts";
import { applyDocOperations, type DocAnchor, type DocTabOperation } from "./doc-operations.ts";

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

export const docPlainTextOf = (node: unknown): string => {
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
  return node.content.map((child) => docPlainTextOf(child)).join("");
};

export type DocOutlineEntry = {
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

export function docOutline(state: DocState): DocOutlineEntry[] {
  const entries: DocOutlineEntry[] = [];
  const content = state.doc.content as unknown[];
  walkWithContext(content, [], (node, path) => {
    if (node.type !== "heading") return;
    const nodeId = nodeIdOf(node);
    const level = node.attrs?.level;
    if (nodeId === null || typeof level !== "number") return;
    entries.push({
      nodeId,
      level,
      title: collapseSpaces(docPlainTextOf(node)),
      path,
      topLevelIndex: path[0] ?? 0,
    });
  });
  return entries;
}

export type DocSection = {
  headingNodeId: string;
  level: number;
  title: string;
  startIndex: number;

  endIndex: number;
  blockNodeIds: readonly string[];
};

export function docSections(state: DocState): DocSection[] {
  const blocks = state.doc.content as unknown[];
  const sections: DocSection[] = [];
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
      title: collapseSpaces(docPlainTextOf(node)),
      startIndex: index,
      endIndex,
      blockNodeIds,
    });
  }
  return sections;
}

export function docSection(state: DocState, headingNodeId: string): DocSection | null {
  return docSections(state).find((section) => section.headingNodeId === headingNodeId) ?? null;
}

const sectionParentOf = (sections: readonly DocSection[], target: DocSection): DocSection | null => {
  let parent: DocSection | null = null;
  for (const candidate of sections) {
    if (candidate.startIndex >= target.startIndex) break;
    if (candidate.level < target.level && (parent === null || candidate.startIndex >= parent.startIndex))
      parent = candidate;
  }
  return parent;
};

const siblingSectionsOf = (sections: readonly DocSection[], target: DocSection): DocSection[] => {
  const parent = sectionParentOf(sections, target);
  return sections.filter((candidate) => {
    if (candidate.level !== target.level) return false;
    if (parent !== null && (candidate.startIndex <= parent.startIndex || candidate.startIndex >= parent.endIndex))
      return false;
    return sectionParentOf(sections, candidate)?.headingNodeId === parent?.headingNodeId;
  });
};

export function docSectionOrderAfterMove(
  state: DocState,
  headingNodeId: string,
  direction: "up" | "down",
): string[] | null {
  const blocks = state.doc.content as unknown[];
  const sections = docSections(state);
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

export function docSectionMoveOperations(
  state: DocState,
  headingNodeId: string,
  direction: "up" | "down",
): { ok: true; operations: DocTabOperation[] } | { ok: false; reason: string } {
  const target = docSectionOrderAfterMove(state, headingNodeId, direction);
  if (target === null) return { ok: false, reason: "section_boundary" };
  const current = (state.doc.content as unknown[]).map((block) => (isLooseNode(block) ? nodeIdOf(block) : null));
  if (current.some((id) => id === null)) return { ok: false, reason: "section_identity_missing" };
  const work = current as string[];
  const operations: DocTabOperation[] = [];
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

export type DocMoveSectionResult =
  | { ok: true; value: DocState; operations: DocTabOperation[]; movedNodeIds: readonly string[] }
  | { ok: false; reason: string };

export function moveDocSection(
  state: DocState,
  headingNodeId: string,
  direction: "up" | "down",
  options: { tabId?: string; anchors?: readonly DocAnchor[] } = {},
): DocMoveSectionResult {
  const planned = docSectionMoveOperations(state, headingNodeId, direction);
  if (!planned.ok) return planned;
  const applied = applyDocOperations(state, planned.operations, {
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    ...(options.anchors === undefined ? {} : { anchors: options.anchors }),
  });
  if (!applied.ok) return { ok: false, reason: applied.error.reason };
  const moved = docSection(state, headingNodeId)?.blockNodeIds ?? [];
  return { ok: true, value: applied.value.state, operations: planned.operations, movedNodeIds: moved };
}

export type DocHeadingTarget = {
  nodeId: string;
  level: number;
  title: string;
  tabId?: string;
};

export function docHeadingTargets(tabs: readonly { tabId: string; state: DocState }[]): Map<string, DocHeadingTarget> {
  const targets = new Map<string, DocHeadingTarget>();
  for (const tab of tabs) {
    for (const entry of docOutline(tab.state)) {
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

export type DocIndexEntry = DocHeadingTarget;

export type DocIndexScopeOptions = {
  tabId?: string;
  tabs?: readonly { tabId: string; state: DocState }[];
  allowedTabIds?: readonly string[];
};

const docScopeTabs = (
  state: DocState,
  options: DocIndexScopeOptions,
  behave: { includeSelectedWhenMissing: boolean },
): { tabId: string; state: DocState }[] => {
  const tabId = options.tabId ?? "main";
  const allowed = options.allowedTabIds === undefined ? null : new Set(options.allowedTabIds);
  const permitted = (id: string): boolean => allowed === null || allowed.has(id);
  const tabs: { tabId: string; state: DocState }[] = [];
  const supplied = options.tabs ?? [];
  if (supplied.length > 0) {
    const seen = new Set<string>();
    for (const tab of supplied) {
      if (!permitted(tab.tabId) || seen.has(tab.tabId)) continue;
      seen.add(tab.tabId);
      tabs.push({ tabId: tab.tabId, state: tab.tabId === tabId ? state : tab.state });
    }
    if (behave.includeSelectedWhenMissing && !seen.has(tabId) && permitted(tabId)) tabs.push({ tabId, state });
    return tabs;
  }
  if (permitted(tabId)) tabs.push({ tabId, state });
  return tabs;
};

export function docIndexEntries(
  state: DocState,
  config: DocIndexConfig,
  options: DocIndexScopeOptions = {},
): DocIndexEntry[] {
  const levels = new Set(config.levels);
  const tabId = options.tabId ?? "main";
  const tabs = docScopeTabs(state, options, { includeSelectedWhenMissing: true });
  const sources =
    config.scope === "document" ? tabs : tabs.some((tab) => tab.tabId === tabId) ? [{ tabId, state }] : [];
  const entries: DocIndexEntry[] = [];
  for (const source of sources) {
    for (const entry of docOutline(source.state)) {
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

export function docNodeOwnerMap(
  tabs: readonly { tabId: string; state: DocState }[],
  options: { allowedTabIds?: readonly string[] } = {},
): Map<string, string> {
  const allowed = options.allowedTabIds === undefined ? null : new Set(options.allowedTabIds);
  const owners = new Map<string, string>();
  const visit = (tabId: string, node: unknown): void => {
    if (!isLooseNode(node)) return;
    const id = nodeIdOf(node);
    if (id !== null) owners.set(id, tabId);
    if (Array.isArray(node.content)) for (const child of node.content) visit(tabId, child);
  };
  for (const tab of tabs) {
    if (allowed !== null && !allowed.has(tab.tabId)) continue;
    visit(tab.tabId, tab.state.doc);
  }
  return owners;
}

const NODE_LINK_HREF = /^#(n_[0-9a-f]{32})(?:$|[?#])/;

export function docScopedState(state: DocState, options: DocIndexScopeOptions = {}): DocState {
  const tabId = options.tabId ?? "main";
  const tabs = docScopeTabs(state, options, { includeSelectedWhenMissing: true });
  const allowedNodeIds = new Set<string>();
  const taken = new Set<string>();
  for (const tab of tabs) {
    for (const [nodeId] of docNodeOwnerMap([tab])) {
      allowedNodeIds.add(nodeId);
      taken.add(nodeId);
    }
  }
  for (const nodeId of docNodeOwnerMap([{ tabId, state }]).keys()) taken.add(nodeId);
  let mintCounter = 0;
  const mint = (): string => {
    for (;;) {
      const candidate = `n_${(mintCounter += 1).toString(16).padStart(32, "0")}`;
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
  };
  const entriesFor = (config: DocIndexConfig): DocIndexEntry[] =>
    docIndexEntries(state, config, {
      tabId,
      ...(tabs.length > 0 ? { tabs } : {}),
      ...(options.allowedTabIds === undefined ? {} : { allowedTabIds: options.allowedTabIds }),
    });
  const walk = (node: LooseNode): LooseNode => {
    if (node.type === "bulletList") {
      const config = indexConfigOf(node);
      if (config !== null) {
        return createDocIndexBlock({
          nodeId: nodeIdOf(node) ?? mint(),
          config,
          entries: entriesFor(config),
          mintNodeId: mint,
        });
      }
    }
    if (node.type === "internalRef") {
      const target = typeof node.attrs?.targetNodeId === "string" ? node.attrs.targetNodeId : "";
      if (!allowedNodeIds.has(target)) {
        const label =
          typeof node.attrs?.label === "string" && node.attrs.label.length > 0
            ? node.attrs.label
            : "Reference unavailable";
        return { type: "text", text: label };
      }
      return { ...node, attrs: { ...node.attrs } };
    }
    if (node.type === "text" && Array.isArray(node.marks)) {
      const marks = (node.marks as unknown[]).filter((mark) => {
        if (!isLooseNode(mark) || mark.type !== "link") return true;
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        const match = NODE_LINK_HREF.exec(href);
        return match === null || match[1] === undefined || allowedNodeIds.has(match[1]);
      });
      if (marks.length === 0) {
        const copy = { ...node };
        delete copy.marks;
        return copy;
      }
      return { ...node, marks };
    }
    if (!Array.isArray(node.content)) return node;
    return { ...node, content: node.content.map((child) => (isLooseNode(child) ? walk(child) : child)) };
  };
  const content = (state.doc.content as unknown[]).map((node) => (isLooseNode(node) ? walk(node) : node));
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { ...state.doc, content },
  });
  if (!validated.ok) throw new Error(`invalid scoped doc state: ${validated.error.reason}`);
  return validated.value;
}

export type DocIndexBlockInput = {
  nodeId: string;
  config: DocIndexConfig;
  entries: readonly DocIndexEntry[];
  mintNodeId: () => string;
};

export function createDocIndexBlock(input: DocIndexBlockInput): DocBulletListNode {
  const root: DocBulletListNode = {
    type: "bulletList",
    attrs: { nodeId: input.nodeId, index: { levels: [...input.config.levels], scope: input.config.scope } },
    content: [],
  };
  const stack: { level: number; item: DocListItemNode }[] = [];
  let currentList: DocBulletListNode = root;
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
        const nested: DocBulletListNode = {
          type: "bulletList",
          attrs: { nodeId: input.mintNodeId() },
          content: [],
        };
        parent.item.content.push(nested);
        currentList = nested;
      }
    }
    const ref: DocInlineNode = {
      type: "internalRef",
      attrs: { nodeId: input.mintNodeId(), targetNodeId: entry.nodeId, label: entry.title },
    };
    const paragraph: DocParagraphNode = {
      type: "paragraph",
      attrs: { nodeId: input.mintNodeId() },
      content: [ref],
    };
    const item: DocListItemNode = {
      type: "listItem",
      attrs: { nodeId: input.mintNodeId() },
      content: [paragraph],
    };
    currentList.content.push(item);
    stack.push({ level: entry.level, item });
  }
  if (root.content.length === 0) {
    const placeholder: DocListItemNode = {
      type: "listItem",
      attrs: { nodeId: input.mintNodeId() },
      content: [{ type: "paragraph", attrs: { nodeId: input.mintNodeId() }, content: [] }],
    };
    root.content.push(placeholder);
  }
  return root;
}

export function indexConfigOf(node: unknown): DocIndexConfig | null {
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

export type DocInternalRefState = {
  nodeId: string;
  targetNodeId: string;
  label: string;
  tabId: string;
  state: "resolved" | "missing" | "out-of-scope";
  targetTabId?: string;
  targetTitle?: string;
};

export function docInternalRefStates(
  tabs: readonly { tabId: string; state: DocState }[],
  options: { allowedTabIds?: readonly string[] } = {},
): DocInternalRefState[] {
  const targets = docHeadingTargets(tabs);
  const allowed = options.allowedTabIds === undefined ? null : new Set(options.allowedTabIds);
  const results: DocInternalRefState[] = [];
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

export type DocSearchMatch = {
  tabId?: string;
  blockNodeId: string;
  blockType: string;
  start: number;
  end: number;
  text: string;
  locked: boolean;
};

export type DocSearchOptions = {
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

export function searchDoc(state: DocState, query: string, options: DocSearchOptions = {}): DocSearchMatch[] {
  if (query === "") return [];
  const caseSensitive = options.caseSensitive === true;
  const locked = lockedSetOf(options.lockedNodeIds);
  const matches: DocSearchMatch[] = [];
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

export type DocReplaceInput = {
  query: string;
  replacement: string;
  caseSensitive?: boolean;
  lockedNodeIds?: readonly string[];
};

export type DocReplaceValue = {
  state: DocState;
  replacements: number;
  skippedLocked: number;
  affectedNodeIds: readonly string[];
};

export type DocReplaceResult = { ok: true; value: DocReplaceValue } | { ok: false; reason: string };

type TextRange = { start: number; end: number };

const replaceInTextRuns = (
  inlines: readonly unknown[],
  query: string | TextRange,
  replacement: string,
  caseSensitive = false,
): { content: unknown[]; count: number } => {
  const ranges = typeof query === "string" ? findRanges(inlineTextOf(inlines), query, caseSensitive) : [query];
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

export function replaceAllDoc(state: DocState, input: DocReplaceInput): DocReplaceResult {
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
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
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

export type DocReplaceMatchInput = {
  blockNodeId: string;
  start: number;
  end: number;
  replacement: string;
  lockedNodeIds?: readonly string[];
};

export function replaceDocMatch(state: DocState, input: DocReplaceMatchInput): DocReplaceResult {
  if (input.blockNodeId === "" || input.end <= input.start || input.start < 0)
    return { ok: false, reason: "invalid_match" };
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
        if (id !== input.blockNodeId) {
          out.push(node);
          continue;
        }
        const text = inlineTextOf(node.content);
        if (input.end > text.length || text.slice(input.start, input.end).includes("\uFFFC")) {
          out.push(node);
          continue;
        }
        if (nodeLocked) {
          skippedLocked += 1;
          out.push(node);
          continue;
        }
        const replaced = replaceInTextRuns(node.content, { start: input.start, end: input.end }, input.replacement);
        if (replaced.count === 0) {
          out.push(node);
          continue;
        }
        replacements += replaced.count;
        affected.add(input.blockNodeId);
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
  if (replacements === 0) return { ok: true, value: { state, replacements: 0, skippedLocked, affectedNodeIds: [] } };
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { type: "doc", attrs: { schemaVersion: DOC_SCHEMA_VERSION }, content },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  return {
    ok: true,
    value: { state: validated.value, replacements, skippedLocked, affectedNodeIds: [...affected] },
  };
}

export type DocTabSearchReplace = {
  tabId: string;
  state: DocState;
  lockedNodeIds?: readonly string[];
};

export type DocTabsReplaceValue = {
  tabs: { tabId: string; state: DocState; changed: boolean; replacements: number }[];
  replacements: number;
  skippedLocked: number;
  affectedTabIds: readonly string[];
};

export type DocTabsReplaceResult = { ok: true; value: DocTabsReplaceValue } | { ok: false; reason: string };

export function replaceAllDocTabs(
  tabs: readonly DocTabSearchReplace[],
  input: Omit<DocReplaceInput, "lockedNodeIds">,
): DocTabsReplaceResult {
  if (input.query === "") return { ok: false, reason: "empty_query" };
  const nextTabs: DocTabsReplaceValue["tabs"] = [];
  let replacements = 0;
  let skippedLocked = 0;
  const affected: string[] = [];
  for (const tab of tabs) {
    const result = replaceAllDoc(tab.state, {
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

export function cloneDocWithFreshIds(
  state: DocState,
  mintNodeId: () => string,
): { ok: true; value: DocState } | { ok: false; reason: string } {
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
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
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

export type DocIndexConfigResult = { ok: true; value: DocState } | { ok: false; reason: string };

const stateNodeIdSetOf = (state: DocState): Set<string> => {
  const ids = new Set<string>();
  const visit = (node: unknown): void => {
    if (!isLooseNode(node)) return;
    if (node.attrs !== undefined && typeof node.attrs.nodeId === "string") ids.add(node.attrs.nodeId);
    if (!Array.isArray(node.content)) return;
    for (const child of node.content) visit(child);
  };
  visit(state.doc as unknown);
  return ids;
};

export function setDocIndexConfig(
  state: DocState,
  nodeId: string,
  config: DocIndexConfig,
  options: DocIndexScopeOptions = {},
): DocIndexConfigResult {
  const levels = [...new Set(config.levels)]
    .filter((level) => Number.isInteger(level) && level >= 1 && level <= 6)
    .sort((a, b) => a - b);
  if (levels.length === 0) return { ok: false, reason: "empty_levels" };
  let found = false;
  const content = state.doc.content.map((block) => {
    if (!isLooseNode(block) || nodeIdOf(block) !== nodeId) return block;
    if (indexConfigOf(block) === null) return block;
    found = true;
    return { ...block, attrs: { ...block.attrs, index: { levels, scope: config.scope } } };
  });
  if (!found) return { ok: false, reason: "index_not_found" };
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { ...state.doc, content },
  });
  if (!validated.ok) return { ok: false, reason: validated.error.reason };
  const refreshed = refreshDocIndexBlocks(validated.value, options);
  if ("error" in refreshed) return { ok: false, reason: refreshed.error };
  return { ok: true, value: refreshed.value };
}

export function refreshDocIndexBlocks(
  state: DocState,
  options: DocIndexScopeOptions = {},
): { value: DocState; changed: boolean } | { error: string } {
  let changed = false;
  const refreshBlock = (block: DocBlockNode): DocBlockNode => {
    if (!isLooseNode(block) || block.type !== "bulletList") return block;
    const config = indexConfigOf(block);
    if (config === null) return block;
    const entries = docIndexEntries(state, config, options);
    if (materializedIndexSignature(block) === indexSignature(entries)) return block;
    const taken = stateNodeIdSetOf(state);
    const ownId = nodeIdOf(block);
    const mint = (): string => {
      let candidate = mintLocalId();
      while (taken.has(candidate)) candidate = mintLocalId();
      taken.add(candidate);
      return candidate;
    };
    const rebuilt = createDocIndexBlock({ nodeId: ownId ?? mint(), config, entries, mintNodeId: mint });
    changed = true;
    return rebuilt;
  };
  const content = state.doc.content.map((block) => refreshBlock(block));
  if (!changed) return { value: state, changed: false };
  const validated = validateDocState({
    formatVersion: DOC_FORMAT_VERSION,
    kind: DOC_KIND,
    doc: { ...state.doc, content },
  });
  if (!validated.ok) return { error: validated.error.reason };
  return { value: validated.value, changed: true };
}
