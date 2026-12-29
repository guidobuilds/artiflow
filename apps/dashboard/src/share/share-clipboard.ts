const CLIPBOARD_WAIT_MS = 1500;

export async function copyAddress(url: string): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (clipboard === undefined) return false;
  const written = clipboard.writeText(url).then(
    () => true,
    () => false,
  );
  const late = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), CLIPBOARD_WAIT_MS));
  return Promise.race([written, late]);
}
