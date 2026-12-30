import { interiorNamingTextOf, type InteriorNode } from "./interior-protocol.ts";

export type InteriorLayerType =
  | "artboard"
  | "button"
  | "link"
  | "tab"
  | "menu-item"
  | "switch"
  | "checkbox"
  | "radio"
  | "navigation"
  | "dialog"
  | "list"
  | "list-item"
  | "table"
  | "heading"
  | "image"
  | "icon"
  | "video"
  | "drawing"
  | "embedded-page"
  | "text-field"
  | "password-field"
  | "text-area"
  | "select"
  | "header"
  | "footer"
  | "main"
  | "form"
  | "grid"
  | "row"
  | "column"
  | "text"
  | "shape"
  | "group";

export type InteriorLayerName = {
  readonly type: InteriorLayerType;
  readonly name: string | null;
  readonly hidden: boolean;
};

export type InteriorDisplayedRow = {
  readonly id: string;
  readonly type: InteriorLayerType;
  readonly name: string | null;
  readonly hidden: boolean;
  readonly number: number | null;
  readonly total: number;
  readonly branch: boolean;
  readonly forcedOpen: boolean;
  readonly selectionOnly: boolean;
  readonly children: readonly InteriorDisplayedRow[];
};

export type InteriorDisplayedTree = {
  readonly root: InteriorDisplayedRow;
  readonly artboardId: string;
  readonly bodyId: string;
  readonly count: number;
};

type BaseTreeNode = {
  readonly node: InteriorNode;
  readonly children: readonly BaseTreeNode[];
};

type RowMeta = {
  readonly type: InteriorLayerType;
  readonly name: string | null;
  readonly hidden: boolean;
};

type Analysis = {
  readonly names: ReadonlyMap<string, InteriorLayerName>;
  readonly meta: ReadonlyMap<string, RowMeta>;
  readonly bodyNode: InteriorNode;
  readonly bodyId: string;
  readonly count: number;
};

const ROLE_TYPES: Readonly<Record<string, InteriorLayerType>> = {
  button: "button",
  link: "link",
  tab: "tab",
  menuitem: "menu-item",
  switch: "switch",
  checkbox: "checkbox",
  navigation: "navigation",
  dialog: "dialog",
  list: "list",
  listitem: "list-item",
  table: "table",
  heading: "heading",
  img: "image",
  image: "image",
};

const OWN_TEXT_TYPES = new Set<InteriorLayerType>(["text", "heading", "button", "link", "tab", "menu-item"]);

const INLINE_TAGS = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "label",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);

const TECHNICAL_TAGS = new Set([
  "head",
  "script",
  "style",
  "template",
  "noscript",
  "meta",
  "link",
  "title",
  "base",
  "br",
  "wbr",
  "source",
  "track",
  "param",
  "option",
  "optgroup",
  "datalist",
]);

const tagOf = (node: InteriorNode): string => node.tag.toLowerCase();

const normalize = (value: string | undefined): string => interiorNamingTextOf(value ?? "");

const hasNameContent = (value: string, type: InteriorLayerType): boolean => {
  if (value === "") return false;
  if (type === "text" || type === "button" || type === "link") return true;
  return /[\p{L}\p{N}]/u.test(value);
};

const hiddenOf = (node: InteriorNode): boolean => node.naming?.hidden === true || node.naming?.assistive === true;

const isTechnical = (node: InteriorNode): boolean => {
  const tag = tagOf(node);
  if (tag === "html" || tag === "body") return false;
  if (TECHNICAL_TAGS.has(tag)) return true;
  return tag === "input" && (node.naming?.inputType ?? "").toLowerCase() === "hidden";
};

const transparentPaint = (value: string | undefined): boolean => {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "" || text === "transparent") return true;
  if (text.startsWith("#")) {
    if (text.length === 5 && text.charAt(4) === "0") return true;
    if (text.length === 9 && text.slice(7) === "00") return true;
    return false;
  }
  if (text.startsWith("rgb") || text.startsWith("hsl")) {
    const open = text.indexOf("(");
    const close = text.lastIndexOf(")");
    if (open < 0 || close <= open) return false;
    const inner = text.slice(open + 1, close).trim();
    let alpha: string | null = null;
    if (inner.includes("/")) alpha = inner.slice(inner.indexOf("/") + 1).trim();
    else {
      const parts = inner.split(",");
      if (parts.length === 4) alpha = (parts[3] ?? "").trim();
    }
    if (alpha === null) return false;
    const numeric = Number.parseFloat(alpha);
    return Number.isFinite(numeric) && numeric === 0;
  }
  return false;
};

const borderWidthsOf = (value: string | undefined): number[] =>
  (value ?? "")
    .trim()
    .split(/\s+/)
    .filter((token) => token !== "")
    .map((token) => Number.parseFloat(token))
    .filter((value) => Number.isFinite(value));

const hasPaint = (styles: Readonly<Record<string, string>>): boolean => {
  if (!transparentPaint(styles["background-color"])) return true;
  const image = (styles["background-image"] ?? "").trim().toLowerCase();
  if (image !== "" && image !== "none") return true;
  const borderStyle = (styles["border-style"] ?? "").trim().toLowerCase();
  if (borderStyle !== "" && borderStyle !== "none" && borderStyle !== "hidden") {
    if (borderWidthsOf(styles["border-width"]).some((width) => width > 0)) return true;
  }
  return false;
};

const roleTypeOf = (node: InteriorNode): InteriorLayerType | null => {
  const role = node.naming?.role;
  if (role === undefined) return null;
  return ROLE_TYPES[role] ?? null;
};

const nativeTypeOf = (node: InteriorNode): InteriorLayerType | null => {
  const tag = tagOf(node);
  if (tag === "button") return "button";
  if (tag === "a") return node.role === "button" ? "link" : null;
  if (/^h[1-6]$/.test(tag)) return "heading";
  if (tag === "img" || tag === "picture") return "image";
  if (tag === "svg") return "icon";
  if (tag === "video") return "video";
  if (tag === "canvas") return "drawing";
  if (tag === "iframe") return "embedded-page";
  if (tag === "input") {
    const inputType = (node.naming?.inputType ?? "").toLowerCase();
    if (inputType === "button" || inputType === "submit" || inputType === "reset" || inputType === "image") {
      return "button";
    }
    if (inputType === "password") return "password-field";
    if (inputType === "checkbox") return "checkbox";
    if (inputType === "radio") return "radio";
    return "text-field";
  }
  if (tag === "textarea") return "text-area";
  if (tag === "select") return "select";
  if (tag === "nav") return "navigation";
  if (tag === "header") return "header";
  if (tag === "footer") return "footer";
  if (tag === "main") return "main";
  if (tag === "form") return "form";
  if (tag === "ul" || tag === "ol") return "list";
  if (tag === "li") return "list-item";
  if (tag === "table") return "table";
  return null;
};

const displayableChildrenOf = (node: InteriorNode): readonly InteriorNode[] =>
  node.children.filter((child) => !isTechnical(child));

const ownTextContentOf = (node: InteriorNode): string => normalize(node.naming?.text);

const hasOwnTextContent = (node: InteriorNode): boolean =>
  node.naming?.hasText === true || ownTextContentOf(node) !== "";

const hasOwnVisibleText = (node: InteriorNode): boolean =>
  node.naming?.hidden !== true && node.naming?.assistive !== true && hasOwnTextContent(node);

const isInlineNode = (node: InteriorNode): boolean => {
  const display = (node.styles.display ?? "").trim().toLowerCase();
  if (display === "inline" || display === "inline-block" || display === "inline-flex" || display === "inline-grid") {
    return true;
  }
  if (display !== "") return false;
  return INLINE_TAGS.has(tagOf(node));
};

const typeOf = (node: InteriorNode): InteriorLayerType => {
  const tag = tagOf(node);
  if (tag === "html" || tag === "body") return "artboard";
  const roleType = roleTypeOf(node);
  if (roleType !== null) return roleType;
  const nativeType = nativeTypeOf(node);
  if (nativeType !== null) return nativeType;
  const children = displayableChildrenOf(node);
  const hasChildren = children.length > 0;
  const ownText = hasOwnTextContent(node);
  if (hasChildren && !(ownText && children.every(isInlineNode))) {
    const display = (node.styles.display ?? "").toLowerCase();
    if (display === "grid" || display === "inline-grid") return "grid";
    if (display === "flex" || display === "inline-flex") {
      return (node.styles["flex-direction"] ?? "").toLowerCase().startsWith("column") ? "column" : "row";
    }
    if (node.role === "row") return "row";
    return "column";
  }
  if (ownText) return "text";
  if (!hasChildren && hasPaint(node.styles)) return "shape";
  return "group";
};

const isContainerNamingType = (type: InteriorLayerType): boolean => type !== "artboard" && !OWN_TEXT_TYPES.has(type);

const isWrapperNode = (node: InteriorNode, displayedChildCount: number): boolean => {
  if (node.naming?.hidden === true || node.naming?.assistive === true) return false;
  if (displayedChildCount !== 1) return false;
  if (hasOwnVisibleText(node)) return false;
  if (normalize(node.naming?.name) !== "") return false;
  if (normalize(node.naming?.label) !== "") return false;
  if (roleTypeOf(node) !== null) return false;
  if (nativeTypeOf(node) !== null) return false;
  if (hasPaint(node.styles)) return false;
  return true;
};

const simpleNameOf = (node: InteriorNode, type: InteriorLayerType): string | null => {
  if (type === "artboard") return null;
  const explicit = normalize(node.naming?.name);
  if (hasNameContent(explicit, type)) return explicit;
  if (node.naming?.hidden === true || node.naming?.assistive === true) return null;
  const label = normalize(node.naming?.label);
  if (hasNameContent(label, type)) return label;
  if (OWN_TEXT_TYPES.has(type)) {
    const text = ownTextContentOf(node);
    if (hasNameContent(text, type)) return text;
  }
  return null;
};

const buildBaseChildren = (parent: InteriorNode): BaseTreeNode[] => {
  const out: BaseTreeNode[] = [];
  for (const child of parent.children) {
    if (isTechnical(child)) continue;
    if (tagOf(child) === "svg") {
      out.push({ node: child, children: [] });
      continue;
    }
    const childChildren = buildBaseChildren(child);
    if (isWrapperNode(child, childChildren.length)) {
      const promoted = childChildren[0];
      if (promoted !== undefined) out.push(promoted);
      continue;
    }
    out.push({ node: child, children: childChildren });
  }
  return out;
};

const countBaseNodes = (nodes: readonly BaseTreeNode[]): number =>
  nodes.reduce((total, entry) => total + 1 + countBaseNodes(entry.children), 0);

const analyze = (root: InteriorNode): Analysis => {
  const rootTag = tagOf(root);
  let bodyNode: InteriorNode | null = null;
  if (rootTag === "html") bodyNode = root.children.find((child) => tagOf(child) === "body") ?? null;
  else if (rootTag === "body") bodyNode = root;
  if (bodyNode === null) bodyNode = root;
  const bodyId = bodyNode.id;
  const artboardChildren = buildBaseChildren(bodyNode);
  const meta = new Map<string, RowMeta>();
  const typeCache = new Map<string, InteriorLayerType>();
  const typeFor = (node: InteriorNode): InteriorLayerType => {
    const known = typeCache.get(node.id);
    if (known !== undefined) return known;
    const type = typeOf(node);
    typeCache.set(node.id, type);
    return type;
  };

  if (rootTag === "html" || rootTag === "body") {
    meta.set(root.id, { type: "artboard", name: null, hidden: false });
    if (bodyId !== root.id) meta.set(bodyId, { type: "artboard", name: null, hidden: false });
  } else {
    const type = typeFor(root);
    meta.set(root.id, { type, name: simpleNameOf(root, type), hidden: hiddenOf(root) });
  }

  const resolveSimple = (nodes: readonly BaseTreeNode[]): void => {
    for (const entry of nodes) {
      const type = typeFor(entry.node);
      if (!isContainerNamingType(type)) {
        meta.set(entry.node.id, {
          type,
          name: simpleNameOf(entry.node, type),
          hidden: hiddenOf(entry.node),
        });
      }
      resolveSimple(entry.children);
    }
  };
  resolveSimple(artboardChildren);

  const findFirstHeading = (nodes: readonly BaseTreeNode[]): BaseTreeNode | null => {
    for (const entry of nodes) {
      const metaEntry = meta.get(entry.node.id);
      if (metaEntry?.type === "heading" && !hiddenOf(entry.node) && metaEntry.name !== null) return entry;
      const nested = findFirstHeading(entry.children);
      if (nested !== null) return nested;
    }
    return null;
  };

  const findFirstTextSource = (
    tree: BaseTreeNode,
    type: InteriorLayerType,
  ): { readonly id: string; readonly text: string } | null => {
    const check = (node: InteriorNode): { readonly id: string; readonly text: string } | null => {
      if (node.naming?.hidden === true || node.naming?.assistive === true) return null;
      const text = ownTextContentOf(node);
      if (hasNameContent(text, type)) return { id: node.id, text };
      return null;
    };
    const own = check(tree.node);
    if (own !== null) return own;
    for (const child of tree.children) {
      const found = findFirstTextSource(child, type);
      if (found !== null) return found;
    }
    return null;
  };

  const containerNameOf = (
    tree: BaseTreeNode,
    type: InteriorLayerType,
    borrowed: ReadonlySet<string>,
  ): { readonly name: string | null; readonly sourceId: string | null } => {
    const node = tree.node;
    const explicit = normalize(node.naming?.name);
    if (hasNameContent(explicit, type)) return { name: explicit, sourceId: null };
    if (node.naming?.hidden === true || node.naming?.assistive === true) return { name: null, sourceId: null };
    const label = normalize(node.naming?.label);
    if (hasNameContent(label, type)) return { name: label, sourceId: null };
    const heading = findFirstHeading(tree.children);
    if (heading !== null) {
      const headingName = meta.get(heading.node.id)?.name ?? null;
      if (headingName !== null && hasNameContent(headingName, type)) {
        if (!borrowed.has(heading.node.id)) return { name: headingName, sourceId: heading.node.id };
        return { name: null, sourceId: null };
      }
    }
    const textSource = findFirstTextSource(tree, type);
    if (textSource !== null && !borrowed.has(textSource.id)) {
      return { name: textSource.text, sourceId: textSource.id };
    }
    return { name: null, sourceId: null };
  };

  const resolveContainers = (nodes: readonly BaseTreeNode[], borrowed: ReadonlySet<string>): void => {
    for (const entry of nodes) {
      const type = typeFor(entry.node);
      if (isContainerNamingType(type)) {
        const resolved = containerNameOf(entry, type, borrowed);
        meta.set(entry.node.id, {
          type,
          name: resolved.name,
          hidden: hiddenOf(entry.node),
        });
        const nextBorrowed = resolved.sourceId === null ? borrowed : new Set([...borrowed, resolved.sourceId]);
        resolveContainers(entry.children, nextBorrowed);
      } else {
        resolveContainers(entry.children, borrowed);
      }
    }
  };
  resolveContainers(artboardChildren, new Set());

  const addRemaining = (node: InteriorNode): void => {
    if (isTechnical(node)) return;
    if (!meta.has(node.id)) {
      const type = typeFor(node);
      meta.set(node.id, { type, name: null, hidden: hiddenOf(node) });
    }
    if (tagOf(node) === "svg") return;
    for (const child of node.children) addRemaining(child);
  };
  addRemaining(rootTag === "html" && bodyNode !== root ? bodyNode : root);

  const names = new Map<string, InteriorLayerName>();
  for (const [id, entry] of meta) {
    names.set(id, { type: entry.type, name: entry.name, hidden: entry.hidden });
  }

  return {
    names,
    meta,
    bodyNode,
    bodyId,
    count: 1 + countBaseNodes(artboardChildren),
  };
};

const analysisCache = new WeakMap<InteriorNode, Analysis>();

const analyzeCached = (root: InteriorNode): Analysis => {
  const known = analysisCache.get(root);
  if (known !== undefined) return known;
  const analysis = analyze(root);
  analysisCache.set(root, analysis);
  return analysis;
};

export const interiorLayerNamesOf = (root: InteriorNode): ReadonlyMap<string, InteriorLayerName> =>
  analyzeCached(root).names;

const findSvgPath = (
  node: InteriorNode,
  selectedId: string,
  path: readonly InteriorNode[] = [],
): readonly InteriorNode[] | null => {
  const nextPath = [...path, node];
  if (node.id === selectedId) return nextPath;
  for (const child of node.children) {
    const found = findSvgPath(child, selectedId, nextPath);
    if (found !== null) return found;
  }
  return null;
};

export function interiorDisplayedTreeOf(input: {
  readonly root: InteriorNode;
  readonly artboardName?: string;
  readonly selected?: string | null;
}): InteriorDisplayedTree {
  const analysis = analyzeCached(input.root);
  const selected = input.selected ?? null;
  const rootTag = tagOf(input.root);
  const artboardRoot = rootTag === "html" || rootTag === "body";
  const rowFor = (
    node: InteriorNode,
    children: readonly InteriorDisplayedRow[],
    forced: boolean,
    forcedOpen = forced,
  ): InteriorDisplayedRow => {
    const entry = analysis.meta.get(node.id);
    return {
      id: node.id,
      type: entry?.type ?? typeOf(node),
      name: forced ? null : (entry?.name ?? null),
      hidden: entry?.hidden ?? hiddenOf(node),
      number: null,
      total: 1,
      branch: children.length > 0,
      forcedOpen,
      selectionOnly: forced,
      children,
    };
  };
  const renumberRows = (rows: readonly InteriorDisplayedRow[]): InteriorDisplayedRow[] => {
    const groups = new Map<string, number[]>();
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (row === undefined) continue;
      const key = `${row.type}\u0000${row.name ?? ""}\u0000${row.hidden ? "1" : "0"}`;
      const group = groups.get(key) ?? [];
      group.push(index);
      groups.set(key, group);
    }
    return rows.map((row, index) => {
      const key = `${row.type}\u0000${row.name ?? ""}\u0000${row.hidden ? "1" : "0"}`;
      const group = groups.get(key) ?? [index];
      const numbered = group.length > 1;
      return {
        ...row,
        number: numbered ? group.indexOf(index) + 1 : null,
        total: numbered ? group.length : 1,
        children: renumberRows(row.children),
      };
    });
  };
  const svgChainRows = (chain: readonly InteriorNode[]): InteriorDisplayedRow => {
    const [first, ...rest] = chain;
    if (first === undefined) throw new Error("missing svg part");
    const children = rest.length === 0 ? [] : [svgChainRows(rest)];
    return {
      id: first.id,
      type: analysis.meta.get(first.id)?.type ?? typeOf(first),
      name: null,
      hidden: hiddenOf(first),
      number: null,
      total: 1,
      branch: children.length > 0,
      forcedOpen: true,
      selectionOnly: true,
      children,
    };
  };
  const buildChildren = (parent: InteriorNode): InteriorDisplayedRow[] => {
    const rows: InteriorDisplayedRow[] = [];
    for (const child of parent.children) {
      if (isTechnical(child)) continue;
      if (tagOf(child) === "svg") {
        const path = selected === null ? null : findSvgPath(child, selected);
        const chain = path !== null && path.length > 1 ? path.slice(1) : null;
        const children = chain === null ? [] : [svgChainRows(chain)];
        rows.push(rowFor(child, children, false, chain !== null));
        continue;
      }
      const children = buildChildren(child);
      if (isWrapperNode(child, children.length) && child.id !== selected) {
        const promoted = children[0];
        if (promoted !== undefined) rows.push(promoted);
        continue;
      }
      rows.push(rowFor(child, children, child.id === selected && isWrapperNode(child, children.length)));
    }
    return rows;
  };
  const rootChildren = renumberRows(buildChildren(analysis.bodyNode));
  const rootEntry = analysis.meta.get(input.root.id);
  const rootType: InteriorLayerType = artboardRoot ? "artboard" : (rootEntry?.type ?? typeOf(input.root));
  const artboardName = input.artboardName === undefined ? null : normalize(input.artboardName);
  const rootName = rootType === "artboard" ? (artboardName === "" ? null : artboardName) : (rootEntry?.name ?? null);
  const rootRow: InteriorDisplayedRow = {
    id: input.root.id,
    type: rootType,
    name: rootName,
    hidden: rootEntry?.hidden ?? false,
    number: null,
    total: 1,
    branch: rootChildren.length > 0,
    forcedOpen: false,
    selectionOnly: false,
    children: rootChildren,
  };
  return {
    root: rootRow,
    artboardId: input.root.id,
    bodyId: analysis.bodyId,
    count: analysis.count,
  };
}
