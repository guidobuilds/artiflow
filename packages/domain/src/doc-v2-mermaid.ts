export const DOC_V2_MERMAID_MAX_BYTES = 131_072;
export const DOC_V2_MERMAID_MAX_NODES = 200;
export const DOC_V2_MERMAID_MAX_EDGES = 400;
export const DOC_V2_MERMAID_MAX_DEPTH = 8;
export const DOC_V2_MERMAID_MAX_LABEL_CHARS = 160;

export type DocV2MermaidErrorReason =
  | "invalid_source"
  | "too_long"
  | "too_many_nodes"
  | "too_many_edges"
  | "too_deep"
  | "unsupported_diagram"
  | "syntax_error"
  | "label_too_long";

export type DocV2MermaidError = {
  readonly reason: DocV2MermaidErrorReason;
  readonly message: string;
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly limit?: number;
};

export type DocV2MermaidDiagramKind = "flowchart" | "sequence";

export type DocV2MermaidOptions = {
  readonly maxBytes?: number;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
  readonly maxDepth?: number;
  readonly maxLabelChars?: number;
};

export type DocV2MermaidRenderResult =
  | {
      readonly ok: true;
      readonly html: string;
      readonly kind: DocV2MermaidDiagramKind;
      readonly width: number;
      readonly height: number;
      readonly nodeCount: number;
      readonly edgeCount: number;
    }
  | { readonly ok: false; readonly error: DocV2MermaidError };

type Limits = {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxDepth: number;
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
};

type FlowEdge = {
  from: string;
  to: string;
  label: string | null;
  dashed: boolean;
  thick: boolean;
  directed: boolean;
};

type FlowchartModel = {
  kind: "flowchart";
  direction: "TD" | "TB" | "LR" | "RL" | "BT";
  nodes: FlowNode[];
  edges: FlowEdge[];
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
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  notes: SequenceNote[];
};

type DiagramModel = FlowchartModel | SequenceModel;

type Statement = { text: string; offset: number; line: number; column: number };

class MermaidFailure extends Error {
  readonly error: DocV2MermaidError;
  constructor(error: DocV2MermaidError) {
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
  reason: DocV2MermaidErrorReason,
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

const splitStatements = (source: string): Statement[] => {
  const statements: Statement[] = [];
  let line = 1;
  let lineStart = 0;
  let index = 0;
  while (index < source.length) {
    const char = source[index] as string;
    if (char === "\n") {
      line += 1;
      lineStart = index + 1;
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
      void line;
      void lineStart;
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

const cleanLabel = (raw: string): string =>
  raw
    .trim()
    .replace(/^"(.*)"$/s, "$1")
    .replaceAll('\\"', '"');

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

type ChainParseResult = { nodeId: string; node: FlowNode; nextIndex: number; explicitLabel: boolean };

const parseNodeExpression = (
  source: string,
  statement: Statement,
  cursor: number,
  nodes: Map<string, FlowNode>,
  limits: Limits,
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
  index = skip(index);
  let shape = "rect";
  let label: string | null = null;
  const openers: Array<{ open: string; close: string; shape: string; double?: boolean }> = [
    { open: "(((", close: ")))", shape: "circle", double: true },
    { open: "((", close: "))", shape: "circle", double: true },
    { open: "([", close: "])", shape: "stadium" },
    { open: "[[", close: "]]", shape: "subroutine" },
    { open: "[(", close: ")]", shape: "stadium" },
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
    };
    nodes.set(id, node);
    return { nodeId: id, node, nextIndex: index, explicitLabel: label !== null };
  }
  if (label !== null) {
    existing.label = validateLabel(source, label, limits, statement.offset + idStart);
    existing.shape = shape;
  }
  return { nodeId: id, node: existing, nextIndex: index, explicitLabel: label !== null };
};

type Arrow = { label: string | null; dashed: boolean; thick: boolean; directed: boolean; nextIndex: number };

const parseArrow = (source: string, statement: Statement, cursor: number, limits: Limits): Arrow | null => {
  const text = statement.text;
  let index = cursor;
  while (index < text.length && /\s/.test(text[index] as string)) index += 1;
  if (index >= text.length) return null;
  const offset = statement.offset + index;
  let dashed = false;
  let thick = false;
  let directed = true;
  let label: string | null = null;
  const dottedArrow = /^-\.+->/.exec(text.slice(index));
  const dashArrow = /^-{2,}>/.exec(text.slice(index));
  const dashPlain = /^-{3,}/.exec(text.slice(index));
  const thickArrow = /^={2,}>/.exec(text.slice(index));
  if (text.startsWith("<-->", index)) {
    index += 4;
  } else if (dottedArrow !== null) {
    dashed = true;
    index += dottedArrow[0].length;
  } else if (thickArrow !== null) {
    thick = true;
    index += thickArrow[0].length;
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
    nextIndex: after,
  };
};

const parseFlowchart = (
  source: string,
  statements: Statement[],
  direction: "TD" | "TB" | "LR" | "RL" | "BT",
  limits: Limits,
): FlowchartModel => {
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  let depth = 0;
  for (const statement of statements.slice(1)) {
    const text = statement.text.trim();
    if (text === "") continue;
    if (text.startsWith("subgraph")) {
      depth += 1;
      if (depth > limits.maxDepth) {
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
      if (depth === 0) fail(source, "syntax_error", "Unexpected end of subgraph.", statement.offset);
      depth -= 1;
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
    let cursor = 0;
    let first = parseNodeExpression(source, statement, cursor, nodes, limits);
    cursor = first.nextIndex;
    while (true) {
      let probe = cursor;
      while (probe < statement.text.length && /\s/.test(statement.text[probe] as string)) probe += 1;
      if (probe >= statement.text.length) break;
      const arrow = parseArrow(source, statement, cursor, limits);
      if (arrow === null) {
        return fail(
          source,
          "syntax_error",
          `Unexpected token ${JSON.stringify(statement.text[probe])} after node ${first.nodeId}.`,
          statement.offset + probe,
        );
      }
      cursor = arrow.nextIndex;
      const targetProbe = (() => {
        let index = cursor;
        while (index < statement.text.length && /\s/.test(statement.text[index] as string)) index += 1;
        return index;
      })();
      if (targetProbe >= statement.text.length) {
        fail(source, "syntax_error", "Expected a node after the edge arrow.", statement.offset + cursor);
      }
      const target = parseNodeExpression(source, statement, cursor, nodes, limits);
      if (edges.length + 1 > limits.maxEdges) {
        fail(
          source,
          "too_many_edges",
          `Diagram exceeds ${limits.maxEdges} edges.`,
          statement.offset + cursor,
          limits.maxEdges,
        );
      }
      edges.push({
        from: first.nodeId,
        to: target.nodeId,
        label: arrow.label,
        dashed: arrow.dashed,
        thick: arrow.thick,
        directed: arrow.directed,
      });
      first = target;
      cursor = target.nextIndex;
    }
  }
  if (depth !== 0) fail(source, "syntax_error", "A subgraph is not closed with end.", source.length);
  return { kind: "flowchart", direction, nodes: [...nodes.values()], edges };
};

const parseSequence = (source: string, statements: Statement[], limits: Limits): SequenceModel => {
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
  return { kind: "sequence", participants: [...participants.values()], messages, notes };
};

const parseDiagram = (source: string, limits: Limits): DiagramModel => {
  if (typeof source !== "string") fail(source, "invalid_source", "Diagram source must be text.", 0);
  if (utf8Length(source) > limits.maxBytes) {
    fail(source, "too_long", `Diagram exceeds ${limits.maxBytes} bytes.`, limits.maxBytes, limits.maxBytes);
  }
  if (source.trim().length === 0) fail(source, "invalid_source", "Diagram source is empty.", 0);
  const statements = splitStatements(source);
  if (statements.length === 0) fail(source, "invalid_source", "Diagram source is empty.", 0);
  const first = statements[0] as Statement;
  const header = /^(graph|flowchart)(?:\s+(TD|TB|LR|RL|BT))?$/.exec(first.text.trim());
  if (header !== null) {
    const direction = (header[2] as "TD" | "TB" | "LR" | "RL" | "BT" | undefined) ?? "TD";
    const model = parseFlowchart(source, statements, direction, limits);
    if (model.edges.length > limits.maxEdges) {
      fail(source, "too_many_edges", `Diagram exceeds ${limits.maxEdges} edges.`, first.offset, limits.maxEdges);
    }
    return model;
  }
  if (first.text.trim() === "sequenceDiagram") return parseSequence(source, statements, limits);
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

const sizeFlowNode = (node: FlowNode): void => {
  const lines = wrapLabel(node.label);
  const longest = lines.reduce((maximum, line) => Math.max(maximum, [...line].length), 1);
  let width = Math.max(84, Math.min(280, longest * 8 + 34));
  let height = Math.max(42, lines.length * 17 + 24);
  if (node.shape === "diamond") {
    width = Math.max(width + 26, 110);
    height = Math.max(height + 18, 62);
  } else if (node.shape === "circle") {
    const diameter = Math.max(width, height, 56);
    width = diameter;
    height = diameter;
  } else if (node.shape === "hexagon") {
    width = Math.max(width + 28, 110);
  }
  node.width = width;
  node.height = height;
};

const layoutFlowchart = (model: FlowchartModel): { width: number; height: number } => {
  for (const node of model.nodes) sizeFlowNode(node);
  const adjacency = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const node of model.nodes) {
    adjacency.set(node.id, []);
    indegree.set(node.id, 0);
  }
  for (const edge of model.edges) {
    if (edge.from === edge.to) continue;
    const targets = adjacency.get(edge.from);
    if (targets === undefined) continue;
    if (targets.includes(edge.to)) continue;
    targets.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }
  const queue = model.nodes.filter((node) => (indegree.get(node.id) ?? 0) === 0).map((node) => node.id);
  const topo: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    topo.push(current);
    for (const next of adjacency.get(current) ?? []) {
      indegree.set(next, (indegree.get(next) ?? 0) - 1);
      if ((indegree.get(next) ?? 0) === 0) queue.push(next);
    }
  }
  for (const node of model.nodes) {
    if (!topo.includes(node.id)) topo.push(node.id);
  }
  const topoPosition = new Map(topo.map((id, index) => [id, index]));
  const layers = new Map<string, number>(model.nodes.map((node) => [node.id, 0]));
  for (const id of topo) {
    const baseLayer = layers.get(id) ?? 0;
    for (const next of adjacency.get(id) ?? []) {
      if ((topoPosition.get(next) ?? -1) <= (topoPosition.get(id) ?? -1)) continue;
      layers.set(next, Math.max(layers.get(next) ?? 0, baseLayer + 1));
    }
  }
  const maxLayer = Math.max(0, ...layers.values());
  const layerGroups: FlowNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const node of model.nodes) layerGroups[layers.get(node.id) ?? 0]?.push(node);
  const horizontal = model.direction === "LR" || model.direction === "RL";
  const gapMain = 64;
  const gapCross = 32;
  const padding = 24;
  if (!horizontal) {
    const rowWidths = layerGroups.map((group) =>
      group.reduce((total, node, index) => total + node.width + (index > 0 ? gapCross : 0), 0),
    );
    const widestRow = Math.max(0, ...rowWidths);
    let y = padding;
    layerGroups.forEach((group, layerIndex) => {
      const rowWidth = rowWidths[layerIndex] ?? 0;
      let x = padding + (widestRow - rowWidth) / 2;
      const layerHeight = Math.max(0, ...group.map((node) => node.height));
      for (const node of group) {
        node.x = x;
        node.y = y + (layerHeight - node.height) / 2;
        x += node.width + gapCross;
      }
      y += layerHeight + gapMain;
    });
    return {
      width: widestRow + padding * 2,
      height: Math.max(padding * 2 + 42, y - gapMain + padding),
    };
  }
  const columnHeights = layerGroups.map((group) =>
    group.reduce((total, node, index) => total + node.height + (index > 0 ? gapCross : 0), 0),
  );
  const tallestColumn = Math.max(0, ...columnHeights);
  let x = padding;
  layerGroups.forEach((group, layerIndex) => {
    const columnHeight = columnHeights[layerIndex] ?? 0;
    let y = padding + (tallestColumn - columnHeight) / 2;
    const layerWidth = Math.max(0, ...group.map((node) => node.width));
    for (const node of group) {
      node.x = x + (layerWidth - node.width) / 2;
      node.y = y;
      y += node.height + gapCross;
    }
    x += layerWidth + gapMain;
  });
  return {
    width: Math.max(padding * 2 + 84, x - gapMain + padding),
    height: tallestColumn + padding * 2,
  };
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
    case "asymmetric":
      return `<polygon points="${x.toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${y.toFixed(1)} ${(x + width).toFixed(1)},${(y + height).toFixed(1)} ${x.toFixed(1)},${(y + height).toFixed(1)} ${(x + 18).toFixed(1)},${cy.toFixed(1)}" ${style}></polygon>`;
    default:
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${width.toFixed(1)}" height="${height.toFixed(1)}" rx="5" ry="5" ${style}></rect>`;
  }
};

const nodeTextSvg = (node: FlowNode): string => {
  const lines = wrapLabel(node.label);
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
): { x1: number; y1: number; x2: number; y2: number; tipX: number; tipY: number; base: string } => {
  const fromX = from.x + from.width / 2;
  const fromY = from.y + from.height / 2;
  const toX = to.x + to.width / 2;
  const toY = to.y + to.height / 2;
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  const startPad = Math.min(from.width, from.height) * 0.34;
  const endPad = Math.min(to.width, to.height) * 0.48;
  const x1 = fromX + ux * startPad;
  const y1 = fromY + uy * startPad;
  const tipX = toX - ux * endPad;
  const tipY = toY - uy * endPad;
  const backX = tipX - ux * 9;
  const backY = tipY - uy * 9;
  const px = -uy;
  const py = ux;
  const base = `${(backX + px * 4.5).toFixed(1)},${(backY + py * 4.5).toFixed(1)} ${(backX - px * 4.5).toFixed(1)},${(backY - py * 4.5).toFixed(1)}`;
  return { x1, y1, x2: backX, y2: backY, tipX, tipY, base };
};

const renderFlowchartSvg = (model: FlowchartModel, limits: Limits): { html: string; width: number; height: number } => {
  void limits;
  const size = layoutFlowchart(model);
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const edgeParts: string[] = [];
  for (const edge of model.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const strokeWidth = edge.thick ? 3 : 1.5;
    const dash = edge.dashed ? ' stroke-dasharray="6 4"' : "";
    if (edge.from === edge.to) {
      const startX = from.x + from.width;
      const startY = from.y + from.height / 2;
      const loop = `M${startX.toFixed(1)} ${(startY - 10).toFixed(1)} C${(startX + 34).toFixed(1)} ${(startY - 28).toFixed(1)} ${(startX + 34).toFixed(1)} ${(startY + 28).toFixed(1)} ${startX.toFixed(1)} ${(startY + 10).toFixed(1)}`;
      edgeParts.push(
        `<g class="doc-mermaid-edge"><path d="${loop}" fill="none" stroke="currentColor" stroke-opacity="0.65" stroke-width="${strokeWidth}"${dash}></path><polygon points="${startX.toFixed(1)},${(startY + 10).toFixed(1)} ${(startX - 7).toFixed(1)},${(startY + 4).toFixed(1)} ${(startX + 2).toFixed(1)},${(startY + 1).toFixed(1)}" fill="currentColor" fill-opacity="0.75"></polygon></g>`,
      );
      if (edge.label !== null) {
        edgeParts.push(
          `<text class="doc-mermaid-edge-label" x="${(startX + 40).toFixed(1)}" y="${(startY - 14).toFixed(1)}" text-anchor="start" fill="currentColor" font-size="12" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(edge.label)}</text>`,
        );
      }
      continue;
    }
    const geometry = edgeGeometry(from, to);
    const line = `<line x1="${geometry.x1.toFixed(1)}" y1="${geometry.y1.toFixed(1)}" x2="${geometry.x2.toFixed(1)}" y2="${geometry.y2.toFixed(1)}" stroke="currentColor" stroke-opacity="0.65" stroke-width="${strokeWidth}"${dash}></line>`;
    const arrow = edge.directed
      ? `<polygon points="${geometry.tipX.toFixed(1)},${geometry.tipY.toFixed(1)} ${geometry.base}" fill="currentColor" fill-opacity="0.75"></polygon>`
      : "";
    edgeParts.push(`<g class="doc-mermaid-edge">${line}${arrow}</g>`);
    if (edge.label !== null) {
      const midX = (geometry.x1 + geometry.x2) / 2;
      const midY = (geometry.y1 + geometry.y2) / 2 - 8;
      edgeParts.push(
        `<text class="doc-mermaid-edge-label" x="${midX.toFixed(1)}" y="${midY.toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="12" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(edge.label)}</text>`,
      );
    }
  }
  const nodeParts = model.nodes.map(
    (node, index) => `<g class="doc-mermaid-node" data-node-index="${index}">${shapeSvg(node)}${nodeTextSvg(node)}</g>`,
  );
  const width = Math.max(1, Math.round(size.width));
  const height = Math.max(1, Math.round(size.height));
  const html = `<svg xmlns="http://www.w3.org/2000/svg" class="doc-mermaid-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Mermaid diagram" data-mermaid-kind="flowchart" data-mermaid-direction="${model.direction}"><title>Mermaid diagram</title><desc>Flowchart diagram with ${model.nodes.length} nodes and ${model.edges.length} edges</desc><g>${edgeParts.join("")}${nodeParts.join("")}</g></svg>`;
  return { html, width, height };
};

const layoutSequence = (model: SequenceModel): { width: number; height: number } => {
  const padding = 24;
  let x = padding + 30;
  for (const participant of model.participants) {
    const lines = wrapLabel(participant.label, 28, 2);
    const longest = lines.reduce((maximum, line) => Math.max(maximum, [...line].length), 1);
    participant.width = Math.max(92, longest * 8 + 30);
    participant.x = x + participant.width / 2;
    x += participant.width + 56;
  }
  const width = Math.max(240, x - 56 + padding + 30);
  let y = 78;
  for (const message of model.messages) {
    message.y = y;
    y += 46;
  }
  for (const note of model.notes) {
    note.y = y - 12;
    y += 44;
  }
  return { width: Math.round(width), height: Math.max(150, Math.round(y + 20)) };
};

const renderSequenceSvg = (model: SequenceModel): { html: string; width: number; height: number } => {
  const size = layoutSequence(model);
  const byId = new Map(model.participants.map((participant) => [participant.id, participant]));
  const parts: string[] = [];
  for (const participant of model.participants) {
    parts.push(
      `<line class="doc-mermaid-lifeline" x1="${participant.x.toFixed(1)}" y1="52" x2="${participant.x.toFixed(1)}" y2="${(size.height - 18).toFixed(1)}" stroke="currentColor" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="5 5"></line>`,
    );
    parts.push(
      `<rect x="${(participant.x - participant.width / 2).toFixed(1)}" y="14" width="${participant.width.toFixed(1)}" height="38" rx="6" fill="currentColor" fill-opacity="0.08" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.5"></rect>`,
    );
    const label = participant.label.length > 32 ? `${participant.label.slice(0, 31)}…` : participant.label;
    parts.push(
      `<text x="${participant.x.toFixed(1)}" y="38" text-anchor="middle" fill="currentColor" font-size="13" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${escapeXml(label)}</text>`,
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
  const html = `<svg xmlns="http://www.w3.org/2000/svg" class="doc-mermaid-svg" viewBox="0 0 ${size.width} ${size.height}" width="${size.width}" height="${size.height}" role="img" aria-label="Mermaid diagram" data-mermaid-kind="sequence"><title>Mermaid diagram</title><desc>Sequence diagram with ${model.participants.length} participants and ${model.messages.length} messages</desc><g>${parts.join("")}</g></svg>`;
  return { html, width: size.width, height: size.height };
};

export function renderDocV2Mermaid(source: string, options: DocV2MermaidOptions = {}): DocV2MermaidRenderResult {
  const limits: Limits = {
    maxBytes: options.maxBytes ?? DOC_V2_MERMAID_MAX_BYTES,
    maxNodes: options.maxNodes ?? DOC_V2_MERMAID_MAX_NODES,
    maxEdges: options.maxEdges ?? DOC_V2_MERMAID_MAX_EDGES,
    maxDepth: options.maxDepth ?? DOC_V2_MERMAID_MAX_DEPTH,
    maxLabelChars: options.maxLabelChars ?? DOC_V2_MERMAID_MAX_LABEL_CHARS,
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
    };
  } catch (error) {
    if (error instanceof MermaidFailure) return { ok: false, error: error.error };
    throw error;
  }
}
