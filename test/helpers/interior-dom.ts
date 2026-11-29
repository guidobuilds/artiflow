import vm from "node:vm";

export type FakeRect = { left: number; top: number; width: number; height: number };

export type FakeSpec = {
  tag: string;
  attrs?: Record<string, string>;
  styles?: Record<string, string>;
  text?: string;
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

export class FakeElement {
  readonly tagName: string;
  readonly attributes: Map<string, string>;
  readonly styles: Map<string, string>;
  readonly children: FakeElement[] = [];
  readonly rect: FakeRect;
  parentElement: FakeElement | null = null;
  #ownText: string;

  constructor(spec: FakeSpec) {
    this.tagName = spec.tag.toUpperCase();
    this.attributes = new Map(Object.entries(spec.attrs ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    this.styles = new Map(Object.entries(spec.styles ?? {}));
    this.#ownText = spec.text ?? "";
    this.rect = { ...DEFAULT_FAKE_RECT, ...spec.rect };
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

  get textContent(): string {
    return `${this.#ownText}${this.children.map((child) => child.textContent).join("")}`;
  }

  set textContent(value: string) {
    this.#ownText = value;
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
  }

  removeAttribute(name: string): void {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "style") this.styles.clear();
  }

  getBoundingClientRect(): FakeRect {
    return this.rect;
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
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (type === "message") listeners.push(handler);
    },
    getComputedStyle: (element: FakeElement) => ({
      getPropertyValue: (property: string) => element.styles.get(property) ?? "",
    }),
    postMessage: (message: unknown) => {
      posted.push(JSON.parse(JSON.stringify(message)));
    },
  };
  const documentObject: Record<string, unknown> = {
    readyState: "complete",
    documentElement: root,
    addEventListener: () => undefined,
    elementFromPoint: (x: number, y: number) => {
      const elements = flatten(root).reverse();
      return elements.find((element) => contains(element.rect, x, y)) ?? null;
    },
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
  return { window: windowObject, document: documentObject, root, posted, send, sendFrom, elementAt };
}

export function runBridge(body: string, frame: FakeFrame): void {
  vm.runInNewContext(body, { window: frame.window, document: frame.document, TextEncoder });
}
