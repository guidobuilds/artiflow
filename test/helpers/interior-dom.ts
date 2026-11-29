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
    this.written = true;
    const text = [...this.declarations].map(([name, value]) => `${name}: ${value};`).join(" ");
    if (text === "") this.owner.attributes.delete("style");
    else this.owner.attributes.set("style", text);
  }
}

export class FakeElement {
  readonly tagName: string;
  readonly attributes: Map<string, string>;
  readonly styles: Map<string, string>;
  readonly children: FakeElement[] = [];
  readonly ownText: string;
  readonly rect: FakeRect;
  readonly style: FakeStyle;
  parentElement: FakeElement | null = null;

  constructor(spec: FakeSpec) {
    this.tagName = spec.tag.toUpperCase();
    this.attributes = new Map(Object.entries(spec.attrs ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    this.styles = new Map(Object.entries(spec.styles ?? {}));
    this.ownText = spec.text ?? "";
    this.rect = { ...DEFAULT_FAKE_RECT, ...spec.rect };
    this.style = new FakeStyle(this);
    for (const child of spec.children ?? []) {
      const element = new FakeElement(child);
      element.parentElement = this;
      this.children.push(element);
    }
  }

  get id(): string {
    return this.attributes.get("id") ?? "";
  }

  get textContent(): string {
    return `${this.ownText}${this.children.map((child) => child.textContent).join("")}`;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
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
