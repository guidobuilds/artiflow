import { sha256HexOfUtf8 } from "../sha256.ts";
import { interiorEditHasLaterShorthandIn, interiorEditLastNameIndexesOf } from "../html/interior-edit.ts";

export const ARTBOARD_MAX_ATTRIBUTE_VALUE = 8192;

const ATTRIBUTE_NAME = /^[A-Za-z_:][-\w:.]*$/;

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "xmp", "plaintext"]);

const PREFORMATTED_TAGS = new Set(["pre", "textarea", "xmp", "plaintext", "script", "style"]);

const COMMENT_OPEN = "<!" + "--";
const COMMENT_CLOSE = "--" + ">";
const CDATA_OPEN = "<![CDATA[";

export type ArtboardAttribute = {
  readonly name: string;
  readonly rawName: string;
  readonly value: string;
  readonly quote: '"' | "'" | "";
  readonly start: number;
  readonly end: number;
  readonly valueStart: number | null;
  readonly valueEnd: number | null;
};

export type ArtboardElement = {
  readonly kind: "element";
  readonly tag: string;
  readonly rawName: string;
  readonly path: string;
  readonly attributes: readonly ArtboardAttribute[];
  readonly openStart: number;
  readonly openEnd: number;
  readonly attributesEnd: number;
  readonly closeStart: number | null;
  readonly closeEnd: number | null;
  readonly selfClosing: boolean;
  readonly rawText: boolean;
  readonly children: readonly ArtboardItem[];
};

export type ArtboardText = {
  readonly kind: "text";
  readonly start: number;
  readonly end: number;
  readonly raw: string;
};

export type ArtboardMarkup = {
  readonly kind: "markup";
  readonly name: "comment" | "doctype" | "cdata" | "processing" | "stray";
  readonly start: number;
  readonly end: number;
  readonly raw: string;
};

export type ArtboardItem = ArtboardElement | ArtboardText | ArtboardMarkup;

export type ArtboardDocument = {
  readonly source: string;
  readonly items: readonly ArtboardItem[];
  readonly elements: readonly ArtboardElement[];
  readonly byPath: ReadonlyMap<string, ArtboardElement>;
  readonly bytes: number;
};

type MutableElement = {
  kind: "element";
  tag: string;
  rawName: string;
  path: string;
  attributes: ArtboardAttribute[];
  openStart: number;
  openEnd: number;
  attributesEnd: number;
  closeStart: number | null;
  closeEnd: number | null;
  selfClosing: boolean;
  rawText: boolean;
  children: ArtboardItem[];
};

const isNameStart = (character: string | undefined): boolean => character !== undefined && /[A-Za-z_:]/.test(character);

const isNameChar = (character: string | undefined): boolean =>
  character !== undefined && /[A-Za-z0-9_:.-]/.test(character);

const isSpace = (character: string | undefined): boolean =>
  character === " " || character === "\t" || character === "\n" || character === "\r" || character === "\f";

const findQuotedEnd = (source: string, from: number, quote: string): number => {
  const end = source.indexOf(quote, from);
  return end === -1 ? source.length : end;
};

const scanTagEnd = (source: string, from: number): number => {
  let cursor = from;
  while (cursor < source.length) {
    const character = source[cursor];
    if (character === '"' || character === "'") {
      cursor = findQuotedEnd(source, cursor + 1, character) + 1;
      continue;
    }
    if (character === ">") return cursor;
    if (character === "<") return -1;
    cursor += 1;
  }
  return -1;
};

const findRawTextClose = (source: string, from: number, tag: string): number => {
  let close = source.indexOf("</", from);
  while (close !== -1) {
    const nameStart = close + 2;
    if (source.slice(nameStart, nameStart + tag.length).toLowerCase() === tag) return close;
    close = source.indexOf("</", nameStart);
  }
  return -1;
};

const parseAttributes = (
  source: string,
  from: number,
  to: number,
): { attributes: ArtboardAttribute[]; attributesEnd: number } => {
  const attributes: ArtboardAttribute[] = [];
  let cursor = from;
  let attributesEnd = from;
  while (cursor < to) {
    if (isSpace(source[cursor])) {
      cursor += 1;
      continue;
    }
    if (source[cursor] === "/") {
      cursor += 1;
      continue;
    }
    const nameStart = cursor;
    while (cursor < to && !isSpace(source[cursor]) && source[cursor] !== "=" && source[cursor] !== "/") cursor += 1;
    const rawName = source.slice(nameStart, cursor);
    if (rawName === "") {
      cursor += 1;
      continue;
    }
    let afterName = cursor;
    while (afterName < to && isSpace(source[afterName])) afterName += 1;
    let valueStart: number | null = null;
    let valueEnd: number | null = null;
    let quote: ArtboardAttribute["quote"] = "";
    if (source[afterName] === "=") {
      let valueCursor = afterName + 1;
      while (valueCursor < to && isSpace(source[valueCursor])) valueCursor += 1;
      const opener = source[valueCursor];
      if (opener === '"' || opener === "'") {
        quote = opener;
        valueStart = valueCursor + 1;
        valueEnd = findQuotedEnd(source, valueStart, opener);
        valueEnd = Math.min(valueEnd, to);
        cursor = valueEnd + 1;
      } else {
        valueStart = valueCursor;
        while (valueCursor < to && !isSpace(source[valueCursor])) valueCursor += 1;
        valueEnd = valueCursor;
        cursor = valueCursor;
      }
    }
    attributes.push({
      name: rawName.toLowerCase(),
      rawName,
      value: valueStart === null || valueEnd === null ? "" : source.slice(valueStart, valueEnd),
      quote,
      start: nameStart,
      end: cursor,
      valueStart,
      valueEnd,
    });
    attributesEnd = cursor;
  }
  return { attributes, attributesEnd };
};

const parse = (source: string): { items: ArtboardItem[]; elements: ArtboardElement[] } => {
  const items: ArtboardItem[] = [];
  const elements: ArtboardElement[] = [];
  const stack: MutableElement[] = [];
  const elementCounts = new Map<MutableElement, number>();
  let rootCount = 0;
  const append = (item: ArtboardItem): void => {
    const owner = stack[stack.length - 1];
    if (owner === undefined) items.push(item);
    else owner.children.push(item);
  };
  const pathFor = (parent: MutableElement | undefined): string =>
    parent === undefined ? `${rootCount}` : `${parent.path}/${elementCounts.get(parent) ?? 0}`;
  let cursor = 0;
  while (cursor < source.length) {
    const character = source[cursor];
    if (character !== "<") {
      const next = source.indexOf("<", cursor);
      const end = next === -1 ? source.length : next;
      append({ kind: "text", start: cursor, end, raw: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (source.startsWith(COMMENT_OPEN, cursor)) {
      const close = source.indexOf(COMMENT_CLOSE, cursor + COMMENT_OPEN.length);
      const end = close === -1 ? source.length : close + COMMENT_CLOSE.length;
      append({ kind: "markup", name: "comment", start: cursor, end, raw: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (source.startsWith(CDATA_OPEN, cursor)) {
      const close = source.indexOf("]]>", cursor + CDATA_OPEN.length);
      const end = close === -1 ? source.length : close + 3;
      append({ kind: "markup", name: "cdata", start: cursor, end, raw: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (source.startsWith("<!", cursor)) {
      let scan = cursor + 2;
      let depth = 0;
      while (scan < source.length) {
        const current = source[scan];
        if (current === "[") depth += 1;
        if (current === "]") depth = Math.max(0, depth - 1);
        if (current === ">" && depth === 0) break;
        scan += 1;
      }
      const end = Math.min(source.length, scan + 1);
      append({ kind: "markup", name: "doctype", start: cursor, end, raw: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (source.startsWith("<?", cursor)) {
      const close = source.indexOf("?>", cursor + 2);
      const end = close === -1 ? source.length : close + 2;
      append({ kind: "markup", name: "processing", start: cursor, end, raw: source.slice(cursor, end) });
      cursor = end;
      continue;
    }
    if (source.startsWith("</", cursor) && isNameStart(source[cursor + 2])) {
      let nameEnd = cursor + 2;
      while (nameEnd < source.length && isNameChar(source[nameEnd])) nameEnd += 1;
      const tag = source.slice(cursor + 2, nameEnd).toLowerCase();
      const close = scanTagEnd(source, nameEnd);
      const end = close === -1 ? source.length : close + 1;
      let matched = -1;
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index]?.tag === tag) {
          matched = index;
          break;
        }
      }
      if (matched === -1) {
        append({ kind: "markup", name: "stray", start: cursor, end, raw: source.slice(cursor, end) });
      } else {
        while (stack.length > matched) {
          const open = stack.pop() as MutableElement;
          open.closeStart = cursor;
          open.closeEnd = end;
        }
      }
      cursor = end;
      continue;
    }
    if (!isNameStart(source[cursor + 1])) {
      append({ kind: "markup", name: "stray", start: cursor, end: cursor + 1, raw: "<" });
      cursor += 1;
      continue;
    }
    let nameEnd = cursor + 1;
    while (nameEnd < source.length && isNameChar(source[nameEnd])) nameEnd += 1;
    const rawName = source.slice(cursor + 1, nameEnd);
    const tag = rawName.toLowerCase();
    const tagClose = scanTagEnd(source, nameEnd);
    if (tagClose === -1) {
      append({ kind: "markup", name: "stray", start: cursor, end: cursor + 1, raw: "<" });
      cursor += 1;
      continue;
    }
    const selfClosed = source[tagClose - 1] === "/";
    const attributesStop = selfClosed ? tagClose - 1 : tagClose;
    const { attributes, attributesEnd } = parseAttributes(source, nameEnd, attributesStop);
    const parent = stack[stack.length - 1];
    const path = pathFor(parent);
    if (parent === undefined) rootCount += 1;
    else elementCounts.set(parent, (elementCounts.get(parent) ?? 0) + 1);
    const element: MutableElement = {
      kind: "element",
      tag,
      rawName,
      path,
      attributes,
      openStart: cursor,
      openEnd: tagClose + 1,
      attributesEnd,
      closeStart: null,
      closeEnd: null,
      selfClosing: selfClosed || VOID_TAGS.has(tag),
      rawText: RAW_TEXT_TAGS.has(tag),
      children: [],
    };
    append(element);
    elements.push(element);
    cursor = tagClose + 1;
    if (element.selfClosing) continue;
    if (element.rawText) {
      const close = findRawTextClose(source, cursor, tag);
      const contentEnd = close === -1 ? source.length : close;
      if (contentEnd > cursor) {
        element.children.push({ kind: "text", start: cursor, end: contentEnd, raw: source.slice(cursor, contentEnd) });
      }
      if (close === -1) {
        cursor = source.length;
        continue;
      }
      const closeEnd = scanTagEnd(source, close + 2 + tag.length);
      const end = closeEnd === -1 ? source.length : closeEnd + 1;
      element.closeStart = close;
      element.closeEnd = end;
      cursor = end;
      continue;
    }
    stack.push(element);
  }
  return { items, elements };
};

export const parseArtboardDocument = (source: string): ArtboardDocument => {
  const { items, elements } = parse(source);
  const byPath = new Map<string, ArtboardElement>();
  for (const element of elements) byPath.set(element.path, element);
  return { source, items, elements, byPath, bytes: new TextEncoder().encode(source).length };
};

export const artboardElementAt = (document: ArtboardDocument, path: string): ArtboardElement | null =>
  document.byPath.get(path) ?? null;

export const artboardAttributeOf = (element: ArtboardElement, name: string): ArtboardAttribute | null =>
  element.attributes.find((attribute) => attribute.name === name.toLowerCase()) ?? null;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

export const decodeArtboardText = (text: string): string =>
  text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });

export const escapeArtboardAttribute = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const canonicalText = (raw: string, preformatted: boolean): string => {
  const decoded = decodeArtboardText(raw);
  return preformatted ? decoded : decoded.replace(/\s+/g, " ").trim();
};

const sha256 = (text: string): string => sha256HexOfUtf8(text);

export type ArtboardDigest = (text: string) => string;

export type ArtboardIdentity = Readonly<Record<string, string>>;

export type ArtboardAttributeOverrides = ReadonlyMap<string, string | null>;

const canonicalAttributes = (element: ArtboardElement, overrides?: ArtboardAttributeOverrides): string => {
  const entries: string[] = [];
  for (const attribute of element.attributes) {
    if (overrides?.has(attribute.name) === true) {
      const value = overrides.get(attribute.name) ?? null;
      if (value !== null) entries.push(`${attribute.name}=${canonicalText(value, false)}`);
      continue;
    }
    entries.push(`${attribute.name}=${canonicalText(attribute.value, false)}`);
  }
  return entries.sort().join("\u0001");
};

export type ArtboardIdentityOverrides = ReadonlyMap<string, ArtboardAttributeOverrides>;

const digestElement = (
  element: ArtboardElement,
  preformatted: boolean,
  digest: ArtboardDigest,
  overrides?: ArtboardIdentityOverrides,
): string => {
  const inside = preformatted || PREFORMATTED_TAGS.has(element.tag);
  const children: string[] = [];
  for (const child of element.children) {
    if (child.kind === "element") children.push(digestElement(child, inside, digest, overrides));
    else if (child.kind === "text") {
      const text = canonicalText(child.raw, inside);
      if (text !== "") children.push(`#t:${text}`);
    }
  }
  const own = `${element.tag}\u0000${canonicalAttributes(element, overrides?.get(element.path))}\u0000${children.join("\u0001")}`;
  return digest(own);
};

export const artboardIdentityOf = (
  document: ArtboardDocument,
  digest: ArtboardDigest = sha256,
  overrides?: ArtboardIdentityOverrides,
): ArtboardIdentity => {
  const identity: Record<string, string> = {};
  for (const element of document.elements) {
    identity[element.path] = digestElement(element, false, digest, overrides);
  }
  return identity;
};

export const artboardDigestOf = (text: string): string => sha256(text);

export type ArtboardEdit =
  | { readonly kind: "attribute"; readonly path: string; readonly name: string; readonly value: string | null }
  | {
      readonly kind: "style";
      readonly path: string;
      readonly declarations: Readonly<Record<string, string | null>>;
    };

export type ArtboardChange = {
  readonly path: string;
  readonly attribute: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly start: number;
  readonly end: number;
};

export type ArtboardRejection = {
  readonly path: string;
  readonly name: string;
  readonly reason: "missing-node" | "conflict" | "too-long" | "invalid-name";
};

export type ArtboardWrite = {
  readonly html: string;
  readonly changes: readonly ArtboardChange[];
  readonly rejected: readonly ArtboardRejection[];
  readonly bytes: number;
  readonly identity: ArtboardIdentity;
  readonly digest: string;
};

type Replacement = { readonly start: number; readonly end: number; readonly text: string };

export const splitStyleDeclarations = (raw: string): string[] => {
  const parts: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let start = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (quote !== null) {
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") depth = Math.max(0, depth - 1);
    if (character === ";" && depth === 0) {
      parts.push(raw.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
};

const isWhitespace = (character: string | undefined): boolean => character !== undefined && /\s/.test(character);

const isDeclarationNameChar = (character: string | undefined): boolean =>
  character !== undefined && /[-\w]/.test(character);

type DeclarationParts = {
  readonly lead: string;
  readonly name: string;
  readonly separator: string;
  readonly value: string;
  readonly trail: string;
};

const trimTrailingWhitespace = (text: string): string => {
  let end = text.length;
  while (end > 0 && isWhitespace(text[end - 1])) end -= 1;
  return text.slice(0, end);
};

const parseDeclaration = (part: string): DeclarationParts | null => {
  let index = 0;
  while (isWhitespace(part[index])) index += 1;
  const lead = part.slice(0, index);
  const nameStart = index;
  while (isDeclarationNameChar(part[index])) index += 1;
  if (index === nameStart) return null;
  const name = part.slice(nameStart, index);
  const separatorStart = index;
  while (isWhitespace(part[index])) index += 1;
  if (part[index] !== ":") return null;
  index += 1;
  while (isWhitespace(part[index])) index += 1;
  const separator = part.slice(separatorStart, index);
  const rest = part.slice(index);
  const value = trimTrailingWhitespace(rest);
  return { lead, name, separator, value, trail: rest.slice(value.length) };
};

export const applyStyleDeclarations = (raw: string, declarations: Readonly<Record<string, string | null>>): string => {
  const pending = new Map(Object.entries(declarations).map(([name, value]) => [name.trim().toLowerCase(), value]));
  if (raw.trim() === "") {
    const fresh = [...pending.entries()]
      .filter(([, value]) => value !== null)
      .map(([name, value]) => `${name}: ${String(value).trim()}`);
    return fresh.join("; ");
  }
  const parts: (string | null)[] = splitStyleDeclarations(raw);
  const parsed = parts.map((part) => {
    if (part === null || part === undefined) return null;
    const declaration = parseDeclaration(part);
    return declaration === null ? null : { declaration, name: declaration.name.toLowerCase() };
  });
  const lastIndex = interiorEditLastNameIndexesOf(parsed.map((entry) => entry?.name ?? null));
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const entry = parsed[index];
    if (part === null || part === undefined || entry === null || entry === undefined) continue;
    const { declaration, name } = entry;
    if (!pending.has(name)) continue;
    const value = pending.get(name) ?? null;
    if (value === null) {
      pending.delete(name);
      parts[index] = null;
      continue;
    }
    if (interiorEditHasLaterShorthandIn(name, lastIndex, index)) {
      parts[index] = null;
      continue;
    }
    pending.delete(name);
    const trimmed = value.trim();
    if (trimmed === declaration.value.trim()) continue;
    parts[index] = `${declaration.lead}${declaration.name}${declaration.separator}${trimmed}${declaration.trail}`;
  }
  const added = [...pending.entries()]
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}: ${String(value).trim()}`);
  if (added.length > 0) {
    const trailing = parts.length > 1 && parts[parts.length - 1]?.trim() === "";
    const anchor = trailing ? parts.length - 1 : parts.length;
    parts.splice(anchor, 0, ...added.map((entry) => ` ${entry}`));
  }
  const merged = parts.filter((part): part is string => part !== null).join(";");
  return merged.trim() === "" ? "" : merged;
};

type PlannedAttribute = { readonly name: string; readonly value: string | null };

type Plan = { readonly replacement: Replacement; readonly changes: readonly ArtboardChange[] };

const planElement = (
  source: string,
  element: ArtboardElement,
  planned: readonly PlannedAttribute[],
  rejected: ArtboardRejection[],
): Plan[] => {
  const plans: Plan[] = [];
  const inserts: string[] = [];
  for (const entry of planned) {
    if (!ATTRIBUTE_NAME.test(entry.name)) {
      rejected.push({ path: element.path, name: entry.name, reason: "invalid-name" });
      continue;
    }
    const existing = artboardAttributeOf(element, entry.name);
    if (entry.value !== null && entry.value.length > ARTBOARD_MAX_ATTRIBUTE_VALUE) {
      rejected.push({ path: element.path, name: entry.name, reason: "too-long" });
      continue;
    }
    if (existing === null) {
      if (entry.value === null) continue;
      const at = element.attributesEnd;
      inserts.push(` ${entry.name}="${escapeArtboardAttribute(entry.value)}"`);
      plans.push({
        replacement: { start: at, end: at, text: "" },
        changes: [{ path: element.path, attribute: entry.name, from: null, to: entry.value, start: at, end: at }],
      });
      continue;
    }
    if (entry.value === null) {
      let start = existing.start;
      while (start > 0 && isSpace(source[start - 1])) start -= 1;
      plans.push({
        replacement: { start, end: existing.end, text: "" },
        changes: [
          { path: element.path, attribute: entry.name, from: existing.value, to: null, start, end: existing.end },
        ],
      });
      continue;
    }
    if (existing.value === entry.value) continue;
    const replacement: Replacement =
      existing.quote === ""
        ? {
            start: existing.start,
            end: existing.end,
            text: `${existing.rawName}="${escapeArtboardAttribute(entry.value)}"`,
          }
        : {
            start: existing.valueStart ?? existing.start,
            end: existing.valueEnd ?? existing.end,
            text: escapeArtboardAttribute(entry.value),
          };
    plans.push({
      replacement,
      changes: [
        {
          path: element.path,
          attribute: entry.name,
          from: existing.value,
          to: entry.value,
          start: replacement.start,
          end: replacement.end,
        },
      ],
    });
  }
  if (inserts.length > 0) {
    const text = inserts.join("");
    const at = element.attributesEnd;
    const merged = plans.filter((plan) => plan.replacement.start === at && plan.replacement.end === at);
    plans.splice(
      0,
      plans.length,
      { replacement: { start: at, end: at, text }, changes: merged.flatMap((plan) => plan.changes) },
      ...plans.filter((plan) => !(plan.replacement.start === at && plan.replacement.end === at)),
    );
  }
  return plans;
};

export function serializeArtboardLive(
  source: string,
  edits: readonly ArtboardEdit[] = [],
  options: { digest?: ArtboardDigest } = {},
): ArtboardWrite {
  const digest = options.digest ?? sha256;
  const document = parseArtboardDocument(source);
  const rejected: ArtboardRejection[] = [];
  const desired = new Map<string, Map<string, string | null>>();
  const styleState = new Map<string, string>();
  for (const edit of edits) {
    const element = artboardElementAt(document, edit.path);
    if (element === null) {
      rejected.push({
        path: edit.path,
        name: edit.kind === "attribute" ? edit.name : "style",
        reason: "missing-node",
      });
      continue;
    }
    const target = desired.get(edit.path) ?? new Map<string, string | null>();
    desired.set(edit.path, target);
    if (edit.kind === "attribute") {
      target.set(edit.name.trim().toLowerCase(), edit.value);
      continue;
    }
    const current = styleState.get(edit.path) ?? artboardAttributeOf(element, "style")?.value ?? "";
    const next = applyStyleDeclarations(current, edit.declarations);
    styleState.set(edit.path, next);
    if (next === current) continue;
    target.set("style", next.trim() === "" ? null : next);
  }
  const plans: Plan[] = [];
  for (const [path, attributes] of desired) {
    const element = artboardElementAt(document, path);
    if (element === null) continue;
    const planned = [...attributes.entries()].map(([name, value]) => ({ name, value }));
    plans.push(...planElement(source, element, planned, rejected));
  }
  const accepted: Plan[] = [];
  const ordered = plans.sort(
    (left, right) => left.replacement.start - right.replacement.start || left.replacement.end - right.replacement.end,
  );
  let cursor = -1;
  for (const plan of ordered) {
    if (plan.replacement.start < cursor) {
      for (const change of plan.changes)
        rejected.push({ path: change.path, name: change.attribute, reason: "conflict" });
      continue;
    }
    accepted.push(plan);
    cursor = plan.replacement.end;
  }
  let html = "";
  let from = 0;
  for (const plan of accepted) {
    html += source.slice(from, plan.replacement.start);
    html += plan.replacement.text;
    from = plan.replacement.end;
  }
  html += source.slice(from);
  const written = accepted.length === 0 ? source : html;
  const applied = accepted.flatMap((plan) => plan.changes);
  const overrides = new Map<string, Map<string, string | null>>();
  for (const change of applied) {
    const attributes = overrides.get(change.path) ?? new Map<string, string | null>();
    attributes.set(change.attribute, change.to);
    overrides.set(change.path, attributes);
  }
  return {
    html: written,
    changes: applied,
    rejected,
    bytes: new TextEncoder().encode(written).length,
    identity: artboardIdentityOf(document, digest, overrides),
    digest: digest(written),
  };
}
