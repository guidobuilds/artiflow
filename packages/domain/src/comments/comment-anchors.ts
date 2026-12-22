import MarkdownIt from "markdown-it";

import { KIND_CAPABILITIES, anchorKindsFor, type ArtifactKind } from "../kinds.ts";
import { frameNodesOf, type Scene, type SceneFrames } from "../scene/scene.ts";
import { SCENE_HTML_DIGEST_PATTERN } from "../scene/scene-overrides.ts";
import {
  DOC_COMMENT_ANCHOR_KIND,
  DOC_COMMENT_QUOTE_LIMIT,
  docCommentTabId,
  docImageRegionIsValid,
  type DocCommentAnchor,
} from "./doc-comments.ts";

const quoteMarkdown = new MarkdownIt({ html: true });

export type CommentAnchor = { startLine: number; startCol: number; endLine: number; endCol: number };
export type ElementTextRange = { start: number; end: number; quotedText: string };
export type ElementAnchor = {
  kind: "element";
  selector: string;
  point: { x: number; y: number };
  textHint: string;
  viewportWidth: number;
  range?: ElementTextRange;
};
export type PagePointAnchor = { kind: "page-point"; x: number; y: number; viewportWidth: number };
export type BoardPointAnchor = { kind: "board-point"; boardId: string; nodeId: string; x: number; y: number };
export type SlidePointAnchor = { kind: "slide-point"; slideId: string; nodeId: string; x: number; y: number };
export type ArtboardPointAnchor = {
  kind: "artboard-point";
  boardId: string;
  revisionId?: string;
  htmlDigest?: string;
  selector: string;
  textHint: string;
  x: number;
  y: number;
  viewportWidth: number;
};
export type InteriorPointAnchor = {
  kind: "interior-point";
  frameId: string;
  nodeId: string;
  tag: string;
  digest: string;
  point: { x: number; y: number };
};
export type AnyCommentAnchor =
  | DocCommentAnchor
  | ElementAnchor
  | PagePointAnchor
  | BoardPointAnchor
  | SlidePointAnchor
  | ArtboardPointAnchor
  | InteriorPointAnchor;
export type CommentAnchorKind = AnyCommentAnchor["kind"];
export type SceneAnchor = BoardPointAnchor | SlidePointAnchor;

const anchorsOf = (kind: ArtifactKind): readonly CommentAnchorKind[] => KIND_CAPABILITIES[kind]?.anchors ?? [];

const artboardIdentityKeyIsValid = (revisionId: unknown, htmlDigest: unknown): boolean =>
  revisionId === undefined
    ? typeof htmlDigest === "string" && SCENE_HTML_DIGEST_PATTERN.test(htmlDigest)
    : htmlDigest === undefined && nonEmptyString(revisionId);

export const ANCHOR_KINDS_BY_DOCUMENT: Record<ArtifactKind, readonly CommentAnchorKind[]> = {
  doc: anchorsOf("doc"),
  html: anchorsOf("html"),
  canvas: anchorsOf("canvas"),
  deck: anchorsOf("deck"),
};
export const anchorKindsForDocument = (documentKind: string): readonly CommentAnchorKind[] =>
  anchorKindsFor(documentKind);
export const anchorKindAllowed = (documentKind: string, kind: CommentAnchorKind): boolean =>
  anchorKindsForDocument(documentKind).includes(kind);
export const SCENE_ANCHOR_KINDS: readonly CommentAnchorKind[] = ["board-point", "slide-point"];
export const ARTBOARD_ANCHOR_KINDS: readonly CommentAnchorKind[] = ["artboard-point"];
export const isSceneAnchor = (anchor: unknown): anchor is SceneAnchor =>
  typeof anchor === "object" &&
  anchor !== null &&
  SCENE_ANCHOR_KINDS.includes((anchor as { kind: CommentAnchorKind }).kind);
export const isArtboardAnchor = (anchor: unknown): anchor is ArtboardPointAnchor =>
  typeof anchor === "object" && anchor !== null && (anchor as { kind?: unknown }).kind === "artboard-point";
export const INTERIOR_ANCHOR_KINDS: readonly CommentAnchorKind[] = ["interior-point"];
export const INTERIOR_ANCHOR_DIGEST_PATTERN = /^[0-9a-f]{16}$/;
export const HIDDEN_INTERIOR_LOCATOR = "(hidden)";
export const isInteriorAnchor = (anchor: unknown): anchor is InteriorPointAnchor =>
  typeof anchor === "object" && anchor !== null && (anchor as { kind?: unknown }).kind === "interior-point";
export const isDocAnchor = (anchor: unknown): anchor is DocCommentAnchor =>
  typeof anchor === "object" && anchor !== null && (anchor as { kind?: unknown }).kind === DOC_COMMENT_ANCHOR_KIND;
export const redactInteriorAnchor = (anchor: InteriorPointAnchor): InteriorPointAnchor => ({
  ...anchor,
  nodeId: HIDDEN_INTERIOR_LOCATOR,
});
export type ArtboardAnchorRefusalReason = "unknown_frame" | "unknown_source" | "revision_mismatch";

export type ArtboardIdentity =
  | { readonly kind: "source"; readonly artifactId: string; readonly revisionId: string }
  | { readonly kind: "inline"; readonly htmlDigest: string };

export type ArtboardIdentities = Readonly<Record<string, ArtboardIdentity>>;

export function artboardAnchorRefusalOf(
  identity: ArtboardIdentity | undefined,
  anchor: ArtboardPointAnchor,
): ArtboardAnchorRefusalReason | null {
  if (identity === undefined) return "unknown_frame";
  if (anchor.htmlDigest !== undefined)
    return identity.kind === "inline" && identity.htmlDigest === anchor.htmlDigest ? null : "revision_mismatch";
  if (identity.kind === "inline") return "unknown_source";
  return anchor.revisionId === identity.revisionId ? null : "revision_mismatch";
}

export const artboardAnchorSourceIdOf = (identity: ArtboardIdentity | undefined): string | null =>
  identity === undefined || identity.kind === "inline" ? null : identity.artifactId;

export const pinnedArtboardAnchorSourceOf = (
  identity: ArtboardIdentity | undefined,
  anchor: ArtboardPointAnchor,
): string | null =>
  identity === undefined || identity.kind === "inline" || identity.revisionId !== anchor.revisionId
    ? null
    : identity.artifactId;

export const artboardAnchorNeedsRedactionOf = (
  identity: ArtboardIdentity | undefined,
  anchor: ArtboardPointAnchor,
  canReadSource: (sourceId: string) => boolean,
): boolean => {
  if (identity === undefined) return true;
  if (identity.kind === "inline") return false;
  return !canReadSource(identity.artifactId);
};

export const sourceArtboardIdentitiesOf = (scene: Scene): ArtboardIdentities => {
  const identities: Record<string, ArtboardIdentity> = {};
  for (const frame of scene.frames) {
    const source = frame.source;
    if (source === undefined) continue;
    identities[frame.id] = { kind: "source", artifactId: source.artifactId, revisionId: source.revisionId };
  }
  return identities;
};
export function artboardAnchorRefusal(scene: Scene, anchor: ArtboardPointAnchor): ArtboardAnchorRefusalReason | null {
  const frame = scene.frames.find((candidate) => candidate.id === anchor.boardId);
  if (frame === undefined) return "unknown_frame";
  if (frame.source === undefined) return "unknown_source";
  return frame.source.revisionId === anchor.revisionId ? null : "revision_mismatch";
}
export const HIDDEN_ARTBOARD_LOCATOR = "(hidden)";

export const artboardSourceIsReadable = (source: { readonly kind: string } | null | undefined): boolean =>
  source !== null && source !== undefined && source.kind === "html";

export const artboardAnchorSourceId = (scene: Scene, anchor: ArtboardPointAnchor): string | null =>
  scene.frames.find((candidate) => candidate.id === anchor.boardId)?.source?.artifactId ?? null;

export function pinnedArtboardAnchorSource(scene: Scene, anchor: ArtboardPointAnchor): string | null {
  const frame = scene.frames.find((candidate) => candidate.id === anchor.boardId);
  if (frame === undefined || frame.source === undefined) return null;
  return frame.source.revisionId === anchor.revisionId ? frame.source.artifactId : null;
}

export const artboardAnchorNeedsRedaction = (
  scene: Scene | null,
  anchor: ArtboardPointAnchor,
  canReadSource: (sourceId: string) => boolean,
): boolean => {
  if (scene === null) return true;
  const sourceId = artboardAnchorSourceId(scene, anchor);
  return sourceId === null || !canReadSource(sourceId);
};

export const redactArtboardAnchor = (anchor: ArtboardPointAnchor): ArtboardPointAnchor => ({
  ...anchor,
  selector: "",
  textHint: HIDDEN_ARTBOARD_LOCATOR,
});

export const artboardAnchorIsOrphaned = (scene: Scene, anchor: unknown): boolean =>
  isArtboardAnchor(anchor) && artboardAnchorRefusal(scene, anchor) !== null;
export const acceptsSceneAnchors = (documentKind: string): boolean =>
  anchorKindsForDocument(documentKind).some((kind) => SCENE_ANCHOR_KINDS.includes(kind));
export type SceneAnchorRefusalReason = "unknown_node";
export function sceneAnchorRefusal(scene: SceneFrames, anchor: SceneAnchor): SceneAnchorRefusalReason | null {
  const frameId = anchor.kind === "board-point" ? anchor.boardId : anchor.slideId;
  const frame = scene.frames.find((candidate) => candidate.id === frameId);
  if (frame === undefined) return "unknown_node";
  return frameNodesOf(frame).some((node) => node.id === anchor.nodeId) ? null : "unknown_node";
}
export const sceneAnchorIsOrphaned = (scene: SceneFrames, anchor: unknown): boolean =>
  isSceneAnchor(anchor) && sceneAnchorRefusal(scene, anchor) !== null;
export function anchorText(source: string, anchor: CommentAnchor): string | null {
  if (
    !anchor ||
    ![anchor.startLine, anchor.startCol, anchor.endLine, anchor.endCol].every((n) => Number.isSafeInteger(n) && n >= 1)
  )
    return null;
  const lines = source.split("\n");
  const start = lines[anchor.startLine - 1],
    end = lines[anchor.endLine - 1];
  if (
    start === undefined ||
    end === undefined ||
    anchor.endLine < anchor.startLine ||
    anchor.startCol > start.length + 1 ||
    anchor.endCol > end.length + 1
  )
    return null;
  if (anchor.startLine === anchor.endLine && anchor.endCol <= anchor.startCol) return null;
  const offset = (line: number, col: number) =>
    lines.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0) + col - 1;
  return source.slice(offset(anchor.startLine, anchor.startCol), offset(anchor.endLine, anchor.endCol));
}
export const anchorIsStale = (source: string, anchor: CommentAnchor, quote: string): boolean =>
  anchorText(source, anchor) !== quote;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const ratio = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const nonNegative = (value: unknown): value is number => finite(value) && value >= 0;
const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.length >= 1;
const MAX_ELEMENT_QUOTE = 500;
const elementRangeIsValid = (value: unknown): boolean => {
  if (!value || typeof value !== "object") return false;
  const { start, end, quotedText } = value as { start?: unknown; end?: unknown; quotedText?: unknown };
  return (
    nonNegativeInteger(start) &&
    nonNegativeInteger(end) &&
    start < end &&
    typeof quotedText === "string" &&
    quotedText.trim() !== "" &&
    quotedText.length <= MAX_ELEMENT_QUOTE &&
    end - start === quotedText.length
  );
};

export function anchorShapeIsValid(anchor: unknown): boolean {
  if (!anchor || typeof anchor !== "object") return false;
  const candidate = anchor as AnyCommentAnchor;
  if (candidate.kind === "element")
    return (
      typeof candidate.selector === "string" &&
      (candidate.selector !== "" || candidate.textHint !== "") &&
      ratio(candidate.point?.x) &&
      ratio(candidate.point?.y) &&
      typeof candidate.textHint === "string" &&
      positiveInteger(candidate.viewportWidth) &&
      (candidate.range === undefined || elementRangeIsValid(candidate.range))
    );
  if (candidate.kind === "page-point")
    return ratio(candidate.x) && nonNegative(candidate.y) && positiveInteger(candidate.viewportWidth);
  if (candidate.kind === "board-point")
    return (
      nonEmptyString(candidate.boardId) && nonEmptyString(candidate.nodeId) && ratio(candidate.x) && ratio(candidate.y)
    );
  if (candidate.kind === "slide-point")
    return (
      nonEmptyString(candidate.slideId) && nonEmptyString(candidate.nodeId) && ratio(candidate.x) && ratio(candidate.y)
    );
  if (candidate.kind === "artboard-point")
    return (
      nonEmptyString(candidate.boardId) &&
      artboardIdentityKeyIsValid(candidate.revisionId, candidate.htmlDigest) &&
      typeof candidate.selector === "string" &&
      typeof candidate.textHint === "string" &&
      (candidate.selector !== "" || candidate.textHint !== "") &&
      ratio(candidate.x) &&
      ratio(candidate.y) &&
      positiveInteger(candidate.viewportWidth)
    );
  if (candidate.kind === "interior-point")
    return (
      nonEmptyString(candidate.frameId) &&
      nonEmptyString(candidate.nodeId) &&
      nonEmptyString(candidate.tag) &&
      candidate.tag.length <= 64 &&
      typeof candidate.digest === "string" &&
      INTERIOR_ANCHOR_DIGEST_PATTERN.test(candidate.digest) &&
      ratio(candidate.point?.x) &&
      ratio(candidate.point?.y)
    );
  if (candidate.kind === DOC_COMMENT_ANCHOR_KIND) {
    const anchor = candidate as DocCommentAnchor;
    if (!docCommentTabId(anchor.tabId)) return false;
    if (!nonEmptyString(anchor.nodeId) || !/^n_[0-9a-f]{32}$/.test(anchor.nodeId)) return false;
    if (
      anchor.targetKind !== "text" &&
      anchor.targetKind !== "line" &&
      anchor.targetKind !== "cell" &&
      anchor.targetKind !== "image" &&
      anchor.targetKind !== "block"
    )
      return false;
    if (typeof anchor.quotedText !== "string" || Array.from(anchor.quotedText).length > DOC_COMMENT_QUOTE_LIMIT)
      return false;
    if (anchor.targetKind === "text")
      return (
        nonNegativeInteger(anchor.start) &&
        nonNegativeInteger(anchor.end) &&
        anchor.start < anchor.end &&
        nonEmptyString(anchor.quotedText)
      );
    if (anchor.targetKind === "line")
      return (
        positiveInteger(anchor.line) &&
        nonNegativeInteger(anchor.start ?? 0) &&
        nonNegativeInteger(anchor.end ?? 1) &&
        (anchor.start ?? 0) < (anchor.end ?? 1) &&
        nonEmptyString(anchor.quotedText)
      );
    if (anchor.targetKind === "image" && anchor.region !== undefined && !docImageRegionIsValid(anchor.region))
      return false;
    return true;
  }
  return false;
}

export const elementAnchorIsCurrent = (anchor: ElementAnchor): boolean => anchorShapeIsValid(anchor);
export const pagePointAnchorIsCurrent = (anchor: PagePointAnchor): boolean => anchorShapeIsValid(anchor);

export function anchorIsCurrent(documentKind: string, source: string, anchor: unknown): boolean {
  if (!anchorShapeIsValid(anchor)) return false;
  const candidate = anchor as AnyCommentAnchor;
  if (!anchorKindAllowed(documentKind, candidate.kind)) return false;
  void source;
  return true;
}
export function anchorFromOffsets(source: string, start: number, end: number): CommentAnchor | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > source.length || start >= end)
    return null;
  const coordinate = (offset: number) => {
    const prefix = source.slice(0, offset).split("\n");
    return { line: prefix.length, col: prefix.at(-1)!.length + 1 };
  };
  const a = coordinate(start),
    b = coordinate(end);
  return { startLine: a.line, startCol: a.col, endLine: b.line, endCol: b.col };
}
export const selectionMenuVisible = (editable: boolean, from: number, to: number, dismissed: boolean): boolean =>
  editable && from < to && !dismissed;
export type SourceSpan = { start: number; end: number; renderedOffset?: number };
export type RenderedCandidate = { anchor: CommentAnchor; snippet: string };
export type RenderedSelection = {
  kind: "anchor" | "candidates";
  anchor: CommentAnchor | null;
  quotedText: string;
  candidates: RenderedCandidate[];
};

export function sourceBlockSpan(source: string, startBlock: number, endBlock: number): SourceSpan {
  const blocks = quoteMarkdown.parse(source, {}).filter((token) => token.level === 0 && token.map);
  const offsets = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") offsets.push(i + 1);
  const first = blocks[startBlock]?.map,
    last = blocks[endBlock]?.map;
  const start = first ? (offsets[first[0]] ?? 0) : 0;
  let end = last ? (offsets[last[1]] ?? source.length) : source.length;
  if (end > start && source[end - 1] === "\n") end--;
  return { start, end };
}

const stripHtmlTags = (html: string): string => {
  let out = "";
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) {
      out += html.slice(index);
      break;
    }
    out += html.slice(index, open);
    const close = html.indexOf(">", open + 1);
    if (close < 0) break;
    index = close + 1;
  }
  return out;
};

export function renderedQuote(source: string): string {
  const literals: string[] = [];
  const prepared = source.replace(/\\([*_~`])/g, (_match, literal: string) => {
    literals.push(literal);
    return `\uE000${literals.length - 1}\uE001`;
  });
  const restore = (text: string, code = false) =>
    text.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => (code ? "\\" : "") + (literals[Number(index)] ?? ""));
  return quoteMarkdown
    .parse(prepared, {})
    .flatMap((token) => {
      if (token.type === "inline")
        return [
          (token.children ?? [])
            .map((child) => {
              if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
              if (child.type === "code_inline") return restore(child.content, true);
              if (child.type === "image") return restore(child.content);
              if (child.type !== "text") return "";
              return restore(
                child.content.replace(/(^|[\s(])(?:\*+|_+|~~|`+)(?=\w)|(?<=\w)(?:\*+|_+|~~|`+)(?=$|[\s)])/g, "$1"),
              );
            })
            .join(""),
        ];
      if (token.type === "html_block") return [renderedQuote(stripHtmlTags(restore(token.content)))];
      return token.type === "fence" || token.type === "code_block" ? [restore(token.content.trimEnd(), true)] : [];
    })
    .join("\n");
}

export function mapRenderedSelection(source: string, selectedText: string, span: SourceSpan): RenderedSelection {
  const fallback = (): RenderedSelection => ({
    kind: "anchor",
    anchor: anchorFromOffsets(source, span.start, span.end),
    quotedText: selectedText,
    candidates: [],
  });
  const raw = source.slice(span.start, span.end);
  const tokens = quoteMarkdown.parse(raw, {});
  if (
    tokens.some((token) => token.type === "table_open") &&
    (span.renderedOffset === undefined || /[\t\n]/.test(selectedText))
  ) {
    const text = selectedText.trim();
    const matches: number[] = [];
    for (let at = text ? raw.indexOf(text) : -1; at >= 0; at = raw.indexOf(text, at + 1)) matches.push(at);
    const cells = matches.map((at) => {
      const anchor = anchorFromOffsets(source, span.start + at, span.start + at + text.length);
      return anchor ? { anchor, snippet: raw.slice(Math.max(0, at - 32), at + text.length + 32).trim() } : null;
    });
    const found = cells.filter((cell) => cell !== null);
    if (found.length === 1) return { kind: "anchor", anchor: found[0]!.anchor, quotedText: text, candidates: [] };
    if (found.length > 1) return { kind: "candidates", anchor: null, quotedText: text, candidates: found };
    return fallback();
  }
  let decoded = "";
  const starts: number[] = [],
    ends: number[] = [];
  for (let i = 0; i < raw.length;) {
    const escaped = /^\\[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.exec(raw.slice(i));
    const entity = /^&(?:#x[\da-f]+|#\d+|[a-z][\da-z]+);/i.exec(raw.slice(i));
    const part = escaped?.[0] ?? entity?.[0] ?? raw[i]!;
    const text = quoteMarkdown.utils.unescapeAll(part);
    for (let j = 0; j < text.length; j++) {
      starts.push(span.start + i);
      ends.push(span.start + i + part.length);
    }
    decoded += text;
    i += part.length;
  }
  let cursor = 0,
    visible = "";
  const mappedStarts: number[] = [],
    mappedEnds: number[] = [];
  const append = (text: string, start: number) => {
    for (let j = 0; j < text.length; j++) {
      const char = /\s/.test(text[j]!) ? " " : text[j]!;
      if (char === " " && visible.endsWith(" ")) continue;
      visible += char;
      mappedStarts.push(starts[start + j]!);
      mappedEnds.push(ends[start + j]!);
    }
  };
  for (const token of tokens) {
    const children =
      token.type === "inline"
        ? (token.children ?? [])
        : token.type === "fence" || token.type === "code_block"
          ? [{ type: "text", content: token.content.trimEnd() }]
          : [];
    for (const child of children) {
      if (child.type === "link_close") {
        const destination = /^\]\((?:\\.|[^)\\])*\)/.exec(decoded.slice(cursor));
        if (destination) cursor += destination[0].length;
      }
      if (child.type === "softbreak" || child.type === "hardbreak") {
        if (!visible.endsWith(" ")) {
          visible += " ";
          mappedStarts.push(starts[cursor] ?? span.start);
          mappedEnds.push(ends[cursor] ?? span.start);
        }
        continue;
      }
      if (child.type !== "text" && child.type !== "code_inline") continue;
      if (!child.content) continue;
      const start = decoded.indexOf(child.content, cursor);
      if (start < 0) return fallback();
      append(child.content, start);
      cursor = start + child.content.length;
    }
    if (children.length && !visible.endsWith(" ")) {
      visible += " ";
      mappedStarts.push(ends[cursor - 1]!);
      mappedEnds.push(ends[cursor - 1]!);
    }
  }
  const needle = selectedText.replace(/\s+/g, " ").trim();
  if (!needle) return fallback();
  const candidates: RenderedCandidate[] = [];
  for (let index = visible.indexOf(needle); index >= 0; index = visible.indexOf(needle, index + 1)) {
    const anchor = anchorFromOffsets(source, mappedStarts[index]!, mappedEnds[index + needle.length - 1]!);
    if (anchor && index === span.renderedOffset)
      return { kind: "anchor", anchor, quotedText: selectedText, candidates: [] };
    if (anchor)
      candidates.push({ anchor, snippet: visible.slice(Math.max(0, index - 32), index + needle.length + 32).trim() });
  }
  if (!candidates.length) return fallback();
  return candidates.length === 1
    ? { kind: "anchor", anchor: candidates[0]!.anchor, quotedText: selectedText, candidates: [] }
    : { kind: "candidates", anchor: null, quotedText: selectedText, candidates };
}

export const composerTransition = (
  _open: boolean,
  event: "open" | "cancel" | "sent" | "forbidden",
  allowed: boolean,
): boolean => event === "open" && allowed;

type OrderedThread = { id: string; anchor: CommentAnchor; createdAt: string };
export const compareCommentThreads = (a: OrderedThread, b: OrderedThread): number =>
  a.anchor.startLine - b.anchor.startLine ||
  a.anchor.startCol - b.anchor.startCol ||
  a.createdAt.localeCompare(b.createdAt);

export function commentThreadAtPosition(
  position: number,
  ranges: CommentRange[],
  threads: OrderedThread[],
): string | null {
  const ids = new Set(ranges.filter((range) => range.from <= position && position < range.to).map((range) => range.id));
  return threads.filter((thread) => ids.has(thread.id)).sort(compareCommentThreads)[0]?.id ?? null;
}

export type CommentRange = { id: string; from: number; to: number; stale: boolean; className: string };

type CommentTextRange = { start: number; end: number };

const isMarkdownLineTerminator = (char: string | undefined): boolean =>
  char === "\n" || char === "\r" || char === "\u2028" || char === "\u2029";

const linkBodyCloseIndexes = (text: string): Int32Array => {
  const length = text.length;
  const closeAt = new Int32Array(length + 2).fill(-1);
  for (let index = length - 1; index >= 0; index -= 1) {
    const char = text[index];
    if (char === ")") closeAt[index] = index;
    else if (char === "\\") {
      const next = text[index + 1];
      closeAt[index] = next !== undefined && !isMarkdownLineTerminator(next) ? (closeAt[index + 2] ?? -1) : -1;
    } else closeAt[index] = closeAt[index + 1] ?? -1;
  }
  return closeAt;
};

const bracketStopIndexes = (text: string): Int32Array => {
  const length = text.length;
  const stopAt = new Int32Array(length + 2).fill(length);
  for (let index = length - 1; index >= 0; index -= 1) {
    const char = text[index];
    stopAt[index] = char === "]" || char === "\n" ? index : (stopAt[index + 1] ?? length);
  }
  return stopAt;
};

const maskTextRanges = (text: string, ranges: readonly CommentTextRange[]): string => {
  if (ranges.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.start);
    for (let index = range.start; index < range.end; index += 1) out += text[index] === "\n" ? "\n" : "\0";
    cursor = range.end;
  }
  return out + text.slice(cursor);
};

const imageMaskRanges = (text: string): CommentTextRange[] => {
  const length = text.length;
  const stopAt = bracketStopIndexes(text);
  const closeAt = linkBodyCloseIndexes(text);
  const ranges: CommentTextRange[] = [];
  let cursor = 0;
  while (cursor + 1 < length) {
    const open = text.indexOf("![", cursor);
    if (open < 0) break;
    const stop = stopAt[open + 2] ?? length;
    const close = text[stop] === "]" && text[stop + 1] === "(" ? (closeAt[stop + 2] ?? -1) : -1;
    if (close >= 0) {
      ranges.push({ start: open, end: close + 1 });
      cursor = close + 1;
    } else cursor = open + 1;
  }
  return ranges;
};

const linkMaskRanges = (text: string): CommentTextRange[] => {
  const length = text.length;
  const closeAt = linkBodyCloseIndexes(text);
  const ranges: CommentTextRange[] = [];
  let cursor = 0;
  while (cursor + 1 < length) {
    const open = text.indexOf("](", cursor);
    if (open < 0) break;
    const close = closeAt[open + 2] ?? -1;
    if (close >= 0) {
      ranges.push({ start: open, end: close + 1 });
      cursor = close + 1;
    } else cursor = open + 1;
  }
  return ranges;
};

export function commentDecorations(
  source: string,
  threads: { id: string; anchor: CommentAnchor; quotedText: string }[],
  runs: { text: string; from: number }[],
): CommentRange[] {
  const mask = (text: string) => text.replace(/[^\n]/g, "\0");
  const withoutImages = maskTextRanges(source, imageMaskRanges(source));
  const visible = maskTextRanges(withoutImages, linkMaskRanges(withoutImages))
    .replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*/gm, mask)
    .replace(/^(\s*[-+*] )\[[ xX]\]/gm, (text, prefix: string) => prefix + mask(text.slice(prefix.length)));
  let cursor = 0;
  const mapped = runs.map((run) => {
    const start = visible.indexOf(run.text, cursor);
    if (start < 0) return null;
    cursor = start + run.text.length;
    return { ...run, start, end: cursor };
  });
  return threads.flatMap((thread) => {
    if (anchorText(source, thread.anchor) === null) return [];
    const lines = source.split("\n");
    const offset = (line: number, col: number) =>
      lines.slice(0, line - 1).reduce((n, text) => n + text.length + 1, 0) + col - 1;
    const start = offset(thread.anchor.startLine, thread.anchor.startCol),
      end = offset(thread.anchor.endLine, thread.anchor.endCol);
    const stale = anchorIsStale(source, thread.anchor, thread.quotedText);
    return mapped.flatMap((run) => {
      if (!run || run.end <= start || run.start >= end) return [];
      return [
        {
          id: thread.id,
          from: run.from + Math.max(start - run.start, 0),
          to: run.from + Math.min(end - run.start, run.text.length),
          stale,
          className: stale ? "comment-marker comment-marker-stale" : "comment-marker",
        },
      ];
    });
  });
}

export function uniqueSourceSelection(source: string, selectedText: string): { start: number; end: number } | null {
  if (!selectedText) return null;
  const start = source.indexOf(selectedText);
  return start >= 0 && source.indexOf(selectedText, start + 1) < 0 ? { start, end: start + selectedText.length } : null;
}
