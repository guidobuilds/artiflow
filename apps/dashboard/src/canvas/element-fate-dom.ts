import { createArtboardNodes, elementFateOf, type ArtboardNode, type ElementFate } from "./element-fate.ts";

const MAX_ELEMENTS = 20_000;

export const elementFateIn = (baseHtml: string, nowHtml: string, nodeId: string): ElementFate => {
  if (baseHtml === nowHtml) return "kept";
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
  if (base === undefined || now === undefined) return "unsure";
  if (base.getElementsByTagName("*").length + now.getElementsByTagName("*").length > MAX_ELEMENTS) return "unsure";
  return elementFateOf(read(base.documentElement), read(now.documentElement), nodeId);
};
