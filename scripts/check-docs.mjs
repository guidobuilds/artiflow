#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KINDS_FILE = "packages/domain/src/kinds.ts";
const TOOLS_DIR = "packages/mcp-server/src/tools";
const DOC_ROOTS = ["README.md", "docs", "skills", "apps/web/src/content/docs", "plugins/opencode"];
const CITING_FILES = ["AGENTS.md", "CONTRIBUTING.md"];
const CITED_ROOTS = ["apps", "packages", "plugins", "scripts", "skills", "test", "docker", "drizzle", ".github"];
const GENERATED_SEGMENTS = new Set(["dist", "node_modules", ".runtime", ".astro"]);
const CITED_PATH = new RegExp(`(?<![\\w./@-])(?:${CITED_ROOTS.join("|").replace(".", "\\.")})/[\\w.*{},<>$/-]*`, "g");
const CITED_SOURCE = /^(?!\/)[\w.*/-]*[\w*-]\.(?:tsx?|mjs|css)$/;
const CITED_COMMAND = /\bbun\s+run\s+(?!-)([\w:./-]+)/g;
const WORKSPACE_ROOTS = ["apps", "packages", "plugins"];
const SITE_PAGES = "apps/web/src/content/docs/docs";
const PAGE_META_FILE = "apps/web/src/page-meta.mjs";
const SITE_CONFIG_FILE = "apps/web/src/redirects.mjs";

const TECHNICAL_USER_PAGES = new Set(["use/connect-your-agent.md"]);
const BANNED_CHARACTERS =
  /[\u2010-\u2015\u2018-\u201f\u2022\u2026\u00b7\u203a\u2190-\u21ff\u22ef\u2500-\u257f\u2713\u2714\u2705]|\p{Emoji_Presentation}/gu;
const USER_JARGON = [
  [/\bn_[0-9a-f]*(?![a-z])/g, "a node id"],
  [/\bformat \d\b/gi, "a format version"],
  [/\b(?:artifact|revision|node|session)Ids?\b|\bsha-?256\b/gi, "an internal id or hash"],
  [/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g, "an environment variable"],
  [/`kind`|\bartifact kinds?\b/gi, "the word kind; say type"],
  [/\/api\/|\b(?:apps|packages)\/|\.tsx?\b/g, "a route or source path"],
  [/\b(?:PostgreSQL|JSON|payload|schema)\b/gi, "a storage or payload term"],
  [/^```json/gm, "a JSON block"],
];

const NUMBER_WORDS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  "twenty-one": 21,
  "twenty-two": 22,
  "twenty-three": 23,
  "twenty-four": 24,
  "twenty-five": 25,
  "twenty-six": 26,
  "twenty-seven": 27,
  "twenty-eight": 28,
  "twenty-nine": 29,
  thirty: 30,
};
const NUMBER_PATTERN = Object.keys(NUMBER_WORDS)
  .sort((left, right) => right.length - left.length)
  .join("|");

function fail(message) {
  console.error(`check-docs: ${message}`);
  process.exit(2);
}

function resolveRoot(argv) {
  const flag = argv.indexOf("--root");
  if (flag === -1) return SCRIPT_ROOT;
  const directory = argv[flag + 1];
  if (!directory) fail("--root requires a directory");
  return path.resolve(directory);
}

function readSource(root, relative) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) fail(`missing source of truth ${relative}`);
  return fs.readFileSync(absolute, "utf8");
}

function readSources(root, directory) {
  const absolute = path.join(root, directory);
  if (!fs.existsSync(absolute)) fail(`missing source of truth ${directory}`);
  return fs
    .readdirSync(absolute, { recursive: true })
    .filter((name) => name.endsWith(".ts"))
    .sort()
    .map((name) => fs.readFileSync(path.join(absolute, name), "utf8"))
    .join("\n");
}

function readKinds(source) {
  const match = source.match(/export const ARTIFACT_KINDS = \[([^\]]+)\] as const/);
  const kinds = match ? [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]) : [];
  if (kinds.length === 0) {
    fail(`could not read ARTIFACT_KINDS from ${KINDS_FILE}; fix the checker against that file`);
  }
  return kinds;
}

function readTools(source) {
  const tools = [...source.matchAll(/registerTool\(\s*"([a-z0-9_]+)"/g)].map((item) => item[1]);
  const loops = /for\s*\(\s*const\s+(\w+)\s+of\s+\[([^\]]+)\][\s\S]{0,500}?registerTool\(\s*`([^`]+)`/g;
  for (const match of source.matchAll(loops)) {
    const variable = match[1];
    const names = [...match[2].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
    for (const name of names) tools.push(match[3].replaceAll(`\${${variable}}`, name));
  }
  const unique = [...new Set(tools)].sort();
  if (unique.length === 0) {
    fail(`could not read registerTool names from ${TOOLS_DIR}; fix the checker against that folder`);
  }
  return unique;
}

function markdownFiles(root) {
  const files = [];
  const walk = (relative) => {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) return;
    const stat = fs.statSync(absolute);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(absolute))
        if (entry !== "node_modules") walk(path.posix.join(relative, entry));
      return;
    }
    if (entryName(relative).endsWith(".md")) files.push(relative);
  };
  for (const entry of DOC_ROOTS) walk(entry);
  return files.sort();
}

function entryName(relative) {
  return relative.slice(relative.lastIndexOf("/") + 1);
}

function maskFences(text) {
  return text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, (block) => block.replace(/[^\n]/g, " "));
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function parseNumber(raw) {
  const token = raw.toLowerCase();
  if (/^\d+$/.test(token)) return Number(token);
  return NUMBER_WORDS[token];
}

function mentionedKinds(text, kinds) {
  const found = [];
  for (const kind of kinds) {
    const pattern = new RegExp(`(?:\`|"|')${kind}(?:\`|"|')|(?<![A-Za-z0-9_])${kind}(?![A-Za-z0-9_])`);
    if (pattern.test(text)) found.push(kind);
  }
  return found;
}

function kindValuePattern(kinds) {
  const token = `[\`'"]?(?:${kinds.join("|")})[\`'"]?`;
  const gap = `(?:[^A-Za-z]|\\b(?:default|or|and|the)\\b)`;
  return new RegExp(`((?:${token}(?:${gap}){1,16})+${token})`, "gi");
}

function sameSet(left, right) {
  return left.length === right.length && left.every((item) => right.includes(item));
}

function factViolations(relative, original, kinds, tools) {
  const masked = maskFences(original);
  const violations = [];
  const push = (index, message) => {
    violations.push({ line: lineOf(original, index), message });
  };
  const kindsList = kinds.join(", ");

  const kindCounts = [
    new RegExp(`\\b(${NUMBER_PATTERN}|\\d+)\\s+artifact kinds\\b`, "gi"),
    new RegExp(`\\bof\\s+(${NUMBER_PATTERN}|\\d+)\\s+kinds\\b`, "gi"),
    new RegExp(`\\bone of\\s+(${NUMBER_PATTERN}|\\d+)\\s+kinds\\b`, "gi"),
  ];
  for (const pattern of kindCounts) {
    for (const match of masked.matchAll(pattern)) {
      const count = parseNumber(match[1]);
      if (count === undefined || count === kinds.length) continue;
      push(match.index, `states ${count} artifact kinds, but ${KINDS_FILE} declares ${kindsList}.`);
    }
  }

  for (const match of masked.matchAll(kindValuePattern(kinds))) {
    const listed = mentionedKinds(match[1], kinds);
    if (listed.length < 2 || sameSet(listed, kinds)) continue;
    if (!/\bdefault\b|\|/.test(match[1])) continue;
    const around = masked.slice(Math.max(0, match.index - 160), match.index + match[0].length);
    if (!/\bkind\b/i.test(around)) continue;
    push(
      match.index,
      `lists kind values ${listed.join(", ")} and omits ${kinds.filter((kind) => !listed.includes(kind)).join(", ")}. ${KINDS_FILE} declares ${kindsList}.`,
    );
  }

  const unavailable = new RegExp(
    `\\bother artifact kinds\\b|\\b(?:${kinds.join("|")})\\b(?:[^.\\n]{0,40})\\b(?:is|are)\\s+not available|not available(?: today)?\\s*:\\s*[^\\n.]{0,60}\\b(?:${kinds.join("|")}|other artifact kinds)\\b`,
    "gi",
  );
  for (const match of masked.matchAll(unavailable)) {
    push(match.index, `says a kind is not available, but ${KINDS_FILE} declares ${kindsList}.`);
  }

  const lines = masked.split("\n");
  let offset = 0;
  for (let index = 0; index < lines.length;) {
    if (/^\s*[-*]\s+/.test(lines[index] ?? "")) {
      const start = offset;
      const items = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? "")) {
        items.push(lines[index]);
        offset += lines[index].length + 1;
        index += 1;
        while (index < lines.length && /^\s+\S/.test(lines[index] ?? "")) {
          items.push(lines[index]);
          offset += lines[index].length + 1;
          index += 1;
        }
      }
      const listed = mentionedKinds(items.join("\n"), kinds);
      const intro = masked.slice(Math.max(0, start - 300), start);
      if (
        listed.length >= 2 &&
        !sameSet(listed, kinds) &&
        /artifact kinds|kinds,\s+chosen|kind is chosen|one of\s+\S+\s+kinds/i.test(intro)
      ) {
        push(
          start,
          `introduces the artifact kinds as ${listed.join(", ")} and omits ${kinds.filter((kind) => !listed.includes(kind)).join(", ")}. ${KINDS_FILE} declares ${kindsList}.`,
        );
      }
      continue;
    }
    offset += (lines[index] ?? "").length + 1;
    index += 1;
  }

  const toolCounts = [
    new RegExp(`\\b(${NUMBER_PATTERN}|\\d+)\\s+tools exist\\b`, "gi"),
    new RegExp(`\\b(${NUMBER_PATTERN}|\\d+)\\s+tools for\\b`, "gi"),
    new RegExp(`\\b(${NUMBER_PATTERN}|\\d+)(?:\\s+[A-Za-z]+){0,3}\\s+mcp tools\\b`, "gi"),
    new RegExp(`\\bregisters?\\s+\\*{0,2}(${NUMBER_PATTERN}|\\d+)\\*{0,2}\\s+(?:mcp\\s+)?tools\\b`, "gi"),
    new RegExp(`^#{1,6}\\s+the\\s+(${NUMBER_PATTERN}|\\d+)\\s+tools\\s*$`, "gim"),
  ];
  for (const pattern of toolCounts) {
    for (const match of masked.matchAll(pattern)) {
      const count = parseNumber(match[1]);
      if (count === undefined || count === tools.length) continue;
      push(match.index, `states ${count} MCP tools, but ${TOOLS_DIR} registers ${tools.length}.`);
    }
  }

  return violations;
}

function linkViolations(root, files) {
  const linkPattern = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
  const violations = [];
  let links = 0;
  for (const relative of files) {
    const text = maskFences(fs.readFileSync(path.join(root, relative), "utf8")).replace(/`[^`\n]*`/g, "");
    for (const match of text.matchAll(linkPattern)) {
      const target = match[1];
      if (!target || target.startsWith("#") || target.startsWith("/")) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) continue;
      const rel = target.split("#")[0].split("?")[0];
      if (!rel) continue;
      links += 1;
      const resolved = path.resolve(path.dirname(path.join(root, relative)), rel);
      if (!fs.existsSync(resolved)) {
        violations.push({
          file: relative,
          line: lineOf(text, match.index),
          message: `broken relative link ${target}.`,
        });
      }
    }
  }
  return { violations, links };
}

function repositoryPaths(root) {
  const paths = new Set();
  const walk = (relative) => {
    const absolute = path.join(root, relative);
    if (!fs.existsSync(absolute)) return;
    paths.add(relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      if (GENERATED_SEGMENTS.has(entry.name)) continue;
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(child);
      else paths.add(child);
    }
  };
  for (const directory of CITED_ROOTS) walk(directory);
  return [...paths];
}

function citationPattern(citation, prefix) {
  const body = citation
    .replace(/[.+?^$()|[\]\\]/g, "\\$&")
    .replace(/\{([^{}]*)\}/g, (_, options) => `(?:${options.replaceAll(",", "|")})`)
    .replace(/\*\*?/g, (stars) => (stars === "**" ? ".*" : "[^/]*"));
  return new RegExp(`${prefix}${body}$`);
}

function codeSpans(text) {
  return [...text.matchAll(/```[\s\S]*?```|~~~[\s\S]*?~~~|`(?:[^`\n]|\n(?!\n))+`/g)].map((span) => ({
    index: span.index,
    code: span[0],
  }));
}

function citedPaths(text) {
  const cited = [];
  for (const span of codeSpans(text)) {
    for (const match of span.code.matchAll(CITED_PATH)) {
      cited.push({
        index: span.index + match.index,
        citation: match[0].replace(/[.,/]+$/, ""),
        prefix: "^",
      });
    }
  }
  for (const match of maskFences(text).matchAll(/`([^`\n]+)`/g)) {
    const citation = match[1].replace(/:\d+(?:-\d+)?$/, "");
    if (!CITED_SOURCE.test(citation) || CITED_ROOTS.includes(citation.split("/")[0])) continue;
    cited.push({ index: match.index, citation, prefix: "(?:^|/)" });
  }
  return cited.filter(
    ({ citation }) =>
      !/[<>$]/.test(citation) && !citation.split("/").some((segment) => GENERATED_SEGMENTS.has(segment)),
  );
}

function declaredScripts(root) {
  const workspaces = WORKSPACE_ROOTS.filter((directory) => fs.existsSync(path.join(root, directory))).flatMap(
    (directory) => fs.readdirSync(path.join(root, directory)).map((name) => path.join(directory, name)),
  );
  const names = new Set();
  for (const directory of ["", ...workspaces]) {
    const manifest = path.join(root, directory, "package.json");
    if (!fs.existsSync(manifest)) continue;
    for (const name of Object.keys(JSON.parse(fs.readFileSync(manifest, "utf8")).scripts ?? {})) names.add(name);
  }
  return names;
}

function citationViolations(root, files) {
  const scripts = declaredScripts(root);
  const paths = repositoryPaths(root);
  const known = new Map();
  const exists = (citation, prefix) => {
    const key = `${prefix}${citation}`;
    if (!known.has(key)) {
      const pattern = citationPattern(citation, prefix);
      known.set(
        key,
        paths.some((candidate) => pattern.test(candidate)),
      );
    }
    return known.get(key);
  };
  const violations = [];
  let citations = 0;
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const cited of citedPaths(text)) {
      citations += 1;
      if (exists(cited.citation, cited.prefix)) continue;
      if (exists(path.posix.join(path.posix.dirname(file), cited.citation), "^")) continue;
      violations.push({
        file,
        line: lineOf(text, cited.index),
        message: `cites ${cited.citation}, which does not exist in the repository.`,
        advice: " Cite the file that owns it now, or remove the citation.",
      });
    }
    for (const span of codeSpans(text)) {
      for (const match of span.code.matchAll(CITED_COMMAND)) {
        const name = match[1].replace(/[.:]+$/, "");
        if (name.includes("/")) continue;
        citations += 1;
        if (scripts.has(name)) continue;
        violations.push({
          file,
          line: lineOf(text, span.index + match.index),
          message: `cites bun run ${name}, which no package.json declares.`,
          advice: " Cite a script a workspace package.json declares.",
        });
      }
    }
  }
  return { violations, citations };
}

function frontmatterOf(text) {
  return text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
}

function pageExists(root, url) {
  const slug = url.replace(/^\/docs\/?/, "").replace(/\/$/, "");
  const base = path.join(root, SITE_PAGES, slug);
  return [".md", ".mdx"].some(
    (extension) => fs.existsSync(base + extension) || fs.existsSync(path.join(base, `index${extension}`)),
  );
}

function siteLinks(text) {
  const links = [];
  const body = maskFences(text).replace(/`[^`\n]*`/g, "");
  for (const match of body.matchAll(/!?\[[^\]]*\]\((\/docs\/[^)\s]*)\)/g))
    links.push({ index: match.index, target: match[1] });
  for (const match of frontmatterOf(text).matchAll(/^\s*link:\s*(\S+)\s*$/gm)) {
    links.push({ index: match.index + 4, target: match[1] });
  }
  return links;
}

function nextLinkOf(frontmatter) {
  const lines = frontmatter.split("\n");
  const start = lines.findIndex((line) => /^next:\s*$/.test(line));
  if (start === -1) return undefined;
  for (const line of lines.slice(start + 1)) {
    if (!/^[ \t]/.test(line)) return undefined;
    const link = line.trim().match(/^link:\s*(\S+)$/);
    if (link) return link[1];
  }
  return undefined;
}

async function sitePageViolations(root, tools) {
  const metaFile = path.join(root, PAGE_META_FILE);
  if (!fs.existsSync(metaFile)) return [];
  const { QUADRANTS, READERS } = await import(pathToFileURL(metaFile).href);
  const configFile = path.join(root, SITE_CONFIG_FILE);
  const redirects = fs.existsSync(configFile) ? ((await import(pathToFileURL(configFile).href)).redirects ?? {}) : {};
  const redirected = new Set(Object.keys(redirects).map((source) => source.replace(/\/?$/, "/")));
  const violations = [];
  const pages = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, SITE_PAGES, relative), { withFileTypes: true })) {
      const child = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (/\.mdx?$/.test(entry.name)) pages.push(child);
    }
  };
  walk("");
  for (const page of pages.sort()) {
    const file = path.posix.join(SITE_PAGES, page);
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const frontmatter = frontmatterOf(text);
    const quadrant = frontmatter.match(/^quadrant:\s*(\S+)\s*$/m)?.[1];
    const reader = frontmatter.match(/^reader:\s*(\S+)\s*$/m)?.[1];
    const next = nextLinkOf(frontmatter);
    if (!quadrant || !Object.hasOwn(QUADRANTS, quadrant)) {
      violations.push({
        file,
        line: 1,
        message: `declares no quadrant; set quadrant to one of ${Object.keys(QUADRANTS).join(", ")} (${PAGE_META_FILE}).`,
      });
    }
    if (!reader || !Object.hasOwn(READERS, reader)) {
      violations.push({
        file,
        line: 1,
        message: `declares no reader; set reader to one of ${Object.keys(READERS).join(", ")} (${PAGE_META_FILE}).`,
      });
    }
    if (!next)
      violations.push({
        file,
        line: 1,
        message: "declares no next step; add next.link and next.label to the frontmatter.",
      });
    for (const match of maskFences(text).matchAll(BANNED_CHARACTERS)) {
      violations.push({
        file,
        line: lineOf(text, match.index),
        message: `uses ${match[0] === "\u2014" ? "an em dash" : JSON.stringify(match[0])}; use standard keyboard punctuation.`,
      });
    }
    if (reader === "user" && !TECHNICAL_USER_PAGES.has(page)) {
      const toolNames = new RegExp(`\\b(?:artiflow_)?(?:${tools.join("|")})\\b`, "g");
      for (const [pattern, label] of [...USER_JARGON, [toolNames, "a tool name"]]) {
        for (const match of text.matchAll(pattern)) {
          violations.push({
            file,
            line: lineOf(text, match.index),
            message: `User page contains ${label} ("${match[0]}"); move it to a Developer or Administrator page.`,
          });
        }
      }
    }
    for (const { index, target } of siteLinks(text)) {
      if (!target.startsWith("/docs/")) continue;
      const url = target.split("#")[0].split("?")[0];
      if (pageExists(root, url)) continue;
      const hint = redirected.has(url.replace(/\/?$/, "/"))
        ? `points to a redirect; link the page it redirects to (${SITE_CONFIG_FILE}).`
        : "does not resolve to a page.";
      violations.push({ file, line: lineOf(text, index), message: `site link ${target} ${hint}` });
    }
  }
  return violations;
}

const root = resolveRoot(process.argv.slice(2));
const kinds = readKinds(readSource(root, KINDS_FILE));
const tools = readTools(readSources(root, TOOLS_DIR));
const files = markdownFiles(root);
const violations = [];

for (const relative of files) {
  const original = fs.readFileSync(path.join(root, relative), "utf8");
  for (const violation of factViolations(relative, original, kinds, tools)) {
    violations.push({ file: relative, ...violation });
  }
}

const links = linkViolations(root, files);
violations.push(...links.violations);
const citing = [...CITING_FILES.filter((file) => fs.existsSync(path.join(root, file))), ...files];
const cited = citationViolations(root, citing);
violations.push(...cited.violations);
violations.push(...(await sitePageViolations(root, tools)).map((violation) => ({ ...violation, site: true })));

if (violations.length > 0) {
  const seen = new Set();
  const sorted = violations
    .filter((violation) => {
      const key = `${violation.file}:${violation.line}:${violation.message}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => (left.file === right.file ? left.line - right.line : left.file.localeCompare(right.file)));
  for (const violation of sorted) {
    const advice =
      violation.advice ??
      (violation.site
        ? ""
        : ` Fix the doc from the source of truth (${KINDS_FILE} for kinds, ${TOOLS_DIR} for tools). Do not hardcode a count.`);
    console.error(`${violation.file}:${violation.line}: ${violation.message}${advice}`);
  }
  console.error(`check-docs: ${sorted.length} contradiction(s) in ${files.length} files`);
  process.exit(1);
}

console.log(
  `check-docs: ${links.links} relative links and ${cited.citations} cited paths and commands in ${citing.length} files agree with ${kinds.length} kinds and ${tools.length} tools`,
);
