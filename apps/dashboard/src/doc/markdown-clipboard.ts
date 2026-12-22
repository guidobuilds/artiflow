import { Extension } from "@tiptap/core";
import { DOMParser } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";

import { normalizePastedHref } from "@artiflow/domain/document-links";

export type MarkdownClipboardToken =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; href: string; title: string | null }
  | { kind: "code"; text: string };

type CodeSpan = { start: number; end: number; contentStart: number; contentEnd: number };

const MARKDOWN_LINK_REGEX = /\[([^[\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:(["'])(.*?)\3|“(.*?)”|‘(.*?)’))?\)/g;
const BARE_URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const trimBareUrl = (raw: string): string => {
  let value = raw.replace(/[.,;:!?]+$/, "");
  while (value.endsWith(")")) {
    const opens = value.split("(").length - 1;
    const closes = value.split(")").length - 1;
    if (closes <= opens) break;
    value = value.slice(0, -1);
  }
  return value;
};

const isEscaped = (text: string, index: number): boolean => {
  let backslashes = 0;
  for (let position = index - 1; position >= 0 && text[position] === "\\"; position -= 1) backslashes += 1;
  return backslashes % 2 === 1;
};

export function codeSpansOf(text: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`" || isEscaped(text, index)) {
      index += 1;
      continue;
    }
    let runLength = 0;
    while (text[index + runLength] === "`") runLength += 1;
    let search = index + runLength;
    let found = -1;
    while (search < text.length) {
      if (text[search] === "`") {
        let closeLength = 0;
        while (text[search + closeLength] === "`") closeLength += 1;
        if (closeLength === runLength) {
          found = search;
          break;
        }
        search += closeLength;
      } else {
        search += 1;
      }
    }
    if (found === -1) {
      index += runLength;
      continue;
    }
    spans.push({
      start: index,
      end: found + runLength,
      contentStart: index + runLength,
      contentEnd: found,
    });
    index = found + runLength;
  }
  return spans;
}

type FoundToken = {
  start: number;
  end: number;
  token: MarkdownClipboardToken;
};

const insideSpan = (spans: readonly CodeSpan[], index: number): boolean =>
  spans.some((span) => index >= span.start && index < span.end);

const markdownLinkTokens = (text: string, codeSpans: readonly CodeSpan[]): FoundToken[] => {
  const tokens: FoundToken[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK_REGEX)) {
    const index = match.index ?? 0;
    const label = match[1] ?? "";
    const rawHref = match[2] ?? "";
    if ((index > 0 && text[index - 1] === "!") || isEscaped(text, index)) continue;
    if (insideSpan(codeSpans, index)) continue;
    if (label.trim() === "") continue;
    const href = normalizePastedHref(rawHref);
    if (href === null) continue;
    const title = match[4] ?? match[5] ?? match[6] ?? null;
    tokens.push({
      start: index,
      end: index + match[0].length,
      token: { kind: "link", text: label, href, title },
    });
  }
  return tokens;
};

const bareUrlTokens = (text: string, codeSpans: readonly CodeSpan[], links: readonly FoundToken[]): FoundToken[] => {
  const tokens: FoundToken[] = [];
  for (const match of text.matchAll(BARE_URL_REGEX)) {
    const index = match.index ?? 0;
    const raw = trimBareUrl(match[0] ?? "");
    if (raw.length === 0 || insideSpan(codeSpans, index)) continue;
    if (links.some((link) => index < link.end && index + raw.length > link.start)) continue;
    if (/!\[[^\]]*\]\($/.test(text.slice(0, index))) continue;
    const href = normalizePastedHref(raw);
    if (href === null) continue;
    tokens.push({ start: index, end: index + raw.length, token: { kind: "link", text: raw, href, title: null } });
  }
  return tokens;
};

export function parseMarkdownClipboardLine(text: string): MarkdownClipboardToken[] {
  if (text === "") return [];
  const codeSpans = codeSpansOf(text);
  const links = markdownLinkTokens(text, codeSpans);
  const tokens: FoundToken[] = [
    ...codeSpans.map((span) => ({
      start: span.start,
      end: span.end,
      token: { kind: "code", text: text.slice(span.contentStart, span.contentEnd) } as const,
    })),
    ...links,
  ];
  tokens.push(...bareUrlTokens(text, codeSpans, links));
  tokens.sort((left, right) => left.start - right.start);
  const result: MarkdownClipboardToken[] = [];
  let cursor = 0;
  for (const entry of tokens) {
    if (entry.start < cursor) continue;
    if (entry.start > cursor) result.push({ kind: "text", text: text.slice(cursor, entry.start) });
    result.push(entry.token);
    cursor = entry.end;
  }
  if (cursor < text.length) result.push({ kind: "text", text: text.slice(cursor) });
  return result;
}

export function hasMarkdownClipboardTokens(text: string): boolean {
  return text.split(/\r\n?|\n/).some((line) => parseMarkdownClipboardLine(line).some((token) => token.kind !== "text"));
}

const buildClipboardDom = (lines: readonly string[]): HTMLDivElement => {
  const root = document.createElement("div");
  for (const line of lines) {
    const paragraph = document.createElement("p");
    for (const token of parseMarkdownClipboardLine(line)) {
      if (token.kind === "text") {
        paragraph.append(document.createTextNode(token.text));
      } else if (token.kind === "code") {
        const code = document.createElement("code");
        code.textContent = token.text;
        paragraph.append(code);
      } else {
        const anchor = document.createElement("a");
        anchor.setAttribute("href", token.href);
        anchor.textContent = token.text;
        if (token.title !== null && token.title !== "") anchor.setAttribute("title", token.title);
        paragraph.append(anchor);
      }
    }
    root.append(paragraph);
  }
  return root;
};

export type MarkdownClipboardOptions = {
  editable: () => boolean;
};

const markdownClipboardKey = new PluginKey("markdownClipboard");

export const markdownClipboard = (options: MarkdownClipboardOptions) =>
  Extension.create({
    name: "markdownClipboard",
    priority: 1300,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: markdownClipboardKey,
          props: {
            handlePaste: (view, event) => {
              if (!options.editable()) return false;
              const clipboard = event.clipboardData;
              if (clipboard === null) return false;
              const html = clipboard.getData("text/html");
              if (html !== "" && html.includes("data-pm-slice")) return false;
              const text = clipboard.getData("text/plain");
              if (text === "" || !hasMarkdownClipboardTokens(text)) return false;
              const { selection } = view.state;
              if (selection.$from.parent.type.spec.code === true) return false;
              if (selection.$from.marks().some((mark) => mark.type.name === "code")) return false;
              if (typeof document === "undefined") return false;
              const dom = buildClipboardDom(text.split(/\r\n?|\n/));
              const slice = DOMParser.fromSchema(view.state.schema).parseSlice(dom, {
                context: selection.$from,
                preserveWhitespace: true,
              });
              const transaction = view.state.tr.replaceSelection(slice).scrollIntoView();
              view.dispatch(transaction);
              return true;
            },
          },
        }),
      ];
    },
  });
