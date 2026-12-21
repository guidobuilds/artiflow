type InlineLike = { readonly type?: string; readonly text?: string };
type NodeLike = {
  readonly type?: string;
  readonly attrs?: { readonly nodeId?: string };
  readonly content?: readonly unknown[];
};

export type DocV2SuggestedOperation = Record<string, unknown>;

const nodeIdOf = (node: unknown): string | null => {
  if (typeof node !== "object" || node === null) return null;
  const id = (node as NodeLike).attrs?.nodeId;
  return typeof id === "string" && id.length > 0 ? id : null;
};

const nodeTypeOf = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const type = (node as NodeLike).type;
  return typeof type === "string" ? type : "";
};

const contentOf = (node: unknown): readonly unknown[] => {
  if (typeof node !== "object" || node === null) return [];
  const content = (node as NodeLike).content;
  return Array.isArray(content) ? content : [];
};

const inlineLength = (content: readonly unknown[]): number | null => {
  let length = 0;
  for (const child of content) {
    if (typeof child !== "object" || child === null) return null;
    const entry = child as InlineLike;
    if (entry.type === "text") length += (entry.text ?? "").length;
    else return null;
  }
  return length;
};

const collectById = (nodes: readonly unknown[], out: Map<string, unknown>): void => {
  for (const node of nodes) {
    const id = nodeIdOf(node);
    if (id !== null) out.set(id, node);
    const content = contentOf(node);
    if (content.length > 0) collectById(content, out);
  }
};

const sameJson = (left: unknown, right: unknown): boolean => JSON.stringify(left) === JSON.stringify(right);

export const suggestionKeyOf = (ops: readonly DocV2SuggestedOperation[] | null): string | null => {
  const first = ops?.[0];
  if (first === undefined) return null;
  const target = first.target ?? first.node;
  if (typeof target === "object" && target !== null) {
    const nodeId = (target as { nodeId?: unknown }).nodeId;
    if (typeof nodeId === "string" && nodeId !== "") return `block:${nodeId}`;
  }
  if (first.op === "insert_nodes" && first.parent === "doc" && typeof first.index === "number") {
    return `insert:doc:${first.index}`;
  }
  return null;
};

export type DocV2SuggestedOperationsGroup = {
  readonly key: string;
  readonly ops: readonly DocV2SuggestedOperation[];
};

export const groupSuggestedOperations = (
  ops: readonly DocV2SuggestedOperation[],
): DocV2SuggestedOperationsGroup[] => {
  const groups = new Map<string, DocV2SuggestedOperation[]>();
  const order: string[] = [];
  for (const op of ops) {
    const key = suggestionKeyOf([op]) ?? "document";
    let list = groups.get(key);
    if (list === undefined) {
      list = [];
      groups.set(key, list);
      order.push(key);
    }
    list.push(op);
  }
  return order.map((key) => ({ key, ops: groups.get(key) ?? [] }));
};

export const suggestOperationsBetween = (
  previous: { readonly doc: { readonly content: readonly unknown[] } },
  next: { readonly doc: { readonly content: readonly unknown[] } },
): DocV2SuggestedOperation[] | null => {
  const prevTop = previous.doc.content;
  const nextTop = next.doc.content;
  const prevById = new Map<string, unknown>();
  const nextById = new Map<string, unknown>();
  collectById(prevTop, prevById);
  collectById(nextTop, nextById);

  const ops: DocV2SuggestedOperation[] = [];
  const removedTop = new Set<string>();
  for (const node of prevTop) {
    const id = nodeIdOf(node);
    if (id !== null && !nextById.has(id)) removedTop.add(id);
  }
  const addedTop = new Set<string>();
  for (const node of nextTop) {
    const id = nodeIdOf(node);
    if (id !== null && !prevById.has(id)) addedTop.add(id);
  }

  for (const [id, nextNode] of nextById) {
    const prevNode = prevById.get(id);
    if (prevNode === undefined) continue;
    if (sameJson(prevNode, nextNode)) continue;
    if (removedTop.has(id) || addedTop.has(id)) continue;
    const type = nodeTypeOf(nextNode);
    if (type !== nodeTypeOf(prevNode)) return null;
    if (type !== "paragraph" && type !== "heading") return null;
    const oldLength = inlineLength(contentOf(prevNode));
    if (oldLength === null) return null;
    ops.push({
      op: "replace_range",
      target: { nodeId: id },
      start: 0,
      end: oldLength,
      content: contentOf(nextNode),
    });
  }

  let removedBefore = 0;
  for (let index = 0; index < prevTop.length; index += 1) {
    const node = prevTop[index];
    const id = nodeIdOf(node);
    if (id === null || !removedTop.has(id)) continue;
    ops.push({ op: "delete_node", node: { nodeId: id } });
    removedBefore += 1;
  }
  removedBefore = 0;
  for (let index = 0; index < nextTop.length; index += 1) {
    const node = nextTop[index];
    const id = nodeIdOf(node);
    if (id === null || !addedTop.has(id)) continue;
    void removedBefore;
    ops.push({ op: "insert_nodes", parent: "doc", index, nodes: [node] });
    removedBefore += 1;
  }
  if (ops.length === 0) return null;
  return ops;
};
