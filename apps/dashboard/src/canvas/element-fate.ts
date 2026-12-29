import { interiorPathOf } from "@artiflow/domain/interior-protocol";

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

const copiesUnder = (root: ArtboardNode, mark: string): number =>
  root.children.reduce((total, child) => total + copiesUnder(child, mark), root.mark === mark ? 1 : 0);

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

export const elementFateOf = (base: ArtboardNode, now: ArtboardNode, nodeId: string): ElementFate => {
  const path = interiorPathOf(nodeId);
  const element = path === null ? null : nodeAt(base, path);
  if (path === null || element === null) return "unsure";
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
    let first = at;
    while (first > 0 && matches[first - 1] === -1) first -= 1;
    let last = at;
    while (last < before.length - 1 && matches[last + 1] === -1) last += 1;
    const lost = before.slice(first, last + 1);
    const found = after.slice((matches[first - 1] ?? -1) + 1, matches[last + 1] ?? after.length);
    if (lost.length === found.length && lost.every((entry, place) => entry.node.tag === found[place]?.node.tag)) {
      from = target.node;
      to = (found[at - first] as Child).node;
      continue;
    }
    const others = lost.filter((entry) => entry !== target);
    if (copies > 1 || !explainedBy(found, others, target.node.tag)) return "unsure";
    return copiesUnder(now, element.mark) < copiesUnder(base, element.mark) ? "removed" : "unsure";
  }
  return "kept";
};
