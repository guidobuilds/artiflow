export type ShareAccessChange = { artifactId: string; userId: string };

const listeners = new Set<(event: ShareAccessChange) => void>();

export function onShareAccessChanged(listener: (event: ShareAccessChange) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function announceShareAccessChanged(event: ShareAccessChange): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch (error) {
      console.error(
        `[sharing] access change listener failed: ${error instanceof Error ? error.name : "unknown error"}`,
      );
    }
  }
}
