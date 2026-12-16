import { MAX_SELECTION_HINT, MAX_SELECTION_SELECTOR, MAX_SELECTION_VIEWPORT } from "@artiflow/domain/html-bridge";
import { artboardPinsOf, type ScenePinFrameIdentity } from "@artiflow/domain/scene-thread-placement";

export const SCENE_PIN_CHANNEL = "artiflow-scene-pins";
export const SCENE_PIN_VERSION = 1;

export type ScenePinWire = {
  readonly id: string;
  readonly number: number;
  readonly selector: string;
  readonly textHint: string;
  readonly x: number;
  readonly y: number;
};

type ScenePinThread = {
  readonly id: string;
  readonly resolvedAt?: string | null;
  readonly anchor?: unknown;
};

export const scenePinThreadKeyOf = (threads: readonly ScenePinThread[]): string =>
  threads.map((thread) => `${thread.id}:${thread.resolvedAt ?? ""}:${JSON.stringify(thread.anchor)}`).join("\n");

export const scenePinWireOf = (
  threads: readonly ScenePinThread[],
  frameId: string,
  identity: ScenePinFrameIdentity | null,
  showResolved: boolean,
): ScenePinWire[] => {
  if (identity === null) return [];
  const rows = showResolved ? threads : threads.filter((thread) => (thread.resolvedAt ?? null) === null);
  return artboardPinsOf(rows, frameId, identity).map(({ id, number, selector, textHint, x, y }) => ({
    id,
    number,
    selector,
    textHint,
    x,
    y,
  }));
};

export type ScenePinPlaced = {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly visible: boolean;
};

export type ScenePinFrameEvent =
  | {
      readonly type: "placed";
      readonly scrollX: number;
      readonly scrollY: number;
      readonly pins: readonly ScenePinPlaced[];
    }
  | {
      readonly type: "select";
      readonly selector: string;
      readonly textHint: string;
      readonly x: number;
      readonly y: number;
      readonly viewportWidth: number;
    };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const ratio = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;

const placedOf = (value: unknown): ScenePinPlaced | null => {
  if (!record(value) || typeof value.id !== "string" || value.id === "") return null;
  if (!finite(value.left) || !finite(value.top) || typeof value.visible !== "boolean") return null;
  return { id: value.id, left: value.left, top: value.top, visible: value.visible };
};

export function scenePinFrameEventOf(value: unknown, nonce: string): ScenePinFrameEvent | null {
  if (!record(value) || value.channel !== SCENE_PIN_CHANNEL || value.version !== SCENE_PIN_VERSION) return null;
  if (value.nonce !== nonce) return null;
  if (value.type === "placed") {
    if (!finite(value.scrollX) || !finite(value.scrollY) || !Array.isArray(value.pins)) return null;
    const pins = value.pins.map(placedOf);
    if (pins.some((pin) => pin === null)) return null;
    return { type: "placed", scrollX: value.scrollX, scrollY: value.scrollY, pins: pins as ScenePinPlaced[] };
  }
  if (value.type !== "select") return null;
  if (typeof value.selector !== "string" || value.selector.length > MAX_SELECTION_SELECTOR) return null;
  if (typeof value.textHint !== "string" || value.textHint.length > MAX_SELECTION_HINT) return null;
  if (!ratio(value.x) || !ratio(value.y)) return null;
  if (typeof value.viewportWidth !== "number" || !Number.isSafeInteger(value.viewportWidth)) return null;
  if (value.viewportWidth < 1 || value.viewportWidth > MAX_SELECTION_VIEWPORT) return null;
  if (value.selector.trim() === "" && value.textHint.trim() === "") return null;
  return {
    type: "select",
    selector: value.selector,
    textHint: value.textHint,
    x: value.x,
    y: value.y,
    viewportWidth: value.viewportWidth,
  };
}

export const iframePointOf = (
  rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  client: { readonly x: number; readonly y: number },
  size: { readonly w: number; readonly h: number },
): { x: number; y: number } | null => {
  if (!(rect.width > 0) || !(rect.height > 0) || !(size.w > 0) || !(size.h > 0)) return null;
  const x = (client.x - rect.left) * (size.w / rect.width);
  const y = (client.y - rect.top) * (size.h / rect.height);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
};

const literal = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

export function scenePinBridgeScript(nonce: string): string {
  return `<script data-artiflow-scene-pins="${SCENE_PIN_CHANNEL}">
(() => {
  const CHANNEL = ${literal(SCENE_PIN_CHANNEL)};
  const VERSION = ${literal(SCENE_PIN_VERSION)};
  const NONCE = ${literal(nonce)};
  const HINT_LIMIT = ${literal(MAX_SELECTION_HINT)};
  const SELECTOR_LIMIT = ${literal(MAX_SELECTION_SELECTOR)};
  const VIEWPORT_MAX = ${literal(MAX_SELECTION_VIEWPORT)};
  const HINTS = ["h1","h2","h3","h4","p","li","td","th","figcaption","blockquote","button","a","span","div"];
  const SKIP = new Set(["html","head","body","script","style","meta","link","title"]);
  let pins = [];
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const cssEscape = (value) => Array.from(String(value)).map((character, index) => {
    const code = character.codePointAt(0) || 0;
    const leadingDigit = index === 0 && code >= 48 && code <= 57;
    if (code === 0) return "\\\\uFFFD";
    if ((code >= 1 && code <= 31) || code === 127 || leadingDigit) return "\\\\" + code.toString(16) + " ";
    if (code >= 128 || code === 45 || code === 95 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return character;
    return "\\\\" + character;
  }).join("");
  const cssString = (value) => String(value).replace(/["\\\\]/g, (character) => "\\\\" + character).replace(/\\n/g, "\\\\a ").replace(/[\\u0000-\\u001f\\u007f]/g, (character) => "\\\\" + (character.codePointAt(0) || 0).toString(16) + " ");
  const describe = (element) => {
    if (!element || SKIP.has((element.tagName || "").toLowerCase())) return null;
    if (element.id) return { selector: ("#" + cssEscape(element.id)).slice(0, SELECTOR_LIMIT), textHint: "" };
    const attributes = ["data-block","data-testid","data-widget","data-section","aria-label"];
    for (const name of attributes) {
      const value = element.getAttribute(name);
      if (value) return { selector: ("[" + name + '="' + cssString(value) + '"]').slice(0, SELECTOR_LIMIT), textHint: "" };
    }
    const text = (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, HINT_LIMIT);
    return text === "" ? null : { selector: "", textHint: text };
  };
  const unescapeId = (value) =>
    value.replace(/\\\\([0-9a-fA-F]{1,6}\\s?|[\\s\\S])/g, (match, escaped) => {
      if (!/^[0-9a-fA-F]/.test(escaped)) return escaped;
      const code = parseInt(escaped, 16);
      const rest = escaped.replace(/^[0-9a-fA-F]{1,6}\\s?/, "");
      if (code === 0 || code > 1114111 || (code >= 55296 && code <= 57343)) return String.fromCodePoint(65533) + rest;
      return String.fromCodePoint(code) + rest;
    });
  const resolveSelector = (selector) => {
    let matches = [];
    try { matches = Array.from(document.querySelectorAll(selector)); } catch (error) { matches = []; }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
    if (selector.charAt(0) === "#" && typeof document.getElementById === "function") {
      const found = document.getElementById(unescapeId(selector.slice(1)));
      return found ? found : null;
    }
    return null;
  };
  const resolve = (pin) => {
    try {
      const selector = (pin.selector || "").trim();
      if (selector !== "") {
        const bySelector = resolveSelector(selector);
        if (bySelector) return bySelector;
      }
      const hint = (pin.textHint || "").replace(/\\s+/g, " ").trim();
      if (!hint) return null;
      const candidates = Array.from(document.querySelectorAll(HINTS.join(","))).filter((element) => (element.textContent || "").replace(/\\s+/g, " ").trim().startsWith(hint));
      return candidates.length === 1 ? candidates[0] : null;
    } catch (error) {
      return null;
    }
  };
  const publish = () => {
    const scrollX = window.scrollX || 0;
    const scrollY = window.scrollY || 0;
    const placed = pins.map((pin) => {
      const element = resolve(pin);
      if (!element) return { id: pin.id, left: 0, top: 0, visible: false };
      const rect = element.getBoundingClientRect();
      return {
        id: pin.id,
        left: Math.round(rect.left + (window.scrollX || 0) + pin.x * rect.width),
        top: Math.round(rect.top + (window.scrollY || 0) + pin.y * rect.height),
        visible: true,
      };
    });
    post({ type: "placed", scrollX, scrollY, pins: placed });
  };
  const ratioOf = (value, size) => {
    if (!(size > 0) || typeof value !== "number" || !Number.isFinite(value)) return 0;
    const ratio = value / size;
    if (ratio <= 0) return 0;
    if (ratio >= 1) return 1;
    return ratio;
  };
  const selectAt = (x, y) => {
    const target = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
    const described = describe(target);
    if (described === null || !target) return;
    const rect = target.getBoundingClientRect();
    const viewportWidth = Math.round(window.innerWidth || document.documentElement.clientWidth || 0);
    if (!Number.isSafeInteger(viewportWidth) || viewportWidth < 1 || viewportWidth > VIEWPORT_MAX) return;
    post({
      type: "select",
      selector: described.selector,
      textHint: described.textHint,
      x: ratioOf(x - rect.left, rect.width),
      y: ratioOf(y - rect.top, rect.height),
      viewportWidth,
    });
  };
  const accept = (data) => {
    if (data === null || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (data.type === "pins" && Array.isArray(data.pins)) {
      pins = data.pins.filter((pin) => pin && typeof pin.id === "string");
      publish();
      return;
    }
    if (data.type === "hit" && typeof data.x === "number" && typeof data.y === "number") selectAt(data.x, data.y);
  };
  window.addEventListener("message", (event) => accept(event.data));
  window.addEventListener("scroll", publish, true);
  window.addEventListener("resize", publish);
})();
</script>`;
}
