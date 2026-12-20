export const mcpOnlyOpen = "<!-- harness:mcp-only -->";
export const mcpOnlyClose = "<!-- /harness -->";

const toolNameSource = "\\b(?:artifact|document|asset)_[a-z][a-z0-9_]*\\b";

const bareToolNames = [
  "scene_outline",
  "scene_read",
  "scene_apply",
  "scene_system",
  "document_apply",
  "document_v2_read",
  "document_v2_apply",
] as const;

export const harnessForbidden = [
  { pattern: /\bMCP\b/, label: "MCP" },
  { pattern: /ui:\/\//, label: "an MCP Apps resource" },
  { pattern: /staged upload/i, label: "the staged upload flow" },
  { pattern: /\b(?:artifact|document|asset)_\*/, label: "a wildcard tool name from another harness" },
  { pattern: new RegExp(toolNameSource), label: "a tool name from another harness" },
];

export function toolNameMap(nativeNames: readonly string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const name of nativeNames) map[`artifact_${name}`] = `artiflow_${name}`;
  for (const name of bareToolNames) if (nativeNames.includes(name)) map[name] = `artiflow_${name}`;
  return map;
}

export function dropMcpOnly(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf(mcpOnlyOpen, from);
    if (open < 0) return out + text.slice(from);
    const close = text.indexOf(mcpOnlyClose, open + mcpOnlyOpen.length);
    if (close < 0) throw new Error(`unclosed ${mcpOnlyOpen} marker`);
    out += text.slice(from, open);
    from = close + mcpOnlyClose.length;
  }
}

export function renameTools(text: string, map: Record<string, string>): string {
  let out = text.replace(/\bartifact_\*/g, "artiflow_*");
  for (const from of Object.keys(map).sort((left, right) => right.length - left.length)) {
    const to = map[from];
    if (to === undefined) continue;
    out = out.replace(new RegExp(`\\b${from}\\b`, "g"), to);
  }
  return out;
}

export function normalizeText(text: string): string {
  const lines = text.split("\n").map((line) => line.replace(/[ \t]+$/, ""));
  return (
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}

function isBlankRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.includes("-")) return false;
  return trimmed
    .slice(1, -1)
    .split("|")
    .every((cell) => cell.trim().length === 0);
}

function dropEmptyTableRows(text: string): string {
  return text
    .split("\n")
    .filter((line) => !isBlankRow(line))
    .join("\n");
}

export function adaptHarnessText(text: string, map: Record<string, string>): string {
  return normalizeText(dropEmptyTableRows(renameTools(dropMcpOnly(text), map)));
}

export function harnessViolations(text: string): string[] {
  return harnessForbidden.filter((rule) => rule.pattern.test(text)).map((rule) => rule.label);
}

export function harnessToolNames(text: string): string[] {
  return [...new Set(text.match(new RegExp(toolNameSource, "g")) ?? [])];
}
