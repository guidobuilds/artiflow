export const DOC_V2_MATH_MAX_BYTES = 8_192;
export const DOC_V2_MATH_MAX_DEPTH = 32;
export const DOC_V2_MATH_MAX_NODES = 512;

export type DocV2MathErrorReason =
  | "invalid_source"
  | "too_long"
  | "too_deep"
  | "too_many_nodes"
  | "unexpected_token"
  | "unexpected_end"
  | "unclosed_group"
  | "missing_argument"
  | "unknown_command"
  | "unsupported_environment"
  | "mismatched_environment"
  | "invalid_delimiter";

export type DocV2MathError = {
  readonly reason: DocV2MathErrorReason;
  readonly message: string;
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly limit?: number;
};

export type DocV2MathOptions = {
  readonly maxBytes?: number;
  readonly maxDepth?: number;
  readonly maxNodes?: number;
};

export type DocV2MathDisplay = "inline" | "block";

export type DocV2MathRenderResult =
  | { readonly ok: true; readonly html: string; readonly display: DocV2MathDisplay; readonly source: string }
  | { readonly ok: false; readonly error: DocV2MathError };

type MathNode =
  | { kind: "row"; children: MathNode[] }
  | { kind: "mi"; text: string; normal?: boolean }
  | { kind: "mn"; text: string }
  | { kind: "mo"; text: string; stretchy?: boolean; largeop?: boolean; movablelimits?: boolean }
  | { kind: "mtext"; text: string }
  | { kind: "mspace"; width: string; linebreak?: boolean }
  | { kind: "frac"; numerator: MathNode; denominator: MathNode }
  | { kind: "sqrt"; index: MathNode | null; body: MathNode }
  | { kind: "script"; base: MathNode; sub: MathNode | null; sup: MathNode | null }
  | { kind: "leftright"; left: string; right: string; body: MathNode }
  | { kind: "table"; rows: MathNode[][]; delimiters: readonly [string, string] | null; aligned: boolean }
  | { kind: "style"; variant: string; body: MathNode };

export type DocV2LatexParseResult =
  | { readonly ok: true; readonly value: MathNode; readonly source: string }
  | { readonly ok: false; readonly error: DocV2MathError };

type ParseLimits = { readonly maxBytes: number; readonly maxDepth: number; readonly maxNodes: number };

class MathFailure extends Error {
  readonly error: DocV2MathError;
  constructor(error: DocV2MathError) {
    super(error.message);
    this.error = error;
  }
}

const GREEK: Readonly<Record<string, string>> = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ϵ",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  omicron: "ο",
  pi: "π",
  varpi: "ϖ",
  rho: "ρ",
  varrho: "ϱ",
  sigma: "σ",
  varsigma: "ς",
  tau: "τ",
  upsilon: "υ",
  phi: "ϕ",
  varphi: "φ",
  chi: "χ",
  psi: "ψ",
  omega: "ω",
  Gamma: "Γ",
  Delta: "Δ",
  Theta: "Θ",
  Lambda: "Λ",
  Xi: "Ξ",
  Pi: "Π",
  Sigma: "Σ",
  Upsilon: "Υ",
  Phi: "Φ",
  Psi: "Ψ",
  Omega: "Ω",
};

const OPERATOR_COMMANDS: Readonly<Record<string, string>> = {
  times: "×",
  cdot: "⋅",
  pm: "±",
  mp: "∓",
  div: "÷",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  equiv: "≡",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  subseteq: "⊆",
  supset: "⊃",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  to: "→",
  rightarrow: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  rightleftharpoons: "⇌",
  implies: "⇒",
  iff: "⇔",
  infinity: "∞",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  emptyset: "∅",
  degree: "°",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  mid: "∣",
  ldots: "…",
  cdots: "⋯",
  dots: "…",
  prime: "′",
  langle: "⟨",
  rangle: "⟩",
  lfloor: "⌊",
  rfloor: "⌋",
  lceil: "⌈",
  rceil: "⌉",
  lbrace: "{",
  rbrace: "}",
  vert: "|",
  Vert: "‖",
};

const LARGE_OPERATORS: Readonly<Record<string, string>> = {
  sum: "∑",
  prod: "∏",
  coprod: "∐",
  int: "∫",
  iint: "∬",
  iiint: "∭",
  oint: "∮",
  bigcup: "⋃",
  bigcap: "⋂",
  bigvee: "⋁",
  bigwedge: "⋀",
};

const STYLE_COMMANDS: Readonly<Record<string, string>> = {
  mathrm: "normal",
  mathbf: "bold",
  mathit: "italic",
  mathbb: "double-struck",
  mathcal: "script",
  mathsf: "sans-serif",
  mathtt: "monospace",
};

const ENVIRONMENTS: Readonly<Record<string, readonly [string, string] | null>> = {
  matrix: null,
  pmatrix: ["(", ")"],
  bmatrix: ["[", "]"],
  Bmatrix: ["{", "}"],
  vmatrix: ["|", "|"],
  Vmatrix: ["‖", "‖"],
  cases: ["{", ""],
  aligned: null,
  align: null,
  gathered: null,
};

const DELIMITER_COMMANDS: Readonly<Record<string, string>> = {
  "{": "{",
  "}": "}",
  "|": "‖",
  langle: "⟨",
  rangle: "⟩",
  lfloor: "⌊",
  rfloor: "⌋",
  lceil: "⌈",
  rceil: "⌉",
  vert: "|",
  Vert: "‖",
  lbrace: "{",
  rbrace: "}",
};

const SPACE_COMMANDS: Readonly<Record<string, string>> = {
  ",": "0.1667em",
  ":": "0.2222em",
  ";": "0.2778em",
  "!": "-0.1667em",
  quad: "1em",
  qquad: "2em",
};

const DOUBLE_STRUCK: Readonly<Record<string, string>> = {
  C: "ℂ",
  H: "ℍ",
  N: "ℕ",
  P: "ℙ",
  Q: "ℚ",
  R: "ℝ",
  Z: "ℤ",
  A: "𝔸",
  B: "𝔹",
  D: "𝔻",
  E: "𝔼",
  F: "𝔽",
  G: "𝔾",
  I: "𝕀",
  J: "𝕁",
  K: "𝕂",
  L: "𝕃",
  M: "𝕄",
  O: "𝕆",
  S: "𝕊",
  T: "𝕋",
  U: "𝕌",
  V: "𝕍",
  W: "𝕎",
  X: "𝕏",
  Y: "𝕐",
  "0": "𝟘",
  "1": "𝟙",
  "2": "𝟚",
  "3": "𝟛",
  "4": "𝟜",
  "5": "𝟝",
  "6": "𝟞",
  "7": "𝟟",
  "8": "𝟠",
  "9": "𝟡",
};

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const escapeMathAttribute = (value: string): string =>
  escapeXml(value).replace(/\s/g, (char) => `&#${char.charCodeAt(0)};`);

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;

class Parser {
  readonly source: string;
  readonly limits: ParseLimits;
  index = 0;
  depth = 0;
  nodes = 0;

  constructor(source: string, limits: ParseLimits) {
    this.source = source;
    this.limits = limits;
  }

  fail(reason: DocV2MathErrorReason, message: string, offset = this.index, limit?: number): never {
    const safeOffset = Math.max(0, Math.min(offset, this.source.length));
    const before = this.source.slice(0, safeOffset);
    const line = before.split("\n").length;
    const lastNewline = before.lastIndexOf("\n");
    const column = safeOffset - lastNewline;
    throw new MathFailure({
      reason,
      message,
      offset: safeOffset,
      line,
      column,
      ...(limit === undefined ? {} : { limit }),
    });
  }

  enter(offset: number): void {
    this.depth += 1;
    if (this.depth > this.limits.maxDepth) {
      this.fail("too_deep", `Formula exceeds ${this.limits.maxDepth} nested levels.`, offset, this.limits.maxDepth);
    }
  }

  leave(): void {
    this.depth -= 1;
  }

  node(value: MathNode, offset = this.index): MathNode {
    this.nodes += 1;
    if (this.nodes > this.limits.maxNodes) {
      this.fail(
        "too_many_nodes",
        `Formula exceeds ${this.limits.maxNodes} math elements.`,
        offset,
        this.limits.maxNodes,
      );
    }
    return value;
  }

  skipSpaces(): void {
    while (this.index < this.source.length && /\s/.test(this.source[this.index] as string)) this.index += 1;
  }

  rawGroup(commandName: string): string {
    this.skipSpaces();
    if (this.source[this.index] !== "{") {
      this.fail("missing_argument", `\\${commandName} expects a braced argument.`);
    }
    const start = this.index;
    this.index += 1;
    const contentStart = this.index;
    let localDepth = 1;
    while (this.index < this.source.length) {
      const char = this.source[this.index] as string;
      if (char === "\\") {
        this.index += 2;
        continue;
      }
      if (char === "{") localDepth += 1;
      if (char === "}") {
        localDepth -= 1;
        if (localDepth === 0) {
          const content = this.source.slice(contentStart, this.index);
          this.index += 1;
          return content;
        }
      }
      this.index += 1;
    }
    this.fail("unclosed_group", `Unclosed braced argument for \\${commandName}.`, start);
    throw new MathFailure({
      reason: "unclosed_group",
      message: "",
      offset: start,
      line: 1,
      column: 1,
    });
  }

  parseRow(stop: "top" | "group" | "right" | "env"): MathNode {
    const children: MathNode[] = [];
    const start = this.index;
    while (true) {
      this.skipSpaces();
      if (this.index >= this.source.length) break;
      const char = this.source[this.index] as string;
      const rest = this.source.slice(this.index);
      if (stop === "group" && char === "}") break;
      if (stop === "right" && rest.startsWith("\\right")) break;
      if (stop === "env" && (char === "&" || rest.startsWith("\\\\") || rest.startsWith("\\end"))) break;
      if (char === "}") this.fail("unexpected_token", "Unexpected closing brace.");
      if (char === "&") this.fail("unexpected_token", "Unexpected alignment separator outside an environment.");
      if (rest.startsWith("\\right")) this.fail("unexpected_token", "\\right without a matching \\left.");
      if (rest.startsWith("\\end")) this.fail("mismatched_environment", "\\end without a matching \\begin.");
      children.push(this.parseScripted());
    }
    return this.node({ kind: "row", children }, start);
  }

  parseScripted(): MathNode {
    let base = this.parseAtom();
    let sub: MathNode | null = null;
    let sup: MathNode | null = null;
    while (true) {
      this.skipSpaces();
      const char = this.source[this.index];
      if (char !== "^" && char !== "_") break;
      const markerOffset = this.index;
      this.index += 1;
      this.skipSpaces();
      if (this.index >= this.source.length || this.source[this.index] === "}") {
        this.fail(
          char === "^" ? "missing_argument" : "missing_argument",
          `Script ${char} expects an argument.`,
          markerOffset,
        );
      }
      const argument = this.parseArgument();
      if (char === "^") {
        if (sup !== null) this.fail("unexpected_token", "Duplicate superscript.", markerOffset);
        sup = argument;
      } else {
        if (sub !== null) this.fail("unexpected_token", "Duplicate subscript.", markerOffset);
        sub = argument;
      }
    }
    if (sub === null && sup === null) return base;
    base = this.node({ kind: "script", base, sub, sup });
    return base;
  }

  parseArgument(): MathNode {
    this.skipSpaces();
    if (this.index >= this.source.length) this.fail("missing_argument", "Expected a formula argument.");
    const char = this.source[this.index] as string;
    if (char === "}") this.fail("missing_argument", "Expected a formula argument before }.");
    if (char === "{") return this.parseGroup();
    return this.parseAtom();
  }

  parseGroup(): MathNode {
    const start = this.index;
    this.index += 1;
    this.enter(start);
    const row = this.parseRow("group");
    if (this.source[this.index] !== "}") this.fail("unclosed_group", "Unclosed group.", start);
    this.index += 1;
    this.leave();
    return row;
  }

  parseBracketGroup(): MathNode {
    const start = this.index;
    this.index += 1;
    this.enter(start);
    const children: MathNode[] = [];
    while (true) {
      this.skipSpaces();
      if (this.index >= this.source.length) this.fail("unclosed_group", "Unclosed bracket group.", start);
      if (this.source[this.index] === "]") break;
      if (this.source[this.index] === "}") this.fail("unexpected_token", "Unexpected closing brace inside brackets.");
      children.push(this.parseScripted());
    }
    this.index += 1;
    this.leave();
    return this.node({ kind: "row", children }, start);
  }

  parseNumber(): MathNode {
    const start = this.index;
    if (this.source[this.index] === ".") {
      this.index += 1;
      if (!/[0-9]/.test(this.source[this.index] ?? ""))
        this.fail("unexpected_token", "Unexpected decimal point.", start);
    }
    while (this.index < this.source.length && /[0-9]/.test(this.source[this.index] as string)) this.index += 1;
    if (this.source[this.index] === ".") {
      this.index += 1;
      while (this.index < this.source.length && /[0-9]/.test(this.source[this.index] as string)) this.index += 1;
    }
    return this.node({ kind: "mn", text: this.source.slice(start, this.index) }, start);
  }

  parseCommand(): MathNode {
    const start = this.index;
    this.index += 1;
    if (this.index >= this.source.length) this.fail("unexpected_end", "Backslash at the end of the formula.", start);
    const first = this.source[this.index] as string;
    if (!/[A-Za-z]/.test(first)) {
      this.index += 1;
      if (first === "\\") {
        const optional = this.source[this.index] === "[" ? this.rawSquareOptional() : null;
        void optional;
        return this.node({ kind: "mspace", width: "1em", linebreak: true }, start);
      }
      if (
        first === "%" ||
        first === "$" ||
        first === "#" ||
        first === "&" ||
        first === "_" ||
        first === "{" ||
        first === "}"
      ) {
        return this.node({ kind: "mo", text: first }, start);
      }
      if (first === "|") return this.node({ kind: "mo", text: "‖" }, start);
      const space = SPACE_COMMANDS[first];
      if (space !== undefined) return this.node({ kind: "mspace", width: space }, start);
      if (first === " ") return this.node({ kind: "mspace", width: "0.3333em" }, start);
      return this.node({ kind: "mo", text: first }, start);
    }
    while (this.index < this.source.length && /[A-Za-z]/.test(this.source[this.index] as string)) this.index += 1;
    const name = this.source.slice(start + 1, this.index);
    if (GREEK[name] !== undefined) return this.node({ kind: "mi", text: GREEK[name] as string }, start);
    if (OPERATOR_COMMANDS[name] !== undefined)
      return this.node({ kind: "mo", text: OPERATOR_COMMANDS[name] as string }, start);
    if (LARGE_OPERATORS[name] !== undefined) {
      return this.node({ kind: "mo", text: LARGE_OPERATORS[name] as string, largeop: true }, start);
    }
    if (name === "lim") {
      return this.node({ kind: "mo", text: "lim", movablelimits: true }, start);
    }
    if (SPACE_COMMANDS[name] !== undefined)
      return this.node({ kind: "mspace", width: SPACE_COMMANDS[name] as string }, start);
    if (STYLE_COMMANDS[name] !== undefined) {
      const body = this.parseArgument();
      return this.node({ kind: "style", variant: STYLE_COMMANDS[name] as string, body }, start);
    }
    if (name === "frac" || name === "dfrac" || name === "tfrac") {
      const numerator = this.parseArgument();
      const denominator = this.parseArgument();
      return this.node({ kind: "frac", numerator, denominator }, start);
    }
    if (name === "sqrt") {
      this.skipSpaces();
      let index: MathNode | null = null;
      if (this.source[this.index] === "[") index = this.parseBracketGroup();
      const body = this.parseArgument();
      return this.node({ kind: "sqrt", index, body }, start);
    }
    if (name === "text" || name === "textrm" || name === "textbf" || name === "textit" || name === "texttt") {
      const text = this.rawGroup(name);
      return this.node({ kind: "mtext", text }, start);
    }
    if (name === "operatorname") {
      const text = this.rawGroup(name);
      return this.node({ kind: "mi", text, normal: true }, start);
    }
    if (name === "left") {
      const left = this.parseDelimiter();
      this.enter(start);
      const body = this.parseRow("right");
      this.skipSpaces();
      if (!this.source.startsWith("\\right", this.index)) {
        this.fail("unclosed_group", "\\left without a matching \\right.", start);
      }
      this.index += "\\right".length;
      const right = this.parseDelimiter();
      this.leave();
      return this.node({ kind: "leftright", left, right, body }, start);
    }
    if (name === "right") this.fail("unexpected_token", "\\right without a matching \\left.", start);
    if (name === "begin") return this.parseEnvironment(start);
    if (name === "end") this.fail("mismatched_environment", "\\end without a matching \\begin.", start);
    this.fail("unknown_command", `Unknown LaTeX command \\${name}.`, start);
    throw new MathFailure({ reason: "unknown_command", message: "", offset: start, line: 1, column: 1 });
  }

  rawSquareOptional(): string {
    const start = this.index;
    this.index += 1;
    let depth = 0;
    while (this.index < this.source.length) {
      const char = this.source[this.index] as string;
      if (char === "[") depth += 1;
      if (char === "]") {
        if (depth === 0) {
          const content = this.source.slice(start + 1, this.index);
          this.index += 1;
          return content;
        }
        depth -= 1;
      }
      this.index += 1;
    }
    this.fail("unclosed_group", "Unclosed optional bracket.", start);
    return "";
  }

  parseDelimiter(): string {
    this.skipSpaces();
    const char = this.source[this.index];
    if (char === undefined) this.fail("missing_argument", "Expected a delimiter after \\left or \\right.");
    if (char === "\\") {
      const start = this.index;
      this.index += 1;
      if (this.index >= this.source.length) this.fail("invalid_delimiter", "Missing delimiter command.", start);
      const first = this.source[this.index] as string;
      if (!/[A-Za-z]/.test(first)) {
        this.index += 1;
        const mapped = DELIMITER_COMMANDS[first];
        if (mapped !== undefined) return mapped;
        if (first === "|") return "‖";
        this.fail("invalid_delimiter", `Unsupported delimiter \\${first}.`, start);
      }
      while (this.index < this.source.length && /[A-Za-z]/.test(this.source[this.index] as string)) this.index += 1;
      const name = this.source.slice(start + 1, this.index);
      const mapped = DELIMITER_COMMANDS[name];
      if (mapped !== undefined) return mapped;
      this.fail("invalid_delimiter", `Unsupported delimiter \\${name}.`, start);
    }
    if ("()[]|./".includes(char)) {
      this.index += 1;
      return char === "." ? "" : char;
    }
    this.fail("invalid_delimiter", `Unsupported delimiter ${JSON.stringify(char)}.`);
    throw new MathFailure({ reason: "invalid_delimiter", message: "", offset: this.index, line: 1, column: 1 });
  }

  parseEnvironment(start: number): MathNode {
    const envName = this.rawGroup("begin").trim();
    const delimiters = ENVIRONMENTS[envName];
    if (delimiters === undefined) {
      this.fail("unsupported_environment", `Unsupported LaTeX environment {${envName}}.`, start);
    }
    const aligned = envName === "aligned" || envName === "align" || envName === "gathered";
    this.skipSpaces();
    if (this.source[this.index] === "{") {
      const spec = this.rawGroup("begin");
      if (!/^[lcr| ]+$/.test(spec)) {
        this.fail("unexpected_token", `Unsupported environment column specification ${JSON.stringify(spec)}.`, start);
      }
    }
    this.enter(start);
    const rows: MathNode[][] = [];
    let cells: MathNode[] = [];
    let done = false;
    while (!done) {
      const cell = this.parseRow("env");
      cells.push(cell);
      this.skipSpaces();
      if (this.index >= this.source.length) {
        this.fail("mismatched_environment", `Environment {${envName}} is not closed with \\end{${envName}}.`, start);
      }
      if (this.source[this.index] === "&") {
        this.index += 1;
        continue;
      }
      if (this.source.startsWith("\\\\", this.index)) {
        this.index += 2;
        this.skipSpaces();
        if (this.source[this.index] === "[") this.rawSquareOptional();
        rows.push(cells);
        cells = [];
        this.skipSpaces();
        if (this.source.startsWith("\\end", this.index)) {
          cells.push(this.node({ kind: "row", children: [] }));
          done = true;
        }
        continue;
      }
      if (this.source.startsWith("\\end", this.index)) {
        rows.push(cells);
        cells = [];
        done = true;
        continue;
      }
      this.fail("unexpected_token", `Unexpected content inside environment {${envName}}.`);
    }
    this.index += "\\end".length;
    const closing = this.rawGroup("end").trim();
    if (closing !== envName) {
      this.fail("mismatched_environment", `Environment {${envName}} closed by \\end{${closing}}.`, start);
    }
    this.leave();
    if (rows.length === 0) rows.push(cells);
    return this.node({ kind: "table", rows, delimiters, aligned }, start);
  }

  parseAtom(): MathNode {
    this.skipSpaces();
    if (this.index >= this.source.length) this.fail("unexpected_end", "Unexpected end of formula.");
    const char = this.source[this.index] as string;
    const start = this.index;
    if (char === "{") return this.parseGroup();
    if (char === "\\") return this.parseCommand();
    if (char === "}") this.fail("unexpected_token", "Unexpected closing brace.", start);
    if (char === "&") this.fail("unexpected_token", "Unexpected alignment separator.", start);
    if (char === "^" || char === "_") this.fail("unexpected_token", `Unexpected ${char}.`, start);
    if (char === "%") {
      while (this.index < this.source.length && this.source[this.index] !== "\n") this.index += 1;
      return this.parseAtom();
    }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(this.source[this.index + 1] ?? ""))) {
      return this.parseNumber();
    }
    if (/[A-Za-z]/.test(char) || char.charCodeAt(0) > 0x7f) {
      this.index += 1;
      return this.node({ kind: "mi", text: char }, start);
    }
    if (char === "'") {
      this.index += 1;
      return this.node({ kind: "mo", text: "′" }, start);
    }
    if (char === "~") {
      this.index += 1;
      return this.node({ kind: "mspace", width: "0.3333em" }, start);
    }
    if (char === "<" && /^<\/?[A-Za-z]/.test(this.source.slice(start))) {
      this.fail("unexpected_token", "Raw HTML markup is not allowed in formulas.", start);
    }
    if ("+-=*/<>|!,;:()[]?".includes(char)) {
      this.index += 1;
      const mapped = char === "-" ? "−" : char === "*" ? "∗" : char;
      return this.node({ kind: "mo", text: mapped }, start);
    }
    if (char === "}" || char === "$") this.fail("unexpected_token", `Unexpected token ${JSON.stringify(char)}.`, start);
    this.fail("unexpected_token", `Unexpected character ${JSON.stringify(char)}.`, start);
    throw new MathFailure({ reason: "unexpected_token", message: "", offset: start, line: 1, column: 1 });
  }
}

export function parseDocV2Latex(source: string, options: DocV2MathOptions = {}): DocV2LatexParseResult {
  if (typeof source !== "string") {
    return {
      ok: false,
      error: { reason: "invalid_source", message: "Formula source must be text.", offset: 0, line: 1, column: 1 },
    };
  }
  const maxBytes = options.maxBytes ?? DOC_V2_MATH_MAX_BYTES;
  const maxDepth = options.maxDepth ?? DOC_V2_MATH_MAX_DEPTH;
  const maxNodes = options.maxNodes ?? DOC_V2_MATH_MAX_NODES;
  const byteLength = utf8Length(source);
  if (byteLength > maxBytes) {
    return {
      ok: false,
      error: {
        reason: "too_long",
        message: `Formula exceeds ${maxBytes} bytes.`,
        offset: maxBytes,
        line: 1,
        column: 1,
        limit: maxBytes,
      },
    };
  }
  if (source.trim().length === 0) {
    return {
      ok: false,
      error: { reason: "invalid_source", message: "Formula is empty.", offset: 0, line: 1, column: 1 },
    };
  }
  const parser = new Parser(source, { maxBytes, maxDepth, maxNodes });
  try {
    const value = parser.parseRow("top");
    parser.skipSpaces();
    if (parser.index < source.length) {
      parser.fail("unexpected_token", "Unexpected trailing formula content.");
    }
    return { ok: true, value, source };
  } catch (error) {
    if (error instanceof MathFailure) return { ok: false, error: error.error };
    throw error;
  }
}

type RenderContext = { readonly display: boolean; readonly variant: string | null; readonly forceNormal: boolean };

const mapVariant = (text: string, variant: string | null): { text: string; normal: boolean } => {
  if (variant === "double-struck") {
    let mapped = "";
    for (const char of text) mapped += DOUBLE_STRUCK[char] ?? char;
    return { text: mapped, normal: false };
  }
  if (variant === "normal") return { text, normal: true };
  return { text, normal: false };
};

const variantAttr = (variant: string | null): string => {
  if (variant === null || variant === "normal" || variant === "double-struck") return "";
  return ` mathvariant="${variant}"`;
};

const renderMathNode = (node: MathNode, context: RenderContext): string => {
  switch (node.kind) {
    case "row":
      return `<mrow>${node.children.map((child) => renderMathNode(child, context)).join("")}</mrow>`;
    case "mi": {
      const mapped = mapVariant(node.text, context.variant);
      const normal = node.normal === true || mapped.normal || context.forceNormal;
      const variant = normal ? ' mathvariant="normal"' : variantAttr(context.variant);
      return `<mi${variant}>${escapeXml(mapped.text)}</mi>`;
    }
    case "mn": {
      const mapped = mapVariant(node.text, context.variant);
      return `<mn${variantAttr(context.variant)}>${escapeXml(mapped.text)}</mn>`;
    }
    case "mo": {
      const attrs =
        (node.stretchy === true ? ' stretchy="true"' : "") +
        (node.largeop === true ? ' largeop="true"' : "") +
        (node.movablelimits === true ? ' movablelimits="true"' : "");
      return `<mo${attrs}>${escapeXml(node.text)}</mo>`;
    }
    case "mtext":
      return `<mtext>${escapeXml(node.text)}</mtext>`;
    case "mspace":
      return `<mspace width="${node.width}"${node.linebreak === true ? ' linebreak="newline"' : ""}></mspace>`;
    case "frac":
      return `<mfrac>${renderMathNode(node.numerator, context)}${renderMathNode(node.denominator, context)}</mfrac>`;
    case "sqrt":
      return node.index === null
        ? `<msqrt>${renderMathNode(node.body, context)}</msqrt>`
        : `<mroot>${renderMathNode(node.body, context)}${renderMathNode(node.index, context)}</mroot>`;
    case "script": {
      const base = renderMathNode(node.base, context);
      const limits =
        context.display && node.base.kind === "mo" && (node.base.largeop === true || node.base.movablelimits === true);
      if (limits) {
        if (node.sub !== null && node.sup !== null) {
          return `<munderover>${base}${renderMathNode(node.sub, context)}${renderMathNode(node.sup, context)}</munderover>`;
        }
        if (node.sub !== null) return `<munder>${base}${renderMathNode(node.sub, context)}</munder>`;
        if (node.sup !== null) return `<mover>${base}${renderMathNode(node.sup, context)}</mover>`;
      }
      if (node.sub !== null && node.sup !== null) {
        return `<msubsup>${base}${renderMathNode(node.sub, context)}${renderMathNode(node.sup, context)}</msubsup>`;
      }
      if (node.sub !== null) return `<msub>${base}${renderMathNode(node.sub, context)}</msub>`;
      if (node.sup !== null) return `<msup>${base}${renderMathNode(node.sup, context)}</msup>`;
      return base;
    }
    case "leftright": {
      const left = node.left === "" ? "" : `<mo stretchy="true">${escapeXml(node.left)}</mo>`;
      const right = node.right === "" ? "" : `<mo stretchy="true">${escapeXml(node.right)}</mo>`;
      return `<mrow>${left}${renderMathNode(node.body, context)}${right}</mrow>`;
    }
    case "table": {
      const rows = node.rows
        .map((row) => `<mtr>${row.map((cell) => `<mtd>${renderMathNode(cell, context)}</mtd>`).join("")}</mtr>`)
        .join("");
      const table = `<mtable${node.aligned ? ' columnalign="left"' : ""}>${rows}</mtable>`;
      if (node.delimiters === null) return table;
      const left = node.delimiters[0] === "" ? "" : `<mo stretchy="true">${escapeXml(node.delimiters[0])}</mo>`;
      const right = node.delimiters[1] === "" ? "" : `<mo stretchy="true">${escapeXml(node.delimiters[1])}</mo>`;
      return `<mrow>${left}${table}${right}</mrow>`;
    }
    case "style": {
      const next: RenderContext = {
        display: context.display,
        variant: node.variant,
        forceNormal: node.variant === "normal",
      };
      return `<mrow>${renderMathNode(node.body, next)}</mrow>`;
    }
  }
};

export function renderDocV2Math(
  source: string,
  options: DocV2MathOptions & { readonly display?: DocV2MathDisplay } = {},
): DocV2MathRenderResult {
  const display = options.display ?? "inline";
  const parsed = parseDocV2Latex(source, {
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
    ...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
    ...(options.maxNodes === undefined ? {} : { maxNodes: options.maxNodes }),
  });
  if (!parsed.ok) return parsed;
  const inner = renderMathNode(parsed.value, {
    display: display === "block",
    variant: null,
    forceNormal: false,
  });
  const html = `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${display}" alttext="${escapeMathAttribute(source)}"><semantics>${inner}<annotation encoding="application/x-tex">${escapeXml(source)}</annotation></semantics></math>`;
  return { ok: true, html, display, source };
}
