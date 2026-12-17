export type ScriptTag = {
  readonly attributes: string;
  readonly body: string;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
};

type ScanTag = {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: string;
  readonly end: number;
};

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title"]);

const isWhitespace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";

const isNameChar = (ch: string | undefined): boolean => {
  if (ch === undefined) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === "-" ||
    ch === ":" ||
    ch === "_"
  );
};

const tagEnd = (html: string, from: number): number => {
  let quote = "";
  for (let index = from; index < html.length; index += 1) {
    const ch = html[index]!;
    if (quote !== "") {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return index;
    }
  }
  return -1;
};

const readTag = (html: string, open: number): ScanTag | null => {
  if (html[open] !== "<") return null;
  if (html.startsWith("<!--", open)) {
    const commentEnd = html.indexOf("-->", open + 4);
    return { name: "!", closing: false, attributes: "", end: commentEnd < 0 ? html.length : commentEnd + 3 };
  }
  let index = open + 1;
  let closing = false;
  if (html[index] === "/") {
    closing = true;
    index += 1;
  }
  if (html[index] === "!" || html[index] === "?") {
    const end = html.indexOf(">", index + 1);
    return { name: "!", closing, attributes: "", end: end < 0 ? html.length : end + 1 };
  }
  const start = index;
  while (isNameChar(html[index])) index += 1;
  if (index === start) return null;
  const name = html.slice(start, index).toLowerCase();
  const end = tagEnd(html, index);
  if (end < 0) return null;
  return { name, closing, attributes: html.slice(index, end), end: end + 1 };
};

const findClosingTag = (html: string, from: number, name: string): number => {
  let index = from;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) return -1;
    if (html[open + 1] !== "/") {
      index = open + 1;
      continue;
    }
    let cursor = open + 2;
    const start = cursor;
    while (isNameChar(html[cursor])) cursor += 1;
    if (html.slice(start, cursor).toLowerCase() !== name) {
      index = open + 1;
      continue;
    }
    const next = html[cursor];
    if (next !== undefined && next !== ">" && next !== "/" && !isWhitespace(next)) {
      index = open + 1;
      continue;
    }
    return open;
  }
  return -1;
};

export const scriptTags = (html: string): ScriptTag[] => {
  const tags: ScriptTag[] = [];
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) break;
    const tag = readTag(html, open);
    if (tag === null) {
      index = open + 1;
      continue;
    }
    if (tag.closing) {
      index = tag.end;
      continue;
    }
    if (tag.name !== "script") {
      if (RAW_TEXT_TAGS.has(tag.name)) {
        const close = findClosingTag(html, tag.end, tag.name);
        index = close < 0 ? html.length : close;
      } else {
        index = tag.end;
      }
      continue;
    }
    const close = findClosingTag(html, tag.end, "script");
    if (close < 0) {
      tags.push({
        attributes: tag.attributes.trim(),
        body: html.slice(tag.end),
        raw: html.slice(open),
        start: open,
        end: html.length,
      });
      break;
    }
    const closeTag = readTag(html, close);
    const end = closeTag === null ? html.length : closeTag.end;
    tags.push({
      attributes: tag.attributes.trim(),
      body: html.slice(tag.end, close),
      raw: html.slice(open, end),
      start: open,
      end,
    });
    index = end;
  }
  return tags;
};

export const plainScriptBodies = (html: string): string[] =>
  scriptTags(html)
    .filter((tag) => tag.attributes === "")
    .map((tag) => tag.body);

export const hasHtmlTag = (html: string, wanted: string): boolean => {
  const target = wanted.toLowerCase();
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) return false;
    const tag = readTag(html, open);
    if (tag === null) {
      index = open + 1;
      continue;
    }
    if (tag.name === target) return true;
    if (!tag.closing && RAW_TEXT_TAGS.has(tag.name)) {
      const close = findClosingTag(html, tag.end, tag.name);
      index = close < 0 ? html.length : close;
      continue;
    }
    index = tag.end;
  }
  return false;
};
