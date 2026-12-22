import { BRIDGE_CHANNEL } from "@artiflow/domain/html-bridge";

export type EmptyCheckNode = {
  readonly nodeType: number;
  readonly tagName?: string;
  readonly textContent?: string | null;
  readonly childNodes: ArrayLike<EmptyCheckNode>;
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
};

export type EmptyCheckDocument = {
  readonly body: EmptyCheckNode | null;
  readonly documentElement?: EmptyCheckNode | null;
};

declare const DOMParser: new () => {
  parseFromString(html: string, type: string): EmptyCheckDocument;
};

const IGNORED_TAGS = new Set(["STYLE", "LINK", "META", "TEMPLATE"]);
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const BRIDGE_ATTRIBUTE = "data-artiflow-bridge";
const NONCE_ATTRIBUTE = "data-nonce";

export function parseEmptyPageDocument(html: string): EmptyCheckDocument {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return { body: parsed.body, documentElement: parsed.documentElement };
}

const nodesOf = (node: EmptyCheckNode): readonly EmptyCheckNode[] => Array.from(node.childNodes);

const tagOf = (node: EmptyCheckNode): string => (node.tagName ?? "").toUpperCase();

const isBridgeScript = (node: EmptyCheckNode, nonce: string): boolean =>
  nonce !== "" &&
  node.getAttribute?.(BRIDGE_ATTRIBUTE) === BRIDGE_CHANNEL &&
  node.getAttribute?.(NONCE_ATTRIBUTE) === nonce;

const hasOwnScript = (node: EmptyCheckNode, nonce: string): boolean => {
  for (const child of nodesOf(node)) {
    if (child.nodeType !== ELEMENT_NODE) continue;
    const tag = tagOf(child);
    if (tag === "TEMPLATE") continue;
    if (tag === "SCRIPT") {
      if (!isBridgeScript(child, nonce)) return true;
      continue;
    }
    if (hasOwnScript(child, nonce)) return true;
  }
  return false;
};

export function emptyBodyHasNothing(node: EmptyCheckNode): boolean {
  for (const child of nodesOf(node)) {
    if (child.nodeType === TEXT_NODE) {
      if ((child.textContent ?? "").trim() !== "") return false;
      continue;
    }
    if (child.nodeType !== ELEMENT_NODE) continue;
    const tag = tagOf(child);
    if (tag === "SCRIPT" || IGNORED_TAGS.has(tag)) continue;
    return false;
  }
  return true;
}

export function pageIsEmpty(
  html: string,
  nonce: string,
  parse: (markup: string) => EmptyCheckDocument = parseEmptyPageDocument,
): boolean {
  const parsed = parse(html);
  const body = parsed.body;
  if (body === null) return false;
  const root = parsed.documentElement ?? body;
  if (hasOwnScript(root, nonce)) return false;
  if (body !== parsed.documentElement && hasOwnScript(body, nonce)) return false;
  return emptyBodyHasNothing(body);
}
