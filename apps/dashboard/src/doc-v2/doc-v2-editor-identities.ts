import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { DocV2State } from "@artiflow/domain/doc-v2";

type TargetNode = { attrs?: Record<string, unknown>; content?: unknown[] };

type Patch = { pos: number; node: ProseMirrorNode; nodeId: string };

const asTargetNode = (value: unknown): TargetNode => {
  if (typeof value !== "object" || value === null) return {};
  const record = value as { attrs?: unknown; content?: unknown };
  const attrs =
    typeof record.attrs === "object" && record.attrs !== null ? (record.attrs as Record<string, unknown>) : undefined;
  return {
    ...(attrs === undefined ? {} : { attrs }),
    ...(Array.isArray(record.content) ? { content: record.content } : {}),
  };
};

export function applyDocV2NodeIds(editor: Editor, target: DocV2State): number {
  const patches: Patch[] = [];
  const walk = (node: ProseMirrorNode, targetNode: TargetNode, pos: number): void => {
    const targetId = targetNode.attrs?.nodeId;
    if (typeof targetId === "string" && node.attrs.nodeId !== targetId) {
      patches.push({ pos, node, nodeId: targetId });
    }
    if (node.isText) return;
    const targetChildren = targetNode.content ?? [];
    let childPos = pos + 1;
    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      walk(child, asTargetNode(targetChildren[index]), childPos);
      childPos += child.nodeSize;
    }
  };
  const targetChildren = (target.doc.content ?? []) as unknown[];
  let offset = 0;
  for (let index = 0; index < editor.state.doc.childCount; index += 1) {
    const child = editor.state.doc.child(index);
    walk(child, asTargetNode(targetChildren[index]), offset);
    offset += child.nodeSize;
  }
  if (patches.length === 0) return 0;
  const tr = editor.state.tr;
  for (const patch of patches) {
    tr.setNodeMarkup(patch.pos, undefined, { ...patch.node.attrs, nodeId: patch.nodeId });
  }
  editor.view.dispatch(tr);
  return patches.length;
}
