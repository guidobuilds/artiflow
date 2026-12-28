import { DOC_MARK_TYPES, type DocInlineNode, type DocMark, type DocTextNode } from "./doc.ts";
import type { DocTextBlockNode } from "./doc-operations-types.ts";
import { isPlainObject } from "./doc-nodes.ts";
import { cloneJson, fail, isTextBoundary, isTextBlockNode, textOfInlineContent } from "./doc-operations-tree.ts";

const projectionLengthOfChild = (child: DocInlineNode): number => {
  if (child.type === "text") return child.text.length;
  return 1;
};

const isObjectChild = (child: DocInlineNode): boolean => child.type !== "text";

const assertRange = (
  content: readonly DocInlineNode[],
  start: number,
  end: number,
  options: { allowEmpty: boolean },
): { text: string; total: number } => {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < 0) {
    return fail({ reason: "invalid_range", pointer: "/start", detail: { start, end } });
  }
  if (start > end || (options.allowEmpty ? start > end : start >= end)) {
    return fail({ reason: "invalid_range", pointer: "/start", detail: { start, end } });
  }
  const text = textOfInlineContent(content);
  if (end > text.length) {
    return fail({
      reason: "invalid_range",
      pointer: "/end",
      detail: { start, end, textLength: text.length },
    });
  }
  if (!isTextBoundary(text, start) || !isTextBoundary(text, end)) {
    return fail({
      reason: "invalid_unicode_split",
      pointer: "/start",
      detail: { start, end },
    });
  }
  let position = 0;
  for (const child of content) {
    const length = projectionLengthOfChild(child);
    if (isObjectChild(child)) {
      if (start < position + length && end > position) {
        return fail({
          reason: "range_hits_object",
          pointer: "/start",
          detail: { start, end, objectStart: position, objectEnd: position + length },
        });
      }
    }
    position += length;
  }
  return { text, total: position };
};

const textNodeWith = (text: string, marks: DocMark[] | undefined): DocTextNode => {
  if (marks === undefined || marks.length === 0) return { type: "text", text };
  return { type: "text", text, marks: cloneJson(marks) };
};

export const rewriteInlineRange = (
  content: readonly DocInlineNode[],
  start: number,
  end: number,
  replacement: readonly DocInlineNode[],
): { content: DocInlineNode[]; delta: number; text: string } => {
  const before = assertRange(content, start, end, { allowEmpty: true });
  const out: DocInlineNode[] = [];
  let inserted = false;
  const emitReplacement = (): void => {
    if (inserted) return;
    inserted = true;
    for (const node of replacement) out.push(cloneJson(node));
  };
  let position = 0;
  for (const child of content) {
    const length = projectionLengthOfChild(child);
    const childStart = position;
    const childEnd = position + length;
    if (child.type === "text") {
      if (childEnd <= start) {
        out.push(child);
      } else if (childStart >= end) {
        if (!inserted) emitReplacement();
        out.push(child);
      } else {
        if (childStart < start) {
          const prefix = child.text.slice(0, start - childStart);
          if (prefix.length > 0) out.push(textNodeWith(prefix, child.marks));
          if (!inserted) emitReplacement();
        } else if (!inserted) {
          emitReplacement();
        }
        if (childEnd > end) {
          const suffix = child.text.slice(end - childStart);
          if (suffix.length > 0) out.push(textNodeWith(suffix, child.marks));
        }
      }
    } else {
      if (childEnd <= start) out.push(child);
      else if (childStart >= end) {
        if (!inserted) emitReplacement();
        out.push(child);
      } else {
        return fail({
          reason: "range_hits_object",
          pointer: "/start",
          detail: { start, end, objectStart: childStart, objectEnd: childEnd },
        });
      }
    }
    position = childEnd;
  }
  if (!inserted) emitReplacement();
  const nextText = textOfInlineContent(out);
  return { content: out, delta: nextText.length - before.total, text: nextText };
};

const applyMarkMode = (
  existing: DocMark[] | undefined,
  mode: "set" | "add" | "remove",
  marks: readonly DocMark[],
  pointerBase: string,
): DocMark[] | undefined => {
  if (mode === "set") return marks.length === 0 ? undefined : cloneJson([...marks]);
  if (mode === "remove") {
    const removeTypes = new Set(marks.map((mark) => mark.type));
    const remaining = (existing ?? []).filter((mark) => !removeTypes.has(mark.type));
    return remaining.length === 0 ? undefined : remaining;
  }
  const byType = new Map<string, DocMark>();
  for (const mark of existing ?? []) byType.set(mark.type, mark);
  for (const mark of marks) byType.set(mark.type, cloneJson(mark));
  const sorted: DocMark[] = [];
  for (const type of DOC_MARK_TYPES) {
    const mark = byType.get(type);
    if (mark !== undefined) sorted.push(mark);
  }
  if (sorted.length !== byType.size) {
    return fail({
      reason: "invalid_mark",
      pointer: pointerBase,
      expected: DOC_MARK_TYPES.join("|"),
    });
  }
  return sorted.length === 0 ? undefined : sorted;
};

export const formatInlineRange = (
  content: readonly DocInlineNode[],
  start: number,
  end: number,
  mode: "set" | "add" | "remove",
  marks: readonly DocMark[],
): DocInlineNode[] => {
  if (mode !== "set" && mode !== "add" && mode !== "remove") {
    return fail({ reason: "invalid_arguments", pointer: "/mode", expected: "set, add or remove" });
  }
  if (!Array.isArray(marks)) {
    return fail({ reason: "invalid_mark", pointer: "/marks", expected: "array of marks" });
  }
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index];
    if (
      !isPlainObject(mark) ||
      typeof mark.type !== "string" ||
      !(DOC_MARK_TYPES as readonly string[]).includes(mark.type)
    ) {
      return fail({
        reason: "invalid_mark",
        pointer: `/marks/${index}/type`,
        expected: DOC_MARK_TYPES.join("|"),
      });
    }
  }
  assertRange(content, start, end, { allowEmpty: false });
  const out: DocInlineNode[] = [];
  let position = 0;
  for (const child of content) {
    const length = projectionLengthOfChild(child);
    const childStart = position;
    const childEnd = position + length;
    if (child.type === "text") {
      if (childEnd <= start || childStart >= end) {
        out.push(child);
      } else {
        if (childStart < start) {
          const prefix = child.text.slice(0, start - childStart);
          if (prefix.length > 0) out.push(textNodeWith(prefix, child.marks));
        }
        const innerStart = Math.max(start, childStart);
        const innerEnd = Math.min(end, childEnd);
        const inner = child.text.slice(innerStart - childStart, innerEnd - childStart);
        if (inner.length > 0) {
          const nextMarks = applyMarkMode(child.marks, mode, marks, "/marks");
          out.push(textNodeWith(inner, nextMarks));
        }
        if (childEnd > end) {
          const suffix = child.text.slice(end - childStart);
          if (suffix.length > 0) out.push(textNodeWith(suffix, child.marks));
        }
      }
    } else {
      if (childEnd <= start || childStart >= end) out.push(child);
      else {
        return fail({
          reason: "range_hits_object",
          pointer: "/start",
          detail: { start, end, objectStart: childStart, objectEnd: childEnd },
        });
      }
    }
    position = childEnd;
  }
  return out;
};

export const splitInlineBlock = (
  node: DocTextBlockNode,
  childIndex: number,
  offset: number | undefined,
): { left: DocInlineNode[]; right: DocInlineNode[]; splitOffset: number } => {
  if (!isTextBlockNode(node)) {
    return fail({ reason: "invalid_arguments", pointer: "/target", expected: "paragraph or heading" });
  }
  const content = (node.content ?? []) as DocInlineNode[];
  if (!Number.isSafeInteger(childIndex) || childIndex < 0 || childIndex > content.length) {
    return fail({
      reason: "position_out_of_bounds",
      pointer: "/at/childIndex",
      detail: { childIndex, length: content.length },
    });
  }
  if (offset !== undefined) {
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return fail({ reason: "invalid_arguments", pointer: "/at/offset", expected: "non-negative integer" });
    }
    if (childIndex >= content.length) {
      return fail({
        reason: "invalid_arguments",
        pointer: "/at/offset",
        detail: { childIndex, length: content.length },
      });
    }
    const child = content[childIndex] as DocInlineNode;
    if (child.type !== "text") {
      return fail({
        reason: "invalid_arguments",
        pointer: "/at/offset",
        expected: "text child",
        detail: { childType: child.type },
      });
    }
    if (offset > child.text.length) {
      return fail({
        reason: "position_out_of_bounds",
        pointer: "/at/offset",
        detail: { offset, textLength: child.text.length },
      });
    }
    if (!isTextBoundary(child.text, offset)) {
      return fail({ reason: "invalid_unicode_split", pointer: "/at/offset", detail: { offset } });
    }
  }
  const left: DocInlineNode[] = [];
  const right: DocInlineNode[] = [];
  for (let index = 0; index < content.length; index += 1) {
    const child = content[index] as DocInlineNode;
    if (index < childIndex) {
      left.push(child);
      continue;
    }
    if (index > childIndex) {
      right.push(child);
      continue;
    }
    if (offset === undefined || offset === 0) {
      right.push(child);
      continue;
    }
    if (child.type !== "text") {
      return fail({ reason: "invalid_arguments", pointer: "/at/offset", expected: "text child" });
    }
    if (offset >= child.text.length) {
      left.push(child);
      continue;
    }
    left.push(textNodeWith(child.text.slice(0, offset), child.marks));
    right.push(textNodeWith(child.text.slice(offset), child.marks));
  }
  return { left, right, splitOffset: textOfInlineContent(left).length };
};
