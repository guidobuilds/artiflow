const HASH_PATTERN = /^#c-([A-Za-z0-9_.~%-]{1,128})$/;

export function parseThreadHash(hash: string): string | null {
  const match = HASH_PATTERN.exec(hash);
  if (match === null) return null;
  try {
    const id = decodeURIComponent(match[1]!);
    return id === "" ? null : id;
  } catch {
    return null;
  }
}

const encodeHashId = (id: string): string =>
  encodeURIComponent(id).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export const formatThreadHash = (id: string): string => `#c-${encodeHashId(id)}`;

export const revealCommentsForHash = (storedVisible: boolean, hash: string): boolean =>
  storedVisible || parseThreadHash(hash) !== null;

export function threadHashUrl(href: string, id: string | null): string {
  const hashAt = href.indexOf("#");
  const base = hashAt < 0 ? href : href.slice(0, hashAt);
  const current = hashAt < 0 ? "" : href.slice(hashAt);
  if (id === null) return parseThreadHash(current) === null ? href : base;
  return `${base}${formatThreadHash(id)}`;
}

export function resolveDeepLink(hash: string, knownIds: Iterable<string>): string | null {
  const id = parseThreadHash(hash);
  if (id === null) return null;
  for (const known of knownIds) if (known === id) return id;
  return null;
}
