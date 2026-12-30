import {
  createArtboardNodes,
  elementFateOf,
  newNodeIdOf,
  type ArtboardNode,
  type ElementFate,
} from "./element-fate.ts";

const MAX_ELEMENTS = 20_000;

const artboardsIn = (baseHtml: string, nowHtml: string): readonly [ArtboardNode, ArtboardNode] | null => {
  const nodeOf = createArtboardNodes();
  const read = (element: Element): ArtboardNode =>
    nodeOf(
      element.tagName.toLowerCase(),
      [...element.attributes].map((entry) => [entry.name, entry.value] as const),
      [...element.childNodes].flatMap((child): (string | ArtboardNode)[] =>
        child instanceof Element ? [read(child)] : child.nodeType === 3 ? [child.textContent ?? ""] : [],
      ),
    );
  const [base, now] = [baseHtml, nowHtml].map((html) => new DOMParser().parseFromString(html, "text/html"));
  if (base === undefined || now === undefined) return null;
  if (base.getElementsByTagName("*").length + now.getElementsByTagName("*").length > MAX_ELEMENTS) return null;
  return [read(base.documentElement), read(now.documentElement)];
};

export const elementFateIn = (baseHtml: string, nowHtml: string, nodeId: string): ElementFate => {
  if (baseHtml === nowHtml) return "kept";
  const pair = artboardsIn(baseHtml, nowHtml);
  if (pair === null) return "unsure";
  return elementFateOf(pair[0], pair[1], nodeId);
};

export const newNodeIdIn = (baseHtml: string, nowHtml: string, nodeId: string): string | null => {
  if (baseHtml === nowHtml) return nodeId;
  const pair = artboardsIn(baseHtml, nowHtml);
  if (pair === null) return null;
  return newNodeIdOf(pair[0], pair[1], nodeId);
};
