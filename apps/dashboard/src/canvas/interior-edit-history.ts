import type { ArtboardOp } from "@artiflow/domain/artboard-edits";

import type { HistoryOutcome, InteriorHistoryStep } from "./hooks/useSceneHistory.ts";

export type InlineDeclaration = { readonly name: string; readonly value: string | null };

export type InlineDeclarationInput =
  | Readonly<Record<string, string | null>>
  | readonly InlineDeclaration[]
  | readonly { readonly kind: "inline-style"; readonly name: string; readonly value: string | null }[];

export type InteriorHistoryWriteOutcome = "saved" | "conflict" | "dropped";

export type InteriorHistoryQueue = {
  readonly enqueue: (
    ops: readonly ArtboardOp[],
    fallback?: readonly ArtboardOp[] | null,
    frameId?: string,
    name?: string,
    options?: {
      readonly retain?: boolean;
      readonly baseDigest?: string;
      readonly baseHtml?: string | null;
      readonly restores?: string;
      readonly recorded?: boolean;
    },
  ) => {
    readonly settled: Promise<boolean>;
    readonly outcome?: Promise<InteriorHistoryWriteOutcome>;
    readonly digest?: Promise<string | null>;
  };
  readonly waitForFrame: (frameId: string) => Promise<boolean>;
  readonly forgetLineage?: (frameId: string) => void;
};

type DigestInput = string | Promise<string | null> | null;

type CommonInput = {
  readonly frameId: string;
  readonly nodeId: string;
  readonly queue: InteriorHistoryQueue;
  readonly name?: string;
  readonly settled?: Promise<boolean>;
  readonly canEditFrame?: (frameId: string) => boolean;
  readonly digest?: Promise<string | null> | string | null;
  readonly beforeDigest?: DigestInput;
  readonly afterDigest?: DigestInput;
  readonly baseDigest?: DigestInput;
  readonly confirmedDigest?: DigestInput;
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

export const interiorEditHistoryStep = (input: InteriorEditHistoryInput): InteriorHistoryStep => {
  const { frameId, nodeId, queue, name, settled, canEditFrame, digest: writeDigest } = input;
  const before = input.kind === "property" ? declarationMapOf(input.before) : new Map<string, string | null>();
  const after = input.kind === "property" ? declarationMapOf(input.after) : new Map<string, string | null>();
  const names = input.kind === "property" ? changedNamesOf(before, after) : [];
  const beforeText = input.kind === "property" ? "" : input.before;
  const afterText = input.kind === "property" ? "" : input.after;
  const afterDigest = input.afterDigest ?? input.confirmedDigest ?? null;
  const staticDigest = (value: DigestInput): string | null => (typeof value === "string" ? value : null);
  let editedDigest: string | null =
    typeof writeDigest === "string" || writeDigest === null ? writeDigest : staticDigest(afterDigest);
  let restoredDigest: string | null = staticDigest(input.beforeDigest ?? input.baseDigest ?? null);
  const pendingDigest: Promise<string | null> | null =
    typeof writeDigest === "object" && writeDigest !== null
      ? Promise.resolve(writeDigest).then(
          (value) => {
            if (editedDigest === null) editedDigest = value;
            return value;
          },
          () => null,
        )
      : null;
  const restoredPending: Promise<string | null> | null =
    typeof input.beforeDigest === "object" || typeof input.baseDigest === "object"
      ? Promise.resolve(input.beforeDigest ?? input.baseDigest ?? null).then(
          (value) => {
            if (restoredDigest === null) restoredDigest = value;
            return value;
          },
          () => null,
        )
      : null;
  const nextValue = (direction: "undo" | "redo"): ReadonlyMap<string, string | null> | string =>
    input.kind === "property" ? (direction === "undo" ? before : after) : direction === "undo" ? beforeText : afterText;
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
    try {
      const waited = await queue.waitForFrame(frameId);
      if (!waited) return false;
      if (editedDigest === null && pendingDigest !== null) await pendingDigest;
      if (restoredDigest === null && restoredPending !== null) await restoredPending;
      if (canEditFrame !== undefined && !canEditFrame(frameId)) return false;
      if (input.kind === "property" && names.length === 0) return true;
      if (input.kind !== "property" && beforeText === afterText) return true;
      const baseDigest = direction === "undo" ? editedDigest : restoredDigest;
      if (baseDigest === null) return "conflict";
      const restores = direction === "undo" ? restoredDigest : editedDigest;
      let result: ReturnType<InteriorHistoryQueue["enqueue"]>;
      try {
        result = queue.enqueue(opsFor(direction), null, frameId, name, {
          retain: false,
          baseDigest,
          recorded: true,
          ...(restores === null ? {} : { restores }),
        });
      } catch {
        return false;
      }
      const outcome =
        result.outcome === undefined ? ((await result.settled) ? "saved" : "dropped") : await result.outcome;
      if (outcome === "conflict") return "conflict";
      if (outcome === "dropped") return false;
      const confirmed = result.digest === undefined ? null : await result.digest.catch(() => null);
      if (confirmed !== null) {
        if (direction === "undo") restoredDigest = confirmed;
        else editedDigest = confirmed;
      }
      return true;
    } catch {
      return false;
    }
  };
  return {
    frameId,
    undo: () => run("undo"),
    redo: () => run("redo"),
    forget: () => {
      queue.forgetLineage?.(frameId);
    },
    ...(settled === undefined ? {} : { settled }),
  };
};
