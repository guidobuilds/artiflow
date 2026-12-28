function fnv1a(text: string, basis: number): number {
  let hash = basis >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export const contentHash = (text: string): string =>
  `${fnv1a(text, 0x811c9dc5).toString(16).padStart(8, "0")}${fnv1a(text, 0x9e3779b9).toString(16).padStart(8, "0")}`;
