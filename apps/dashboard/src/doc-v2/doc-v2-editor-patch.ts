import type { Editor } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { canonicalJsonValue, type DocV2State } from "@artiflow/domain/doc-v2";
import { docV2StateToEditorJson, type EditorJsonNode } from "@artiflow/domain/doc-v2-editor";

type PatchAction =
  | { kind: "replace"; from: number; to: number; content: PMNode | PMNode[] }
  | { kind: "attrs"; from: number; attrs: Record<string, unknown> };

type InlineUnit = { key: string; size: number };

const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const graphemes = (text: string): string[] =>
  graphemeSegmenter !== null ? [...graphemeSegmenter.segment(text)].map((entry) => entry.segment) : [...text];

const pmNodeToJson = (node: PMNode): Record<string, unknown> => ({
  type: node.type.name,
  attrs: node.attrs,
  ...(node.isText ? { text: node.text ?? "" } : {}),
  ...(node.isLeaf ? {} : { content: node.content.content.map((child) => pmNodeToJson(child)) }),
});

const targetNodeFromJson = (editor: Editor, json: EditorJsonNode): PMNode => editor.schema.nodeFromJSON(json);

const attrsMatch = (current: PMNode, target: Record<string, unknown> | undefined): boolean => {
  const wanted = target ?? {};
  const keys = new Set([...Object.keys(current.attrs), ...Object.keys(wanted)]);
  for (const key of keys) {
    const left = current.attrs[key] ?? null;
    const right = wanted[key] ?? null;
    if (canonicalJsonValue(left) !== canonicalJsonValue(right)) return false;
  }
  return true;
};

const inlineUnits = (fragment: PMNode["content"]): InlineUnit[] => {
  const units: InlineUnit[] = [];
  fragment.forEach((node) => {
    if (node.isText) {
      const marks = node.marks
        .map((mark) => ({ type: mark.type.name, attrs: mark.attrs }))
        .sort((left, right) => left.type.localeCompare(right.type));
      const marksKey = canonicalJsonValue(marks);
      for (const grapheme of graphemes(node.text ?? "")) {
        units.push({ key: `t:${marksKey}:${grapheme}`, size: grapheme.length });
      }
      return;
    }
    units.push({ key: `n:${canonicalJsonValue(pmNodeToJson(node))}`, size: node.nodeSize });
  });
  return units;
};

const collectInlineAction = (actions: PatchAction[], contentStart: number, current: PMNode, target: PMNode): void => {
  const currentUnits = inlineUnits(current.content);
  const targetUnits = inlineUnits(target.content);
  let prefix = 0;
  while (
    prefix < Math.min(currentUnits.length, targetUnits.length) &&
    currentUnits[prefix]?.key === targetUnits[prefix]?.key
  ) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = Math.min(currentUnits.length, targetUnits.length) - prefix;
  while (
    suffix < maxSuffix &&
    currentUnits[currentUnits.length - 1 - suffix]?.key === targetUnits[targetUnits.length - 1 - suffix]?.key
  ) {
    suffix += 1;
  }
  const prefixSize = currentUnits.slice(0, prefix).reduce((sum, unit) => sum + unit.size, 0);
  const removeSize = currentUnits.slice(prefix, currentUnits.length - suffix).reduce((sum, unit) => sum + unit.size, 0);
  const targetPrefixSize = targetUnits.slice(0, prefix).reduce((sum, unit) => sum + unit.size, 0);
  const targetSuffixSize = targetUnits.slice(targetUnits.length - suffix).reduce((sum, unit) => sum + unit.size, 0);
  const total = current.content.size;
  const targetTotal = target.content.size;
  if (prefixSize >= total && targetPrefixSize >= targetTotal) return;
  if (removeSize === 0 && targetTotal - targetPrefixSize - targetSuffixSize === 0) return;
  const replacement = target.content.cut(targetPrefixSize, targetTotal - targetSuffixSize);
  const content: PMNode[] = [];
  replacement.forEach((node) => content.push(node));
  if (content.length === 0) {
    actions.push({
      kind: "replace",
      from: contentStart + prefixSize,
      to: contentStart + prefixSize + removeSize,
      content: [],
    });
    return;
  }
  actions.push({
    kind: "replace",
    from: contentStart + prefixSize,
    to: contentStart + prefixSize + removeSize,
    content,
  });
};

const childEntries = (parent: PMNode): { node: PMNode; pos: number; id: string | null }[] => {
  const entries: { node: PMNode; pos: number; id: string | null }[] = [];
  let pos = 0;
  parent.content.forEach((node) => {
    const id = typeof node.attrs.nodeId === "string" ? node.attrs.nodeId : null;
    entries.push({ node, pos, id });
    pos += node.nodeSize;
  });
  return entries;
};

const sameAttrs = (current: PMNode, target: PMNode): boolean =>
  attrsMatch(current, target.attrs as Record<string, unknown>);

const collectNodeActions = (actions: PatchAction[], current: PMNode, target: PMNode, nodePos: number): void => {
  if (current.type.name !== target.type.name) {
    actions.push({ kind: "replace", from: nodePos, to: nodePos + current.nodeSize, content: target });
    return;
  }
  if (current.isLeaf) {
    if (!sameAttrs(current, target)) {
      actions.push({ kind: "replace", from: nodePos, to: nodePos + current.nodeSize, content: target });
    }
    return;
  }
  if (current.type.name === "paragraph" || current.type.name === "heading") {
    if (!sameAttrs(current, target))
      actions.push({ kind: "attrs", from: nodePos, attrs: target.attrs as Record<string, unknown> });
    collectInlineAction(actions, nodePos + 1, current, target);
    return;
  }
  if (current.type.name === "codeBlock") {
    if (!sameAttrs(current, target))
      actions.push({ kind: "attrs", from: nodePos, attrs: target.attrs as Record<string, unknown> });
    collectInlineAction(actions, nodePos + 1, current, target);
    return;
  }
  if (current.isTextblock || target.isTextblock) {
    if (!sameAttrs(current, target))
      actions.push({ kind: "replace", from: nodePos, to: nodePos + current.nodeSize, content: target });
    else collectInlineAction(actions, nodePos + 1, current, target);
    return;
  }
  if (!sameAttrs(current, target)) {
    const attrs: Record<string, unknown> = { ...current.attrs, ...(target.attrs as Record<string, unknown>) };
    actions.push({ kind: "attrs", from: nodePos, attrs });
  }
  const contentBase = nodePos + (current.type.name === "doc" ? 0 : 1);
  const currentChildren = childEntries(current);
  const targetChildren = target.content.content.map((node) => node as PMNode);
  const currentById = new Map<string, (typeof currentChildren)[number]>();
  for (const entry of currentChildren) {
    if (entry.id !== null) currentById.set(entry.id, entry);
  }
  const matchedCurrent = new Set<number>();
  const targetMatch: (number | null)[] = [];
  for (let index = 0; index < targetChildren.length; index += 1) {
    const targetChild = targetChildren[index] as PMNode;
    const targetId = typeof targetChild.attrs.nodeId === "string" ? targetChild.attrs.nodeId : null;
    const found = targetId === null ? undefined : currentById.get(targetId);
    if (found !== undefined && !matchedCurrent.has(found.pos)) {
      const currentIndex = currentChildren.findIndex((entry) => entry.pos === found.pos);
      matchedCurrent.add(found.pos);
      targetMatch.push(currentIndex);
    } else {
      targetMatch.push(null);
    }
  }
  for (let index = 0; index < targetChildren.length; index += 1) {
    const matchedIndex = targetMatch[index];
    const targetChild = targetChildren[index] as PMNode;
    if (matchedIndex !== null && matchedIndex !== undefined) {
      const entry = currentChildren[matchedIndex] as (typeof currentChildren)[number];
      collectNodeActions(actions, entry.node, targetChild, contentBase + entry.pos);
      continue;
    }
    const previousMatched = targetMatch
      .slice(0, index)
      .reverse()
      .find((value): value is number => value !== null && value !== undefined);
    let insertPos: number;
    if (previousMatched !== undefined) {
      const entry = currentChildren[previousMatched] as (typeof currentChildren)[number];
      insertPos = contentBase + entry.pos + entry.node.nodeSize;
    } else {
      const nextMatched = targetMatch
        .slice(index + 1)
        .find((value): value is number => value !== null && value !== undefined);
      if (nextMatched !== undefined) {
        const entry = currentChildren[nextMatched] as (typeof currentChildren)[number];
        insertPos = contentBase + entry.pos;
      } else {
        insertPos = contentBase + current.content.size;
      }
    }
    const last = actions[actions.length - 1];
    if (last !== undefined && last.kind === "replace" && last.from === insertPos && last.to === insertPos) {
      const existing = Array.isArray(last.content) ? last.content : [last.content];
      last.content = [...existing, targetChild];
    } else {
      actions.push({ kind: "replace", from: insertPos, to: insertPos, content: [targetChild] });
    }
  }
  for (const entry of currentChildren) {
    if (matchedCurrent.has(entry.pos)) continue;
    actions.push({
      kind: "replace",
      from: contentBase + entry.pos,
      to: contentBase + entry.pos + entry.node.nodeSize,
      content: [],
    });
  }
};

export function applyDocV2StatePatch(editor: Editor, targetState: DocV2State): boolean {
  if (editor.isDestroyed) return false;
  const targetJson = docV2StateToEditorJson(targetState);
  const targetDoc = targetNodeFromJson(editor, { type: "doc", content: targetJson.content });
  const actions: PatchAction[] = [];
  collectNodeActions(actions, editor.state.doc, targetDoc, 0);
  if (actions.length === 0) return false;
  const actionEnd = (action: PatchAction): number => (action.kind === "replace" ? action.to : action.from);
  const ordered = [...actions].sort((left, right) => right.from - left.from || actionEnd(right) - actionEnd(left));
  const transaction = editor.state.tr;
  for (const action of ordered) {
    if (action.kind === "replace") {
      transaction.replaceWith(action.from, action.to, action.content);
    } else {
      const node = transaction.doc.nodeAt(action.from);
      if (node === null) continue;
      transaction.setNodeMarkup(action.from, undefined, { ...node.attrs, ...action.attrs });
    }
  }
  transaction.setMeta("docV2SyncPatch", true);
  editor.view.dispatch(transaction);
  return true;
}
