export function toLines(text: string): string[] {
  return text.split("\n");
}

export function joinLines(lines: string[]): string {
  return lines.join("\n");
}

export function decodeMarkdownText(bytes: Uint8Array): { ok: true; text: string } | { ok: false; kind: "not_utf8" } {
  const text = Buffer.from(bytes).toString("utf8");
  if (!Buffer.from(text, "utf8").equals(Buffer.from(bytes))) return { ok: false, kind: "not_utf8" };
  return { ok: true, text };
}

