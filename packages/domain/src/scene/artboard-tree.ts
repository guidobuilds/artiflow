import {
  artboardIdentityOf,
  decodeArtboardText,
  parseArtboardDocument,
  type ArtboardElement,
} from "./artboard-serialize.ts";
import {
  interiorByteLength,
  interiorLimitsOf,
  interiorPathOf,
  interiorTextOf,
  type InteriorLimits,
} from "../html/interior-protocol.ts";

export type ArtboardTreeNode = {
  readonly id: string;
  readonly tag: string;
  readonly digest: string;
  readonly text: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly selfClosing: boolean;
  readonly children: readonly ArtboardTreeNode[];
};

export type ArtboardTreeTruncation = "depth" | "nodes" | "bytes";

export type ArtboardTreeValue = {
  readonly roots: readonly ArtboardTreeNode[];
  readonly nodes: number;
  readonly depth: number;
  readonly bytes: number;
  readonly truncated: boolean;
  readonly truncation: readonly ArtboardTreeTruncation[];
};

export type ArtboardTreeRefusal = "invalid_element_id" | "unknown_element";

export type ArtboardTree =
  | { readonly ok: true; readonly tree: ArtboardTreeValue }
  | { readonly ok: false; readonly refusal: ArtboardTreeRefusal };

const attributesOf = (element: ArtboardElement): Record<string, string> => {
  const attributes: Record<string, string> = {};
  for (const attribute of element.attributes) attributes[attribute.name] = attribute.value;
  return attributes;
};

const ownTextOf = (element: ArtboardElement): string =>
  element.children.map((child) => (child.kind === "text" ? decodeArtboardText(child.raw) : "")).join(" ");

export function artboardTreeOf(
  html: string,
  options: { readonly rootId?: string; readonly limits?: Partial<InteriorLimits> } = {},
): ArtboardTree {
  const document = parseArtboardDocument(html);
  const identity = artboardIdentityOf(document);
  const limits = interiorLimitsOf(options.limits);
  const top = document.items.filter((item): item is ArtboardElement => item.kind === "element");
  let roots: readonly ArtboardElement[] = top;
  if (options.rootId !== undefined) {
    if (interiorPathOf(options.rootId) === null) return { ok: false, refusal: "invalid_element_id" };
    const found = document.byPath.get(options.rootId);
    if (found === undefined) return { ok: false, refusal: "unknown_element" };
    roots = [found];
  }
  const reasons = new Set<ArtboardTreeTruncation>();
  let nodes = 0;
  let depth = 0;
  let bytes = 0;
  const walk = (element: ArtboardElement, level: number): ArtboardTreeNode | null => {
    if (level > limits.maxDepth) {
      reasons.add("depth");
      return null;
    }
    if (nodes >= limits.maxNodes) {
      reasons.add("nodes");
      return null;
    }
    const node: ArtboardTreeNode = {
      id: element.path,
      tag: element.tag,
      digest: identity[element.path] ?? "",
      text: interiorTextOf(ownTextOf(element), limits.textLimit),
      attributes: attributesOf(element),
      selfClosing: element.selfClosing,
      children: [],
    };
    const measured = interiorByteLength(JSON.stringify(node));
    if (bytes + measured > limits.maxBytes || measured > limits.maxBytes) {
      reasons.add("bytes");
      return null;
    }
    nodes += 1;
    depth = Math.max(depth, level);
    bytes += measured;
    const children: ArtboardTreeNode[] = [];
    for (const child of element.children) {
      if (child.kind !== "element") continue;
      const kept = walk(child, level + 1);
      if (kept !== null) children.push(kept);
    }
    return { ...node, children };
  };
  const kept: ArtboardTreeNode[] = [];
  for (const root of roots) {
    const node = walk(root, 1);
    if (node !== null) kept.push(node);
  }
  return {
    ok: true,
    tree: {
      roots: kept,
      nodes,
      depth,
      bytes,
      truncated: reasons.size > 0,
      truncation: [...reasons],
    },
  };
}
