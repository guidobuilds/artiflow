import vm from "node:vm";

export type FakeRect = { left: number; top: number; width: number; height: number };

type Listener = (event: unknown) => void;

export type ExecCall = { name: string; value: unknown };

function flattenFrom(element: FakeElement, into: FakeElement[] = []): FakeElement[] {
  into.push(element);
  for (const child of element.children) flattenFrom(child, into);
  return into;
}

function containsElement(root: FakeElement, target: FakeElement): boolean {
  if (root === target) return true;
  return root.children.some((child) => containsElement(child, target));
}

export class FakeRange {
  startContainer: unknown = null;
  endContainer: unknown = null;

  setStart(container: unknown, _start: number): void {
    this.startContainer = container;
  }

  setEnd(container: unknown, _end: number): void {
    this.endContainer = container;
  }

  selectNodeContents(container: unknown): void {
    this.startContainer = container;
    this.endContainer = container;
  }
}

export class FakeSelection {
  ranges: FakeRange[] = [];

  get rangeCount(): number {
    return this.ranges.length;
  }

  getRangeAt(index: number = 0): FakeRange {
    if (index === undefined) throw new Error(`no selection range at ${index}`);
    return this.ranges[index] ?? new FakeRange();
  }

  removeAllRanges(): void {
    this.ranges = [];
  }

  addRange(range: FakeRange): void {
    this.ranges.push(range);
  }
}

export type FakeSpec = {
  tag: string;
  attrs?: Record<string, string>;
  styles?: Record<string, string>;
  text?: string;
  textAfter?: string;
  rect?: Partial<FakeRect>;
  children?: FakeSpec[];
};

export const DEFAULT_FAKE_RECT: FakeRect = { left: 0, top: 0, width: 100, height: 40 };

const declarationsOf = (raw: string): [string, string][] => {
  const declarations: [string, string][] = [];
  for (const part of raw.split(";")) {
    const separator = part.indexOf(":");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim().toLowerCase();
    const value = part.slice(separator + 1).trim();
    if (name !== "") declarations.push([name, value]);
  }
  return declarations;
};

export class FakeText {
  readonly nodeType = 3;
  readonly parentElement: FakeElement;
  readonly textContent: string;

  constructor(parent: FakeElement, text: string) {
    this.parentElement = parent;
    this.textContent = text;
  }

  get parentNode(): FakeElement {
    return this.parentElement;
  }

  get nodeValue(): string {
    return this.textContent;
  }
}

export class FakeStyle {
  readonly declarations = new Map<string, string>();
  readonly owner: FakeElement;

  constructor(owner: FakeElement) {
    this.owner = owner;
  }

  setProperty(name: string, value: string): void {
    this.declarations.set(name, value);
    this.flush();
  }

  removeProperty(name: string): void {
    this.declarations.delete(name);
    this.flush();
  }

  getPropertyValue(name: string): string {
    return this.declarations.get(name) ?? "";
  }

  flush(): void {
    const text = [...this.declarations].map(([name, value]) => `${name}: ${value};`).join(" ");
    if (text === "") this.owner.attributes.delete("style");
    else this.owner.attributes.set("style", text);
  }

  reload(): void {
    const raw = this.owner.attributes.get("style");
    this.declarations.clear();
    if (raw !== undefined) for (const [name, value] of declarationsOf(raw)) this.declarations.set(name, value);
  }
}

export class FakeElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly attributes: Map<string, string>;
  readonly styles: Map<string, string>;
  readonly children: FakeElement[] = [];
  readonly rect: FakeRect;
  readonly style: FakeStyle;
  readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  #focused = false;
  blurred = false;
  innerHTML = "";
  parentElement: FakeElement | null = null;
  #ownText: string;
  #afterText: string;

  constructor(spec: FakeSpec) {
    this.tagName = spec.tag.toUpperCase();
    this.attributes = new Map(Object.entries(spec.attrs ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    this.styles = new Map(Object.entries(spec.styles ?? {}));
    this.#ownText = spec.text ?? "";
    this.#afterText = spec.textAfter ?? "";
    this.rect = { ...DEFAULT_FAKE_RECT, ...spec.rect };
    this.style = new FakeStyle(this);
    for (const child of spec.children ?? []) {
      const element = new FakeElement(child);
      element.parentElement = this;
      this.children.push(element);
    }
    const inline = this.attributes.get("style");
    if (inline !== undefined) for (const [name, value] of declarationsOf(inline)) this.styles.set(name, value);
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  get ownText(): string {
    return this.#ownText;
  }

  get contentEditable(): string {
    return this.attributes.get("contenteditable") ?? "inherit";
  }

  get focused(): boolean {
    return this.#focused;
  }

  focus(): void {
    this.#focused = true;
  }

  blur(): void {
    this.#focused = false;
    this.blurred = true;
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter((entry) => entry !== handler),
    );
  }

  emit(type: string, event: unknown = {}): void {
    for (const handler of this.listeners.get(type) ?? []) handler(event);
  }

  get textContent(): string {
    return `${this.#ownText}${this.children.map((child) => child.textContent).join("")}${this.#afterText}`;
  }

  set textContent(value: string) {
    this.#ownText = value;
    this.#afterText = "";
    for (const child of this.children) child.parentElement = null;
    this.children.length = 0;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  setAttribute(name: string, value: string): void {
    const key = name.toLowerCase();
    this.attributes.set(key, String(value));
    if (key !== "style") return;
    this.styles.clear();
    for (const [property, declaration] of declarationsOf(String(value))) this.styles.set(property, declaration);
    if (this.style) this.style.reload();
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "style") this.styles.clear();
    if (this.style) this.style.reload();
  }

  getBoundingClientRect(): FakeRect {
    return this.rect;
  }

  computedValueOf(property: string): string {
    const own = this.styles.get(property);
    if (own !== undefined && own !== "") return own;
    if ((property === "color" || property === "visibility") && this.parentElement !== null)
      return this.parentElement.computedValueOf(property);
    return "";
  }

  get parentNode(): FakeElement | null {
    return this.parentElement;
  }

  get childNodes(): (FakeElement | FakeText)[] {
    const nodes: (FakeElement | FakeText)[] = [];
    if (this.#ownText !== "") nodes.push(new FakeText(this, this.#ownText));
    for (const child of this.children) nodes.push(child);
    if (this.#afterText !== "") nodes.push(new FakeText(this, this.#afterText));
    return nodes;
  }

  get labels(): FakeElement[] {
    const rootOf = (element: FakeElement): FakeElement =>
      element.parentElement === null ? element : rootOf(element.parentElement);
    const all = flattenFrom(rootOf(this));
    const labels: FakeElement[] = [];
    for (const element of all) {
      if (element.tagName !== "LABEL") continue;
      const target = element.getAttribute("for");
      if (target !== null) {
        if (this.id !== "" && target === this.id) labels.push(element);
        continue;
      }
      if (containsElement(element, this)) labels.push(element);
    }
    return labels;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }

  appendChild(child: FakeElement): FakeElement {
    return this.insertBefore(child, null);
  }

  insertBefore(child: FakeElement, reference: FakeElement | null): FakeElement {
    const owner = child.parentElement;
    if (owner !== null) {
      const at = owner.children.indexOf(child);
      if (at >= 0) owner.children.splice(at, 1);
    }
    const index = reference === null ? -1 : this.children.indexOf(reference);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    child.parentElement = this;
    return child;
  }

  cloneNode(deep = false): FakeElement {
    const copy = new FakeElement({
      tag: this.tagName.toLowerCase(),
      attrs: Object.fromEntries(this.attributes),
      styles: Object.fromEntries(this.styles),
      text: this.#ownText,
      textAfter: this.#afterText,
      rect: this.rect,
    });
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }

  removeChild(child: FakeElement): FakeElement {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    child.parentElement = null;
    return child;
  }

  get nextElementSibling(): FakeElement | null {
    const parent = this.parentElement;
    if (parent === null) return null;
    return parent.children[parent.children.indexOf(this) + 1] ?? null;
  }
}

export type FakeFrame = {
  window: Record<string, unknown>;
  document: Record<string, unknown>;
  root: FakeElement;
  posted: unknown[];
  send: (data: unknown) => void;
  sendFrom: (source: unknown, data: unknown) => void;
  elementAt: (id: string) => FakeElement;
  execCalls: ExecCall[];
  selection: FakeSelection;
  setCommandState: (name: string, on: boolean) => void;
  setCommandValue: (name: string, value: string) => void;
  emitDocument: (type: string, event?: Record<string, unknown>) => void;
  select: (container: unknown, start: number, end: number) => void;
};

const flatten = (element: FakeElement, into: FakeElement[] = []): FakeElement[] => {
  into.push(element);
  for (const child of element.children) flatten(child, into);
  return into;
};

const contains = (rect: FakeRect, x: number, y: number): boolean =>
  x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;

export function createFakeFrame(spec: FakeSpec): FakeFrame {
  const root = new FakeElement(spec);
  const posted: unknown[] = [];
  const listeners: ((event: unknown) => void)[] = [];
  const execCalls: ExecCall[] = [];
  const commandStates = new Map<string, boolean>();
  const commandValues = new Map<string, string>();
  const selection = new FakeSelection();
  const parent = {
    id: "parent",
    postMessage: (message: unknown) => {
      posted.push(JSON.parse(JSON.stringify(message)));
    },
  };
  const windowObject: Record<string, unknown> = {
    parent,
    scrollX: 0,
    scrollY: 0,
    innerWidth: 800,
    innerHeight: 600,
    focused: false,
    focus: () => {
      windowObject.focused = true;
    },
    getSelection: () => selection,
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === "message") listeners.push(handler);
    },
    getComputedStyle: (element: FakeElement) => ({
      getPropertyValue: (property: string) => element.computedValueOf(property),
    }),
    postMessage: (message: unknown) => {
      posted.push(JSON.parse(JSON.stringify(message)));
    },
  };
  const documentListeners = new Map<string, Listener[]>();
  const documentObject: Record<string, unknown> = {
    readyState: "complete",
    documentElement: root,
    createElement: (tag: string) => new FakeElement({ tag }),
    addEventListener: (type: string, handler: Listener) => {
      const handlers = documentListeners.get(type) ?? [];
      handlers.push(handler);
      documentListeners.set(type, handlers);
    },
    removeEventListener: (type: string, handler: Listener) => {
      documentListeners.set(
        type,
        (documentListeners.get(type) ?? []).filter((entry) => entry !== handler),
      );
    },
    createRange: () => new FakeRange(),
    execCommand: (name: string, _ui: unknown, value: unknown) => {
      execCalls.push({ name, value });
      return true;
    },
    queryCommandState: (name: string) => commandStates.get(name) === true,
    queryCommandValue: (name: string) => commandValues.get(name) ?? "",
    elementFromPoint: (x: number, y: number) => {
      const elements = flatten(root).reverse();
      return elements.find((element) => contains(element.rect, x, y)) ?? null;
    },
    getElementById: (id: string) => flatten(root).find((element) => element.id === id) ?? null,
  };
  const send = (data: unknown): void => {
    for (const handler of listeners) handler({ source: parent, data });
  };
  const sendFrom = (source: unknown, data: unknown): void => {
    for (const handler of listeners) handler({ source, data });
  };
  const elementAt = (id: string): FakeElement => {
    const found = flatten(root).find((element) => element.id === id);
    if (found === undefined) throw new Error(`no fake element with id ${id}`);
    return found;
  };
  const emitDocument = (type: string, event: Record<string, unknown> = {}): void => {
    for (const handler of documentListeners.get(type) ?? []) handler(event);
  };
  const select = (container: unknown, start: number, end: number): void => {
    const range = new FakeRange();
    range.setStart(container, start);
    range.setEnd(container, end);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  return {
    window: windowObject,
    document: documentObject,
    root,
    posted,
    send,
    sendFrom,
    elementAt,
    execCalls,
    selection,
    setCommandState: (name: string, on: boolean): void => {
      commandStates.set(name, on);
    },
    setCommandValue: (name: string, value: string): void => {
      commandValues.set(name, value);
    },
    emitDocument,
    select,
  };
}

export function runBridge(body: string, frame: FakeFrame): void {
  vm.runInNewContext(body, { window: frame.window, document: frame.document, TextEncoder });
}
