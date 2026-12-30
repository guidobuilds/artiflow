import { interiorPathIdOf, interiorPathOf } from "@artiflow/domain/interior-protocol";

export type ElementFate = "kept" | "removed" | "unsure";

export type ArtboardNode = { readonly tag: string; readonly mark: string; readonly children: readonly ArtboardNode[] };

export type ArtboardContent = string | ArtboardNode;

export const createArtboardNodes = () => {
  const marks = new Map<string, string>();
  return (
    tag: string,
    attributes: readonly (readonly [name: string, value: string])[],
    content: readonly ArtboardContent[],
  ): ArtboardNode => {
    const shown = attributes
      .filter(([name]) => name !== "style")
      .map(([name, value]) => `${name}=${value}`)
      .sort();
    const parts = content.flatMap((entry): (string | string[])[] => {
      if (typeof entry !== "string") return [[entry.mark]];
      const text = entry.replace(/\s+/g, " ").trim();
      return text === "" ? [] : [text];
    });
    const key = JSON.stringify([tag, shown, parts]);
    const mark = marks.get(key) ?? String(marks.size);
    marks.set(key, mark);
    return { tag, mark, children: content.filter((entry) => typeof entry !== "string") };
  };
};

const UNSHOWN: ReadonlySet<string> = new Set(["script", "style", "link", "meta", "template"]);
const MAX_COMPARISONS = 250_000;

type Child = { readonly index: number; readonly node: ArtboardNode };

const shownOf = (node: ArtboardNode): Child[] =>
  node.children.flatMap((child, index) => (UNSHOWN.has(child.tag) ? [] : [{ index, node: child }]));

const nodeAt = (root: ArtboardNode, path: readonly number[]): ArtboardNode | null => {
  let node: ArtboardNode | undefined = root;
  for (const index of path) node = node?.children[index];
  return node ?? null;
};

const copiesOf = (nodes: readonly Child[], mark: string): number =>
  nodes.filter((entry) => entry.node.mark === mark).length;

const matchesOf = (before: readonly Child[], after: readonly Child[]): number[] | null => {
  if (before.length * after.length > MAX_COMPARISONS) return null;
  const same = (left: number, right: number) => before[left]?.node.mark === after[right]?.node.mark;
  const longest = Array.from({ length: before.length + 1 }, () => after.map(() => 0).concat(0));
  const at = (left: number, right: number) => longest[left]?.[right] ?? 0;
  for (let left = before.length - 1; left >= 0; left -= 1)
    for (let right = after.length - 1; right >= 0; right -= 1)
      longest[left]![right] = same(left, right)
        ? at(left + 1, right + 1) + 1
        : Math.max(at(left + 1, right), at(left, right + 1));
  const matches = before.map(() => -1);
  let left = 0;
  let right = 0;
  while (left < before.length && right < after.length) {
    if (same(left, right)) {
      matches[left] = right;
      left += 1;
      right += 1;
    } else if (at(left + 1, right) >= at(left, right + 1)) left += 1;
    else right += 1;
  }
  return matches;
};

const explainedBy = (found: readonly Child[], others: readonly Child[], tag: string): boolean => {
  const left = others.map((entry) => entry.node.tag);
  return found.every((entry) => {
    const place = left.indexOf(entry.node.tag);
    if (entry.node.tag === tag || place === -1) return false;
    left.splice(place, 1);
    return true;
  });
};

type Gap = { readonly first: number; readonly lost: readonly Child[]; readonly found: readonly Child[] };

const gapAt = (before: readonly Child[], after: readonly Child[], matches: readonly number[], at: number): Gap => {
  let first = at;
  while (first > 0 && matches[first - 1] === -1) first -= 1;
  let end = at;
  while (end < before.length && matches[end] === -1) end += 1;
  return {
    first,
    lost: before.slice(first, end),
    found: after.slice((matches[first - 1] ?? -1) + 1, matches[end] ?? after.length),
  };
};

const changedInPlace = ({ lost, found }: Gap): boolean =>
  lost.length === found.length && lost.every((entry, place) => entry.node.tag === found[place]?.node.tag);

const sharedTagsInOrder = ({ lost, found }: Gap): boolean => {
  const limits = new Map<string, number>();
  for (const entry of lost) limits.set(entry.node.tag, (limits.get(entry.node.tag) ?? 0) + 1);
  for (const [tag, count] of limits) {
    const shared = Math.min(count, found.filter((entry) => entry.node.tag === tag).length);
    limits.set(tag, shared);
  }
  const pick = (entries: readonly Child[]): string[] => {
    const left = new Map(limits);
    const tags: string[] = [];
    for (const entry of entries) {
      const count = left.get(entry.node.tag) ?? 0;
      if (count <= 0) continue;
      tags.push(entry.node.tag);
      left.set(entry.node.tag, count - 1);
    }
    return tags;
  };
  const left = pick(lost);
  const right = pick(found);
  return left.length === right.length && left.every((tag, place) => tag === right[place]);
};

const holdsTag = (node: ArtboardNode, tag: string): boolean =>
  node.tag === tag || node.children.some((child) => holdsTag(child, tag));

const mayHaveMoved = (from: ArtboardNode, to: ArtboardNode, element: ArtboardNode): boolean => {
  if (from.mark === to.mark) return false;
  if (to.mark === element.mark) return true;
  const before = shownOf(from);
  const after = shownOf(to);
  const matches = matchesOf(before, after);
  if (matches === null) return true;
  for (let at = 0; at <= before.length; at += 1) {
    const gap = gapAt(before, after, matches, at);
    const moved = changedInPlace(gap)
      ? gap.lost.some((entry, place) => mayHaveMoved(entry.node, (gap.found[place] as Child).node, element))
      : gap.found.some((entry) => holdsTag(entry.node, element.tag));
    if (moved) return true;
    at = gap.first + gap.lost.length;
  }
  return false;
};

const onlyDeleted = (base: ArtboardNode, now: ArtboardNode, path: readonly number[]): boolean => {
  let from = base;
  let to = now;
  for (const index of path) {
    const before = shownOf(from);
    const after = shownOf(to);
    const at = before.findIndex((entry) => entry.index === index);
    const target = before[at];
    if (target === undefined) return false;
    const others = before.filter((entry) => entry !== target);
    if (after.length === others.length)
      return (
        copiesOf(before, target.node.mark) === 1 &&
        others.every((entry, place) => entry.node.mark === after[place]?.node.mark)
      );
    const next = after[at];
    const rest = after.filter((entry) => entry !== next);
    if (next === undefined || next.node.tag !== target.node.tag || rest.length !== others.length) return false;
    if (others.some((entry, place) => entry.node.mark !== rest[place]?.node.mark)) return false;
    from = target.node;
    to = next.node;
  }
  return false;
};

export const elementFateOf = (base: ArtboardNode, now: ArtboardNode, nodeId: string): ElementFate => {
  const path = interiorPathOf(nodeId);
  const element = path === null ? null : nodeAt(base, path);
  if (path === null || element === null) return "unsure";
  if (onlyDeleted(base, now, path)) return "removed";
  let from = base;
  let to = now;
  for (const index of path) {
    const before = shownOf(from);
    const after = shownOf(to);
    const at = before.findIndex((entry) => entry.index === index);
    const target = before[at];
    const matches = matchesOf(before, after);
    if (target === undefined || matches === null) return "unsure";
    const copies = copiesOf(before, target.node.mark);
    if (matches[at] !== -1) return copiesOf(after, target.node.mark) < copies ? "unsure" : "kept";
    const gap = gapAt(before, after, matches, at);
    if (changedInPlace(gap)) {
      from = target.node;
      to = (gap.found[at - gap.first] as Child).node;
      continue;
    }
    const others = gap.lost.filter((entry) => entry !== target);
    if (copies > 1 || !explainedBy(gap.found, others, target.node.tag)) return "unsure";
    return mayHaveMoved(base, now, element) ? "unsure" : "removed";
  }
  return "kept";
};

export const newNodeIdOf = (base: ArtboardNode, now: ArtboardNode, nodeId: string): string | null => {
  const path = interiorPathOf(nodeId);
  const element = path === null ? null : nodeAt(base, path);
  if (path === null || element === null) return null;
  const nextPath: number[] = [];
  let from = base;
  let to = now;
  for (const index of path) {
    const before = shownOf(from);
    const after = shownOf(to);
    const at = before.findIndex((entry) => entry.index === index);
    const target = before[at];
    if (target === undefined) return null;
    let next: Child | null = null;
    if (copiesOf(before, target.node.mark) === 1 && copiesOf(after, target.node.mark) === 1) {
      next = after.find((entry) => entry.node.mark === target.node.mark) ?? null;
    } else if (
      before.length === after.length &&
      before.every((entry, place) => entry.node.mark === after[place]?.node.mark)
    ) {
      next = after[at] ?? null;
    } else {
      const matches = matchesOf(before, after);
      if (matches === null || matches[at] !== -1) return null;
      const gap = gapAt(before, after, matches, at);
      const tag = target.node.tag;
      const lost = gap.lost.filter((entry) => entry.node.tag === tag);
      const found = gap.found.filter((entry) => entry.node.tag === tag);
      if (lost.length !== 1 || found.length !== 1) return null;
      if (!changedInPlace(gap) && !sharedTagsInOrder(gap)) return null;
      next = found[0] ?? null;
    }
    if (next === null) return null;
    nextPath.push(next.index);
    from = target.node;
    to = next.node;
  }
  return interiorPathIdOf(nextPath);
};
