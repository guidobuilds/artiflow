export const DOC_V2_FORMULA_MAX_LENGTH = 512;
export const DOC_V2_FORMULA_MAX_TOKENS = 128;
export const DOC_V2_FORMULA_MAX_DEPTH = 32;

export const DOC_V2_FORMULA_COLUMN_KEY = /^[a-z][a-z0-9_]{0,31}$/;
export const DOC_V2_FORMULA_AGGREGATES = ["SUM", "COUNT", "AVG", "MIN", "MAX"] as const;
export const DOC_V2_FORMULA_SCALARS = ["ROUND", "ABS"] as const;

export type DocV2FormulaAggregate = (typeof DOC_V2_FORMULA_AGGREGATES)[number];
export type DocV2FormulaScalar = (typeof DOC_V2_FORMULA_SCALARS)[number];
export type DocV2FormulaFunction = DocV2FormulaAggregate | DocV2FormulaScalar;

export type DocV2FormulaAst =
  | { kind: "number"; value: number }
  | { kind: "reference"; column: string }
  | { kind: "unary"; op: "+" | "-"; operand: DocV2FormulaAst }
  | { kind: "binary"; op: "+" | "-" | "*" | "/"; left: DocV2FormulaAst; right: DocV2FormulaAst }
  | { kind: "call"; name: DocV2FormulaFunction; args: DocV2FormulaAst[] };

export type DocV2FormulaErrorReason =
  | "empty"
  | "too_long"
  | "invalid_character"
  | "invalid_number"
  | "invalid_reference"
  | "invalid_identifier"
  | "unexpected_end"
  | "unexpected_token"
  | "unclosed_parenthesis"
  | "unexpected_parenthesis"
  | "missing_argument"
  | "argument_count"
  | "invalid_argument"
  | "unknown_function"
  | "trailing_input"
  | "too_many_tokens"
  | "too_deep";

export type DocV2FormulaError = {
  reason: DocV2FormulaErrorReason;
  offset: number;
  detail?: string;
};

export type DocV2FormulaParseResult = { ok: true; value: DocV2FormulaAst } | { ok: false; error: DocV2FormulaError };

export type DocV2FormulaOptions = {
  maxLength?: number;
  maxTokens?: number;
  maxDepth?: number;
};

type TokenKind = "number" | "reference" | "identifier" | "operator" | "lparen" | "rparen" | "comma" | "eof";

type Token = { kind: TokenKind; text: string; offset: number; value?: number };

class FormulaFailure extends Error {
  readonly error: DocV2FormulaError;
  constructor(error: DocV2FormulaError) {
    super(error.reason);
    this.error = error;
  }
}

const fail = (reason: DocV2FormulaErrorReason, offset: number, detail?: string): never => {
  throw new FormulaFailure({ reason, offset, ...(detail === undefined ? {} : { detail }) });
};

const isDigit = (char: string): boolean => char >= "0" && char <= "9";
const isIdentifierStart = (char: string): boolean =>
  (char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "_";
const isIdentifierPart = (char: string): boolean => isIdentifierStart(char) || isDigit(char);

function tokenize(source: string, maxTokens: number): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  const push = (token: Token): void => {
    if (tokens.length >= maxTokens) fail("too_many_tokens", token.offset, `more than ${maxTokens} tokens`);
    tokens.push(token);
  };
  while (index < source.length) {
    const char = source[index] as string;
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      index += 1;
      continue;
    }
    if (isDigit(char)) {
      const start = index;
      while (index < source.length && isDigit(source[index] as string)) index += 1;
      if (source[index] === ".") {
        index += 1;
        if (index >= source.length || !isDigit(source[index] as string))
          fail("invalid_number", start, "expected digits after decimal point");
        while (index < source.length && isDigit(source[index] as string)) index += 1;
      }
      const text = source.slice(start, index);
      if (text.replace(".", "").length > 15) fail("invalid_number", start, "number literal is too precise");
      const value = Number(text);
      if (!Number.isFinite(value) || String(value).includes("e") || String(value).includes("E"))
        fail("invalid_number", start, "number literal is outside canonical decimal range");
      push({ kind: "number", text, offset: start, value });
      continue;
    }
    if (char === "[") {
      const start = index;
      index += 1;
      const keyStart = index;
      while (index < source.length && source[index] !== "]") index += 1;
      if (index >= source.length) fail("invalid_reference", start, "unclosed column reference");
      const key = source.slice(keyStart, index);
      index += 1;
      if (!DOC_V2_FORMULA_COLUMN_KEY.test(key)) fail("invalid_reference", start, "invalid column key reference");
      push({ kind: "reference", text: key, offset: start });
      continue;
    }
    if (isIdentifierStart(char)) {
      const start = index;
      while (index < source.length && isIdentifierPart(source[index] as string)) index += 1;
      push({ kind: "identifier", text: source.slice(start, index), offset: start });
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      fail("unexpected_token", index, "doubled division operator is not allowed");
    }
    if (char === "+" || char === "-" || char === "*" || char === "/") {
      push({ kind: "operator", text: char, offset: index });
      index += 1;
      continue;
    }
    if (char === "(") {
      push({ kind: "lparen", text: char, offset: index });
      index += 1;
      continue;
    }
    if (char === ")") {
      push({ kind: "rparen", text: char, offset: index });
      index += 1;
      continue;
    }
    if (char === ",") {
      push({ kind: "comma", text: char, offset: index });
      index += 1;
      continue;
    }
    fail("invalid_character", index, `unexpected character ${JSON.stringify(char)}`);
    return tokens;
  }
  tokens.push({ kind: "eof", text: "", offset: source.length });
  return tokens;
}

const FUNCTION_NAMES = new Set<string>([...DOC_V2_FORMULA_AGGREGATES, ...DOC_V2_FORMULA_SCALARS]);
const AGGREGATE_NAMES = new Set<string>(DOC_V2_FORMULA_AGGREGATES);

const precedenceOf = (ast: DocV2FormulaAst): number => {
  switch (ast.kind) {
    case "binary":
      return ast.op === "+" || ast.op === "-" ? 1 : 2;
    case "unary":
      return 3;
    default:
      return 4;
  }
};

type ParserState = {
  tokens: Token[];
  index: number;
  depth: number;
  maxDepth: number;
};

const current = (state: ParserState): Token => state.tokens[state.index] as Token;
const advance = (state: ParserState): Token => {
  const token = current(state);
  if (token.kind !== "eof") state.index += 1;
  return token;
};

const enter = (state: ParserState, offset: number): void => {
  state.depth += 1;
  if (state.depth > state.maxDepth) fail("too_deep", offset, `more than ${state.maxDepth} nested levels`);
};
const leave = (state: ParserState): void => {
  state.depth -= 1;
};

function parseCall(state: ParserState): DocV2FormulaAst {
  const nameToken = advance(state);
  const canonicalName = nameToken.text.toUpperCase();
  const open = current(state);
  if (open.kind !== "lparen") fail("unexpected_token", open.offset, "expected opening parenthesis");
  if (!FUNCTION_NAMES.has(canonicalName)) fail("unknown_function", nameToken.offset, nameToken.text);
  advance(state);
  enter(state, nameToken.offset);
  const args: DocV2FormulaAst[] = [];
  const argStarts: number[] = [];
  if (current(state).kind !== "rparen") {
    while (true) {
      if (current(state).kind === "eof")
        fail("unexpected_end", current(state).offset, "expected argument or closing parenthesis");
      if (current(state).kind === "comma") fail("missing_argument", current(state).offset, "empty argument");
      argStarts.push(current(state).offset);
      args.push(parseExpression(state));
      if (current(state).kind !== "comma") break;
      advance(state);
      if (current(state).kind === "rparen") fail("missing_argument", current(state).offset, "trailing comma");
    }
  }
  const close = current(state);
  if (close.kind !== "rparen") fail("unclosed_parenthesis", close.offset, "expected closing parenthesis");
  advance(state);
  leave(state);
  if (AGGREGATE_NAMES.has(canonicalName)) {
    if (args.length !== 1) fail("argument_count", nameToken.offset, `${canonicalName} expects one column reference`);
    const argument = args[0] as DocV2FormulaAst;
    if (argument.kind !== "reference")
      fail("invalid_argument", nameToken.offset, `${canonicalName} only accepts a single column reference`);
  } else if (canonicalName === "ABS") {
    if (args.length !== 1) fail("argument_count", nameToken.offset, "ABS expects one argument");
  } else if (canonicalName === "ROUND") {
    if (args.length < 1 || args.length > 2)
      fail("argument_count", nameToken.offset, "ROUND expects one or two arguments");
    if (args.length === 2) {
      const digits = args[1] as DocV2FormulaAst;
      if (digits.kind !== "number" || !Number.isInteger(digits.value) || digits.value < 0 || digits.value > 10) {
        if (digits.kind === "unary")
          fail("unexpected_token", argStarts[1] as number, `unexpected operator ${digits.op}`);
        fail("invalid_argument", nameToken.offset, "ROUND digits must be an integer literal between 0 and 10");
      }
    }
  }
  return { kind: "call", name: canonicalName as DocV2FormulaFunction, args };
}

function parsePrimary(state: ParserState): DocV2FormulaAst {
  const token = current(state);
  if (token.kind === "number") {
    advance(state);
    return { kind: "number", value: token.value as number };
  }
  if (token.kind === "reference") {
    advance(state);
    return { kind: "reference", column: token.text };
  }
  if (token.kind === "identifier") return parseCall(state);
  if (token.kind === "lparen") {
    advance(state);
    enter(state, token.offset);
    if (current(state).kind === "rparen") fail("unexpected_token", current(state).offset, "empty parentheses");
    const inner = parseExpression(state);
    const close = current(state);
    if (close.kind !== "rparen") fail("unclosed_parenthesis", close.offset, "expected closing parenthesis");
    advance(state);
    leave(state);
    return inner;
  }
  if (token.kind === "rparen") fail("unexpected_parenthesis", token.offset, "unexpected closing parenthesis");
  if (token.kind === "comma") fail("unexpected_token", token.offset, "unexpected comma");
  if (token.kind === "operator") fail("unexpected_token", token.offset, `unexpected operator ${token.text}`);
  fail("unexpected_end", token.offset, "expected expression");
  throw new FormulaFailure({ reason: "unexpected_end", offset: token.offset });
}

function parseUnary(state: ParserState): DocV2FormulaAst {
  const token = current(state);
  if (token.kind === "operator" && (token.text === "+" || token.text === "-")) {
    advance(state);
    enter(state, token.offset);
    const operand = parseUnary(state);
    leave(state);
    return { kind: "unary", op: token.text, operand };
  }
  return parsePrimary(state);
}

function parseMultiplicative(state: ParserState): DocV2FormulaAst {
  let left = parseUnary(state);
  while (true) {
    const token = current(state);
    if (token.kind !== "operator" || (token.text !== "*" && token.text !== "/")) return left;
    advance(state);
    const right = parseUnary(state);
    left = { kind: "binary", op: token.text, left, right };
  }
}

function parseAdditive(state: ParserState): DocV2FormulaAst {
  let left = parseMultiplicative(state);
  while (true) {
    const token = current(state);
    if (token.kind !== "operator" || (token.text !== "+" && token.text !== "-")) return left;
    advance(state);
    const right = parseMultiplicative(state);
    left = { kind: "binary", op: token.text, left, right };
  }
}

function parseExpression(state: ParserState): DocV2FormulaAst {
  return parseAdditive(state);
}

export function parseDocV2Formula(source: string, options: DocV2FormulaOptions = {}): DocV2FormulaParseResult {
  const maxLength = options.maxLength ?? DOC_V2_FORMULA_MAX_LENGTH;
  const maxTokens = options.maxTokens ?? DOC_V2_FORMULA_MAX_TOKENS;
  const maxDepth = options.maxDepth ?? DOC_V2_FORMULA_MAX_DEPTH;
  if (typeof source !== "string")
    return { ok: false, error: { reason: "invalid_character", offset: 0, detail: "formula must be text" } };
  if (source.trim().length === 0) return { ok: false, error: { reason: "empty", offset: 0 } };
  if (source.length > maxLength)
    return {
      ok: false,
      error: { reason: "too_long", offset: maxLength, detail: `formula exceeds ${maxLength} characters` },
    };
  try {
    const tokens = tokenize(source, maxTokens);
    const state: ParserState = { tokens, index: 0, depth: 0, maxDepth };
    if (current(state).kind === "eof") return { ok: false, error: { reason: "empty", offset: 0 } };
    const ast = parseExpression(state);
    const trailing = current(state);
    if (trailing.kind !== "eof")
      fail("trailing_input", trailing.offset, `unexpected token ${JSON.stringify(trailing.text)}`);
    return { ok: true, value: ast };
  } catch (error) {
    if (error instanceof FormulaFailure) return { ok: false, error: error.error };
    throw error;
  }
}

const formatNumber = (value: number): string => {
  return String(value);
};

const formatChild = (child: DocV2FormulaAst, parentPrecedence: number, side: "left" | "right"): string => {
  const precedence = precedenceOf(child);
  const needsParentheses =
    precedence < parentPrecedence || (side === "right" && precedence === parentPrecedence && child.kind === "binary");
  const rendered = formatDocV2Formula(child);
  return needsParentheses ? `(${rendered})` : rendered;
};

export function formatDocV2Formula(ast: DocV2FormulaAst): string {
  switch (ast.kind) {
    case "number":
      return formatNumber(ast.value);
    case "reference":
      return `[${ast.column}]`;
    case "unary": {
      const precedence = precedenceOf(ast);
      const operandPrecedence = precedenceOf(ast.operand);
      const needsParentheses = operandPrecedence < precedence || ast.operand.kind === "unary";
      const rendered = formatDocV2Formula(ast.operand);
      return `${ast.op}${needsParentheses ? `(${rendered})` : rendered}`;
    }
    case "binary": {
      const precedence = precedenceOf(ast);
      const left = formatChild(ast.left, precedence, "left");
      const right = formatChild(ast.right, precedence, "right");
      return `${left} ${ast.op} ${right}`;
    }
    case "call":
      return `${ast.name}(${ast.args.map((argument) => formatDocV2Formula(argument)).join(", ")})`;
  }
}

const collectReferences = (ast: DocV2FormulaAst, found: string[]): void => {
  switch (ast.kind) {
    case "number":
      return;
    case "reference":
      if (!found.includes(ast.column)) found.push(ast.column);
      return;
    case "unary":
      collectReferences(ast.operand, found);
      return;
    case "binary":
      collectReferences(ast.left, found);
      collectReferences(ast.right, found);
      return;
    case "call":
      for (const argument of ast.args) collectReferences(argument, found);
  }
};

export function docV2FormulaReferences(ast: DocV2FormulaAst): string[] {
  const found: string[] = [];
  collectReferences(ast, found);
  return found;
}

export function canonicalizeDocV2Formula(
  source: string,
  options: DocV2FormulaOptions = {},
): DocV2FormulaParseResult & {
  canonical?: string;
} {
  const parsed = parseDocV2Formula(source, options);
  if (!parsed.ok) return parsed;
  const canonical = formatDocV2Formula(parsed.value);
  const reparsed = parseDocV2Formula(canonical, options);
  if (!reparsed.ok) return { ok: false, error: reparsed.error };
  return { ok: true, value: reparsed.value, canonical };
}
