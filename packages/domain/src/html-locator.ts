export function cssEscape(value: string): string {
  const characters = [...value];
  return characters
    .map((character, index) => {
      const code = character.codePointAt(0) ?? 0;
      const leadingDigit = index === 0 && code >= 0x30 && code <= 0x39;
      const secondDigitAfterDash = index === 1 && code >= 0x30 && code <= 0x39 && characters[0] === "-";
      if (code === 0) return "\uFFFD";
      if ((code >= 0x01 && code <= 0x1f) || code === 0x7f || leadingDigit || secondDigitAfterDash)
        return `\\${code.toString(16)} `;
      if (
        code >= 0x80 ||
        code === 0x2d ||
        code === 0x5f ||
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a)
      )
        return character;
      return `\\${character}`;
    })
    .join("");
}

export function cssString(value: string): string {
  return [...value]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (character === '"' || character === "\\") return `\\${character}`;
      if (character === "\n") return "\\a ";
      if (code < 0x20 || code === 0x7f) return `\\${code.toString(16)} `;
      return character;
    })
    .join("");
}

export function uniqueSelectorOf(element: unknown, root: unknown): string {
  const node = element as {
    id?: string;
    tagName?: string;
    parentElement?: unknown;
    children?: Iterable<unknown>;
    getAttribute?: (name: string) => string | null;
  } | null;
  const scope = root as { querySelectorAll?: (selector: string) => Iterable<unknown> } | null;
  if (!node || !scope || typeof scope.querySelectorAll !== "function") return "";
  const query = (selector: string): unknown[] => {
    try {
      return Array.from(scope.querySelectorAll!(selector));
    } catch {
      return [];
    }
  };
  const exactly = (selector: string, target: unknown): boolean => {
    const matches = query(selector);
    return matches.length === 1 && matches[0] === target;
  };
  if (typeof node.id === "string" && node.id !== "") {
    const candidate = `#${cssEscape(node.id)}`;
    if (exactly(candidate, element)) return candidate;
  }
  const attributes = ["data-block", "data-testid", "data-widget", "data-section", "aria-label"];
  for (const name of attributes) {
    const value = typeof node.getAttribute === "function" ? node.getAttribute(name) : null;
    if (value !== null && value !== "") {
      const candidate = `[${name}="${cssString(value)}"]`;
      if (exactly(candidate, element)) return candidate;
    }
  }
  const parts: string[] = [];
  let current: NonNullable<typeof node> | null = node;
  while (current) {
    const tag = String(current.tagName ?? "").toLowerCase();
    if (tag === "") return "";
    if (current !== node && typeof current.id === "string" && current.id !== "") {
      const prefix = `#${cssEscape(current.id)}`;
      if (exactly(prefix, current)) {
        parts.unshift(prefix);
        break;
      }
    }
    if (tag === "html") {
      parts.unshift("html");
      break;
    }
    let part = tag;
    const parent = current.parentElement as { children?: Iterable<unknown> } | null | undefined;
    if (parent && parent.children) {
      const siblings = Array.from(parent.children).filter(
        (sibling) => String((sibling as { tagName?: string }).tagName ?? "").toLowerCase() === tag,
      );
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    }
    parts.unshift(part);
    current = current.parentElement as typeof current | null;
  }
  const path = parts.join(" > ");
  if (path === "" || path.length > 512) return "";
  const matches = query(path);
  return matches.length === 1 && matches[0] === element ? path : "";
}

export function textHintOf(element: unknown): string {
  const node = element as { tagName?: string; textContent?: string | null } | null;
  if (!node) return "";
  const tag = String(node.tagName ?? "").toLowerCase();
  const skip = ["html", "head", "body", "script", "style", "meta", "link", "title"];
  if (skip.indexOf(tag) >= 0) return "";
  return String(node.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

export function locate(root: unknown, anchor: { selector?: string; textHint?: string } | null): unknown {
  const scope = root as {
    querySelectorAll?: (selector: string) => Iterable<unknown>;
    getElementById?: (id: string) => unknown;
  } | null;
  if (!scope || typeof scope.querySelectorAll !== "function") return null;
  const selector = String(anchor?.selector ?? "").trim();
  const hint = String(anchor?.textHint ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const query = (value: string): unknown[] => {
    try {
      return Array.from(scope.querySelectorAll!(value));
    } catch {
      return [];
    }
  };
  const tags = [
    "h1",
    "h2",
    "h3",
    "h4",
    "p",
    "li",
    "td",
    "th",
    "figcaption",
    "blockquote",
    "button",
    "a",
    "span",
    "div",
  ];
  const byHint = (): unknown => {
    if (hint === "") return null;
    const skip = ["html", "head", "body", "script", "style", "meta", "link", "title"];
    const candidates = query(tags.join(",")).filter((candidate) => {
      const shape = candidate as { tagName?: string; textContent?: string | null };
      const text = String(shape.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim();
      return text !== "" && text.indexOf(hint) === 0 && skip.indexOf(String(shape.tagName ?? "").toLowerCase()) < 0;
    });
    return candidates.length === 1 ? candidates[0] : null;
  };
  if (selector !== "") {
    let matches: unknown[] = [];
    try {
      matches = Array.from(scope.querySelectorAll(selector));
    } catch {
      const legacy = selector.charAt(0) === "#" && typeof scope.getElementById === "function";
      const found = legacy ? scope.getElementById!(selector.slice(1)) : null;
      matches = found ? [found] : [];
    }
    if (matches.length === 1) {
      if (hint === "") return matches[0];
      const text = String((matches[0] as { textContent?: string | null }).textContent ?? "")
        .replace(/\s+/g, " ")
        .trim();
      if (text.indexOf(hint) === 0) return matches[0];
    }
    return byHint();
  }
  return byHint();
}

export function textOffsetsOf(
  element: unknown,
  range: {
    startContainer: unknown;
    startOffset: number;
    endContainer: unknown;
    endOffset: number;
  },
): { start: number; end: number } | null {
  const textLength = (node: unknown): number => {
    const shape = node as {
      nodeType?: number;
      nodeValue?: string | null;
      textContent?: string | null;
      childNodes?: Iterable<unknown>;
    };
    if (shape.nodeType === 3) return String(shape.nodeValue ?? shape.textContent ?? "").length;
    let total = 0;
    for (const child of shape.childNodes ?? []) total += textLength(child);
    return total;
  };
  const lengthBefore = (parent: unknown, offset: number): number => {
    const shape = parent as { childNodes?: Iterable<unknown> };
    let total = 0;
    let index = 0;
    for (const child of shape.childNodes ?? []) {
      if (index >= offset) break;
      total += textLength(child);
      index += 1;
    }
    return total;
  };
  let start = -1;
  let end = -1;
  let cursor = 0;
  let done = false;
  const walk = (node: unknown): void => {
    if (done) return;
    const shape = node as {
      nodeType?: number;
      nodeValue?: string | null;
      textContent?: string | null;
      childNodes?: Iterable<unknown>;
    };
    if (shape.nodeType === 3) {
      if (node === range.startContainer) start = cursor + range.startOffset;
      if (node === range.endContainer) {
        end = cursor + range.endOffset;
        done = true;
      }
      cursor += String(shape.nodeValue ?? shape.textContent ?? "").length;
      return;
    }
    if (node === range.startContainer) start = cursor + lengthBefore(node, range.startOffset);
    if (node === range.endContainer) {
      end = cursor + lengthBefore(node, range.endOffset);
      done = true;
    }
    for (const child of shape.childNodes ?? []) walk(child);
  };
  walk(element);
  if (start < 0) return null;
  if (end < 0) end = cursor;
  if (end < start) return null;
  return { start, end };
}

export function rangeAt(
  element: unknown,
  start: number,
  end: number,
  _doc?: unknown,
): { startNode: unknown; startOffset: number; endNode: unknown; endOffset: number } | null {
  let startNode: unknown = null;
  let endNode: unknown = null;
  let startOffset = 0;
  let endOffset = 0;
  let cursor = 0;
  const walk = (node: unknown): void => {
    const shape = node as { nodeType?: number; nodeValue?: string | null; childNodes?: Iterable<unknown> };
    if (shape.nodeType === 3) {
      const length = String(shape.nodeValue ?? "").length;
      if (startNode === null && start >= cursor && start <= cursor + length) {
        startNode = node;
        startOffset = start - cursor;
      }
      if (endNode === null && end >= cursor && end <= cursor + length) {
        endNode = node;
        endOffset = end - cursor;
      }
      cursor += length;
      return;
    }
    for (const child of shape.childNodes ?? []) walk(child);
  };
  walk(element);
  if (startNode === null || endNode === null) return null;
  return { startNode, startOffset, endNode, endOffset };
}

export function quoteDigest(text: string): string {
  let hash = 0x811c9dc5;
  const value = String(text);
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export type ElementLike = {
  id?: string;
  textContent?: string | null;
  getAttribute?(name: string): string | null;
  querySelectorAll?(selector: string): Iterable<ElementLike>;
  matches?(selector: string): boolean;
  tagName?: string;
};

export type PickedAnchor = { selector: string; textHint: string };

export type Structure = {
  getElementById(id: string): unknown;
  querySelector(selector: string): unknown;
  querySelectorAll(selector: string): Iterable<unknown>;
  documentElement?: unknown;
};

const TEXT_HINTS = [
  "h1",
  "h2",
  "h3",
  "h4",
  "p",
  "li",
  "td",
  "th",
  "figcaption",
  "blockquote",
  "button",
  "a",
  "span",
  "div",
];
const SKIP_TAGS = new Set(["html", "head", "body", "script", "style", "meta", "link", "title"]);

export function describeElement(element: ElementLike): PickedAnchor {
  const id = element.id ?? "";
  if (id !== "") return { selector: `#${cssEscape(id)}`, textHint: "" };
  const attribute = ["data-block", "data-testid", "data-widget", "data-section", "aria-label"]
    .map((name) => ({ name, value: element.getAttribute?.(name) ?? null }))
    .find((entry) => entry.value !== null && entry.value !== "");
  if (attribute !== undefined && attribute.value !== null)
    return { selector: `[${attribute.name}="${cssString(attribute.value)}"]`, textHint: "" };
  const hint = textHintOf(element);
  return { selector: "", textHint: SKIP_TAGS.has((element.tagName ?? "").toLowerCase()) ? "" : hint };
}

export type Resolution = { status: "resolved"; element: ElementLike } | { status: "missing" } | { status: "ambiguous" };

const isCandidate = (element: ElementLike): boolean =>
  !SKIP_TAGS.has((element.tagName ?? "").toLowerCase()) && (element.textContent ?? "").trim().length > 0;

export function resolveElement(root: Structure, anchor: { selector: string; textHint: string }): Resolution {
  const selector = anchor.selector.trim();
  if (selector.startsWith("#")) {
    const element = root.getElementById(selector.slice(1)) as ElementLike | null;
    return element === null ? { status: "missing" } : { status: "resolved", element };
  }
  if (selector.startsWith("[")) {
    const matches = [...root.querySelectorAll(selector)] as ElementLike[];
    return matches.length === 1
      ? { status: "resolved", element: matches[0]! }
      : matches.length === 0
        ? { status: "missing" }
        : { status: "ambiguous" };
  }
  const hint = anchor.textHint.replace(/\s+/g, " ").trim();
  if (hint === "") return { status: "missing" };
  const candidates = ([...root.querySelectorAll(TEXT_HINTS.join(","))] as ElementLike[]).filter(
    (element) => (element.textContent ?? "").replace(/\s+/g, " ").trim().startsWith(hint) && isCandidate(element),
  );
  return candidates.length === 1
    ? { status: "resolved", element: candidates[0]! }
    : candidates.length === 0
      ? { status: "missing" }
      : { status: "ambiguous" };
}
