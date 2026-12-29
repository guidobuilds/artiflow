export type CommentAnchorPosition = { top: number | null; number: number };

export type OrderedCommentThreads<T> = { located: T[]; unplaced: T[] };

type Orderable = { id: string; resolvedAt: string | null };

export function orderCommentThreads<T extends Orderable>(
  threads: readonly T[],
  positions: Readonly<Record<string, CommentAnchorPosition>>,
  showResolved: boolean,
): OrderedCommentThreads<T> {
  const visible = threads
    .map((thread, index) => ({ thread, index }))
    .filter(({ thread }) => showResolved || thread.resolvedAt === null);
  const located: { thread: T; index: number; top: number; number: number }[] = [];
  const unplaced: { thread: T; index: number; number: number }[] = [];
  for (const entry of visible) {
    const position = positions[entry.thread.id];
    if (position !== undefined && position.top !== null) {
      located.push({ ...entry, top: position.top, number: position.number });
    } else {
      unplaced.push({ ...entry, number: position?.number ?? entry.index + 1 });
    }
  }
  located.sort((a, b) => a.top - b.top || a.number - b.number || a.index - b.index);
  unplaced.sort((a, b) => a.number - b.number || a.index - b.index);
  return {
    located: located.map((entry) => entry.thread),
    unplaced: unplaced.map((entry) => entry.thread),
  };
}

export function defaultActiveCommentId<T extends Orderable>(
  ordered: OrderedCommentThreads<T>,
  activeId: string | null,
): string | null {
  const all = [...ordered.located, ...ordered.unplaced];
  if (activeId !== null && all.some((thread) => thread.id === activeId)) return activeId;
  return all.find((thread) => thread.resolvedAt === null)?.id ?? null;
}

export function listCommentThreads<T extends Orderable>(
  threads: readonly T[],
  positions: Readonly<Record<string, CommentAnchorPosition>>,
  showResolved: boolean,
): T[] {
  const { located, unplaced } = orderCommentThreads(threads, positions, showResolved);
  const all = [...located, ...unplaced];
  return [...all.filter((thread) => thread.resolvedAt === null), ...all.filter((thread) => thread.resolvedAt !== null)];
}

export function threadAfter<T extends Orderable>(threads: readonly T[], id: string): T | null {
  const index = threads.findIndex((thread) => thread.id === id);
  if (index < 0) return null;
  const open = (thread: T) => thread.resolvedAt === null;
  return threads.slice(index + 1).find(open) ?? threads.slice(0, index).reverse().find(open) ?? null;
}
