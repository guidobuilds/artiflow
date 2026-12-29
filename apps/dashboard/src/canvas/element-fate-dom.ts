import { elementFateOf, type ArtboardNode, type ElementFate } from "./element-fate.ts";

const nodeOf = (element: Element): ArtboardNode => {
  const children = [...element.children].map(nodeOf);
  const attributes = [...element.attributes]
    .filter((entry) => entry.name !== "style")
    .map((entry) => `${entry.name}=${entry.value}`)
    .sort();
  let place = 0;
  const content = [...element.childNodes].map((child) => {
    if (child.nodeType === 1) return children[place++]?.mark ?? "";
    return child.nodeType === 3 ? (child.textContent ?? "").replace(/\s+/g, " ").trim() : "";
  });
  const tag = element.tagName.toLowerCase();
  return { tag, mark: JSON.stringify([tag, attributes, content.filter((entry) => entry !== "")]), children };
};

export const elementFateIn = (baseHtml: string, nowHtml: string, nodeId: string): ElementFate => {
  if (baseHtml === nowHtml) return "kept";
  const rootOf = (html: string) => nodeOf(new DOMParser().parseFromString(html, "text/html").documentElement);
  return elementFateOf(rootOf(baseHtml), rootOf(nowHtml), nodeId);
};
