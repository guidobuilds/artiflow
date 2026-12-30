import type { ArtboardOp } from "@artiflow/domain/artboard-edits";
import {
  artboardAttributeOf,
  parseArtboardDocument,
  splitStyleDeclarations,
} from "@artiflow/domain/artboard-serialize";

import type { HistoryOutcome, InteriorHistoryStep } from "./hooks/useSceneHistory.ts";

export type InlineDeclaration = { readonly name: string; readonly value: string | null };

export type InlineDeclarationInput =
  | Readonly<Record<string, string | null>>
  | readonly InlineDeclaration[]
  | readonly { readonly kind: "inline-style"; readonly name: string; readonly value: string | null }[];

export type InteriorHistoryQueue = {
  readonly enqueue: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: { readonly retain?: boolean; readonly baseDigest?: string; readonly baseHtml?: string | null },
  ) => { readonly settled: Promise<boolean> };
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly htmlOf?: (frameId: string) => string | null;
  readonly sourceOf?: (frameId: string) => string | null;
  readonly refreshHtml?: (frameId: string) => Promise<string | null>;
  readonly refreshPick?: (
    frameId: string,
  ) => Promise<{ readonly html: string; readonly digest: string; readonly mismatch: boolean } | null>;
  readonly reloadRemote?: (frameId: string) => void;
};

type CommonInput = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly queue: InteriorHistoryQueue;
  readonly name?: string;
  readonly settled?: Promise<boolean>;
  readonly canEditFrame?: (frameId: string) => boolean;
};

export type InteriorEditHistoryInput = CommonInput &
  (
    | { readonly kind: "property"; readonly before: InlineDeclarationInput; readonly after: InlineDeclarationInput }
    | { readonly kind: "text"; readonly before: string; readonly after: string }
    | { readonly kind: "content"; readonly before: string; readonly after: string }
  );

const normalizeValue = (value: string | null | undefined): string | null =>
  value === null || value === undefined ? null : value.trim();

const declarationMapOf = (input: InlineDeclarationInput): Map<string, string | null> => {
  const map = new Map<string, string | null>();
  if (Array.isArray(input)) {
    for (const entry of input) {
      const name = typeof entry.name === "string" ? entry.name.trim().toLowerCase() : "";
      if (name !== "") map.set(name, normalizeValue(entry.value));
    }
    return map;
  }
  for (const [name, value] of Object.entries(input as Readonly<Record<string, string | null>>)) {
    map.set(name.trim().toLowerCase(), normalizeValue(value));
  }
  return map;
};

const changedNamesOf = (
  before: ReadonlyMap<string, string | null>,
  after: ReadonlyMap<string, string | null>,
): string[] => {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter((name) => (before.get(name) ?? null) !== (after.get(name) ?? null));
};

type ElementTarget =
  | { readonly kind: "missing" }
  | {
      readonly kind: "element";
      readonly styles: ReadonlyMap<string, string | null>;
      readonly text: string;
      readonly innerHtml: string;
    };

const decodeText = (raw: string): string =>
  raw.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const value = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
    }
    if (lower.startsWith("#")) {
      const value = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(value) ? String.fromCodePoint(value) : whole;
    }
    return whole;
  });

const readTarget = (html: string, nodeId: string): ElementTarget => {
  const document = parseArtboardDocument(html);
  const element = document.byPath.get(nodeId) ?? null;
  if (element === null) return { kind: "missing" };
  const style = artboardAttributeOf(element, "style")?.value ?? "";
  const styles = new Map<string, string | null>();
  for (const part of splitStyleDeclarations(style)) {
    const match = /^\s*([-\w]+)\s*:\s*(.*?)\s*$/.exec(part);
    if (match === null) continue;
    const name = match[1]?.toLowerCase();
    if (name !== undefined && name !== "") styles.set(name, normalizeValue(match[2] ?? ""));
  }
  const innerHtml = element.selfClosing ? "" : html.slice(element.openEnd, element.closeStart ?? html.length);
  return { kind: "element", styles, text: decodeText(innerHtml), innerHtml };
};

const readHtml = async (
  queue: InteriorHistoryQueue,
  frameId: string,
): Promise<{ readonly html: string | null; readonly digest?: string; readonly mismatch: boolean }> => {
  if (queue.refreshPick !== undefined) {
    const pick = await queue.refreshPick(frameId);
    if (pick !== null) return { html: pick.html, digest: pick.digest, mismatch: pick.mismatch };
  }
  if (queue.refreshHtml !== undefined) {
    const refreshed = await queue.refreshHtml(frameId);
    if (typeof refreshed === "string") return { html: refreshed, mismatch: false };
  }
  return { html: queue.htmlOf?.(frameId) ?? queue.sourceOf?.(frameId) ?? null, mismatch: false };
};

export const interiorEditHistoryStep = (input: InteriorEditHistoryInput): InteriorHistoryStep => {
  const { frameId, nodeId, queue, name, settled, canEditFrame } = input;
  const before = input.kind === "property" ? declarationMapOf(input.before) : new Map<string, string | null>();
  const after = input.kind === "property" ? declarationMapOf(input.after) : new Map<string, string | null>();
  const names = input.kind === "property" ? changedNamesOf(before, after) : [];
  const beforeText = input.kind === "property" ? "" : input.before;
  const afterText = input.kind === "property" ? "" : input.after;
  const expectedValue = (direction: "undo" | "redo"): ReadonlyMap<string, string | null> | string =>
    input.kind === "property" ? (direction === "undo" ? after : before) : direction === "undo" ? afterText : beforeText;
  const nextValue = (direction: "undo" | "redo"): ReadonlyMap<string, string | null> | string =>
    input.kind === "property" ? (direction === "undo" ? before : after) : direction === "undo" ? beforeText : afterText;
  const matches = (target: ElementTarget, direction: "undo" | "redo"): boolean => {
    if (target.kind !== "element") return false;
    if (input.kind === "property") {
      const expected = expectedValue(direction) as ReadonlyMap<string, string | null>;
      return names.every((property) => (target.styles.get(property) ?? null) === (expected.get(property) ?? null));
    }
    const expected = expectedValue(direction) as string;
    return input.kind === "content" ? target.innerHtml === expected : target.text === expected;
  };
  const opsFor = (direction: "undo" | "redo"): ArtboardOp[] => {
    if (input.kind === "property") {
      const value = nextValue(direction) as ReadonlyMap<string, string | null>;
      return [
        {
          kind: "patch",
          nodeId,
          ops: names.map((property) => ({
            kind: "inline-style" as const,
            name: property,
            value: value.get(property) ?? null,
          })),
        },
      ];
    }
    const value = nextValue(direction) as string;
    if (input.kind === "content") return [{ kind: "content", nodeId, html: value }];
    return [
      {
        kind: "patch",
        nodeId,
        ops: [{ kind: "text", value }],
      },
    ];
  };
  const run = async (direction: "undo" | "redo"): Promise<HistoryOutcome> => {
    let reload = false;
    try {
      const waited = await queue.waitForFrame(frameId);
      if (!waited) return false;
      if (canEditFrame !== undefined && !canEditFrame(frameId)) return false;
      const current = await readHtml(queue, frameId);
      reload ||= current.mismatch;
      if (current.html === null) return "conflict";
      const target = readTarget(current.html, nodeId);
      if (!matches(target, direction)) return "conflict";
      if (input.kind === "property" && names.length === 0) return true;
      const next = nextValue(direction);
      const expected = expectedValue(direction);
      if (input.kind !== "property" && next === expected) return true;
      try {
        const result = queue.enqueue(opsFor(direction), null, frameId, name, {
          retain: false,
          ...(current.digest === undefined || !current.mismatch
            ? {}
            : { baseDigest: current.digest, baseHtml: current.html }),
        });
        if (await result.settled) return true;
        const latest = await readHtml(queue, frameId);
        reload ||= latest.mismatch;
        if (latest.html === null) return "conflict";
        return matches(readTarget(latest.html, nodeId), direction) ? false : "conflict";
      } catch {
        return false;
      }
    } finally {
      if (reload) queue.reloadRemote?.(frameId);
    }
  };
  return {
    frameId,
    undo: () => run("undo"),
    redo: () => run("redo"),
    ...(settled === undefined ? {} : { settled }),
  };
};
