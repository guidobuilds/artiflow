import { MAX_DOC_READ_BYTES, type DocReadToolInput } from "@artiflow/contracts/doc-operations";
import { DOC_FORMAT_VERSION, DOC_SCHEMA_VERSION, docDigest, type DocState } from "@artiflow/domain/doc";
import { projectMarkdown } from "@artiflow/domain/doc-markdown";
import { buildStructuredDoc } from "@artiflow/domain/doc-readers";
import { versionStateOf, type VersionState } from "@artiflow/domain/version-state";

import type { DocReadOutcome, DocRefusalBody, DocToolCaller } from "@artiflow/domain/doc-handlers";
import type { DocDraftView, DocReadPorts } from "./port.ts";
import { failureRefusal } from "./refusals.ts";
import {
  NODE_ID_PATTERN,
  attrsOf,
  clone,
  flattenState,
  guardOf,
  nodeIdOfRecord,
  nodeListOf,
  type DocFlatEntry,
} from "./state-nodes.ts";

const sectionBlocks = (
  state: DocState,
  section: string,
):
  | { ok: true; blocks: readonly unknown[]; start: number; end: number; label: string }
  | { ok: false; refusal: DocRefusalBody } => {
  const content = nodeListOf(state.doc.content);
  const topLevel = content.map((node, index) => ({ node, index }));
  const headings = topLevel
    .filter(({ node }) => node.type === "heading")
    .map(({ node, index }) => ({
      index,
      nodeId: nodeIdOfRecord(node),
      level: typeof attrsOf(node).level === "number" ? (attrsOf(node).level as number) : 1,
      title: buildStructuredDoc(state).byNodeId.get(nodeIdOfRecord(node) ?? "")?.plainText ?? "",
    }));
  const direct = topLevel.find(({ node }) => nodeIdOfRecord(node) === section);
  if (direct !== undefined && !section.startsWith("n_")) {
    return { ok: true, blocks: [direct.node], start: direct.index, end: direct.index + 1, label: section };
  }
  if (section.startsWith("n_")) {
    const found = topLevel.find(({ node }) => nodeIdOfRecord(node) === section);
    if (found === undefined) return { ok: false, refusal: { error: "not_found", message: "unknown_section", section } };
    if (found.node.type !== "heading")
      return { ok: true, blocks: [found.node], start: found.index, end: found.index + 1, label: section };
    const level = typeof attrsOf(found.node).level === "number" ? (attrsOf(found.node).level as number) : 1;
    let end = found.index + 1;
    while (end < content.length) {
      const candidate = content[end] as Record<string, unknown>;
      if (candidate.type === "heading") {
        const candidateLevel = typeof attrsOf(candidate).level === "number" ? (attrsOf(candidate).level as number) : 1;
        if (candidateLevel <= level) break;
      }
      end += 1;
    }
    return { ok: true, blocks: content.slice(found.index, end), start: found.index, end, label: section };
  }
  const needle = section.trim().toLowerCase();
  const match = headings.find((heading) => heading.title.trim().toLowerCase() === needle);
  if (match === undefined)
    return {
      ok: false,
      refusal: {
        error: "not_found",
        message: "unknown_section",
        section,
        headings: headings.slice(0, 50).map((heading) => ({
          nodeId: heading.nodeId,
          level: heading.level,
          title: heading.title.slice(0, 160),
        })),
      },
    };
  let end = match.index + 1;
  while (end < content.length) {
    const candidate = content[end] as Record<string, unknown>;
    if (candidate.type === "heading") {
      const candidateLevel = typeof attrsOf(candidate).level === "number" ? (attrsOf(candidate).level as number) : 1;
      if (candidateLevel <= match.level) break;
    }
    end += 1;
  }
  return { ok: true, blocks: content.slice(match.index, end), start: match.index, end, label: section };
};

const entryProjection = (
  entry: DocFlatEntry,
  state: DocState,
  structured: ReturnType<typeof buildStructuredDoc>,
  includeGuards: boolean,
  includeAttrs: boolean,
): Record<string, unknown> => {
  const node = entry.node;
  const attrs = attrsOf(node);
  const marks = Array.isArray(node.marks) ? node.marks : [];
  const plainText = entry.nodeId === null ? undefined : structured.byNodeId.get(entry.nodeId)?.plainText;
  const guard = includeGuards && entry.nodeId !== null ? guardOf(state, entry.nodeId) : null;
  return {
    nodeId: entry.nodeId,
    type: entry.type,
    ordinal: entry.ordinal,
    pointer: entry.pointer,
    parentNodeId: entry.parentNodeId,
    depth: entry.depth,
    childCount: entry.childCount,
    ...(includeAttrs && Object.keys(attrs).length > 0 ? { attrs: clone(attrs) } : {}),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(marks.length > 0 ? { marks: clone(marks) } : {}),
    ...(plainText === undefined ? {} : { plainText }),
    ...(guard === null ? {} : { guard }),
  };
};

const addVersion = (draft: DocDraftView): VersionState =>
  versionStateOf({
    content: "draft",
    draftSeq: draft.seq,
    publishedSeq: draft.publishedSeq,
    revisionId: draft.revisionId,
  });

const pageOf = <T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { page: T[]; truncated: boolean; nextOffset?: number } => {
  const page = items.slice(offset, offset + limit);
  const next = offset + page.length;
  return {
    page,
    truncated: next < items.length,
    ...(next < items.length ? { nextOffset: next } : {}),
  };
};

export async function docReadOf(
  ports: DocReadPorts,
  input: DocReadToolInput & { caller: DocToolCaller },
): Promise<DocReadOutcome> {
  const tabId = input.tabId ?? "main";
  if (input.mode === "markdown" && input.nodeIds !== undefined)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "node_ids_not_supported_in_markdown",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.mode === "markdown" && (input.offset !== undefined || input.limit !== undefined))
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "pagination_not_supported_in_markdown",
        artifactId: input.artifactId,
        tabId,
      },
    };
  if (input.mode === "outline" && input.nodeIds !== undefined)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "node_ids_not_supported_in_outline",
        artifactId: input.artifactId,
        tabId,
      },
    };
  const selectedSources = [input.nodeIds, input.section, input.range].filter((value) => value !== undefined).length;
  if (selectedSources > 1)
    return {
      ok: false,
      refusal: {
        error: "validation",
        message: "read_source_is_exclusive",
        artifactId: input.artifactId,
        tabId,
      },
    };
  const draft = await ports.readDraft({
    artifactId: input.artifactId,
    ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
    caller: input.caller,
  });
  if (!draft.ok) return { ok: false, refusal: failureRefusal(draft, input.artifactId, tabId) };
  const state = draft.value.state;
  const digest = docDigest(state);
  const versionState = addVersion(draft.value);
  const mode = input.mode ?? "outline";
  const content = nodeListOf(state.doc.content);
  const structured = buildStructuredDoc(state);
  const includeGuards = input.includeGuards ?? true;
  const includeAttrs = input.includeAttrs ?? true;

  if (mode === "markdown") {
    let blocks: readonly unknown[] = content;
    if (input.section !== undefined) {
      const selected = sectionBlocks(state, input.section);
      if (!selected.ok) return { ok: false, refusal: { ...selected.refusal, artifactId: input.artifactId, tabId } };
      blocks = selected.blocks;
    } else if (input.range !== undefined) {
      const { start, end } = input.range;
      if (start >= end || start < 0 || end > content.length)
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "range_out_of_bounds",
            artifactId: input.artifactId,
            tabId,
            start,
            end,
            totalTopLevel: content.length,
          },
        };
      blocks = content.slice(start, end);
    }
    const projected = projectMarkdown({
      ...state,
      doc: { ...state.doc, content: blocks as DocState["doc"]["content"] },
    });
    const observedBytes = new TextEncoder().encode(projected.markdown).length;
    if (observedBytes > MAX_DOC_READ_BYTES)
      return {
        ok: false,
        refusal: {
          error: "too_large",
          message: "read_window_exceeds_the_byte_cap",
          artifactId: input.artifactId,
          tabId,
          maxBytes: MAX_DOC_READ_BYTES,
          observedBytes,
        },
      };
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_FORMAT_VERSION,
        schemaVersion: DOC_SCHEMA_VERSION,
        seq: draft.value.seq,
        digest,
        versionState,
        mode,
        totalNodes: flattenState(state).length,
        blockCount: content.length,
        selectedBlockCount: blocks.length,
        markdown: projected.markdown,
        losses: projected.losses,
      },
    };
  }

  if (mode === "outline") {
    let indices = content.map((_, index) => index);
    if (input.section !== undefined) {
      const selected = sectionBlocks(state, input.section);
      if (!selected.ok) return { ok: false, refusal: { ...selected.refusal, artifactId: input.artifactId, tabId } };
      indices = content.map((_, index) => index).slice(selected.start, selected.end);
    } else if (input.range !== undefined) {
      const { start, end } = input.range;
      if (start >= end || start < 0 || end > content.length)
        return {
          ok: false,
          refusal: {
            error: "validation",
            message: "range_out_of_bounds",
            artifactId: input.artifactId,
            tabId,
            start,
            end,
            totalTopLevel: content.length,
          },
        };
      indices = indices.slice(start, end);
    }
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 20;
    const page = pageOf(indices, offset, limit);
    const blocks = page.page.map((index) => {
      const node = content[index] as Record<string, unknown>;
      const nodeId = nodeIdOfRecord(node);
      const structuredEntry = nodeId === null ? undefined : structured.byNodeId.get(nodeId);
      const guard = includeGuards && nodeId !== null ? guardOf(state, nodeId) : null;
      const level = node.type === "heading" ? attrsOf(node).level : undefined;
      return {
        index,
        nodeId,
        type: typeof node.type === "string" ? node.type : "",
        ordinal: structuredEntry?.ordinal ?? index + 1,
        pointer: `/doc/content/${index}`,
        ...(typeof level === "number" ? { level } : {}),
        textPreview: (structuredEntry?.plainText ?? "").slice(0, 160),
        childCount: Array.isArray(node.content) ? node.content.length : 0,
        ...(guard === null ? {} : { guard }),
      };
    });
    const observedBytes = new TextEncoder().encode(JSON.stringify(blocks)).length;
    if (observedBytes > MAX_DOC_READ_BYTES)
      return {
        ok: false,
        refusal: {
          error: "too_large",
          message: "read_window_exceeds_the_byte_cap",
          artifactId: input.artifactId,
          tabId,
          maxBytes: MAX_DOC_READ_BYTES,
          observedBytes,
        },
      };
    return {
      ok: true,
      value: {
        artifactId: input.artifactId,
        tabId,
        formatVersion: DOC_FORMAT_VERSION,
        schemaVersion: DOC_SCHEMA_VERSION,
        seq: draft.value.seq,
        digest,
        versionState,
        mode,
        totalNodes: flattenState(state).length,
        blockCount: content.length,
        offset,
        limit,
        truncated: page.truncated,
        ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
        blocks,
      },
    };
  }

  const flat = flattenState(state);
  const byNodeId = new Map<string, number>();
  for (const [index, entry] of flat.entries()) if (entry.nodeId !== null) byNodeId.set(entry.nodeId, index);
  let selected = flat;
  let selector: Record<string, unknown> = { kind: "all" };
  if (input.nodeIds !== undefined) {
    const seen = new Set<number>();
    const picked: DocFlatEntry[] = [];
    for (const rawId of input.nodeIds) {
      const rootIndex = NODE_ID_PATTERN.test(rawId) ? byNodeId.get(rawId) : undefined;
      if (rootIndex === undefined)
        return {
          ok: false,
          refusal: {
            error: "not_found",
            message: "node_not_found",
            artifactId: input.artifactId,
            tabId,
            nodeId: rawId,
          },
        };
      const rootDepth = (flat[rootIndex] as DocFlatEntry).depth;
      let index = rootIndex;
      while (index < flat.length) {
        const entry = flat[index] as DocFlatEntry;
        if (index > rootIndex && entry.depth <= rootDepth) break;
        if (!seen.has(index)) {
          seen.add(index);
          picked.push(entry);
        }
        index += 1;
      }
    }
    selected = picked;
    selector = { kind: "node_ids", nodeIds: [...input.nodeIds] };
  } else if (input.section !== undefined) {
    const section = sectionBlocks(state, input.section);
    if (!section.ok) return { ok: false, refusal: { ...section.refusal, artifactId: input.artifactId, tabId } };
    selected = flat.filter(
      (entry) =>
        entry.topLevelIndex !== null && entry.topLevelIndex >= section.start && entry.topLevelIndex < section.end,
    );
    selector = { kind: "section", section: input.section, start: section.start, end: section.end };
  } else if (input.range !== undefined) {
    const { start, end } = input.range;
    if (start >= end || start < 0 || end > flat.length)
      return {
        ok: false,
        refusal: {
          error: "validation",
          message: "range_out_of_bounds",
          artifactId: input.artifactId,
          tabId,
          start,
          end,
          totalNodes: flat.length,
        },
      };
    selected = flat.slice(start, end);
    selector = { kind: "range", start, end };
  }
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 20;
  const page = pageOf(selected, offset, limit);
  const entries = page.page.map((entry) => entryProjection(entry, state, structured, includeGuards, includeAttrs));
  const observedBytes = new TextEncoder().encode(JSON.stringify(entries)).length;
  if (observedBytes > MAX_DOC_READ_BYTES)
    return {
      ok: false,
      refusal: {
        error: "too_large",
        message: "read_window_exceeds_the_byte_cap",
        artifactId: input.artifactId,
        tabId,
        maxBytes: MAX_DOC_READ_BYTES,
        observedBytes,
      },
    };
  return {
    ok: true,
    value: {
      artifactId: input.artifactId,
      tabId,
      formatVersion: DOC_FORMAT_VERSION,
      schemaVersion: DOC_SCHEMA_VERSION,
      seq: draft.value.seq,
      digest,
      versionState,
      mode,
      selector,
      totalNodes: flat.length,
      matchCount: selected.length,
      offset,
      limit,
      truncated: page.truncated,
      ...(page.nextOffset === undefined ? {} : { nextOffset: page.nextOffset }),
      entries,
    },
  };
}
