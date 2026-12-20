export const DOC_V2_CODE_MAX_BYTES = 131_072;
export const DOC_V2_CODE_MAX_LINES = 5_000;

export const DOC_V2_CODE_LANGUAGES = [
  "plaintext",
  "typescript",
  "javascript",
  "json",
  "html",
  "css",
  "python",
  "bash",
  "sql",
  "yaml",
  "markdown",
  "diff",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "mermaid",
  "latex",
] as const;

export type DocV2CodeLanguage = (typeof DOC_V2_CODE_LANGUAGES)[number];

export const DOC_V2_CODE_LANGUAGE_OPTIONS: ReadonlyArray<{ id: DocV2CodeLanguage; label: string }> = [
  { id: "plaintext", label: "Plain text" },
  { id: "typescript", label: "TypeScript" },
  { id: "javascript", label: "JavaScript" },
  { id: "json", label: "JSON" },
  { id: "html", label: "HTML / XML" },
  { id: "css", label: "CSS" },
  { id: "python", label: "Python" },
  { id: "bash", label: "Shell" },
  { id: "sql", label: "SQL" },
  { id: "yaml", label: "YAML" },
  { id: "markdown", label: "Markdown" },
  { id: "diff", label: "Diff" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
  { id: "java", label: "Java" },
  { id: "c", label: "C" },
  { id: "cpp", label: "C++" },
  { id: "mermaid", label: "Mermaid" },
  { id: "latex", label: "LaTeX" },
];

const LANGUAGE_SET = new Set<string>(DOC_V2_CODE_LANGUAGES);

const ALIASES: Record<string, DocV2CodeLanguage> = {
  txt: "plaintext",
  text: "plaintext",
  plain: "plaintext",
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  "c++": "cpp",
  cc: "cpp",
  hpp: "cpp",
  h: "c",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  py: "python",
  yml: "yaml",
  md: "markdown",
  xml: "html",
  svg: "html",
  patch: "diff",
  tex: "latex",
  mermaid: "mermaid",
  mmd: "mermaid",
};

export const normalizeDocV2CodeLanguage = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const token = raw.trim().toLowerCase();
  if (!/^[a-z0-9_+#.-]{1,32}$/.test(token)) return null;
  return ALIASES[token] ?? token;
};

const detectedFromJson = (source: string): DocV2CodeLanguage | null => {
  const trimmed = source.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return null;
  try {
    JSON.parse(trimmed);
    return "json";
  } catch {
    return null;
  }
};

export const detectDocV2CodeLanguage = (source: string): DocV2CodeLanguage | null => {
  const trimmed = source.trim();
  if (trimmed === "") return null;
  const json = detectedFromJson(trimmed);
  if (json !== null) return json;
  if (/^#!.*\b(?:ba|z)?sh\b/.test(trimmed) || /^(?:echo|sudo|cd|export)\s/.test(trimmed)) return "bash";
  if (/^(?:def|class)\s+[A-Za-z_]\w*[\s\S]*?:/m.test(trimmed) && /^\s*(?:import|from|def|class)\s/m.test(trimmed))
    return "python";
  if (/<\/?[A-Za-z][^>]*>/.test(trimmed) && /<\/[A-Za-z][^>]*>|<[A-Za-z][^>]*\/>/.test(trimmed)) return "html";
  if (/^(?:select|insert\s+into|update|delete\s+from|create\s+table)\b/i.test(trimmed)) return "sql";
  if (/^(?:graph|flowchart)\s+(?:TD|TB|LR|RL|BT)\b|^sequenceDiagram\b/.test(trimmed)) return "mermaid";
  if (/^(?:\\documentclass|\\begin\{|\\frac\{|\\sum)/.test(trimmed)) return "latex";
  if (/\b(?:interface|type)\s+[A-Za-z_]\w*\s*=|\b(?:const|let|function)\s+[A-Za-z_$][\w$]*/.test(trimmed))
    return "typescript";
  if (/^\s*(?:[.#]?[A-Za-z][\w-]*\s*\{[^}]*:[^}]*;|@media\b)/m.test(trimmed)) return "css";
  if (/^---\s*$/m.test(trimmed) && /^[A-Za-z0-9_-]+:\s/m.test(trimmed)) return "yaml";
  return null;
};

export type DocV2CodeErrorReason = "invalid_source" | "too_long" | "too_many_lines";

export type DocV2CodeError = {
  readonly reason: DocV2CodeErrorReason;
  readonly message: string;
  readonly offset?: number;
  readonly limit?: number;
};

export type DocV2CodeTokenType =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "operator"
  | "punctuation"
  | "property"
  | "type"
  | "function"
  | "tag"
  | "attribute"
  | "heading"
  | "added"
  | "removed"
  | "meta"
  | "variable";

export type DocV2CodeToken = { readonly type: DocV2CodeTokenType; readonly text: string };

export type DocV2CodeOptions = { readonly maxBytes?: number; readonly maxLines?: number };

export type DocV2CodeTokenizeResult =
  | { readonly ok: true; readonly tokens: DocV2CodeToken[]; readonly language: DocV2CodeLanguage | null }
  | { readonly ok: false; readonly error: DocV2CodeError };

export type DocV2CodeHighlightResult =
  | {
      readonly ok: true;
      readonly html: string;
      readonly language: string | null;
      readonly detected: DocV2CodeLanguage | null;
      readonly tokens: readonly DocV2CodeToken[];
    }
  | { readonly ok: false; readonly error: DocV2CodeError };

const escapeHtml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const utf8Length = (value: string): number => new TextEncoder().encode(value).length;

type Emitter = (type: DocV2CodeTokenType, text: string) => void;

const makeEmitter = (): { emit: Emitter; tokens: DocV2CodeToken[] } => {
  const tokens: DocV2CodeToken[] = [];
  const emit: Emitter = (type, text) => {
    if (text.length === 0) return;
    const last = tokens[tokens.length - 1];
    if (last !== undefined && last.type === type) tokens[tokens.length - 1] = { type, text: last.text + text };
    else tokens.push({ type, text });
  };
  return { emit, tokens };
};

type GenericConfig = {
  keywords: ReadonlySet<string>;
  types?: ReadonlySet<string>;
  lineComments?: readonly string[];
  blockComment?: readonly [string, string];
  strings?: readonly string[];
  tripleStrings?: readonly string[];
  caseInsensitive?: boolean;
  variablePrefix?: string;
};

const C_LIKE_KEYWORDS = [
  "abstract",
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "namespace",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "package",
  "func",
  "fn",
  "impl",
  "match",
  "mut",
  "pub",
  "trait",
  "struct",
  "use",
  "mod",
  "crate",
  "loop",
  "move",
  "ref",
  "unsafe",
  "extern",
  "where",
  "self",
  "Self",
  "final",
  "native",
  "synchronized",
  "throws",
  "volatile",
  "transient",
  "strictfp",
  "goto",
  "sizeof",
  "typedef",
  "union",
  "unsigned",
  "signed",
  "short",
  "long",
  "float",
  "double",
  "char",
  "bool",
  "int",
  "auto",
  "register",
  "inline",
  "virtual",
  "explicit",
  "friend",
  "operator",
  "template",
  "typename",
  "constexpr",
  "noexcept",
  "using",
];
const C_LIKE_TYPES = [
  "string",
  "number",
  "boolean",
  "any",
  "unknown",
  "never",
  "object",
  "bigint",
  "symbol",
  "Record",
  "Promise",
  "Array",
  "Map",
  "Set",
  "Date",
  "Error",
  "String",
  "Number",
  "Boolean",
  "Object",
  "u8",
  "u16",
  "u32",
  "u64",
  "i8",
  "i16",
  "i32",
  "i64",
  "f32",
  "f64",
  "usize",
  "isize",
  "str",
  "Vec",
  "Option",
  "Result",
  "byte",
  "rune",
  "int8",
  "int16",
  "int32",
  "int64",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "float32",
  "float64",
  "size_t",
  "uintptr_t",
];

const GENERIC_CONFIGS: Partial<Record<DocV2CodeLanguage, GenericConfig>> = {
  typescript: {
    keywords: new Set(C_LIKE_KEYWORDS),
    types: new Set(C_LIKE_TYPES),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
  },
  javascript: {
    keywords: new Set(
      C_LIKE_KEYWORDS.filter(
        (word) =>
          !["interface", "type", "enum", "implements", "readonly", "declare", "namespace", "abstract"].includes(word),
      ),
    ),
    types: new Set(C_LIKE_TYPES),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
  },
  go: {
    keywords: new Set([
      "break",
      "default",
      "func",
      "interface",
      "select",
      "case",
      "defer",
      "go",
      "map",
      "struct",
      "chan",
      "else",
      "goto",
      "package",
      "switch",
      "const",
      "fallthrough",
      "if",
      "range",
      "type",
      "continue",
      "for",
      "import",
      "return",
      "var",
      "nil",
      "true",
      "false",
      "iota",
      "make",
      "new",
      "len",
      "cap",
      "append",
      "copy",
      "delete",
    ]),
    types: new Set([
      "bool",
      "byte",
      "complex64",
      "complex128",
      "error",
      "float32",
      "float64",
      "int",
      "int8",
      "int16",
      "int32",
      "int64",
      "rune",
      "string",
      "uint",
      "uint8",
      "uint16",
      "uint32",
      "uint64",
      "uintptr",
      "any",
    ]),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'", "`"],
  },
  rust: {
    keywords: new Set([
      "as",
      "async",
      "await",
      "break",
      "const",
      "continue",
      "crate",
      "dyn",
      "else",
      "enum",
      "extern",
      "false",
      "fn",
      "for",
      "if",
      "impl",
      "in",
      "let",
      "loop",
      "match",
      "mod",
      "move",
      "mut",
      "pub",
      "ref",
      "return",
      "self",
      "Self",
      "static",
      "struct",
      "super",
      "trait",
      "true",
      "type",
      "unsafe",
      "use",
      "where",
      "while",
      "yield",
    ]),
    types: new Set([
      "bool",
      "char",
      "str",
      "i8",
      "i16",
      "i32",
      "i64",
      "i128",
      "isize",
      "u8",
      "u16",
      "u32",
      "u64",
      "u128",
      "usize",
      "f32",
      "f64",
      "String",
      "Vec",
      "Option",
      "Result",
      "Box",
    ]),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'"],
  },
  java: {
    keywords: new Set([
      "abstract",
      "assert",
      "boolean",
      "break",
      "byte",
      "case",
      "catch",
      "char",
      "class",
      "const",
      "continue",
      "default",
      "do",
      "double",
      "else",
      "enum",
      "extends",
      "final",
      "finally",
      "float",
      "for",
      "goto",
      "if",
      "implements",
      "import",
      "instanceof",
      "int",
      "interface",
      "long",
      "native",
      "new",
      "package",
      "private",
      "protected",
      "public",
      "return",
      "short",
      "static",
      "strictfp",
      "super",
      "switch",
      "synchronized",
      "this",
      "throw",
      "throws",
      "transient",
      "try",
      "void",
      "volatile",
      "while",
      "true",
      "false",
      "null",
      "var",
    ]),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'"],
  },
  c: {
    keywords: new Set([
      "auto",
      "break",
      "case",
      "char",
      "const",
      "continue",
      "default",
      "do",
      "double",
      "else",
      "enum",
      "extern",
      "float",
      "for",
      "goto",
      "if",
      "inline",
      "int",
      "long",
      "register",
      "restrict",
      "return",
      "short",
      "signed",
      "sizeof",
      "static",
      "struct",
      "switch",
      "typedef",
      "union",
      "unsigned",
      "void",
      "volatile",
      "while",
      "true",
      "false",
      "NULL",
    ]),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'"],
  },
  cpp: {
    keywords: new Set([
      "alignas",
      "alignof",
      "auto",
      "bool",
      "break",
      "case",
      "catch",
      "char",
      "class",
      "const",
      "constexpr",
      "const_cast",
      "continue",
      "decltype",
      "default",
      "delete",
      "do",
      "double",
      "dynamic_cast",
      "else",
      "enum",
      "explicit",
      "export",
      "extern",
      "false",
      "float",
      "for",
      "friend",
      "goto",
      "if",
      "inline",
      "int",
      "long",
      "mutable",
      "namespace",
      "new",
      "noexcept",
      "nullptr",
      "operator",
      "private",
      "protected",
      "public",
      "register",
      "reinterpret_cast",
      "return",
      "short",
      "signed",
      "sizeof",
      "static",
      "static_assert",
      "static_cast",
      "struct",
      "switch",
      "template",
      "this",
      "thread_local",
      "throw",
      "true",
      "try",
      "typedef",
      "typeid",
      "typename",
      "union",
      "unsigned",
      "using",
      "virtual",
      "void",
      "volatile",
      "while",
    ]),
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    strings: ['"', "'"],
  },
  python: {
    keywords: new Set([
      "and",
      "as",
      "assert",
      "async",
      "await",
      "break",
      "class",
      "continue",
      "def",
      "del",
      "elif",
      "else",
      "except",
      "False",
      "finally",
      "for",
      "from",
      "global",
      "if",
      "import",
      "in",
      "is",
      "lambda",
      "None",
      "nonlocal",
      "not",
      "or",
      "pass",
      "raise",
      "return",
      "True",
      "try",
      "while",
      "with",
      "yield",
      "match",
      "case",
      "self",
    ]),
    types: new Set([
      "int",
      "float",
      "str",
      "bool",
      "list",
      "dict",
      "set",
      "tuple",
      "bytes",
      "object",
      "type",
      "Optional",
      "Any",
      "Union",
    ]),
    lineComments: ["#"],
    strings: ['"', "'"],
    tripleStrings: ['"""', "'''"],
  },
  bash: {
    keywords: new Set([
      "if",
      "then",
      "else",
      "elif",
      "fi",
      "for",
      "while",
      "until",
      "do",
      "done",
      "case",
      "esac",
      "function",
      "in",
      "select",
      "time",
      "coproc",
      "export",
      "local",
      "readonly",
      "return",
      "exit",
      "set",
      "unset",
      "source",
      "cd",
      "echo",
      "printf",
      "test",
      "true",
      "false",
    ]),
    lineComments: ["#"],
    strings: ['"', "'"],
    variablePrefix: "$",
  },
  mermaid: {
    keywords: new Set([
      "graph",
      "flowchart",
      "sequenceDiagram",
      "classDiagram",
      "stateDiagram",
      "stateDiagram-v2",
      "subgraph",
      "end",
      "direction",
      "participant",
      "actor",
      "note",
      "Note",
      "over",
      "left",
      "right",
      "loop",
      "alt",
      "else",
      "opt",
      "par",
      "and",
      "critical",
      "break",
      "rect",
      "activate",
      "deactivate",
      "autonumber",
      "classDef",
      "class",
      "style",
      "linkStyle",
      "click",
      "TD",
      "TB",
      "LR",
      "RL",
      "BT",
    ]),
    lineComments: ["%%"],
    strings: ['"'],
  },
  latex: {
    keywords: new Set([
      "begin",
      "end",
      "frac",
      "sqrt",
      "sum",
      "prod",
      "int",
      "text",
      "left",
      "right",
      "mathrm",
      "mathbf",
      "mathbb",
      "operatorname",
    ]),
    lineComments: ["%"],
    strings: [],
  },
};

const classifyIdentifier = (
  word: string,
  config: GenericConfig,
  previousChar: string,
  nextChar: string,
): DocV2CodeTokenType => {
  const lookup = config.caseInsensitive === true ? word.toLowerCase() : word;
  if (config.keywords.has(lookup)) return "keyword";
  if (config.types?.has(word) === true) return "type";
  if (previousChar === ".") return "property";
  if (nextChar === "(") return "function";
  if (/^[A-Z][A-Za-z0-9_$]*$/.test(word) && word.length > 1) return "type";
  return "plain";
};

const scanGeneric = (source: string, config: GenericConfig, emit: Emitter): void => {
  const strings = config.strings ?? [];
  const triple = config.tripleStrings ?? [];
  let index = 0;
  const nextNonSpace = (from: number): string => {
    for (let cursor = from; cursor < source.length; cursor += 1) {
      const char = source[cursor] as string;
      if (!/\s/.test(char)) return char;
    }
    return "";
  };
  while (index < source.length) {
    const char = source[index] as string;
    if (/\s/.test(char)) {
      const start = index;
      while (index < source.length && /\s/.test(source[index] as string)) index += 1;
      emit("plain", source.slice(start, index));
      continue;
    }
    let matchedComment = false;
    for (const comment of config.lineComments ?? []) {
      if (source.startsWith(comment, index)) {
        const start = index;
        while (index < source.length && source[index] !== "\n") index += 1;
        emit("comment", source.slice(start, index));
        matchedComment = true;
        break;
      }
    }
    if (matchedComment) continue;
    if (config.blockComment !== undefined && source.startsWith(config.blockComment[0], index)) {
      const start = index;
      const close = source.indexOf(config.blockComment[1], index + config.blockComment[0].length);
      index = close === -1 ? source.length : close + config.blockComment[1].length;
      emit("comment", source.slice(start, index));
      continue;
    }
    let matchedTriple = false;
    for (const quote of triple) {
      if (source.startsWith(quote, index)) {
        const start = index;
        index += quote.length;
        const close = source.indexOf(quote, index);
        index = close === -1 ? source.length : close + quote.length;
        emit("string", source.slice(start, index));
        matchedTriple = true;
        break;
      }
    }
    if (matchedTriple) continue;
    if (config.variablePrefix !== undefined && char === config.variablePrefix) {
      const start = index;
      index += 1;
      if (source[index] === "{") {
        const close = source.indexOf("}", index + 1);
        index = close === -1 ? source.length : close + 1;
      } else {
        while (index < source.length && /[A-Za-z0-9_?:-]/.test(source[index] as string)) index += 1;
      }
      const text = source.slice(start, index);
      emit(text.length > 1 ? "variable" : "operator", text);
      continue;
    }
    if (strings.includes(char)) {
      const start = index;
      const quote = char;
      index += 1;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === "\\") {
          index += Math.min(2, source.length - index);
          continue;
        }
        if (current === quote) {
          index += 1;
          break;
        }
        if (current === "\n" && quote !== "`") {
          break;
        }
        index += 1;
      }
      emit("string", source.slice(start, index));
      continue;
    }
    if (/[0-9]/.test(char) || (char === "." && /[0-9]/.test(source[index + 1] ?? ""))) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9A-Za-z._]/.test(source[index] as string)) index += 1;
      emit("number", source.slice(start, index));
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z0-9_$]/.test(source[index] as string)) index += 1;
      const word = source.slice(start, index);
      const previous = start > 0 ? (source[start - 1] as string) : "";
      const next = nextNonSpace(index);
      const type = classifyIdentifier(word, config, previous, next);
      emit(type === "function" ? "function" : type, word);
      continue;
    }
    if (/[+\-*/%=<>!&|^~?:]/.test(char)) {
      const start = index;
      while (index < source.length && /[+\-*/%=<>!&|^~?:]/.test(source[index] as string)) index += 1;
      emit("operator", source.slice(start, index));
      continue;
    }
    if (/[{}[\]();,.]/.test(char)) {
      emit("punctuation", char);
      index += 1;
      continue;
    }
    emit("plain", char);
    index += 1;
  }
};

const scanJson = (source: string, emit: Emitter): void => {
  let index = 0;
  while (index < source.length) {
    const char = source[index] as string;
    if (/\s/.test(char)) {
      const start = index;
      while (index < source.length && /\s/.test(source[index] as string)) index += 1;
      emit("plain", source.slice(start, index));
      continue;
    }
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < source.length) {
        const current = source[index] as string;
        if (current === "\\") {
          index += 2;
          continue;
        }
        if (current === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      let probe = index;
      while (probe < source.length && /\s/.test(source[probe] as string)) probe += 1;
      emit(source[probe] === ":" ? "property" : "string", source.slice(start, index));
      continue;
    }
    if (/[0-9-]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9.eE+-]/.test(source[index] as string)) index += 1;
      emit("number", source.slice(start, index));
      continue;
    }
    if (/[A-Za-z]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z]/.test(source[index] as string)) index += 1;
      const word = source.slice(start, index);
      emit(["true", "false", "null"].includes(word) ? "keyword" : "plain", word);
      continue;
    }
    if (/[{}[\]:,]/.test(char)) {
      emit("punctuation", char);
      index += 1;
      continue;
    }
    emit("plain", char);
    index += 1;
  }
};

const scanHtml = (source: string, emit: Emitter): void => {
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("<!--", index)) {
      const close = source.indexOf("-->", index + 4);
      const end = close === -1 ? source.length : close + 3;
      emit("comment", source.slice(index, end));
      index = end;
      continue;
    }
    if (source[index] === "<") {
      const start = index;
      index += 1;
      let closing = false;
      if (source[index] === "/") {
        closing = true;
        index += 1;
      }
      if (source[index] === "!" || source[index] === "?") {
        const end = source.indexOf(">", index);
        const stop = end === -1 ? source.length : end + 1;
        emit("meta", source.slice(start, stop));
        index = stop;
        continue;
      }
      const nameStart = index;
      while (index < source.length && /[A-Za-z0-9:_-]/.test(source[index] as string)) index += 1;
      emit(closing ? "tag" : "tag", source.slice(start, index));
      if (index === nameStart) {
        emit("plain", source.slice(start, index + 1));
        index += 1;
        continue;
      }
      while (index < source.length && source[index] !== ">") {
        const char = source[index] as string;
        if (/\s/.test(char)) {
          const wsStart = index;
          while (index < source.length && /\s/.test(source[index] as string)) index += 1;
          emit("plain", source.slice(wsStart, index));
          continue;
        }
        if (char === '"' || char === "'") {
          const quote = char;
          const attrStart = index;
          index += 1;
          while (index < source.length && source[index] !== quote) {
            if (source[index] === "\\") index += 1;
            index += 1;
          }
          if (index < source.length) index += 1;
          emit("string", source.slice(attrStart, index));
          continue;
        }
        if (/[A-Za-z_:@-]/.test(char)) {
          const attrStart = index;
          while (index < source.length && /[A-Za-z0-9_:@.-]/.test(source[index] as string)) index += 1;
          emit("attribute", source.slice(attrStart, index));
          continue;
        }
        if (char === "=") {
          emit("operator", char);
          index += 1;
          continue;
        }
        emit("punctuation", char);
        index += 1;
      }
      if (source[index] === ">") {
        emit("tag", ">");
        index += 1;
      }
      continue;
    }
    const start = index;
    while (index < source.length && source[index] !== "<") index += 1;
    emit("plain", source.slice(start, index));
  }
};

const scanCss = (source: string, emit: Emitter): void => {
  let index = 0;
  while (index < source.length) {
    const char = source[index] as string;
    if (/\s/.test(char)) {
      const start = index;
      while (index < source.length && /\s/.test(source[index] as string)) index += 1;
      emit("plain", source.slice(start, index));
      continue;
    }
    if (source.startsWith("/*", index)) {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      emit("comment", source.slice(index, end));
      index = end;
      continue;
    }
    if (char === '"' || char === "'") {
      const start = index;
      index += 1;
      while (index < source.length && source[index] !== char) {
        if (source[index] === "\\") index += 1;
        index += 1;
      }
      if (index < source.length) index += 1;
      emit("string", source.slice(start, index));
      continue;
    }
    if (char === "@") {
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z-]/.test(source[index] as string)) index += 1;
      emit("keyword", source.slice(start, index));
      continue;
    }
    if (/[A-Za-z-]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z0-9_-]/.test(source[index] as string)) index += 1;
      const word = source.slice(start, index);
      let probe = index;
      while (probe < source.length && /\s/.test(source[probe] as string)) probe += 1;
      emit(source[probe] === ":" ? "property" : "plain", word);
      continue;
    }
    if (/[0-9]/.test(char)) {
      const start = index;
      index += 1;
      while (index < source.length && /[0-9.%A-Za-z]/.test(source[index] as string)) index += 1;
      emit("number", source.slice(start, index));
      continue;
    }
    if (/[#.:]/.test(char)) {
      emit("punctuation", char);
      index += 1;
      continue;
    }
    if (/[{}();,]/.test(char)) {
      emit("punctuation", char);
      index += 1;
      continue;
    }
    emit("plain", char);
    index += 1;
  }
};

const scanYaml = (source: string, emit: Emitter): void => {
  for (const line of source.split(/(?<=\n)/)) {
    if (line === "") continue;
    const newlineMatch = /\n$/.exec(line);
    const newline = newlineMatch === null ? "" : "\n";
    const body = newline === "" ? line : line.slice(0, -1);
    const indentMatch = /^[ \t]*/.exec(body);
    const indent = indentMatch === null ? "" : indentMatch[0];
    emit("plain", indent);
    const rest = body.slice(indent.length);
    if (rest === "") {
      emit("plain", newline);
      continue;
    }
    if (rest.startsWith("#")) {
      emit("comment", rest);
      emit("plain", newline);
      continue;
    }
    if (rest.startsWith("- ")) {
      emit("punctuation", "-");
      emit("plain", " ");
      const after = rest.slice(2);
      const colon = after.indexOf(":");
      if (colon > 0) {
        emit("property", after.slice(0, colon));
        emit("punctuation", ":");
        emit("plain", after.slice(colon + 1));
      } else {
        emit(/^-?\d+(?:\.\d+)?$/.test(after.trim()) ? "number" : "plain", after);
      }
      emit("plain", newline);
      continue;
    }
    const colon = rest.indexOf(":");
    if (colon > 0 && /^[A-Za-z0-9_.-]+$/.test(rest.slice(0, colon))) {
      emit("property", rest.slice(0, colon));
      emit("punctuation", ":");
      emit("plain", rest.slice(colon + 1));
      emit("plain", newline);
      continue;
    }
    emit("plain", rest);
    emit("plain", newline);
  }
};

const scanMarkdown = (source: string, emit: Emitter): void => {
  for (const line of source.split(/(?<=\n)/)) {
    if (line === "") continue;
    const newlineMatch = /\n$/.exec(line);
    const newline = newlineMatch === null ? "" : "\n";
    const body = newline === "" ? line : line.slice(0, -1);
    if (/^#{1,6}\s/.test(body.trimStart())) {
      emit("heading", body);
      emit("plain", newline);
      continue;
    }
    if (/^\s*(?:```|~~~)/.test(body)) {
      emit("meta", body);
      emit("plain", newline);
      continue;
    }
    let index = 0;
    while (index < body.length) {
      if (body[index] === "`") {
        const close = body.indexOf("`", index + 1);
        const end = close === -1 ? body.length : close + 1;
        emit("string", body.slice(index, end));
        index = end;
        continue;
      }
      if (body.startsWith("**", index)) {
        const close = body.indexOf("**", index + 2);
        const end = close === -1 ? body.length : close + 2;
        emit("keyword", body.slice(index, end));
        index = end;
        continue;
      }
      if (body[index] === "[" || body[index] === "]") {
        emit("punctuation", body[index] as string);
        index += 1;
        continue;
      }
      const start = index;
      index += 1;
      while (index < body.length && body[index] !== "`" && !body.startsWith("**", index)) index += 1;
      emit("plain", body.slice(start, index));
    }
    emit("plain", newline);
  }
};

const scanDiff = (source: string, emit: Emitter): void => {
  for (const line of source.split(/(?<=\n)/)) {
    if (line === "") continue;
    const trimmed = line.trimStart();
    if (
      trimmed.startsWith("@@") ||
      trimmed.startsWith("diff ") ||
      trimmed.startsWith("index ") ||
      trimmed.startsWith("--- ") ||
      trimmed.startsWith("+++ ")
    ) {
      emit("meta", line);
    } else if (line.startsWith("+")) {
      emit("added", line);
    } else if (line.startsWith("-")) {
      emit("removed", line);
    } else {
      emit("plain", line);
    }
  }
};

export function tokenizeDocV2Code(
  source: string,
  language?: string | null,
  options: DocV2CodeOptions = {},
): DocV2CodeTokenizeResult {
  if (typeof source !== "string") {
    return { ok: false, error: { reason: "invalid_source", message: "Code source must be text.", offset: 0 } };
  }
  const maxBytes = options.maxBytes ?? DOC_V2_CODE_MAX_BYTES;
  const maxLines = options.maxLines ?? DOC_V2_CODE_MAX_LINES;
  const byteLength = utf8Length(source);
  if (byteLength > maxBytes) {
    return {
      ok: false,
      error: {
        reason: "too_long",
        message: `Code block exceeds ${maxBytes} bytes.`,
        offset: maxBytes,
        limit: maxBytes,
      },
    };
  }
  const lineCount = source === "" ? 0 : source.split("\n").length;
  if (lineCount > maxLines) {
    return {
      ok: false,
      error: { reason: "too_many_lines", message: `Code block exceeds ${maxLines} lines.`, offset: 0, limit: maxLines },
    };
  }
  const normalized = normalizeDocV2CodeLanguage(language);
  const canonical = normalized !== null && LANGUAGE_SET.has(normalized) ? (normalized as DocV2CodeLanguage) : null;
  const detected = canonical ?? detectDocV2CodeLanguage(source);
  if (source.length === 0) return { ok: true, tokens: [], language: canonical };
  const { emit, tokens } = makeEmitter();
  if (canonical === "plaintext" || detected === null) {
    emit("plain", source);
    return { ok: true, tokens, language: canonical };
  }
  if (detected === "json") scanJson(source, emit);
  else if (detected === "html") scanHtml(source, emit);
  else if (detected === "css") scanCss(source, emit);
  else if (detected === "yaml") scanYaml(source, emit);
  else if (detected === "markdown") scanMarkdown(source, emit);
  else if (detected === "diff") scanDiff(source, emit);
  else {
    const config = GENERIC_CONFIGS[detected] ?? { keywords: new Set<string>() };
    const effective: GenericConfig =
      detected === "sql"
        ? {
            keywords: new Set([
              "select",
              "from",
              "where",
              "insert",
              "into",
              "values",
              "update",
              "set",
              "delete",
              "join",
              "left",
              "right",
              "inner",
              "outer",
              "on",
              "group",
              "by",
              "order",
              "having",
              "limit",
              "offset",
              "as",
              "and",
              "or",
              "not",
              "null",
              "is",
              "in",
              "like",
              "create",
              "table",
              "index",
              "view",
              "drop",
              "alter",
              "add",
              "column",
              "primary",
              "key",
              "foreign",
              "references",
              "default",
              "unique",
              "constraint",
              "returning",
              "with",
              "union",
              "all",
              "distinct",
              "case",
              "when",
              "then",
              "else",
              "end",
              "int",
              "integer",
              "text",
              "varchar",
              "boolean",
              "timestamp",
              "date",
              "json",
              "uuid",
              "numeric",
            ]),
            types: new Set([
              "int",
              "integer",
              "text",
              "varchar",
              "boolean",
              "timestamp",
              "date",
              "json",
              "uuid",
              "numeric",
            ]),
            lineComments: ["--"],
            blockComment: ["/*", "*/"],
            strings: ["'"],
            caseInsensitive: true,
          }
        : config;
    scanGeneric(source, effective, emit);
  }
  return { ok: true, tokens, language: canonical ?? detected };
}

const tokensToHtml = (tokens: readonly DocV2CodeToken[]): string =>
  tokens
    .map((token) =>
      token.type === "plain"
        ? escapeHtml(token.text)
        : `<span class="docv2-tok-${token.type}">${escapeHtml(token.text)}</span>`,
    )
    .join("");

export function highlightDocV2Code(
  source: string,
  language?: string | null,
  options: DocV2CodeOptions = {},
): DocV2CodeHighlightResult {
  const tokenized = tokenizeDocV2Code(source, language, options);
  const normalized = normalizeDocV2CodeLanguage(language);
  if (!tokenized.ok) return { ok: false, error: tokenized.error };
  const detected = detectDocV2CodeLanguage(source);
  return {
    ok: true,
    html: tokensToHtml(tokenized.tokens),
    language: normalized,
    detected,
    tokens: tokenized.tokens,
  };
}

export const escapeDocV2CodeText = (text: string): string => escapeHtml(text);
