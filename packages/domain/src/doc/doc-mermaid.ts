export const DOC_MERMAID_MAX_BYTES = 131_072;
export const DOC_MERMAID_MAX_NODES = 200;
export const DOC_MERMAID_MAX_EDGES = 400;
export const DOC_MERMAID_MAX_DEPTH = 8;
export const DOC_MERMAID_MAX_GROUPS = 64;
export const DOC_MERMAID_MAX_LABEL_CHARS = 160;
export const DOC_MERMAID_MAX_ROUTING_WORK = 400000;

export type DocMermaidErrorReason =
  | "invalid_source"
  | "too_long"
  | "too_many_nodes"
  | "too_many_edges"
  | "too_many_groups"
  | "too_deep"
  | "unsupported_diagram"
  | "syntax_error"
  | "label_too_long";

export type DocMermaidError = {
  readonly reason: DocMermaidErrorReason;
  readonly message: string;
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly limit?: number;
};

export type DocMermaidDiagramKind = "flowchart" | "sequence";

export type DocMermaidOptions = {
  readonly maxBytes?: number;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
  readonly maxDepth?: number;
  readonly maxGroups?: number;
  readonly maxLabelChars?: number;
};

export type DocMermaidRenderResult =
  | {
      readonly ok: true;
      readonly html: string;
      readonly kind: DocMermaidDiagramKind;
      readonly width: number;
      readonly height: number;
      readonly nodeCount: number;
      readonly edgeCount: number;
      readonly routingWork: number;
      readonly routingFallbacks: number;
    }
  | { readonly ok: false; readonly error: DocMermaidError };

type Limits = {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxDepth: number;
  readonly maxGroups: number;
  readonly maxLabelChars: number;
};

type FlowNode = {
  id: string;
  label: string;
  shape: string;
  width: number;
  height: number;
  x: number;
  y: number;
  groupId: string | null;
};

type FlowGroup = {
  id: string;
  label: string;
  parentId: string | null;
  width: number;
  height: number;
  x: number;
  y: number;
};

type FlowEdge = {
  from: string;
  to: string;
  label: string | null;
  dashed: boolean;
  thick: boolean;
  directed: boolean;
  bidirectional: boolean;
};

type FlowchartModel = {
  kind: "flowchart";
  title: string | null;
  direction: "TD" | "TB" | "LR" | "RL" | "BT";
  nodes: FlowNode[];
  edges: FlowEdge[];
  groups: FlowGroup[];
};

type SequenceParticipant = { id: string; label: string; x: number; width: number };

type SequenceMessage = {
  from: string;
  to: string;
  text: string;
  dashed: boolean;
  cross: boolean;
  y: number;
};

type SequenceNote = { over: string[]; side: "over" | "left" | "right"; text: string; y: number };

type SequenceModel = {
  kind: "sequence";
  title: string | null;
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  notes: SequenceNote[];
};

type DiagramModel = FlowchartModel | SequenceModel;

type Statement = { text: string; offset: number; line: number; column: number };

class MermaidFailure extends Error {
  readonly error: DocMermaidError;
  constructor(error: DocMermaidError) {
    super(error.message);
    this.error = error;
  }
}

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;

const positionOf = (source: string, offset: number): { line: number; column: number } => {
  const safeOffset = Math.max(0, Math.min(offset, source.length));
  const before = source.slice(0, safeOffset);
  const line = before.split("\n").length;
  const lastNewline = before.lastIndexOf("\n");
  return { line, column: safeOffset - lastNewline };
};

const fail = (
  source: string,
  reason: DocMermaidErrorReason,
  message: string,
  offset: number,
  limit?: number,
): never => {
  const position = positionOf(source, offset);
  throw new MermaidFailure({
    reason,
    message,
    offset: Math.max(0, Math.min(offset, source.length)),
    line: position.line,
    column: position.column,
    ...(limit === undefined ? {} : { limit }),
  });
};

const splitStatements = (source: string, startOffset = 0): Statement[] => {
  const statements: Statement[] = [];
  let index = startOffset;
  while (index < source.length) {
    const char = source[index] as string;
    if (char === "\n") {
      index += 1;
      continue;
    }
    while (index < source.length && /\s/.test(source[index] as string) && source[index] !== "\n") index += 1;
    if (index >= source.length) break;
    if (source[index] === "\n") continue;
    if (source.startsWith("%%", index)) {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    const start = index;
    let depthSquare = 0;
    let depthParen = 0;
    let depthBrace = 0;
    let quote: string | null = null;
    while (index < source.length) {
      const current = source[index] as string;
      if (current === "\n") break;
      if (quote !== null) {
        if (current === "\\") index += 1;
        else if (current === quote) quote = null;
        index += 1;
        continue;
      }
      if (current === '"' || current === "'") {
        quote = current;
        index += 1;
        continue;
      }
      if (source.startsWith("%%", index)) {
        while (index < source.length && source[index] !== "\n") index += 1;
        break;
      }
      if (current === "[") depthSquare += 1;
      else if (current === "]") depthSquare = Math.max(0, depthSquare - 1);
      else if (current === "(") depthParen += 1;
      else if (current === ")") depthParen = Math.max(0, depthParen - 1);
      else if (current === "{") depthBrace += 1;
      else if (current === "}") depthBrace = Math.max(0, depthBrace - 1);
      if (current === ";" && depthSquare === 0 && depthParen === 0 && depthBrace === 0 && quote === null) {
        break;
      }
      index += 1;
    }
    const raw = source.slice(start, index).trimEnd();
    if (raw.trim().length > 0) {
      const leading = source.slice(start, index).length - source.slice(start, index).trimStart().length;
      const statementStart = start + leading;
      const position = positionOf(source, statementStart);
      statements.push({
        text: source.slice(statementStart, index).trimEnd(),
        offset: statementStart,
        line: position.line,
        column: position.column,
      });
    }
    if (source[index] === ";") index += 1;
  }
  return statements;
};

const cleanLabel = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('\\"', '"');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed.replaceAll('\\"', '"');
};

const validateLabel = (source: string, label: string, limits: Limits, offset: number): string => {
  if ([...label].length > limits.maxLabelChars) {
    fail(
      source,
      "label_too_long",
      `Diagram label exceeds ${limits.maxLabelChars} characters.`,
      offset,
      limits.maxLabelChars,
    );
  }
  return label;
};

type Frontmatter = { title: string | null; bodyOffset: number };

const stripYamlComment = (raw: string): string => {
  let quote: string | null = null;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (quote !== null) {
      if (quote === '"' && escaped) {
        escaped = false;
        continue;
      }
      if (quote === '"' && char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && raw[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "#" && (index === 0 || /\s/.test(raw[index - 1] ?? ""))) {
      return raw.slice(0, index).trimEnd();
    }
  }
  return raw;
};

const parseFrontmatterScalar = (source: string, raw: string, offset: number): string => {
  const value = raw.trim();
  if (value.startsWith('"')) {
    let result = "";
    let index = 1;
    let escaped = false;
    while (index < value.length) {
      const char = value[index] as string;
      if (escaped) {
        if (char === '"' || char === "\\") result += char;
        else if (char === "n") result += "\n";
        else if (char === "t") result += "\t";
        else fail(source, "syntax_error", "Unsupported quoted frontmatter escape.", offset);
        escaped = false;
        index += 1;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        index += 1;
        continue;
      }
      if (char === '"') {
        if (index !== value.length - 1) {
          fail(source, "syntax_error", "Unexpected text after quoted frontmatter value.", offset);
        }
        return result;
      }
      result += char;
      index += 1;
    }
    return fail(source, "syntax_error", "Unterminated quoted frontmatter value.", offset);
  }
  if (value.startsWith("'")) {
    let result = "";
    let index = 1;
    while (index < value.length) {
      const char = value[index] as string;
      if (char === "'") {
        if (value[index + 1] === "'") {
          result += "'";
          index += 2;
          continue;
        }
        if (index !== value.length - 1) {
          fail(source, "syntax_error", "Unexpected text after quoted frontmatter value.", offset);
        }
        return result;
      }
      result += char;
      index += 1;
    }
    return fail(source, "syntax_error", "Unterminated quoted frontmatter value.", offset);
  }
  if (/^(?:[!%&*]|[|>])/.test(value)) {
    fail(source, "syntax_error", "Frontmatter must contain bounded plain data.", offset);
  }
  return value;
};

const parseFrontmatter = (source: string, limits: Limits): Frontmatter => {
  const firstLineEnd = source.indexOf("\n");
  const firstLine = (firstLineEnd === -1 ? source : source.slice(0, firstLineEnd)).replace(/\r$/, "");
  if (firstLine.trim() !== "---") return { title: null, bodyOffset: 0 };
  if (firstLineEnd === -1) {
    fail(source, "syntax_error", "Unterminated frontmatter.", source.length);
  }
  let index = firstLineEnd + 1;
  let title: string | null = null;
  let closed = false;
  while (index <= source.length) {
    if (index >= source.length) break;
    const nextEnd = source.indexOf("\n", index);
    const rawLine = (nextEnd === -1 ? source.slice(index) : source.slice(index, nextEnd)).replace(/\r$/, "");
    const lineOffset = index;
    index = nextEnd === -1 ? source.length : nextEnd + 1;
    const uncommented = stripYamlComment(rawLine);
    const trimmed = uncommented.trim();
    if (trimmed === "---") {
      closed = true;
      break;
    }
    if (trimmed === "") continue;
    const leading = uncommented.length - uncommented.trimStart().length;
    if (leading > 0) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(trimmed);
    if (match === null) {
      return fail(source, "syntax_error", "Malformed frontmatter line.", lineOffset + leading);
    }
    const key = match[1] ?? "";
    const rawValue = match[2] ?? "";
    const value = parseFrontmatterScalar(source, rawValue, lineOffset + leading);
    if (key === "title") {
      title = validateLabel(source, value, limits, lineOffset + leading);
    }
  }
  if (!closed) fail(source, "syntax_error", "Unterminated frontmatter.", source.length);
  return { title, bodyOffset: index };
};

type ChainParseResult = {
  nodeId: string;
  node: FlowNode;
  nextIndex: number;
  explicitLabel: boolean;
  offset: number;
};

const parseNodeExpression = (
  source: string,
  statement: Statement,
  cursor: number,
  nodes: Map<string, FlowNode>,
  limits: Limits,
  currentGroupId: string | null = null,
  groupIds: ReadonlySet<string> = new Set(),
  groupParents: ReadonlyMap<string, string | null> = new Map(),
): ChainParseResult => {
  const text = statement.text;
  const skip = (from: number): number => {
    let index = from;
    while (index < text.length && /\s/.test(text[index] as string)) index += 1;
    return index;
  };
  let index = skip(cursor);
  const idStart = index;
  if (!/[A-Za-z0-9_]/.test(text[index] ?? "")) {
    fail(source, "syntax_error", "Expected a diagram node.", statement.offset + index);
  }
  while (index < text.length) {
    const idChar = text[index] as string;
    if (!/[A-Za-z0-9_.:-]/.test(idChar)) break;
    if (idChar === "-" && /[-.>]/.test(text[index + 1] ?? "")) break;
    index += 1;
  }
  const id = text.slice(idStart, index);
  if (groupIds.has(id)) {
    fail(source, "syntax_error", `Links to subgraph ${id} are not supported.`, statement.offset + idStart);
  }
  index = skip(index);
  let shape = "rect";
  let label: string | null = null;
  const openers: Array<{ open: string; close: string; shape: string; double?: boolean }> = [
    { open: "(((", close: ")))", shape: "circle", double: true },
    { open: "((", close: "))", shape: "circle", double: true },
    { open: "([", close: "])", shape: "stadium" },
    { open: "[[", close: "]]", shape: "subroutine" },
    { open: "[(", close: ")]", shape: "cylinder" },
    { open: "{{", close: "}}", shape: "hexagon" },
    { open: "[", close: "]", shape: "rect" },
    { open: "(", close: ")", shape: "round" },
    { open: "{", close: "}", shape: "diamond" },
    { open: ">", close: "]", shape: "asymmetric" },
  ];
  for (const opener of openers) {
    if (!text.startsWith(opener.open, index)) continue;
    const labelStart = index + opener.open.length;
    const closeIndex = text.indexOf(opener.close, labelStart);
    if (closeIndex === -1) {
      fail(source, "syntax_error", `Unclosed node label for ${id}.`, statement.offset + index);
    }
    label = cleanLabel(text.slice(labelStart, closeIndex));
    shape = opener.shape;
    index = closeIndex + opener.close.length;
    break;
  }
  if (shape === "circle" && text.startsWith("(", index) === false && label === null) shape = "rect";
  const existing = nodes.get(id);
  if (existing === undefined) {
    if (nodes.size + 1 > limits.maxNodes) {
      fail(
        source,
        "too_many_nodes",
        `Diagram exceeds ${limits.maxNodes} nodes.`,
        statement.offset + idStart,
        limits.maxNodes,
      );
    }
    const resolvedLabel = validateLabel(source, label ?? id, limits, statement.offset + idStart);
    const node: FlowNode = {
      id,
      label: resolvedLabel,
      shape,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      groupId: currentGroupId,
    };
    nodes.set(id, node);
    return {
      nodeId: id,
      node,
      nextIndex: index,
      explicitLabel: label !== null,
      offset: statement.offset + idStart,
    };
  }
  if (label !== null) {
    existing.label = validateLabel(source, label, limits, statement.offset + idStart);
    existing.shape = shape;
  }
  if (currentGroupId !== null && existing.groupId !== currentGroupId) {
    if (existing.groupId === null) {
      existing.groupId = currentGroupId;
    } else {
      let cursor: string | null = currentGroupId;
      let deeper = false;
      while (cursor !== null) {
        if (cursor === existing.groupId) {
          deeper = true;
          break;
        }
        cursor = groupParents.get(cursor) ?? null;
      }
      if (deeper) existing.groupId = currentGroupId;
    }
  }
  return {
    nodeId: id,
    node: existing,
    nextIndex: index,
    explicitLabel: label !== null,
    offset: statement.offset + idStart,
  };
};

type GroupParseResult = { nodeIds: string[]; nextIndex: number; offset: number };

const parseNodeGroup = (
  source: string,
  statement: Statement,
  cursor: number,
  nodes: Map<string, FlowNode>,
  limits: Limits,
  currentGroupId: string | null,
  groupIds: ReadonlySet<string>,
  groupParents: ReadonlyMap<string, string | null>,
): GroupParseResult => {
  const text = statement.text;
  const nodeIds: string[] = [];
  let offset = statement.offset + cursor;
  let index = cursor;
  while (true) {
    const parsed = parseNodeExpression(source, statement, index, nodes, limits, currentGroupId, groupIds, groupParents);
    if (nodeIds.length === 0) offset = parsed.offset;
    nodeIds.push(parsed.nodeId);
    index = parsed.nextIndex;
    let probe = index;
    while (probe < text.length && /\s/.test(text[probe] as string)) probe += 1;
    if (text[probe] === "&") {
      index = probe + 1;
      continue;
    }
    return { nodeIds, nextIndex: index, offset };
  }
};

type Arrow = {
  label: string | null;
  dashed: boolean;
  thick: boolean;
  directed: boolean;
  bidirectional: boolean;
  nextIndex: number;
};

const parseArrow = (source: string, statement: Statement, cursor: number, limits: Limits): Arrow | null => {
  const text = statement.text;
  let index = cursor;
  while (index < text.length && /\s/.test(text[index] as string)) index += 1;
  if (index >= text.length) return null;
  const offset = statement.offset + index;
  let dashed = false;
  let thick = false;
  let directed = true;
  let bidirectional = false;
  let label: string | null = null;
  const dottedArrow = /^-\.+->/.exec(text.slice(index));
  const dottedPlain = /^-\.+-/.exec(text.slice(index));
  const dashArrow = /^-{2,}>/.exec(text.slice(index));
  const dashPlain = /^-{3,}/.exec(text.slice(index));
  const thickArrow = /^={2,}>/.exec(text.slice(index));
  const thickPlain = /^={3,}/.exec(text.slice(index));
  if (text.startsWith("<-->", index)) {
    bidirectional = true;
    index += 4;
  } else if (dottedArrow !== null) {
    dashed = true;
    index += dottedArrow[0].length;
  } else if (dottedPlain !== null) {
    dashed = true;
    directed = false;
    index += dottedPlain[0].length;
  } else if (thickArrow !== null) {
    thick = true;
    index += thickArrow[0].length;
  } else if (thickPlain !== null) {
    thick = true;
    directed = false;
    index += thickPlain[0].length;
  } else if (dashArrow !== null) {
    index += dashArrow[0].length;
  } else if (dashPlain !== null) {
    directed = false;
    index += dashPlain[0].length;
  } else if (text.startsWith("--", index)) {
    const closeAngle = text.indexOf("-->", index + 2);
    const closeLine = text.indexOf("---", index + 2);
    const candidates = [closeAngle, closeLine].filter((value) => value !== -1);
    if (candidates.length === 0) return fail(source, "syntax_error", "Unclosed edge label.", offset);
    const close = Math.min(...candidates);
    label = cleanLabel(text.slice(index + 2, close));
    directed = text.startsWith("-->", close);
    index = close + (directed ? 3 : 3);
  } else if (text.startsWith("==", index)) {
    const close = text.indexOf("==>", index + 2);
    if (close === -1) return fail(source, "syntax_error", "Unclosed thick edge label.", offset);
    thick = true;
    label = cleanLabel(text.slice(index + 2, close));
    index = close + 3;
  } else if (text.startsWith("-.", index)) {
    const close = text.indexOf(".->", index + 2);
    if (close === -1) return fail(source, "syntax_error", "Unclosed dotted edge label.", offset);
    dashed = true;
    label = cleanLabel(text.slice(index + 2, close));
    index = close + 3;
  } else {
    return null;
  }
  let after = index;
  while (after < text.length && /\s/.test(text[after] as string)) after += 1;
  if (text[after] === "|") {
    const close = text.indexOf("|", after + 1);
    if (close === -1) fail(source, "syntax_error", "Unclosed edge label.", statement.offset + after);
    label = cleanLabel(text.slice(after + 1, close));
    after = close + 1;
  } else if (text.startsWith("|", after)) {
    fail(source, "syntax_error", "Unclosed edge label.", statement.offset + after);
  }
  return {
    label: label === null ? null : validateLabel(source, label, limits, offset),
    dashed,
    thick,
    directed,
    bidirectional,
    nextIndex: after,
  };
};

const normalizeNodeLabel = (label: string): string => label.trim().replace(/\s+/g, " ");

const DISPLAY_SUFFIX_ID_LIMIT = 32;
const DISPLAY_SUFFIX_PREFIX_LENGTH = 16;

const buildDisplaySuffixes = (nodes: FlowNode[]): Map<string, string> => {
  const suffixes = new Map<string, string>();
  let longIdOrdinal = 0;
  for (const node of nodes) {
    if (node.id.length <= DISPLAY_SUFFIX_ID_LIMIT) {
      suffixes.set(node.id, node.id);
      continue;
    }
    longIdOrdinal += 1;
    suffixes.set(node.id, `${node.id.slice(0, DISPLAY_SUFFIX_PREFIX_LENGTH)}~${longIdOrdinal}`);
  }
  return suffixes;
};

const canonicalizeNodeLabels = (nodes: FlowNode[]): void => {
  const baseLabels = new Map(nodes.map((node) => [node.id, normalizeNodeLabel(node.label)]));
  const suffixes = buildDisplaySuffixes(nodes);
  const names = new Map(baseLabels);
  const signatureCache = new Map<string, string>();
  const signatureOf = (name: string): string => {
    const cached = signatureCache.get(name);
    if (cached !== undefined) return cached;
    const signature = wrapNodeLabel(name).join("\n");
    signatureCache.set(name, signature);
    return signature;
  };
  for (let pass = 0; pass < nodes.length + 2; pass += 1) {
    const counts = new Map<string, number>();
    for (const name of names.values()) {
      const signature = signatureOf(name);
      counts.set(signature, (counts.get(signature) ?? 0) + 1);
    }
    let changed = false;
    for (const node of nodes) {
      const current = names.get(node.id) ?? baseLabels.get(node.id) ?? node.label;
      if ((counts.get(signatureOf(current)) ?? 0) > 1) {
        const suffix = suffixes.get(node.id) ?? node.id.slice(0, DISPLAY_SUFFIX_ID_LIMIT);
        const next = normalizeNodeLabel(`${baseLabels.get(node.id) ?? node.label} (${suffix})`);
        if (next !== current) {
          names.set(node.id, next);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  for (const node of nodes) node.label = normalizeNodeLabel(names.get(node.id) ?? node.label);
};

const parseFlowchart = (
  source: string,
  statements: Statement[],
  direction: "TD" | "TB" | "LR" | "RL" | "BT",
  limits: Limits,
  title: string | null,
): FlowchartModel => {
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  const groups: FlowGroup[] = [];
  const groupIds = new Set<string>();
  const groupParents = new Map<string, string | null>();
  const groupStack: string[] = [];
  let groupSequence = 0;
  for (const statement of statements.slice(1)) {
    const text = statement.text.trim();
    if (text === "") continue;
    const subgraph = /^subgraph(?:\s+(.+))?$/.exec(text);
    if (subgraph !== null) {
      if (groups.length + 1 > limits.maxGroups) {
        fail(
          source,
          "too_many_groups",
          `Diagram exceeds ${limits.maxGroups} subgraphs.`,
          statement.offset,
          limits.maxGroups,
        );
      }
      const rest = (subgraph[1] ?? "").trim();
      const whollyQuoted =
        rest.length >= 2 &&
        ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'")));
      let baseId: string;
      let label: string;
      if (rest === "" || whollyQuoted) {
        baseId = cleanLabel(rest);
        label = cleanLabel(rest);
      } else if (rest.includes("[") || rest.includes("]")) {
        if (!rest.endsWith("]")) {
          fail(source, "syntax_error", "Malformed subgraph label.", statement.offset);
        }
        const open = rest.indexOf("[");
        if (open <= 0) {
          fail(source, "syntax_error", "Malformed subgraph label.", statement.offset);
        }
        const idPart = rest.slice(0, open).trim();
        if (!/^[A-Za-z0-9_.:-]+$/.test(idPart)) {
          fail(source, "syntax_error", "Malformed subgraph label.", statement.offset);
        }
        const inner = rest.slice(open + 1, -1);
        const innerQuoted =
          inner.length >= 2 &&
          ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'")));
        if (
          ((inner.includes("[") || inner.includes("]")) && !innerQuoted) ||
          ((inner.startsWith('"') || inner.startsWith("'")) && !innerQuoted)
        ) {
          fail(source, "syntax_error", "Malformed subgraph label.", statement.offset);
        }
        baseId = idPart;
        label = cleanLabel(inner);
      } else {
        baseId = cleanLabel(rest);
        label = cleanLabel(rest);
      }
      let generated = false;
      if (baseId === "") {
        generated = true;
        groupSequence += 1;
        baseId = `subgraph-${groupSequence}`;
      }
      if (!generated && nodes.has(baseId)) {
        fail(source, "syntax_error", `Subgraph ${baseId} collides with a node id.`, statement.offset);
      }
      let id = baseId;
      while (groups.some((group) => group.id === id) || (generated && nodes.has(id))) {
        groupSequence += 1;
        id = generated ? `subgraph-${groupSequence}` : `${baseId}#${groupSequence}`;
      }
      if (label === "") label = id;
      const validated = validateLabel(source, label, limits, statement.offset);
      const parentId = groupStack.at(-1) ?? null;
      groups.push({
        id,
        label: validated,
        parentId,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
      });
      groupIds.add(id);
      groupParents.set(id, parentId);
      groupStack.push(id);
      if (groupStack.length > limits.maxDepth) {
        fail(
          source,
          "too_deep",
          `Diagram subgraphs exceed ${limits.maxDepth} nested levels.`,
          statement.offset,
          limits.maxDepth,
        );
      }
      continue;
    }
    if (text === "end") {
      if (groupStack.length === 0) fail(source, "syntax_error", "Unexpected end of subgraph.", statement.offset);
      groupStack.pop();
      continue;
    }
    if (text.startsWith("direction ")) continue;
    if (
      text.startsWith("classDef ") ||
      text.startsWith("class ") ||
      text.startsWith("style ") ||
      text.startsWith("linkStyle ") ||
      text.startsWith("click ")
    ) {
      continue;
    }
    const currentGroupId = groupStack.at(-1) ?? null;
    let cursor = 0;
    let left = parseNodeGroup(source, statement, cursor, nodes, limits, currentGroupId, groupIds, groupParents);
    cursor = left.nextIndex;
    while (true) {
      let probe = cursor;
      while (probe < statement.text.length && /\s/.test(statement.text[probe] as string)) probe += 1;
      if (probe >= statement.text.length) break;
      const arrow = parseArrow(source, statement, cursor, limits);
      if (arrow === null) {
        return fail(
          source,
          "syntax_error",
          `Unexpected token ${JSON.stringify(statement.text[probe])} after node ${left.nodeIds.at(-1) ?? ""}.`,
          statement.offset + probe,
        );
      }
      cursor = arrow.nextIndex;
      let targetProbe = cursor;
      while (targetProbe < statement.text.length && /\s/.test(statement.text[targetProbe] as string)) targetProbe += 1;
      if (targetProbe >= statement.text.length) {
        fail(source, "syntax_error", "Expected a node after the edge arrow.", statement.offset + cursor);
      }
      const target = parseNodeGroup(source, statement, cursor, nodes, limits, currentGroupId, groupIds, groupParents);
      const additions = left.nodeIds.length * target.nodeIds.length;
      if (edges.length + additions > limits.maxEdges) {
        fail(source, "too_many_edges", `Diagram exceeds ${limits.maxEdges} edges.`, target.offset, limits.maxEdges);
      }
      for (const from of left.nodeIds) {
        for (const to of target.nodeIds) {
          edges.push({
            from,
            to,
            label: arrow.label,
            dashed: arrow.dashed,
            thick: arrow.thick,
            directed: arrow.directed,
            bidirectional: arrow.bidirectional,
          });
        }
      }
      left = target;
      cursor = target.nextIndex;
    }
  }
  if (groupStack.length !== 0) fail(source, "syntax_error", "A subgraph is not closed with end.", source.length);
  const flowNodes = [...nodes.values()];
  canonicalizeNodeLabels(flowNodes);
  return { kind: "flowchart", title, direction, nodes: flowNodes, edges, groups };
};

const parseSequence = (
  source: string,
  statements: Statement[],
  limits: Limits,
  title: string | null,
): SequenceModel => {
  const participants = new Map<string, SequenceParticipant>();
  const messages: SequenceMessage[] = [];
  const notes: SequenceNote[] = [];
  let depth = 0;
  const ensureParticipant = (id: string, label: string | null, offset: number): SequenceParticipant => {
    const existing = participants.get(id);
    if (existing !== undefined) {
      if (label !== null) existing.label = validateLabel(source, label, limits, offset);
      return existing;
    }
    if (participants.size + 1 > limits.maxNodes) {
      fail(source, "too_many_nodes", `Diagram exceeds ${limits.maxNodes} participants.`, offset, limits.maxNodes);
    }
    const resolved = validateLabel(source, label ?? id, limits, offset);
    const participant: SequenceParticipant = { id, label: resolved, x: 0, width: 0 };
    participants.set(id, participant);
    return participant;
  };
  const statementRegex = /^([A-Za-z0-9_]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([A-Za-z0-9_]+)\s*:(.*)$/;
  for (const statement of statements.slice(1)) {
    const text = statement.text.trim();
    if (text === "") continue;
    if (/^(?:loop|alt|opt|par|critical|break|rect)\b/.test(text)) {
      depth += 1;
      if (depth > limits.maxDepth) {
        fail(
          source,
          "too_deep",
          `Sequence blocks exceed ${limits.maxDepth} nested levels.`,
          statement.offset,
          limits.maxDepth,
        );
      }
      continue;
    }
    if (text === "end") {
      if (depth === 0) fail(source, "syntax_error", "Unexpected end of sequence block.", statement.offset);
      depth -= 1;
      continue;
    }
    if (text.startsWith("else") || text.startsWith("and")) continue;
    if (text.startsWith("autonumber") || text.startsWith("activate ") || text.startsWith("deactivate ")) continue;
    const participantMatch = /^(?:participant|actor)\s+([A-Za-z0-9_]+)(?:\s+as\s+(.+))?$/.exec(text);
    if (participantMatch !== null) {
      ensureParticipant(participantMatch[1] as string, participantMatch[2]?.trim() ?? null, statement.offset);
      continue;
    }
    const noteMatch = /^[Nn]ote\s+(over|left of|right of)\s+([^:]+):(.*)$/.exec(text);
    if (noteMatch !== null) {
      const side = noteMatch[1] as "over" | "left of" | "right of";
      const targets = (noteMatch[2] as string)
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
      if (targets.length === 0)
        fail(source, "syntax_error", "A note needs at least one participant.", statement.offset);
      for (const target of targets) ensureParticipant(target, null, statement.offset);
      const noteText = validateLabel(source, (noteMatch[3] as string).trim(), limits, statement.offset);
      notes.push({
        over: targets,
        side: side === "over" ? "over" : side === "left of" ? "left" : "right",
        text: noteText,
        y: 0,
      });
      continue;
    }
    const message = statementRegex.exec(text);
    if (message !== null) {
      const from = message[1] as string;
      const arrow = message[2] as string;
      const to = message[3] as string;
      ensureParticipant(from, null, statement.offset);
      ensureParticipant(to, null, statement.offset);
      if (messages.length + 1 > limits.maxEdges) {
        fail(
          source,
          "too_many_edges",
          `Diagram exceeds ${limits.maxEdges} messages.`,
          statement.offset,
          limits.maxEdges,
        );
      }
      messages.push({
        from,
        to,
        text: validateLabel(source, (message[4] as string).trim(), limits, statement.offset),
        dashed: arrow.startsWith("--"),
        cross: arrow.endsWith("x") || arrow.endsWith(")"),
        y: 0,
      });
      continue;
    }
    if (text === "sequenceDiagram") continue;
    fail(source, "syntax_error", `Unsupported sequence statement: ${text.slice(0, 40)}`, statement.offset);
  }
  if (depth !== 0) fail(source, "syntax_error", "A sequence block is not closed with end.", source.length);
  return { kind: "sequence", title, participants: [...participants.values()], messages, notes };
};

const parseDiagram = (source: string, limits: Limits): DiagramModel => {
  if (typeof source !== "string") fail(source, "invalid_source", "Diagram source must be text.", 0);
  if (utf8Length(source) > limits.maxBytes) {
    fail(source, "too_long", `Diagram exceeds ${limits.maxBytes} bytes.`, limits.maxBytes, limits.maxBytes);
  }
  if (source.trim().length === 0) fail(source, "invalid_source", "Diagram source is empty.", 0);
  const frontmatter = parseFrontmatter(source, limits);
  const statements = splitStatements(source, frontmatter.bodyOffset);
  if (statements.length === 0) {
    fail(
      source,
      "invalid_source",
      "Diagram source is empty.",
      Math.max(0, Math.min(frontmatter.bodyOffset, source.length)),
    );
  }
  const first = statements[0] as Statement;
  const header = /^(graph|flowchart)(?:\s+(TD|TB|LR|RL|BT))?$/.exec(first.text.trim());
  if (header !== null) {
    const direction = (header[2] as "TD" | "TB" | "LR" | "RL" | "BT" | undefined) ?? "TD";
    const model = parseFlowchart(source, statements, direction, limits, frontmatter.title);
    if (model.edges.length > limits.maxEdges) {
      fail(source, "too_many_edges", `Diagram exceeds ${limits.maxEdges} edges.`, first.offset, limits.maxEdges);
    }
    return model;
  }
  if (first.text.trim() === "sequenceDiagram") {
    return parseSequence(source, statements, limits, frontmatter.title);
  }
  const word = /^[A-Za-z][A-Za-z0-9-]*/.exec(first.text.trim())?.[0] ?? "";
  const knownUnsupported = new Set([
    "classDiagram",
    "classDiagram-v2",
    "stateDiagram",
    "stateDiagram-v2",
    "erDiagram",
    "journey",
    "gantt",
    "pie",
    "gitGraph",
    "mindmap",
    "timeline",
    "quadrantChart",
    "xychart-beta",
    "block-beta",
    "requirementDiagram",
    "C4Context",
    "sankey-beta",
    "architecture-beta",
    "radar-beta",
  ]);
  if (knownUnsupported.has(word) || word.endsWith("Diagram")) {
    fail(source, "unsupported_diagram", `Unsupported Mermaid diagram type ${word}.`, first.offset);
  }
  return fail(
    source,
    "syntax_error",
    `Unknown Mermaid statement ${JSON.stringify(first.text.slice(0, 40))}.`,
    first.offset,
  );
};

const wrapLabel = (label: string, maxChars = 24, maxLines = 3): string[] => {
  const rawLines = label.split(/\r?\n/);
  const lines: string[] = [];
  for (const rawLine of rawLines) {
    const words = rawLine
      .trim()
      .split(/\s+/)
      .filter((word) => word.length > 0);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    for (const word of words) {
      if (current === "") current = word;
      else if (current.length + 1 + word.length <= maxChars) current += ` ${word}`;
      else {
        lines.push(current);
        current = word;
      }
    }
    if (current !== "") lines.push(current);
  }
  const clipped = lines.slice(0, maxLines);
  if (clipped.length === 0) clipped.push(label);
  return clipped;
};

const nodeGraphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

const nodeGraphemes = (text: string): string[] =>
  nodeGraphemeSegmenter !== null ? [...nodeGraphemeSegmenter.segment(text)].map((entry) => entry.segment) : [...text];

const NODE_LABEL_LINE_LIMIT = 192;

const wrapNodeLabel = (label: string): string[] => {
  const lines: string[] = [];
  const spaceWidth = approxTextWidth(" ", 13);
  const graphemeWidth = (grapheme: string): number => approxTextWidth(grapheme, 13);
  for (const rawLine of label.split(/\r?\n/)) {
    const words = rawLine
      .trim()
      .split(/\s+/)
      .filter((word) => word.length > 0);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let current = "";
    let currentWidth = 0;
    const flush = (): void => {
      if (current !== "") {
        lines.push(current);
        current = "";
        currentWidth = 0;
      }
    };
    for (const word of words) {
      const wordGraphemes = nodeGraphemes(word);
      const widths = wordGraphemes.map(graphemeWidth);
      const wordWidth = widths.reduce((total, width) => total + width, 0);
      if (current !== "" && currentWidth + spaceWidth + wordWidth <= NODE_LABEL_LINE_LIMIT) {
        current += ` ${word}`;
        currentWidth += spaceWidth + wordWidth;
        continue;
      }
      if (wordWidth <= NODE_LABEL_LINE_LIMIT) {
        flush();
        current = word;
        currentWidth = wordWidth;
        continue;
      }
      flush();
      let chunk = "";
      let chunkWidth = 0;
      for (let index = 0; index < wordGraphemes.length; index += 1) {
        const grapheme = wordGraphemes[index] as string;
        const width = widths[index] ?? 0;
        if (chunk !== "" && chunkWidth + width > NODE_LABEL_LINE_LIMIT) {
          lines.push(chunk);
          chunk = "";
          chunkWidth = 0;
        }
        chunk += grapheme;
        chunkWidth += width;
      }
      current = chunk;
      currentWidth = chunkWidth;
    }
    flush();
  }
  return lines.length > 0 ? lines : [label];
};

const sizeFlowNode = (node: FlowNode): void => {
  const lines = wrapNodeLabel(node.label);
  const lineWidths = lines.map((line) => approxTextWidth(line, 13));
  const longest = lineWidths.reduce((maximum, width) => Math.max(maximum, width), 1);
  let width = Math.max(84, longest + 34);
  let height = Math.max(42, lines.length * 17 + 24);
  const maxLineHalf = longest / 2 + 6;
  const maxLineY = (lines.length - 1) * 8.5 + 9;
  if (node.shape === "diamond") {
    const minHeight = Math.ceil(maxLineY * 4 + 4);
    height = Math.max(height + 18, 62, minHeight);
    width = Math.max(width + 26, 110, Math.ceil(maxLineHalf * 4 + 4));
  } else if (node.shape === "circle") {
    const radius = Math.hypot(maxLineHalf, maxLineY) + 2;
    const diameter = Math.max(56, Math.ceil(radius * 2));
    width = diameter;
    height = diameter;
  } else if (node.shape === "stadium") {
    const radius = height / 2;
    const arcHalf = Math.sqrt(Math.max(0, radius * radius - maxLineY * maxLineY));
    width = Math.max(width, height, Math.ceil(height + 2 * (maxLineHalf - arcHalf) + 4));
  } else if (node.shape === "hexagon") {
    const radius = height / 2;
    const inset = radius > 0 ? 14 * (1 - Math.min(1, maxLineY / radius)) : 14;
    width = Math.max(width + 28, 110, Math.ceil(2 * (maxLineHalf + inset)));
  } else if (node.shape === "asymmetric") {
    width = Math.max(width, Math.ceil(2 * (maxLineHalf + 18)));
  } else if (node.shape === "cylinder") {
    width = Math.max(104, width + 10);
    height = Math.max(56, height + 16);
  }
  node.width = width;
  node.height = height;
};

const FLOW_PADDING = 24;
const FLOW_TITLE_BAND = 40;
const GROUP_TITLE_BAND = 30;
const GROUP_PAD_X = 16;
const GROUP_PAD_BOTTOM = 16;
const LAYER_GAP_MAIN = 64;
const LAYER_GAP_CROSS = 32;
const LABEL_FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', sans-serif";
const isEmojiPresentation = (codePoint: number): boolean => {
  if (codePoint >= 0x1f000 && codePoint <= 0x1faff) return true;
  return (
    (codePoint >= 0x231a && codePoint <= 0x231b) ||
    (codePoint >= 0x23e9 && codePoint <= 0x23ec) ||
    codePoint === 0x23f0 ||
    codePoint === 0x23f3 ||
    (codePoint >= 0x25fd && codePoint <= 0x25fe) ||
    (codePoint >= 0x2614 && codePoint <= 0x2615) ||
    (codePoint >= 0x2648 && codePoint <= 0x2653) ||
    codePoint === 0x267f ||
    codePoint === 0x2693 ||
    codePoint === 0x26a1 ||
    (codePoint >= 0x26aa && codePoint <= 0x26ab) ||
    (codePoint >= 0x26bd && codePoint <= 0x26be) ||
    (codePoint >= 0x26c4 && codePoint <= 0x26c5) ||
    codePoint === 0x26ce ||
    codePoint === 0x26d4 ||
    codePoint === 0x26ea ||
    (codePoint >= 0x26f2 && codePoint <= 0x26f3) ||
    codePoint === 0x26f5 ||
    codePoint === 0x26fa ||
    codePoint === 0x26fd ||
    codePoint === 0x2705 ||
    (codePoint >= 0x270a && codePoint <= 0x270b) ||
    codePoint === 0x2728 ||
    codePoint === 0x274c ||
    codePoint === 0x274e ||
    (codePoint >= 0x2753 && codePoint <= 0x2755) ||
    codePoint === 0x2757 ||
    (codePoint >= 0x2795 && codePoint <= 0x2797) ||
    codePoint === 0x27b0 ||
    codePoint === 0x27bf ||
    (codePoint >= 0x2b1b && codePoint <= 0x2b1c) ||
    codePoint === 0x2b50 ||
    codePoint === 0x2b55
  );
};

const charWidthFactor = (codePoint: number, followingCodePoint: number | null): number => {
  if (codePoint === 0) return 0;
  if (
    codePoint === 0x200d ||
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f)
  ) {
    return 0;
  }
  if (isEmojiPresentation(codePoint) || followingCodePoint === 0xfe0f) return 1.4;
  if (
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 1.05;
  }
  if ((codePoint >= 0x2190 && codePoint <= 0x21ff) || codePoint === 0x2013 || codePoint === 0x2014) {
    return 1.0;
  }
  if (codePoint >= 0x2600 && codePoint <= 0x27bf) return 1.1;
  if (codePoint <= 0x7f) {
    const character = String.fromCharCode(codePoint);
    if (character === " ") return 0.36;
    if (character === "W" || character === "w" || character === "M" || character === "m") return 1.0;
    if (character === "@" || character === "%") return 1.0;
    if (codePoint >= 65 && codePoint <= 90) return 0.82;
    if (codePoint >= 97 && codePoint <= 122) return 0.55;
    if ("il.,:;'\"!|[]()/\\".includes(character)) return 0.45;
    if (codePoint >= 48 && codePoint <= 57) return 0.72;
    return 0.75;
  }
  return 1.05;
};

const approxTextWidth = (text: string, fontSize: number): number => {
  const characters = [...text];
  return characters.reduce((total, character, index) => {
    const next = characters[index + 1];
    const nextCodePoint = next === undefined ? null : (next.codePointAt(0) ?? null);
    return total + charWidthFactor(character.codePointAt(0) ?? 0, nextCodePoint) * fontSize;
  }, 0);
};

type FlowItem = { kind: "node" | "group"; id: string; key: string };
type SizedItem = { key: string; width: number; height: number };
type ArrangedItems = { width: number; height: number; positions: Array<{ key: string; x: number; y: number }> };

const layoutFlowchart = (model: FlowchartModel): { width: number; height: number } => {
  const nodeById = new Map(model.nodes.map((node) => [node.id, node]));
  const groupById = new Map(model.groups.map((group) => [group.id, group]));
  const sizes = new Map<string, { width: number; height: number }>();
  const horizontal = model.direction === "LR" || model.direction === "RL";
  const reversed = model.direction === "RL" || model.direction === "BT";
  const edgeLabelMaxWidth = model.edges.reduce(
    (maxWidth, edge) => (edge.label === null ? maxWidth : Math.max(maxWidth, approxTextWidth(edge.label, 12) + 4)),
    0,
  );
  const horizontalLayerGap = horizontal ? Math.max(LAYER_GAP_MAIN, Math.ceil(edgeLabelMaxWidth) + 24) : LAYER_GAP_MAIN;

  const childrenFor = (containerId: string | null): FlowItem[] => {
    const items: FlowItem[] = [];
    for (const node of model.nodes) {
      if (node.groupId === containerId) items.push({ kind: "node", id: node.id, key: `n:${node.id}` });
    }
    for (const group of model.groups) {
      if (group.parentId === containerId) items.push({ kind: "group", id: group.id, key: `g:${group.id}` });
    }
    return items;
  };

  const nearestItemKey = (nodeId: string, containerId: string | null): string | null => {
    const node = nodeById.get(nodeId);
    if (node === undefined) return null;
    let current = node.groupId;
    if (containerId === null) {
      if (current === null) return `n:${nodeId}`;
      let guard = 0;
      while (current !== null && guard <= model.groups.length + 1) {
        const group = groupById.get(current);
        if (group === undefined) return null;
        if (group.parentId === null) return `g:${current}`;
        current = group.parentId;
        guard += 1;
      }
      return null;
    }
    if (current === containerId) return `n:${nodeId}`;
    if (current === null) return null;
    let guard = 0;
    while (current !== null && guard <= model.groups.length + 1) {
      const group = groupById.get(current);
      if (group === undefined) return null;
      if (group.parentId === containerId) return `g:${current}`;
      if (group.parentId === null) return null;
      current = group.parentId;
      guard += 1;
    }
    return null;
  };

  const itemEdges = (items: FlowItem[], containerId: string | null): Array<{ from: string; to: string }> => {
    const keys = new Set(items.map((item) => item.key));
    const pairs: Array<{ from: string; to: string }> = [];
    for (const edge of model.edges) {
      const from = nearestItemKey(edge.from, containerId);
      const to = nearestItemKey(edge.to, containerId);
      if (from === null || to === null || from === to) continue;
      if (!keys.has(from) || !keys.has(to)) continue;
      pairs.push({ from, to });
    }
    return pairs;
  };

  const layersFor = (items: FlowItem[], pairs: Array<{ from: string; to: string }>): Map<string, number> => {
    const keys = items.map((item) => item.key);
    const adjacency = new Map<string, string[]>(keys.map((key) => [key, []]));
    const indegree = new Map<string, number>(keys.map((key) => [key, 0]));
    for (const pair of pairs) {
      const targets = adjacency.get(pair.from);
      if (targets === undefined || targets.includes(pair.to)) continue;
      targets.push(pair.to);
      indegree.set(pair.to, (indegree.get(pair.to) ?? 0) + 1);
    }
    const queue = keys.filter((key) => (indegree.get(key) ?? 0) === 0);
    const topo: string[] = [];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      topo.push(current);
      for (const next of adjacency.get(current) ?? []) {
        indegree.set(next, (indegree.get(next) ?? 0) - 1);
        if ((indegree.get(next) ?? 0) === 0) queue.push(next);
      }
    }
    const inTopo = new Set(topo);
    for (const key of keys) {
      if (!inTopo.has(key)) topo.push(key);
    }
    const position = new Map(topo.map((key, index) => [key, index]));
    const layers = new Map<string, number>(keys.map((key) => [key, 0]));
    for (const key of topo) {
      const base = layers.get(key) ?? 0;
      for (const next of adjacency.get(key) ?? []) {
        if ((position.get(next) ?? -1) <= (position.get(key) ?? -1)) continue;
        layers.set(next, Math.max(layers.get(next) ?? 0, base + 1));
      }
    }
    return layers;
  };

  const arrange = (items: SizedItem[], layers: Map<string, number>): ArrangedItems => {
    if (items.length === 0) return { width: 0, height: 0, positions: [] };
    const rawMax = Math.max(0, ...items.map((item) => layers.get(item.key) ?? 0));
    const maxLayer = rawMax;
    const layerGroups: SizedItem[][] = Array.from({ length: maxLayer + 1 }, () => []);
    for (const item of items) {
      const layer = layers.get(item.key) ?? 0;
      const displayLayer = reversed ? maxLayer - layer : layer;
      layerGroups[displayLayer]?.push(item);
    }
    const positions: Array<{ key: string; x: number; y: number }> = [];
    if (!horizontal) {
      const rowWidths = layerGroups.map((group) =>
        group.reduce((total, item, index) => total + item.width + (index > 0 ? LAYER_GAP_CROSS : 0), 0),
      );
      const widest = Math.max(0, ...rowWidths);
      let y = 0;
      layerGroups.forEach((group, layerIndex) => {
        const rowWidth = rowWidths[layerIndex] ?? 0;
        const rowHeight = Math.max(0, ...group.map((item) => item.height));
        let x = (widest - rowWidth) / 2;
        for (const item of group) {
          positions.push({ key: item.key, x, y: y + (rowHeight - item.height) / 2 });
          x += item.width + LAYER_GAP_CROSS;
        }
        y += rowHeight + (layerIndex < layerGroups.length - 1 ? LAYER_GAP_MAIN : 0);
      });
      return { width: widest, height: y, positions };
    }
    const columnHeights = layerGroups.map((group) =>
      group.reduce((total, item, index) => total + item.height + (index > 0 ? LAYER_GAP_CROSS : 0), 0),
    );
    const tallest = Math.max(0, ...columnHeights);
    let x = 0;
    layerGroups.forEach((group, layerIndex) => {
      const columnHeight = columnHeights[layerIndex] ?? 0;
      const columnWidth = Math.max(0, ...group.map((item) => item.width));
      let y = (tallest - columnHeight) / 2;
      for (const item of group) {
        positions.push({ key: item.key, x: x + (columnWidth - item.width) / 2, y });
        y += item.height + LAYER_GAP_CROSS;
      }
      x += columnWidth + (layerIndex < layerGroups.length - 1 ? horizontalLayerGap : 0);
    });
    return { width: x, height: tallest, positions };
  };

  const measure = (item: FlowItem): { width: number; height: number } => {
    const cached = sizes.get(item.key);
    if (cached !== undefined) return cached;
    let size: { width: number; height: number };
    if (item.kind === "node") {
      const node = nodeById.get(item.id);
      if (node === undefined) throw new Error(`Missing flowchart node ${item.id}`);
      sizeFlowNode(node);
      size = { width: node.width, height: node.height };
    } else {
      const group = groupById.get(item.id);
      if (group === undefined) throw new Error(`Missing flowchart group ${item.id}`);
      const children = childrenFor(group.id);
      const childSizes = children.map((child) => measure(child));
      const layers = layersFor(children, itemEdges(children, group.id));
      const arranged = arrange(
        children.map((child, index) => {
          const childSize = childSizes[index] as { width: number; height: number };
          return { key: child.key, width: childSize.width, height: childSize.height };
        }),
        layers,
      );
      const labelWidth = approxTextWidth(group.label, 12) + 24;
      size = {
        width: Math.max(arranged.width + GROUP_PAD_X * 2, labelWidth),
        height: arranged.height + GROUP_TITLE_BAND + GROUP_PAD_BOTTOM,
      };
    }
    sizes.set(item.key, size);
    return size;
  };

  const place = (item: FlowItem, x: number, y: number): void => {
    if (item.kind === "node") {
      const node = nodeById.get(item.id);
      if (node === undefined) return;
      node.x = x;
      node.y = y;
      return;
    }
    const group = groupById.get(item.id);
    if (group === undefined) return;
    const size = measure(item);
    group.x = x;
    group.y = y;
    group.width = size.width;
    group.height = size.height;
    const children = childrenFor(group.id);
    const childSizes = children.map((child) => measure(child));
    const layers = layersFor(children, itemEdges(children, group.id));
    const arranged = arrange(
      children.map((child, index) => {
        const childSize = childSizes[index] as { width: number; height: number };
        return { key: child.key, width: childSize.width, height: childSize.height };
      }),
      layers,
    );
    const byKey = new Map(children.map((child) => [child.key, child]));
    for (const position of arranged.positions) {
      const child = byKey.get(position.key);
      if (child === undefined) continue;
      place(child, x + GROUP_PAD_X + position.x, y + GROUP_TITLE_BAND + position.y);
    }
  };

  const items = childrenFor(null);
  const itemSizes = items.map((item) => measure(item));
  const layers = layersFor(items, itemEdges(items, null));
  const arranged = arrange(
    items.map((item, index) => {
      const itemSize = itemSizes[index] as { width: number; height: number };
      return { key: item.key, width: itemSize.width, height: itemSize.height };
    }),
    layers,
  );
  const selfLoopExtra = model.edges.reduce((maxExtra, edge) => {
    if (edge.from !== edge.to) return maxExtra;
    return Math.max(maxExtra, edge.label === null ? 34 : 40 + approxTextWidth(edge.label, 12));
  }, 0);
  const labelSidePadding = Math.max(FLOW_PADDING, Math.ceil(edgeLabelMaxWidth) + 24);
  const leftPadding = labelSidePadding;
  const rightPadding = Math.max(labelSidePadding, Math.ceil(selfLoopExtra) + 12);
  const titleWidth = model.title === null ? 0 : approxTextWidth(model.title, 16) + 40;
  const contentWidth = arranged.width + leftPadding + rightPadding;
  const width = Math.max(contentWidth, titleWidth, 48);
  const extraWidth = width - contentWidth;
  const contentY = model.title === null ? FLOW_PADDING : FLOW_TITLE_BAND;
  const height = contentY + arranged.height + FLOW_PADDING;
  const contentX = leftPadding + extraWidth / 2;
  const byKey = new Map(items.map((item) => [item.key, item]));
  for (const position of arranged.positions) {
    const item = byKey.get(position.key);
    if (item === undefined) continue;
    place(item, contentX + position.x, contentY + position.y);
  }
  return { width: Math.max(1, width), height: Math.max(1, height) };
};

const shapeSvg = (node: FlowNode): string => {
  const { x, y, width, height } = node;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const style =
    'fill="currentColor" fill-opacity="0.06" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"';
  switch (node.shape) {
    case "round":
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="12" ry="12" ${style}></rect>`;
    case "stadium":
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="${(height / 2).toFixed(1)}" ry="${(height / 2).toFixed(1)}" ${style}></rect>`;
    case "subroutine":
      return `<g><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" ${style}></rect><line x1="${(x + 7).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + 7).toFixed(1)}" y2="${(y + height).toFixed(1)}" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"></line><line x1="${(x + width - 7).toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + width - 7).toFixed(1)}" y2="${(y + height).toFixed(1)}" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"></line></g>`;
    case "diamond":
      return `<polygon points="${cx.toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(y + height).toFixed(1)} ${x.toFixed(1)},${cy.toFixed(1)}" ${style}></polygon>`;
    case "hexagon":
      return `<polygon points="${(x + 14).toFixed(1)},${y.toFixed(1)} ${(x + width - 14).toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${cy.toFixed(1)} ${(x + width - 14).toFixed(1)},${(y + height).toFixed(1)} ${(x + 14).toFixed(1)},${(y + height).toFixed(1)} ${x.toFixed(1)},${cy.toFixed(1)}" ${style}></polygon>`;
    case "circle":
      return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(width / 2).toFixed(1)}" ry="${(height / 2).toFixed(1)}" ${style}></ellipse>`;
    case "cylinder": {
      const radiusY = Math.min(9, height / 4);
      const radiusX = width / 2;
      const top = y + radiusY;
      const bottom = y + height - radiusY;
      const body = `M${x.toFixed(1)} ${top.toFixed(1)} A${radiusX.toFixed(1)} ${radiusY.toFixed(1)} 0 0 1 ${(x + width).toFixed(1)} ${top.toFixed(1)} L${(x + width).toFixed(1)} ${bottom.toFixed(1)} A${radiusX.toFixed(1)} ${radiusY.toFixed(1)} 0 0 1 ${x.toFixed(1)} ${bottom.toFixed(1)} Z`;
      return `<path d="${body}" ${style}></path><ellipse cx="${cx.toFixed(1)}" cy="${top.toFixed(1)}" rx="${radiusX.toFixed(1)}" ry="${radiusY.toFixed(1)}" fill="none" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"></ellipse>`;
    }
    case "asymmetric":
      return `<polygon points="${x.toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${(y + height).toFixed(1)} ${x.toFixed(1)},${(y + height).toFixed(1)} ${(x + 18).toFixed(1)},${cy.toFixed(1)}" ${style}></polygon>`;
    default:
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="5" ry="5" ${style}></rect>`;
  }
};

const nodeTextSvg = (node: FlowNode): string => {
  const lines = wrapNodeLabel(node.label);
  const cx = node.x + node.width / 2;
  const startY = node.y + node.height / 2 - ((lines.length - 1) * 17) / 2;
  const tspans = lines
    .map(
      (line, index) => `<tspan x="${cx.toFixed(1)}" y="${(startY + index * 17).toFixed(1)}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  return `<text text-anchor="middle" dominant-baseline="middle" fill="currentColor" font-size="13" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${tspans}</text>`;
};

const edgeGeometry = (
  from: FlowNode,
  to: FlowNode,
): { x1: number; y1: number; tipX: number; tipY: number; backX: number; backY: number; base: string } => {
  const fromX = from.x + from.width / 2;
  const fromY = from.y + from.height / 2;
  const toX = to.x + to.width / 2;
  const toY = to.y + to.height / 2;
  const dx = toX - fromX;
  const dy = toY - fromY;
  const rawLength = Math.hypot(dx, dy);
  const ux = rawLength < 1e-9 ? 1 : dx / rawLength;
  const uy = rawLength < 1e-9 ? 0 : dy / rawLength;
  const boundaryDistance = (node: FlowNode): number => {
    const horizontal = Math.abs(ux) < 1e-9 ? Number.POSITIVE_INFINITY : node.width / 2 / Math.abs(ux);
    const vertical = Math.abs(uy) < 1e-9 ? Number.POSITIVE_INFINITY : node.height / 2 / Math.abs(uy);
    return Math.min(horizontal, vertical);
  };
  const startDistance = boundaryDistance(from);
  const endDistance = boundaryDistance(to);
  const x1 = fromX + ux * startDistance;
  const y1 = fromY + uy * startDistance;
  const tipX = toX - ux * endDistance;
  const tipY = toY - uy * endDistance;
  const backX = tipX - ux * 9;
  const backY = tipY - uy * 9;
  const px = -uy;
  const py = ux;
  const base = `${(backX + px * 4.5).toFixed(1)},${(backY + py * 4.5).toFixed(1)} ${(backX - px * 4.5).toFixed(1)},${(backY - py * 4.5).toFixed(1)}`;
  return { x1, y1, tipX, tipY, backX, backY, base };
};
type RoutePoint = { x: number; y: number };
type RouteBox = { x1: number; y1: number; x2: number; y2: number };
type RouteInterval = { start: number; end: number };
type RouteWork = { used: number; readonly max: number; fallbacks: number };

type RouteContext = {
  nodes: FlowNode[];
  routeBoxes: RouteBox[];
  directBoxes: RouteBox[];
  indexById: Map<string, number>;
  buckets: Map<string, number[]>;
  cellSize: number;
  visited: Int32Array;
  queryStamp: number;
  usedHorizontal: Map<string, RouteInterval[]>;
  usedVertical: Map<string, RouteInterval[]>;
  work: RouteWork;
};

type StraightRoute = {
  kind: "straight";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tipX: number;
  tipY: number;
  base: string;
};

type RoutedRoute = {
  kind: "routed";
  points: RoutePoint[];
  tipX: number;
  tipY: number;
  base: string;
};

type EdgeRoute = StraightRoute | RoutedRoute;

const ROUTE_CLEARANCE = 8;
const ROUTE_EPSILON = 0.05;
const ROUTE_BEND_COST = 12;
const ROUTE_MAX_CELLS = 200000;
const ROUTE_CELL_SIZE = 96;
const ROUTE_SHARED_SEGMENT_PENALTY = 24;
const ROUTE_SHARED_MIN_LENGTH = 0.5;

const segmentHitsBox = (startX: number, startY: number, endX: number, endY: number, box: RouteBox): boolean => {
  let low = 0;
  let high = 1;
  const dx = endX - startX;
  const dy = endY - startY;
  const firstCheck = (origin: number, delta: number, minimum: number, maximum: number): boolean => {
    if (Math.abs(delta) < 1e-9) return origin > minimum && origin < maximum;
    const first = (minimum - origin) / delta;
    const second = (maximum - origin) / delta;
    low = Math.min(first, second) > low ? Math.min(first, second) : low;
    high = Math.max(first, second) < high ? Math.max(first, second) : high;
    return low < high;
  };
  if (!firstCheck(startX, dx, box.x1, box.x2)) return false;
  if (!firstCheck(startY, dy, box.y1, box.y2)) return false;
  return low < high;
};

const pointToRectDistance = (point: RoutePoint, rect: LabelRect): number => {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
};

const pointToSegmentDistance = (point: RoutePoint, start: RoutePoint, end: RoutePoint): number => {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-9) return Math.hypot(point.x - start.x, point.y - start.y);
  const ratio = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared));
  return Math.hypot(point.x - (start.x + ratio * dx), point.y - (start.y + ratio * dy));
};

const segmentToRectDistance = (start: RoutePoint, end: RoutePoint, rect: LabelRect): number => {
  const box: RouteBox = { x1: rect.x, x2: rect.x + rect.width, y1: rect.y, y2: rect.y + rect.height };
  if (segmentHitsBox(start.x, start.y, end.x, end.y, box)) return 0;
  const corners: RoutePoint[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.width, y: rect.y },
    { x: rect.x, y: rect.y + rect.height },
    { x: rect.x + rect.width, y: rect.y + rect.height },
  ];
  let best = Math.min(pointToRectDistance(start, rect), pointToRectDistance(end, rect));
  for (const corner of corners) {
    best = Math.min(best, pointToSegmentDistance(corner, start, end));
  }
  return best;
};

const labelTextWidth = (text: string): number => approxTextWidth(text, 12) + 4;

const routeBoxOf = (node: FlowNode, clearance: number): RouteBox => ({
  x1: node.x - clearance,
  x2: node.x + node.width + clearance,
  y1: node.y - clearance,
  y2: node.y + node.height + clearance,
});

const createRouteContext = (nodes: FlowNode[], maxWork: number): RouteContext => {
  const routeBoxes = nodes.map((node) => routeBoxOf(node, ROUTE_CLEARANCE));
  const directBoxes = nodes.map((node) => routeBoxOf(node, 1));
  const buckets = new Map<string, number[]>();
  for (let index = 0; index < routeBoxes.length; index += 1) {
    const box = routeBoxes[index]!;
    const minCellX = Math.floor(box.x1 / ROUTE_CELL_SIZE);
    const maxCellX = Math.floor(box.x2 / ROUTE_CELL_SIZE);
    const minCellY = Math.floor(box.y1 / ROUTE_CELL_SIZE);
    const maxCellY = Math.floor(box.y2 / ROUTE_CELL_SIZE);
    for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
      for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
        const key = `${cellX},${cellY}`;
        const list = buckets.get(key);
        if (list === undefined) buckets.set(key, [index]);
        else list.push(index);
      }
    }
  }
  return {
    nodes,
    routeBoxes,
    directBoxes,
    indexById: new Map(nodes.map((node, index) => [node.id, index])),
    buckets,
    cellSize: ROUTE_CELL_SIZE,
    visited: new Int32Array(nodes.length),
    queryStamp: 0,
    usedHorizontal: new Map(),
    usedVertical: new Map(),
    work: { used: 0, max: maxWork, fallbacks: 0 },
  };
};

const chargeRouteWork = (context: RouteContext, units: number): boolean => {
  if (units <= 0) return true;
  if (context.work.used + units > context.work.max) return false;
  context.work.used += units;
  return true;
};

const nextRouteStamp = (context: RouteContext): number => {
  context.queryStamp += 1;
  if (context.queryStamp > 2_000_000_000) {
    context.visited.fill(0);
    context.queryStamp = 1;
  }
  return context.queryStamp;
};

const segmentHitsContextBoxes = (
  context: RouteContext,
  boxes: RouteBox[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  excludeFirst: number,
  excludeSecond: number,
): boolean => {
  const stamp = nextRouteStamp(context);
  const check = (index: number): boolean => {
    if (index === excludeFirst || index === excludeSecond) return false;
    if (context.visited[index] === stamp) return false;
    context.visited[index] = stamp;
    return segmentHitsBox(x1, y1, x2, y2, boxes[index]!);
  };
  const cellSize = context.cellSize;
  if (Math.abs(y1 - y2) < ROUTE_EPSILON) {
    const row = Math.floor(y1 / cellSize);
    const minCellX = Math.floor(Math.min(x1, x2) / cellSize);
    const maxCellX = Math.floor(Math.max(x1, x2) / cellSize);
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      const list = context.buckets.get(`${cellX},${row}`);
      if (list === undefined) continue;
      for (const index of list) {
        if (check(index)) return true;
      }
    }
    return false;
  }
  if (Math.abs(x1 - x2) < ROUTE_EPSILON) {
    const column = Math.floor(x1 / cellSize);
    const minCellY = Math.floor(Math.min(y1, y2) / cellSize);
    const maxCellY = Math.floor(Math.max(y1, y2) / cellSize);
    for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
      const list = context.buckets.get(`${column},${cellY}`);
      if (list === undefined) continue;
      for (const index of list) {
        if (check(index)) return true;
      }
    }
    return false;
  }
  const minCellX = Math.floor(Math.min(x1, x2) / cellSize);
  const maxCellX = Math.floor(Math.max(x1, x2) / cellSize);
  const minCellY = Math.floor(Math.min(y1, y2) / cellSize);
  const maxCellY = Math.floor(Math.max(y1, y2) / cellSize);
  for (let cellY = minCellY; cellY <= maxCellY; cellY += 1) {
    for (let cellX = minCellX; cellX <= maxCellX; cellX += 1) {
      const list = context.buckets.get(`${cellX},${cellY}`);
      if (list === undefined) continue;
      for (const index of list) {
        if (check(index)) return true;
      }
    }
  }
  return false;
};

const simplifyRoute = (points: RoutePoint[]): RoutePoint[] => {
  const result: RoutePoint[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (
      last !== undefined &&
      Math.abs(last.x - point.x) < ROUTE_EPSILON &&
      Math.abs(last.y - point.y) < ROUTE_EPSILON
    ) {
      continue;
    }
    while (result.length >= 2) {
      const first = result[result.length - 2]!;
      const middle = result[result.length - 1]!;
      const sameX =
        Math.abs(first.x - middle.x) < ROUTE_EPSILON &&
        Math.abs(middle.x - point.x) < ROUTE_EPSILON &&
        middle.y >= Math.min(first.y, point.y) - ROUTE_EPSILON &&
        middle.y <= Math.max(first.y, point.y) + ROUTE_EPSILON;
      const sameY =
        Math.abs(first.y - middle.y) < ROUTE_EPSILON &&
        Math.abs(middle.y - point.y) < ROUTE_EPSILON &&
        middle.x >= Math.min(first.x, point.x) - ROUTE_EPSILON &&
        middle.x <= Math.max(first.x, point.x) + ROUTE_EPSILON;
      if (!sameX && !sameY) break;
      result.pop();
    }
    result.push(point);
  }
  return result;
};

const routeLineKey = (value: number): string => (Math.round(value * 10) / 10).toFixed(1);

const overlapLength = (intervals: RouteInterval[] | undefined, start: number, end: number): number => {
  if (intervals === undefined) return 0;
  const low = Math.min(start, end);
  const high = Math.max(start, end);
  let total = 0;
  for (const interval of intervals) {
    const overlap = Math.min(high, interval.end) - Math.max(low, interval.start);
    if (overlap > 0) total += overlap;
  }
  return total;
};

const addUsedSegment = (
  intervalsByLine: Map<string, RouteInterval[]>,
  line: number,
  start: number,
  end: number,
): void => {
  if (Math.abs(end - start) < ROUTE_SHARED_MIN_LENGTH) return;
  const key = routeLineKey(line);
  const list = intervalsByLine.get(key);
  const interval = { start: Math.min(start, end), end: Math.max(start, end) };
  if (list === undefined) intervalsByLine.set(key, [interval]);
  else list.push(interval);
};

const recordUsedRouteSegments = (context: RouteContext, points: RoutePoint[]): void => {
  for (let index = 0; index + 1 < points.length; index += 1) {
    const first = points[index]!;
    const second = points[index + 1]!;
    if (Math.abs(first.y - second.y) < ROUTE_EPSILON) {
      addUsedSegment(context.usedHorizontal, first.y, first.x, second.x);
    } else if (Math.abs(first.x - second.x) < ROUTE_EPSILON) {
      addUsedSegment(context.usedVertical, first.x, first.y, second.y);
    }
  }
};

const buildGridRoute = (
  context: RouteContext,
  start: RoutePoint,
  end: RoutePoint,
  fromIndex: number,
  toIndex: number,
  xs: number[],
  ys: number[],
): RoutePoint[] | null => {
  const nx = xs.length;
  const ny = ys.length;
  if (nx * ny > ROUTE_MAX_CELLS) return null;
  if (!chargeRouteWork(context, nx * ny)) return null;
  const startIndex = xs.indexOf(start.x);
  const endIndex = xs.indexOf(end.x);
  const startRow = ys.indexOf(start.y);
  const endRow = ys.indexOf(end.y);
  if (startIndex < 0 || endIndex < 0 || startRow < 0 || endRow < 0) return null;
  const totalStates = nx * ny * 3;
  const distances = new Float64Array(totalStates);
  distances.fill(Number.POSITIVE_INFINITY);
  const parents = new Int32Array(totalStates);
  parents.fill(-1);
  const heapStates: number[] = [];
  const heapCosts: number[] = [];
  const push = (state: number, cost: number): void => {
    heapStates.push(state);
    heapCosts.push(cost);
    let index = heapStates.length - 1;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      if (heapCosts[parentIndex]! <= heapCosts[index]!) break;
      const stateSwap = heapStates[parentIndex]!;
      const costSwap = heapCosts[parentIndex]!;
      heapStates[parentIndex] = heapStates[index]!;
      heapCosts[parentIndex] = heapCosts[index]!;
      heapStates[index] = stateSwap;
      heapCosts[index] = costSwap;
      index = parentIndex;
    }
  };
  const pop = (): { state: number; cost: number } => {
    const state = heapStates[0]!;
    const cost = heapCosts[0]!;
    const lastState = heapStates.pop()!;
    const lastCost = heapCosts.pop()!;
    if (heapStates.length > 0) {
      heapStates[0] = lastState;
      heapCosts[0] = lastCost;
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < heapStates.length && heapCosts[left]! < heapCosts[smallest]!) smallest = left;
        if (right < heapStates.length && heapCosts[right]! < heapCosts[smallest]!) smallest = right;
        if (smallest === index) break;
        const stateSwap = heapStates[index]!;
        const costSwap = heapCosts[index]!;
        heapStates[index] = heapStates[smallest]!;
        heapCosts[index] = heapCosts[smallest]!;
        heapStates[smallest] = stateSwap;
        heapCosts[smallest] = costSwap;
        index = smallest;
      }
    }
    return { state, cost };
  };
  const moves: Array<[number, number, number]> = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 1],
    [0, -1, 1],
  ];
  const startState = (startRow * nx + startIndex) * 3 + 2;
  distances[startState] = 0;
  push(startState, 0);
  let goalState = -1;
  while (heapStates.length > 0) {
    if (!chargeRouteWork(context, 1)) return null;
    const current = pop();
    if (current.cost !== distances[current.state]) continue;
    const direction = current.state % 3;
    const cell = (current.state - direction) / 3;
    const row = Math.floor(cell / nx);
    const column = cell - row * nx;
    if (column === endIndex && row === endRow) {
      goalState = current.state;
      break;
    }
    for (const [stepX, stepY, nextDirection] of moves) {
      const nextColumn = column + stepX;
      const nextRow = row + stepY;
      if (nextColumn < 0 || nextColumn >= nx || nextRow < 0 || nextRow >= ny) continue;
      const nextX = xs[nextColumn]!;
      const nextY = ys[nextRow]!;
      const currentX = xs[column]!;
      const currentY = ys[row]!;
      if (segmentHitsContextBoxes(context, context.routeBoxes, currentX, currentY, nextX, nextY, fromIndex, toIndex)) {
        continue;
      }
      const distance = stepX !== 0 ? Math.abs(nextX - currentX) : Math.abs(nextY - currentY);
      const shared =
        stepX !== 0
          ? overlapLength(context.usedHorizontal.get(routeLineKey(currentY)), currentX, nextX)
          : overlapLength(context.usedVertical.get(routeLineKey(currentX)), currentY, nextY);
      const bend = direction !== 2 && direction !== nextDirection ? ROUTE_BEND_COST : 0;
      const nextCost = current.cost + distance + bend + shared * ROUTE_SHARED_SEGMENT_PENALTY;
      const nextState = (nextRow * nx + nextColumn) * 3 + nextDirection;
      if (nextCost < distances[nextState]!) {
        distances[nextState] = nextCost;
        parents[nextState] = current.state;
        push(nextState, nextCost);
      }
    }
  }
  if (goalState < 0) return null;
  const points: RoutePoint[] = [];
  let cursor = goalState;
  while (cursor !== -1) {
    const direction = cursor % 3;
    const cell = (cursor - direction) / 3;
    const row = Math.floor(cell / nx);
    const column = cell - row * nx;
    points.push({ x: xs[column]!, y: ys[row]! });
    cursor = parents[cursor]!;
  }
  points.reverse();
  return simplifyRoute(points);
};

const clipRouteToEndpoints = (
  from: FlowNode,
  to: FlowNode,
  directed: boolean,
  path: RoutePoint[],
): Omit<RoutedRoute, "kind"> => {
  const inside = (node: FlowNode, point: RoutePoint): boolean =>
    point.x > node.x + ROUTE_EPSILON &&
    point.x < node.x + node.width - ROUTE_EPSILON &&
    point.y > node.y + ROUTE_EPSILON &&
    point.y < node.y + node.height - ROUTE_EPSILON;
  let exitIndex = 0;
  while (exitIndex + 1 < path.length && inside(from, path[exitIndex + 1]!)) {
    exitIndex += 1;
  }
  const exitInside = path[exitIndex]!;
  const exitNext = path[exitIndex + 1]!;
  let startPoint: RoutePoint;
  if (Math.abs(exitNext.y - exitInside.y) < ROUTE_EPSILON) {
    startPoint = {
      x: exitNext.x > exitInside.x ? from.x + from.width : from.x,
      y: exitInside.y,
    };
  } else {
    startPoint = {
      x: exitInside.x,
      y: exitNext.y > exitInside.y ? from.y + from.height : from.y,
    };
  }
  let enterIndex = path.length - 1;
  while (enterIndex - 1 >= 0 && inside(to, path[enterIndex - 1]!)) {
    enterIndex -= 1;
  }
  const enterInside = path[enterIndex]!;
  const enterPrevious = path[enterIndex - 1]!;
  let tipPoint: RoutePoint;
  if (Math.abs(enterInside.y - enterPrevious.y) < ROUTE_EPSILON) {
    tipPoint = {
      x: enterInside.x > enterPrevious.x ? to.x : to.x + to.width,
      y: enterInside.y,
    };
  } else {
    tipPoint = {
      x: enterInside.x,
      y: enterInside.y > enterPrevious.y ? to.y : to.y + to.height,
    };
  }
  const length = Math.hypot(enterInside.x - enterPrevious.x, enterInside.y - enterPrevious.y) || 1;
  const ux = (enterInside.x - enterPrevious.x) / length;
  const uy = (enterInside.y - enterPrevious.y) / length;
  let lineEnd = tipPoint;
  let base = "";
  if (directed) {
    const back = { x: tipPoint.x - ux * 9, y: tipPoint.y - uy * 9 };
    lineEnd = back;
    const px = -uy;
    const py = ux;
    base = `${(back.x + px * 4.5).toFixed(1)},${(back.y + py * 4.5).toFixed(1)} ${(back.x - px * 4.5).toFixed(1)},${(back.y - py * 4.5).toFixed(1)}`;
  }
  const middle = path.slice(exitIndex + 1, enterIndex).filter((point) => !inside(from, point) && !inside(to, point));
  return {
    points: simplifyRoute([startPoint, ...middle, lineEnd]),
    tipX: tipPoint.x,
    tipY: tipPoint.y,
    base,
  };
};

const routeHitsAnyNode = (context: RouteContext, points: RoutePoint[], fromIndex: number, toIndex: number): boolean => {
  for (let pointIndex = 0; pointIndex + 1 < points.length; pointIndex += 1) {
    const start = points[pointIndex]!;
    const end = points[pointIndex + 1]!;
    for (let nodeIndex = 0; nodeIndex < context.directBoxes.length; nodeIndex += 1) {
      if (nodeIndex === fromIndex || nodeIndex === toIndex) continue;
      if (segmentHitsBox(start.x, start.y, end.x, end.y, context.directBoxes[nodeIndex]!)) return true;
    }
  }
  return false;
};

const routeEdgeGeometry = (from: FlowNode, to: FlowNode, directed: boolean, context: RouteContext): EdgeRoute => {
  const fromIndex = context.indexById.get(from.id);
  const toIndex = context.indexById.get(to.id);
  const straight = edgeGeometry(from, to);
  const straightRoute = (): StraightRoute => ({
    kind: "straight",
    x1: straight.x1,
    y1: straight.y1,
    x2: directed ? straight.backX : straight.tipX,
    y2: directed ? straight.backY : straight.tipY,
    tipX: straight.tipX,
    tipY: straight.tipY,
    base: straight.base,
  });
  if (fromIndex === undefined || toIndex === undefined) return straightRoute();
  if (!chargeRouteWork(context, context.nodes.length)) {
    context.work.fallbacks += 1;
    return straightRoute();
  }
  const colliding: number[] = [];
  for (let nodeIndex = 0; nodeIndex < context.nodes.length; nodeIndex += 1) {
    if (nodeIndex === fromIndex || nodeIndex === toIndex) continue;
    if (segmentHitsBox(straight.x1, straight.y1, straight.tipX, straight.tipY, context.directBoxes[nodeIndex]!)) {
      colliding.push(nodeIndex);
    }
  }
  if (colliding.length === 0) return straightRoute();
  const start: RoutePoint = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end: RoutePoint = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  const minX = Math.min(from.x, to.x) - 90;
  const maxX = Math.max(from.x + from.width, to.x + to.width) + 90;
  const minY = Math.min(from.y, to.y) - 90;
  const maxY = Math.max(from.y + from.height, to.y + to.height) + 90;
  const selected = new Set<number>(colliding);
  for (let nodeIndex = 0; nodeIndex < context.routeBoxes.length; nodeIndex += 1) {
    if (nodeIndex === fromIndex || nodeIndex === toIndex) continue;
    const box = context.routeBoxes[nodeIndex]!;
    if (box.x1 < maxX && box.x2 > minX && box.y1 < maxY && box.y2 > minY) selected.add(nodeIndex);
  }
  const attempt = (indices: number[]): Omit<RoutedRoute, "kind"> | null => {
    if (!chargeRouteWork(context, indices.length * 2 + 6)) return null;
    const xsSet = new Set<number>([start.x, end.x]);
    const ysSet = new Set<number>([start.y, end.y]);
    for (const index of indices) {
      const box = context.routeBoxes[index]!;
      xsSet.add(box.x1);
      xsSet.add(box.x2);
      ysSet.add(box.y1);
      ysSet.add(box.y2);
    }
    const xs = [...xsSet].sort((a, b) => a - b);
    const ys = [...ysSet].sort((a, b) => a - b);
    const path = buildGridRoute(context, start, end, fromIndex, toIndex, xs, ys);
    if (path === null || path.length < 2) return null;
    const clipped = clipRouteToEndpoints(from, to, directed, path);
    if (clipped.points.length < 2) return null;
    if (routeHitsAnyNode(context, clipped.points, fromIndex, toIndex)) return null;
    return clipped;
  };
  let clipped = attempt([...selected]);
  if (clipped === null) {
    const allIndices: number[] = [];
    for (let nodeIndex = 0; nodeIndex < context.nodes.length; nodeIndex += 1) {
      if (nodeIndex !== fromIndex && nodeIndex !== toIndex) allIndices.push(nodeIndex);
    }
    clipped = attempt(allIndices);
  }
  if (clipped === null) {
    context.work.fallbacks += 1;
    return straightRoute();
  }
  recordUsedRouteSegments(context, clipped.points);
  return { kind: "routed", ...clipped };
};

const routeLabelPoint = (points: RoutePoint[]): RoutePoint => {
  if (points.length === 0) return { x: 0, y: 0 };
  let total = 0;
  for (let index = 0; index + 1 < points.length; index += 1) {
    total += Math.hypot(points[index + 1]!.x - points[index]!.x, points[index + 1]!.y - points[index]!.y);
  }
  if (total === 0) return points[0]!;
  let remaining = total / 2;
  for (let index = 0; index + 1 < points.length; index += 1) {
    const first = points[index]!;
    const second = points[index + 1]!;
    const length = Math.hypot(second.x - first.x, second.y - first.y);
    if (remaining <= length) {
      const remainingLength = length === 0 ? 0 : remaining / length;
      return {
        x: first.x + (second.x - first.x) * remainingLength,
        y: first.y + (second.y - first.y) * remainingLength,
      };
    }
    remaining -= length;
  }
  return points[points.length - 1]!;
};

type LabelRect = { x: number; y: number; width: number; height: number };
type OwnedSegment = { owner: number; start: RoutePoint; end: RoutePoint };
type LabelPlacement = { x: number; y: number; rect: LabelRect } | null;

const ROUTE_LABEL_MAX_OWN_DISTANCE = 26;
const ROUTE_LABEL_EDGE_MARGIN = 16;

const labelRectsOverlap = (first: LabelRect, second: LabelRect): boolean =>
  first.x < second.x + second.width &&
  first.x + first.width > second.x &&
  first.y < second.y + second.height &&
  first.y + first.height > second.y;

const labelRectFor = (text: string, baselineX: number, baselineY: number): LabelRect => {
  const width = labelTextWidth(text);
  return { x: baselineX - width / 2, y: baselineY - 14, width, height: 18 };
};

const sampleCubic = (
  start: RoutePoint,
  controlFirst: RoutePoint,
  controlSecond: RoutePoint,
  end: RoutePoint,
  steps = 8,
): RoutePoint[] => {
  const points: RoutePoint[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const t = step / steps;
    const inverse = 1 - t;
    const a = inverse * inverse * inverse;
    const b = 3 * inverse * inverse * t;
    const c = 3 * inverse * t * t;
    const d = t * t * t;
    points.push({
      x: a * start.x + b * controlFirst.x + c * controlSecond.x + d * end.x,
      y: a * start.y + b * controlFirst.y + c * controlSecond.y + d * end.y,
    });
  }
  return points;
};

const placeFlowchartLabel = (
  geometry: StraightRoute | RoutedRoute,
  text: string,
  viewWidth: number,
  viewHeight: number,
  forbidden: LabelRect[],
  placed: LabelRect[],
  allSegments: OwnedSegment[],
  owner: number,
  context: RouteContext,
): LabelPlacement => {
  const points =
    geometry.kind === "straight"
      ? [
          { x: geometry.x1, y: geometry.y1 },
          { x: geometry.tipX, y: geometry.tipY },
        ]
      : geometry.points;
  const mid = points.length > 0 ? routeLabelPoint(points) : { x: 0, y: 0 };
  const candidates: Array<{ baselineX: number; baselineY: number; score: number; order: number }> = [];
  let order = 0;
  const pushCandidate = (baselineX: number, baselineY: number, score: number): void => {
    candidates.push({ baselineX, baselineY, score, order });
    order += 1;
  };
  const centerOffsets = [12, 16, 20, 24, 30, 36, 44, 52, 60, 68, 76, 84, 92, 100];
  const labelWidth = labelTextWidth(text);
  for (let index = 0; index + 1 < points.length; index += 1) {
    const first = points[index]!;
    const second = points[index + 1]!;
    const dx = second.x - first.x;
    const dy = second.y - first.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) continue;
    const horizontal = Math.abs(dy) < ROUTE_EPSILON;
    const vertical = Math.abs(dx) < ROUTE_EPSILON;
    const sampleCount = Math.min(24, Math.max(2, Math.ceil(length / 20)));
    const offsetsPerPoint = horizontal ? centerOffsets.length * 2 : vertical ? 2 : centerOffsets.length * 2;
    if (!chargeRouteWork(context, (sampleCount + 2) * offsetsPerPoint)) return null;
    const fractions: number[] = [0.5];
    for (let sample = 0; sample <= sampleCount; sample += 1) fractions.push(sample / sampleCount);
    for (const fraction of fractions) {
      const point = { x: first.x + dx * fraction, y: first.y + dy * fraction };
      const baseDistance = Math.hypot(point.x - mid.x, point.y - mid.y);
      if (horizontal) {
        for (const offset of centerOffsets) {
          pushCandidate(point.x, point.y - offset + 4, baseDistance + offset * 0.3);
          pushCandidate(point.x, point.y + offset + 4, baseDistance + offset * 0.3);
        }
      } else if (vertical) {
        const sideOffset = labelWidth / 2 + 12;
        pushCandidate(point.x - sideOffset, point.y + 4, baseDistance);
        pushCandidate(point.x + sideOffset, point.y + 4, baseDistance);
      } else {
        const nx = -dy / length;
        const ny = dx / length;
        for (const offset of centerOffsets) {
          pushCandidate(point.x + nx * offset, point.y + ny * offset + 4, baseDistance + offset * 0.3);
          pushCandidate(point.x - nx * offset, point.y - ny * offset + 4, baseDistance + offset * 0.3);
        }
      }
    }
  }
  if (!chargeRouteWork(context, candidates.length)) return null;
  candidates.sort((left, right) => left.score - right.score || left.order - right.order);
  const segmentHitsLabel = (rect: LabelRect): boolean => {
    const padded: RouteBox = {
      x1: rect.x - 2,
      x2: rect.x + rect.width + 2,
      y1: rect.y - 2,
      y2: rect.y + rect.height + 2,
    };
    return allSegments.some((segment) =>
      segmentHitsBox(segment.start.x, segment.start.y, segment.end.x, segment.end.y, padded),
    );
  };
  for (const candidate of candidates) {
    if (!chargeRouteWork(context, 1 + forbidden.length + placed.length + allSegments.length * 3)) return null;
    const rect = labelRectFor(text, candidate.baselineX, candidate.baselineY);
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > viewWidth || rect.y + rect.height > viewHeight) {
      continue;
    }
    if (forbidden.some((box) => labelRectsOverlap(rect, box))) continue;
    if (placed.some((box) => labelRectsOverlap(rect, box))) continue;
    if (segmentHitsLabel(rect)) continue;
    let ownDistance = Number.POSITIVE_INFINITY;
    let otherDistance = Number.POSITIVE_INFINITY;
    for (const segment of allSegments) {
      const distance = segmentToRectDistance(segment.start, segment.end, rect);
      if (segment.owner === owner) ownDistance = Math.min(ownDistance, distance);
      else otherDistance = Math.min(otherDistance, distance);
    }
    if (ownDistance > ROUTE_LABEL_MAX_OWN_DISTANCE) continue;
    if (otherDistance <= ownDistance + ROUTE_LABEL_EDGE_MARGIN) continue;
    placed.push(rect);
    return { x: candidate.baselineX, y: candidate.baselineY, rect };
  }
  return null;
};

const edgeLabelSvg = (
  key: string,
  text: string,
  baselineX: number,
  baselineY: number,
  rect: LabelRect,
  legend = false,
): string => {
  const legendAttribute = legend ? ' data-legend="true"' : "";
  return `<rect class="doc-mermaid-edge-label-bg" x="${rect.x.toFixed(1)}" y="${rect.y.toFixed(1)}" width="${rect.width.toFixed(1)}" height="${rect.height.toFixed(1)}" rx="2" fill="var(--surface-2, var(--bg, Canvas))" data-label-key="${escapeXml(key)}"></rect><text class="doc-mermaid-edge-label" x="${baselineX.toFixed(1)}" y="${baselineY.toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="12" font-family="${LABEL_FONT_FAMILY}" data-label-key="${escapeXml(key)}"${legendAttribute}>${escapeXml(text)}</text>`;
};

const renderFlowchartSvg = (
  model: FlowchartModel,
  limits: Limits,
): { html: string; width: number; height: number; routingWork: number; routingFallbacks: number } => {
  void limits;
  const size = layoutFlowchart(model);
  const routeContext = createRouteContext(model.nodes, DOC_MERMAID_MAX_ROUTING_WORK);
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const displaySuffixes = buildDisplaySuffixes(model.nodes);
  const boundedId = (id: string): string => displaySuffixes.get(id) ?? id.slice(0, DISPLAY_SUFFIX_ID_LIMIT);
  const groupById = new Map(model.groups.map((group) => [group.id, group]));
  const groupDepth = (group: FlowGroup): number => {
    let depth = 0;
    let parent = group.parentId;
    while (parent !== null && depth <= model.groups.length) {
      depth += 1;
      parent = groupById.get(parent)?.parentId ?? null;
    }
    return depth;
  };
  const groupParts = [...model.groups]
    .sort((left, right) => groupDepth(left) - groupDepth(right))
    .map(
      (group) =>
        `<g class="doc-mermaid-group" data-group-id="${escapeXml(group.id)}" data-group-label="${escapeXml(group.label)}"><rect class="doc-mermaid-group-boundary" x="${group.x.toFixed(1)}" y="${group.y.toFixed(1)}" width="${group.width.toFixed(1)}" height="${group.height.toFixed(1)}" rx="8" fill="currentColor" fill-opacity="0.025" stroke="currentColor" stroke-opacity="0.35" stroke-width="1.5"></rect><text class="doc-mermaid-group-label" x="${(group.x + 12).toFixed(1)}" y="${(group.y + 19).toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-weight="600" font-family="${LABEL_FONT_FAMILY}">${escapeXml(group.label)}</text></g>`,
    );
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  const forbiddenLabelRects: LabelRect[] = model.nodes.map((node) => ({
    x: node.x - 2,
    y: node.y - 2,
    width: node.width + 4,
    height: node.height + 4,
  }));
  for (const group of model.groups) {
    forbiddenLabelRects.push({
      x: group.x + 8,
      y: group.y + 2,
      width: approxTextWidth(group.label, 12) + 12,
      height: 24,
    });
  }
  if (model.title !== null) {
    const titleWidth = approxTextWidth(model.title, 16);
    forbiddenLabelRects.push({
      x: width / 2 - titleWidth / 2 - 6,
      y: 6,
      width: titleWidth + 12,
      height: 26,
    });
  }
  const displayedNodeName = (node: FlowNode): string => node.label;
  type PendingLabel = {
    key: string;
    text: string;
    endpoint: string;
    ownerIndex: number;
    geometry: StraightRoute | RoutedRoute;
  };
  const edgeGraphicsParts: string[] = [];
  const pendingLabels: PendingLabel[] = [];
  const allEdgeSegments: OwnedSegment[] = [];
  let labelSequence = 0;
  for (const [edgeIndex, edge] of model.edges.entries()) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const strokeWidth = edge.thick ? 3 : 1.5;
    const dash = edge.dashed ? ' stroke-dasharray="6 4"' : "";
    const labelKey = edge.label === null ? null : `L${(labelSequence += 1)}`;
    const labelAttributes =
      labelKey === null ? "" : ` data-label-key="${escapeXml(labelKey)}" data-label="${escapeXml(edge.label ?? "")}"`;
    const metadata = `data-from="${escapeXml(boundedId(edge.from))}" data-to="${escapeXml(boundedId(edge.to))}" data-directed="${edge.directed ? "true" : "false"}" data-dashed="${edge.dashed ? "true" : "false"}" data-thick="${edge.thick ? "true" : "false"}" data-bidirectional="${edge.bidirectional ? "true" : "false"}"${labelAttributes}`;
    if (edge.from === edge.to) {
      const startX = from.x + from.width;
      const startY = from.y + from.height / 2;
      const loopStart = { x: startX, y: startY - 10 };
      const controlFirst = { x: startX + 34, y: startY - 28 };
      const controlSecond = { x: startX + 34, y: startY + 28 };
      const loopEnd = { x: startX, y: startY + 10 };
      const loopPoints = sampleCubic(loopStart, controlFirst, controlSecond, loopEnd);
      const loop = `M${loopStart.x.toFixed(1)} ${loopStart.y.toFixed(1)} C${controlFirst.x.toFixed(1)} ${controlFirst.y.toFixed(1)} ${controlSecond.x.toFixed(1)} ${controlSecond.y.toFixed(1)} ${loopEnd.x.toFixed(1)} ${loopEnd.y.toFixed(1)}`;
      const arrow = edge.directed
        ? `<polygon points="${loopEnd.x.toFixed(1)},${loopEnd.y.toFixed(1)} ${(loopEnd.x - 7).toFixed(1)},${(loopEnd.y - 6).toFixed(1)} ${(loopEnd.x + 2).toFixed(1)},${(loopEnd.y - 9).toFixed(1)}" fill="currentColor" fill-opacity="0.75"></polygon>`
        : "";
      edgeGraphicsParts.push(
        `<g class="doc-mermaid-edge" ${metadata}><path d="${loop}" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="${strokeWidth}"${dash}></path>${arrow}</g>`,
      );
      for (let index = 0; index + 1 < loopPoints.length; index += 1) {
        allEdgeSegments.push({ owner: edgeIndex, start: loopPoints[index]!, end: loopPoints[index + 1]! });
      }
      if (labelKey !== null && edge.label !== null) {
        pendingLabels.push({
          key: labelKey,
          text: edge.label,
          endpoint: `${displayedNodeName(from)} ${edge.bidirectional ? "↔" : edge.directed ? "→" : "—"} ${displayedNodeName(to)}:`,
          ownerIndex: edgeIndex,
          geometry: { kind: "routed", points: loopPoints, tipX: loopEnd.x, tipY: loopEnd.y, base: "" },
        });
      }
      continue;
    }
    const geometry = routeEdgeGeometry(from, to, edge.directed, routeContext);
    const line =
      geometry.kind === "straight"
        ? `<line x1="${geometry.x1.toFixed(1)}" y1="${geometry.y1.toFixed(1)}" x2="${geometry.x2.toFixed(1)}" y2="${geometry.y2.toFixed(1)}" stroke="currentColor" stroke-opacity="0.65" stroke-width="${strokeWidth}"${dash}></line>`
        : `<path d="${geometry.points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ")}" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="${strokeWidth}"${dash}></path>`;
    const arrow = edge.directed
      ? `<polygon points="${geometry.tipX.toFixed(1)},${geometry.tipY.toFixed(1)} ${geometry.base}" fill="currentColor" fill-opacity="0.75"></polygon>`
      : "";
    edgeGraphicsParts.push(`<g class="doc-mermaid-edge" ${metadata}>${line}${arrow}</g>`);
    if (geometry.kind === "straight") {
      allEdgeSegments.push({
        owner: edgeIndex,
        start: { x: geometry.x1, y: geometry.y1 },
        end: { x: geometry.tipX, y: geometry.tipY },
      });
    } else {
      for (let index = 0; index + 1 < geometry.points.length; index += 1) {
        allEdgeSegments.push({
          owner: edgeIndex,
          start: geometry.points[index]!,
          end: geometry.points[index + 1]!,
        });
      }
      const last = geometry.points[geometry.points.length - 1];
      if (
        last !== undefined &&
        (Math.abs(last.x - geometry.tipX) > ROUTE_EPSILON || Math.abs(last.y - geometry.tipY) > ROUTE_EPSILON)
      ) {
        allEdgeSegments.push({ owner: edgeIndex, start: last, end: { x: geometry.tipX, y: geometry.tipY } });
      }
    }
    if (labelKey !== null && edge.label !== null) {
      pendingLabels.push({
        key: labelKey,
        text: edge.label,
        endpoint: `${displayedNodeName(from)} ${edge.bidirectional ? "↔" : edge.directed ? "→" : "—"} ${displayedNodeName(to)}:`,
        ownerIndex: edgeIndex,
        geometry,
      });
    }
  }
  const nodeParts = model.nodes.map(
    (node, index) =>
      `<g class="doc-mermaid-node" data-node-id="${escapeXml(node.id)}" data-label="${escapeXml(node.label)}" data-shape="${node.shape}" data-x="${node.x.toFixed(1)}" data-y="${node.y.toFixed(1)}" data-width="${node.width.toFixed(1)}" data-height="${node.height.toFixed(1)}" data-node-index="${index}">${shapeSvg(node)}${nodeTextSvg(node)}</g>`,
  );
  const placedLabelRects: LabelRect[] = [];
  const labelParts: string[] = [];
  const legendEntries: Array<{ key: string; text: string; endpoint: string }> = [];
  for (const pending of pendingLabels) {
    const placement = placeFlowchartLabel(
      pending.geometry,
      pending.text,
      width,
      height,
      forbiddenLabelRects,
      placedLabelRects,
      allEdgeSegments,
      pending.ownerIndex,
      routeContext,
    );
    if (placement !== null) {
      labelParts.push(edgeLabelSvg(pending.key, pending.text, placement.x, placement.y, placement.rect));
    } else {
      legendEntries.push({ key: pending.key, text: pending.text, endpoint: pending.endpoint });
    }
  }
  let finalWidth = width;
  let finalHeight = height;
  let legendLayer = "";
  if (legendEntries.length > 0) {
    const legendPadding = 12;
    const legendRowHeight = 22;
    const legendHeaderHeight = 22;
    const keyWidth = Math.max(...legendEntries.map((entry) => approxTextWidth(entry.key, 12)));
    const endpointWidth = Math.max(...legendEntries.map((entry) => approxTextWidth(entry.endpoint, 12) + 6));
    const labelWidth = Math.max(...legendEntries.map((entry) => labelTextWidth(entry.text)));
    const legendContentWidth = keyWidth + 12 + endpointWidth + 8 + labelWidth;
    const legendWidth = Math.max(
      legendContentWidth + legendPadding * 2,
      approxTextWidth("Edge labels", 12) + legendPadding * 2,
    );
    const legendHeight = legendPadding * 2 + legendHeaderHeight + legendEntries.length * legendRowHeight;
    finalWidth = Math.max(width, Math.ceil(legendWidth + 16));
    finalHeight = height + legendHeight;
    const legendX = (finalWidth - legendWidth) / 2;
    const legendY = height;
    const legendParts = [
      `<rect class="doc-mermaid-legend-panel" x="${legendX.toFixed(1)}" y="${legendY.toFixed(1)}" width="${legendWidth.toFixed(1)}" height="${legendHeight.toFixed(1)}" rx="8" fill="var(--surface-2, var(--bg, Canvas))" stroke="currentColor" stroke-opacity="0.25"></rect>`,
      `<text class="doc-mermaid-legend-title" x="${(legendX + legendPadding).toFixed(1)}" y="${(legendY + legendPadding + 12).toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-weight="600" font-family="${LABEL_FONT_FAMILY}">Edge labels</text>`,
    ];
    legendEntries.forEach((entry, index) => {
      const rowTop = legendY + legendPadding + legendHeaderHeight + index * legendRowHeight;
      const baselineY = rowTop + 15;
      const keyX = legendX + legendPadding;
      const endpointX = keyX + keyWidth + 12;
      const labelCenterX = endpointX + endpointWidth + 8 + labelWidth / 2;
      const labelRect = labelRectFor(entry.text, labelCenterX, baselineY);
      legendParts.push(
        `<g class="doc-mermaid-legend-item" data-label-key="${escapeXml(entry.key)}"> <text class="doc-mermaid-legend-key" x="${keyX.toFixed(1)}" y="${baselineY.toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-family="${LABEL_FONT_FAMILY}">${escapeXml(entry.key)}</text> <text class="doc-mermaid-legend-endpoint" x="${endpointX.toFixed(1)}" y="${baselineY.toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-family="${LABEL_FONT_FAMILY}">${escapeXml(entry.endpoint)}</text> ${edgeLabelSvg(entry.key, entry.text, labelCenterX, baselineY, labelRect, true)}</g>`,
      );
    });
    legendLayer = `<g class="doc-mermaid-legend" data-legend-count="${legendEntries.length}">${legendParts.join("")}</g>`;
  }
  const titleParts =
    model.title === null
      ? ""
      : `<g class="doc-mermaid-title"><text class="doc-mermaid-title-text" x="${(width / 2).toFixed(1)}" y="26" text-anchor="middle" fill="currentColor" font-size="16" font-weight="600" font-family="${LABEL_FONT_FAMILY}">${escapeXml(model.title)}</text></g>`;
  const html = `<svg xmlns="http://www.w3.org/2000/svg" class="doc-mermaid-svg" viewBox="0 0 ${finalWidth} ${finalHeight}" width="${finalWidth}" height="${finalHeight}" role="img" aria-label="Mermaid diagram" data-mermaid-kind="flowchart" data-mermaid-direction="${model.direction}"><title>Mermaid diagram</title><desc>Flowchart diagram with ${model.nodes.length} nodes and ${model.edges.length} edges</desc>${titleParts}<g class="doc-mermaid-groups">${groupParts.join("")}</g><g>${edgeGraphicsParts.join("")}${nodeParts.join("")}${labelParts.join("")}${legendLayer}</g></svg>`;
  return {
    html,
    width: finalWidth,
    height: finalHeight,
    routingWork: routeContext.work.used,
    routingFallbacks: routeContext.work.fallbacks,
  };
};

const layoutSequence = (model: SequenceModel): { width: number; height: number } => {
  const padding = 24;
  const titleOffset = model.title === null ? 0 : 26;
  let x = padding + 30;
  for (const participant of model.participants) {
    const lines = wrapLabel(participant.label, 28, 2);
    const longest = lines.reduce((maximum, line) => Math.max(maximum, [...line].length), 1);
    participant.width = Math.max(92, longest * 8 + 30);
    participant.x = x + participant.width / 2;
    x += participant.width + 56;
  }
  const titleWidth = model.title === null ? 0 : approxTextWidth(model.title, 16) + 40;
  const width = Math.max(240, x - 56 + padding + 30, titleWidth);
  let y = 78 + titleOffset;
  for (const message of model.messages) {
    message.y = y;
    y += 46;
  }
  for (const note of model.notes) {
    note.y = y - 12;
    y += 44;
  }
  return { width: Math.round(width), height: Math.max(150 + titleOffset, Math.round(y + 20)) };
};

const renderSequenceSvg = (model: SequenceModel): { html: string; width: number; height: number } => {
  const size = layoutSequence(model);
  const byId = new Map(model.participants.map((participant) => [participant.id, participant]));
  const parts: string[] = [];
  const titleOffset = model.title === null ? 0 : 26;
  for (const participant of model.participants) {
    parts.push(
      `<line class="doc-mermaid-lifeline" x1="${participant.x.toFixed(1)}" y1="${(52 + titleOffset).toFixed(1)}" x2="${participant.x.toFixed(1)}" y2="${(size.height - 18).toFixed(1)}" stroke="currentColor" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="5 5"></line>`,
    );
    parts.push(
      `<rect x="${(participant.x - participant.width / 2).toFixed(1)}" y="${(14 + titleOffset).toFixed(1)}" width="${participant.width.toFixed(1)}" height="38" rx="6" fill="currentColor" fill-opacity="0.08" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"></rect>`,
    );
    const label = participant.label.length > 32 ? `${participant.label.slice(0, 31)}…` : participant.label;
    parts.push(
      `<text x="${participant.x.toFixed(1)}" y="${(38 + titleOffset).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="13" font-family="${LABEL_FONT_FAMILY}">${escapeXml(label)}</text>`,
    );
  }
  for (const note of model.notes) {
    const targets = note.over
      .map((id) => byId.get(id))
      .filter((entry): entry is SequenceParticipant => entry !== undefined);
    if (targets.length === 0) continue;
    const minX = Math.min(...targets.map((target) => target.x - target.width / 2));
    const maxX = Math.max(...targets.map((target) => target.x + target.width / 2));
    let left = minX;
    let right = maxX;
    if (note.side === "left") {
      left = minX - 150;
      right = minX - 10;
    } else if (note.side === "right") {
      left = maxX + 10;
      right = maxX + 150;
    }
    const noteWidth = Math.max(110, right - left);
    parts.push(
      `<rect x="${left.toFixed(1)}" y="${(note.y - 12).toFixed(1)}" width="${noteWidth.toFixed(1)}" height="30" rx="4" fill="currentColor" fill-opacity="0.05" stroke="currentColor" stroke-opacity="0.45" stroke-width="1"></rect>`,
    );
    parts.push(
      `<text x="${(left + noteWidth / 2).toFixed(1)}" y="${(note.y + 6).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="12" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(note.text)}</text>`,
    );
  }
  for (const message of model.messages) {
    const from = byId.get(message.from);
    const to = byId.get(message.to);
    if (from === undefined || to === undefined) continue;
    const dash = message.dashed ? ' stroke-dasharray="6 4"' : "";
    if (message.from === message.to) {
      const startX = from.x;
      const y = message.y;
      parts.push(
        `<path d="M${startX.toFixed(1)} ${y.toFixed(1)} C${(startX + 52).toFixed(1)} ${(y - 12).toFixed(1)} ${(startX + 52).toFixed(1)} ${(y + 18).toFixed(1)} ${(startX + 8).toFixed(1)} ${(y + 8).toFixed(1)}" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="1.5"${dash}></path>`,
      );
      parts.push(
        `<polygon points="${(startX + 8).toFixed(1)},${(y + 8).toFixed(1)} ${(startX + 18).toFixed(1)},${(y + 11).toFixed(1)} ${(startX + 14).toFixed(1)},${(y + 2).toFixed(1)}" fill="currentColor" fill-opacity="0.75"></polygon>`,
      );
      parts.push(
        `<text x="${(startX + 60).toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(message.text)}</text>`,
      );
      continue;
    }
    const direction = to.x >= from.x ? 1 : -1;
    const x1 = from.x + direction * Math.min(from.width / 2 - 4, 40);
    const x2 = to.x - direction * (Math.min(to.width / 2 - 4, 40) + 4);
    parts.push(
      `<line x1="${x1.toFixed(1)}" y1="${message.y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${message.y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.65" stroke-width="1.5"${dash}></line>`,
    );
    if (message.cross) {
      parts.push(
        `<line x1="${(x2 - 6).toFixed(1)}" y1="${(message.y - 6).toFixed(1)}" x2="${(x2 + 6).toFixed(1)}" y2="${(message.y + 6).toFixed(1)}" stroke="currentColor" stroke-opacity="0.75" stroke-width="1.5"></line><line x1="${(x2 - 6).toFixed(1)}" y1="${(message.y + 6).toFixed(1)}" x2="${(x2 + 6).toFixed(1)}" y2="${(message.y - 6).toFixed(1)}" stroke="currentColor" stroke-opacity="0.75" stroke-width="1.5"></line>`,
      );
    } else {
      parts.push(
        `<polygon points="${x2.toFixed(1)},${message.y.toFixed(1)} ${(x2 - direction * 10).toFixed(1)},${(message.y + 5).toFixed(1)} ${(x2 - direction * 10).toFixed(1)},${(message.y - 5).toFixed(1)}" fill="currentColor" fill-opacity="0.75"></polygon>`,
      );
    }
    const midX = (x1 + x2) / 2;
    parts.push(
      `<text x="${midX.toFixed(1)}" y="${(message.y - 8).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="12" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(message.text)}</text>`,
    );
  }
  const titleParts =
    model.title === null
      ? ""
      : `<g class="doc-mermaid-title"><text class="doc-mermaid-title-text" x="${(size.width / 2).toFixed(1)}" y="24" text-anchor="middle" fill="currentColor" font-size="16" font-weight="600" font-family="${LABEL_FONT_FAMILY}">${escapeXml(model.title)}</text></g>`;
  const html = `<svg xmlns="http://www.w3.org/2000/svg" class="doc-mermaid-svg" viewBox="0 0 ${size.width} ${size.height}" width="${size.width}" height="${size.height}" role="img" aria-label="Mermaid diagram" data-mermaid-kind="sequence"><title>Mermaid diagram</title><desc>Sequence diagram with ${model.participants.length} participants and ${model.messages.length} messages</desc>${titleParts}<g>${parts.join("")}</g></svg>`;
  return { html, width: size.width, height: size.height };
};

export function renderDocMermaid(source: string, options: DocMermaidOptions = {}): DocMermaidRenderResult {
  const limits: Limits = {
    maxBytes: options.maxBytes ?? DOC_MERMAID_MAX_BYTES,
    maxNodes: options.maxNodes ?? DOC_MERMAID_MAX_NODES,
    maxEdges: options.maxEdges ?? DOC_MERMAID_MAX_EDGES,
    maxDepth: options.maxDepth ?? DOC_MERMAID_MAX_DEPTH,
    maxGroups: options.maxGroups ?? DOC_MERMAID_MAX_GROUPS,
    maxLabelChars: options.maxLabelChars ?? DOC_MERMAID_MAX_LABEL_CHARS,
  };
  try {
    const model = parseDiagram(source, limits);
    if (model.kind === "flowchart") {
      const rendered = renderFlowchartSvg(model, limits);
      return {
        ok: true,
        html: rendered.html,
        kind: "flowchart",
        width: rendered.width,
        height: rendered.height,
        nodeCount: model.nodes.length,
        edgeCount: model.edges.length,
        routingWork: rendered.routingWork,
        routingFallbacks: rendered.routingFallbacks,
      };
    }
    const rendered = renderSequenceSvg(model);
    return {
      ok: true,
      html: rendered.html,
      kind: "sequence",
      width: rendered.width,
      height: rendered.height,
      nodeCount: model.participants.length,
      edgeCount: model.messages.length,
      routingWork: 0,
      routingFallbacks: 0,
    };
  } catch (error) {
    if (error instanceof MermaidFailure) return { ok: false, error: error.error };
    throw error;
  }
}
