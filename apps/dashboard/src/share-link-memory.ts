const PREFIX = "artiflow:public-link-url:";

type SessionStore = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

const keyOf = (artifactId: string, linkId: string): string => `${PREFIX}${artifactId}:${linkId}`;

const storage = (): SessionStore | null => {
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { sessionStorage?: SessionStore }).sessionStorage ?? null;
  } catch {
    return null;
  }
};

export const rememberRevealedLinkUrl = (artifactId: string, linkId: string, url: string): void => {
  const store = storage();
  if (store === null) return;
  try {
    store.setItem(keyOf(artifactId, linkId), url);
  } catch {
    // The address is still copied in the open dialog even when storage is unavailable.
  }
};

export const revealedLinkUrlOf = (artifactId: string, linkId: string): string | null => {
  const store = storage();
  if (store === null) return null;
  try {
    const url = store.getItem(keyOf(artifactId, linkId));
    return url === null || url === "" ? null : url;
  } catch {
    return null;
  }
};

export const forgetRevealedLinkUrl = (artifactId: string, linkId: string): void => {
  const store = storage();
  if (store === null) return;
  try {
    store.removeItem(keyOf(artifactId, linkId));
  } catch {
    // Nothing to clear when storage is unavailable.
  }
};
