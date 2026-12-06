export const BRIDGE_CHANNEL = "artiflow-comments";
export const BRIDGE_VERSION = 2;
export const MAX_BRIDGE_MESSAGES = 600;
export const BRIDGE_BUDGET_WINDOW_MS = 1_000;

export type BridgeNonce = string;

export type ParentCommand =
  { type: "pins"; pins: BridgePin[] } | { type: "mode"; on: boolean } | { type: "focus"; id: string | null };

export type SelectionLocator = {
  selector: string;
  textHint: string;
  x: number;
  y: number;
  viewportWidth: number;
};

export type BridgeRange = { start: number; end: number };
export type BridgeTextRange = BridgeRange & { quotedText: string };
export type BridgePinRange = BridgeRange & { digest: string };

export type FrameEvent =
  | { type: "geometry"; id: string; x: number; y: number; visible: boolean }
  | {
      type: "pick";
      selector: string;
      textHint: string;
      range?: BridgeTextRange;
      x: number;
      y: number;
      viewportWidth: number;
      viewportX?: number;
      viewportY: number;
    }
  | ({ type: "select" } & SelectionLocator)
  | { type: "cancel" }
  | { type: "dismiss" }
  | { type: "pin-click"; id: string }
  | { type: "scroll"; x?: number; y: number }
  | { type: "ready" };

export type Envelope = { channel: string; version: number; nonce: string };

export type BridgeMessage = Envelope & (ParentCommand | FrameEvent);

export type BridgePin = {
  id: string;
  number: number;
  selector: string;
  textHint: string;
  x: number;
  y: number;
  stale: boolean;
  range?: BridgePinRange;
};

export type PinnableThread = { readonly id: string; readonly anchor?: unknown };

type AnchorShape = {
  kind?: string;
  selector?: unknown;
  textHint?: unknown;
  point?: { x: number; y: number };
  x?: unknown;
  y?: unknown;
  range?: unknown;
};

const quoteDigestOf = (text: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
};

const pinRangeOf = (value: unknown): BridgePinRange | undefined => {
  if (!isRecord(value)) return undefined;
  const { start, end, quotedText } = value;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined;
  if (typeof start !== "number" || typeof end !== "number") return undefined;
  if (typeof quotedText !== "string" || quotedText.length < 1) return undefined;
  return { start, end, digest: quoteDigestOf(quotedText) };
};

export const bridgePins = (threads: readonly PinnableThread[]): BridgePin[] =>
  threads.flatMap((thread, index): BridgePin[] => {
    const anchor = thread.anchor;
    if (anchor === null || typeof anchor !== "object") return [];
    const shape = anchor as AnchorShape;
    if (shape.kind === "element") {
      const range = pinRangeOf(shape.range);
      return [
        {
          id: thread.id,
          number: index + 1,
          selector: typeof shape.selector === "string" ? shape.selector : "",
          textHint: typeof shape.textHint === "string" ? shape.textHint : "",
          x: shape.point?.x ?? 0.5,
          y: shape.point?.y ?? 0.5,
          stale: false,
          ...(range === undefined ? {} : { range }),
        },
      ];
    }
    if (shape.kind === "page-point")
      return [
        {
          id: thread.id,
          number: index + 1,
          selector: "",
          textHint: "",
          x: typeof shape.x === "number" ? shape.x : 0.5,
          y: typeof shape.y === "number" ? shape.y : 0,
          stale: true,
        },
      ];
    return [];
  });

export type {
  ElementLike,
  PickedAnchor,
  Resolution,
  Structure,
} from "./html-locator.ts";
export {
  cssEscape,
  cssString,
  describeElement,
  resolveElement,
} from "./html-locator.ts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === "string";

export const MAX_SELECTION_SELECTOR = 512;
export const MAX_SELECTION_HINT = 120;
export const MAX_SELECTION_VIEWPORT = 1_000_000;

const SELECT_KEYS = new Set(["channel", "version", "nonce", "type", "selector", "textHint", "x", "y", "viewportWidth"]);
const ratio = (value: unknown): boolean => isFiniteNumber(value) && value >= 0 && value <= 1;

const validSelection = (raw: Record<string, unknown>): boolean =>
  Object.keys(raw).every((key) => SELECT_KEYS.has(key)) &&
  isString(raw.selector) &&
  raw.selector.length <= MAX_SELECTION_SELECTOR &&
  isString(raw.textHint) &&
  raw.textHint.length <= MAX_SELECTION_HINT &&
  ratio(raw.x) &&
  ratio(raw.y) &&
  isFiniteNumber(raw.viewportWidth) &&
  Number.isSafeInteger(raw.viewportWidth) &&
  raw.viewportWidth >= 1 &&
  raw.viewportWidth <= MAX_SELECTION_VIEWPORT;

const validPinRange = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  return (
    Number.isSafeInteger(value.start) &&
    Number.isSafeInteger(value.end) &&
    typeof value.start === "number" &&
    typeof value.end === "number" &&
    value.start >= 0 &&
    value.end > value.start &&
    isString(value.digest) &&
    /^[0-9a-f]{8}$/.test(value.digest)
  );
};

const validPickRange = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (!Number.isSafeInteger(value.start) || !Number.isSafeInteger(value.end)) return false;
  if (typeof value.start !== "number" || typeof value.end !== "number" || value.start < 0) return false;
  if (!isString(value.quotedText) || value.quotedText.length < 1 || value.quotedText.length > 500) return false;
  return value.end - value.start === value.quotedText.length;
};

const validCommand = (raw: Record<string, unknown>): boolean => {
  switch (raw.type) {
    case "pins":
      return (
        Array.isArray(raw.pins) &&
        raw.pins.length <= 200 &&
        raw.pins.every(
          (pin) =>
            isRecord(pin) &&
            isString(pin.id) &&
            pin.id.length > 0 &&
            typeof pin.number === "number" &&
            Number.isSafeInteger(pin.number) &&
            isString(pin.selector) &&
            isString(pin.textHint) &&
            isFiniteNumber(pin.x) &&
            isFiniteNumber(pin.y) &&
            typeof pin.stale === "boolean" &&
            (pin.range === undefined || validPinRange(pin.range)),
        )
      );
    case "mode":
      return typeof raw.on === "boolean";
    case "focus":
      return raw.id === null || (isString(raw.id) && raw.id.length > 0);
    case "geometry":
      return (
        isString(raw.id) &&
        raw.id.length > 0 &&
        isFiniteNumber(raw.x) &&
        isFiniteNumber(raw.y) &&
        typeof raw.visible === "boolean"
      );
    case "pick":
      return (
        isString(raw.selector) &&
        raw.selector.length <= 512 &&
        isString(raw.textHint) &&
        raw.textHint.length <= 120 &&
        (raw.range === undefined || validPickRange(raw.range)) &&
        isFiniteNumber(raw.x) &&
        isFiniteNumber(raw.y) &&
        isFiniteNumber(raw.viewportWidth) &&
        (raw.viewportX === undefined || isFiniteNumber(raw.viewportX)) &&
        isFiniteNumber(raw.viewportY)
      );
    case "select":
      return validSelection(raw);
    case "pin-click":
      return isString(raw.id) && raw.id.length > 0;
    case "scroll":
      return isFiniteNumber(raw.y) && (raw.x === undefined || isFiniteNumber(raw.x));
    case "cancel":
    case "dismiss":
    case "ready":
      return true;
    default:
      return false;
  }
};

export type ValidationFailure =
  "not-an-object" | "wrong-channel" | "wrong-version" | "wrong-source" | "wrong-nonce" | "budget" | "schema";

export type ValidationResult = { ok: true; message: BridgeMessage } | { ok: false; reason: ValidationFailure };

export function createMessageBudget(
  limit = MAX_BRIDGE_MESSAGES,
  windowMs = BRIDGE_BUDGET_WINDOW_MS,
  now: () => number = () => Date.now(),
): { take(): boolean; used(): number } {
  let used = 0;
  let openedAt = now();
  const roll = (): void => {
    const current = now();
    if (windowMs > 0 && current - openedAt >= windowMs) {
      openedAt = current;
      used = 0;
    }
  };
  return {
    take: () => {
      roll();
      if (used >= limit) return false;
      used += 1;
      return true;
    },
    used: () => {
      roll();
      return used;
    },
  };
}

export function parseBridgeMessage(
  raw: unknown,
  context: { nonce: BridgeNonce; source: unknown; frame: unknown; budget?: { take(): boolean } },
): ValidationResult {
  if (!isRecord(raw)) return { ok: false, reason: "not-an-object" };
  if (context.budget !== undefined && !context.budget.take()) return { ok: false, reason: "budget" };
  if (context.frame !== undefined && context.source !== context.frame) return { ok: false, reason: "wrong-source" };
  if (raw.channel !== BRIDGE_CHANNEL) return { ok: false, reason: "wrong-channel" };
  if (raw.version !== BRIDGE_VERSION) return { ok: false, reason: "wrong-version" };
  if (raw.nonce !== context.nonce) return { ok: false, reason: "wrong-nonce" };
  if (!validCommand(raw)) return { ok: false, reason: "schema" };
  return { ok: true, message: raw as BridgeMessage };
}

export function encodeCommand(command: ParentCommand, nonce: BridgeNonce): BridgeMessage {
  return { channel: BRIDGE_CHANNEL, version: BRIDGE_VERSION, nonce, ...command };
}

export const FORBIDDEN_PAYLOAD_KEYS = ["body", "quotedText", "author", "text", "comment"] as const;

export function commandCarriesCommentText(command: ParentCommand): boolean {
  const json = JSON.stringify(command);
  return FORBIDDEN_PAYLOAD_KEYS.some((key) => json.includes(`"${key}"`));
}

export const pointInBox = (
  box: { left: number; top: number; width: number; height: number },
  at: { x: number; y: number },
) => ({
  x: box.width === 0 ? 0 : Math.min(1, Math.max(0, (at.x - box.left) / box.width)),
  y: box.height === 0 ? 0 : Math.min(1, Math.max(0, (at.y - box.top) / box.height)),
});
