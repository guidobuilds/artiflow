import { escapeAttribute, LOGO_MARK } from "./theme.ts";
import { iconSvg, type IconName } from "./icons.ts";
import { commentsPanel, shellCommentsClass } from "./panel.ts";
import {
  shellListsOf,
  type ShellAction,
  type ShellCell,
  type ShellFacts,
  type ShellLists,
  type ShellMenuRow,
  type ShellNavPopup,
  type ShellShortcutRow,
} from "./shell-cells.ts";

const present = (cells: readonly ShellCell[]): readonly ShellCell[] =>
  cells.filter((cell) => cell.type !== "action" || cell.value.control.kind !== "absent");

const trimmed = (cells: readonly ShellCell[]): readonly ShellCell[] => {
  const result: ShellCell[] = [];
  for (const cell of present(cells)) {
    if (cell.type === "separator") {
      const last = result[result.length - 1];
      if (last === undefined || last.type === "separator") continue;
    }
    result.push(cell);
  }
  while (result.length > 0 && result[result.length - 1]?.type === "separator") result.pop();
  return result;
};

const tipOf = (value: ShellAction): string => {
  const base = value.label + (value.shortcut === undefined ? "" : `\u2003${value.shortcut}`);
  return value.control.kind === "blocked" ? `${base}\n${value.control.reason}` : base;
};

const iconMarkup = (value: ShellAction): string => {
  const main = value.icon === undefined ? "" : iconSvg(value.icon, value.iconAlt === undefined ? "" : "i-main");
  const alt = value.iconAlt === undefined ? "" : iconSvg(value.iconAlt, "i-alt");
  return `${main}${alt}`;
};

const classesOf = (value: ShellAction, extra: readonly string[]): string =>
  ["vb", value.tone ?? "", value.className ?? "", ...extra].filter((name) => name !== "").join(" ");

const attrsOf = (value: ShellAction, extra: readonly string[]): string => {
  const attrs: string[] = [];
  if (value.pressed !== undefined) attrs.push(`aria-pressed="${value.pressed ? "true" : "false"}"`);
  if (value.attrs !== undefined)
    for (const [name, attribute] of Object.entries(value.attrs)) attrs.push(`${name}="${escapeAttribute(attribute)}"`);
  for (const attribute of extra) attrs.push(attribute);
  return attrs.length === 0 ? "" : ` ${attrs.join(" ")}`;
};

const labelAttributes = (value: ShellAction, hasText: boolean): string => {
  const aria = hasText ? "" : ` aria-label="${escapeAttribute(value.label)}"`;
  const tip = ` data-tip="${escapeAttribute(tipOf(value))}"`;
  return `${aria}${tip}`;
};

const actionMarkup = (value: ShellAction, extra: readonly string[] = []): string => {
  const text = value.text === undefined ? "" : `<span class="vtxt">${escapeAttribute(value.text)}</span>`;
  const chevron = value.chevron === true ? iconSvg("chev", "ch") : "";
  const content = `${iconMarkup(value)}${text}${chevron}`;
  const hasText = value.text !== undefined;
  const className = classesOf(value, extra);
  if (value.control.kind === "blocked")
    return `<button type="button" class="${className}" data-control="${escapeAttribute(value.id)}" aria-disabled="true"${labelAttributes(value, hasText)}${attrsOf(value, [])}>${content}</button>`;
  if (value.href !== undefined)
    return `<a class="${className}" href="${escapeAttribute(value.href)}" data-control="${escapeAttribute(value.id)}"${labelAttributes(value, hasText)}${attrsOf(value, [])}>${content}</a>`;
  const action = value.action === undefined ? "" : ` data-action="${escapeAttribute(value.action)}"`;
  const labelAlt =
    value.labelAlt === undefined
      ? ""
      : ` data-label="${escapeAttribute(value.label)}" data-label-alt="${escapeAttribute(value.labelAlt)}"`;
  return `<button type="button" class="${className}" data-control="${escapeAttribute(value.id)}"${action}${labelAlt}${labelAttributes(value, hasText)}${attrsOf(value, [])}>${content}</button>`;
};

export const renderCells = (cells: readonly ShellCell[]): string =>
  trimmed(cells)
    .map((cell) => {
      if (cell.type === "separator")
        return `<span class="vsep${cell.className === undefined ? "" : ` ${cell.className}`}"></span>`;
      if (cell.type === "text") return `<span class="vnum">${escapeAttribute(cell.text)}</span>`;
      if (cell.type === "fact")
        return `<span class="vfact" data-version="${escapeAttribute(cell.value)}">${escapeAttribute(cell.text)}</span>`;
      return actionMarkup(cell.value);
    })
    .join("");

const menuMarkup = (rows: readonly ShellMenuRow[]): string =>
  `<div class="vpop" data-popup="menu" role="menu" aria-label="Menu" hidden>${rows
    .map(
      (row) =>
        `<button type="button" class="vmi" role="menuitem" data-action="${escapeAttribute(row.action)}">${iconSvg(row.icon)}<span>${escapeAttribute(row.label)}</span>${row.keys === undefined ? "" : `<kbd>${escapeAttribute(row.keys)}</kbd>`}</button>`,
    )
    .join("")}</div>`;

const closeButton = (label: string): string =>
  `<button type="button" class="vb vl" data-action="close-popup" aria-label="${escapeAttribute(label)}" data-tip="${escapeAttribute(`${label}\u2003Esc`)}">${iconSvg("x")}</button>`;

const statusMarkup = (): string =>
  `<div class="vpop pad" data-popup="status" role="dialog" aria-label="You can view" hidden>
<div class="vpop-head"><h2>You can view</h2><span class="sp"></span>${closeButton("Close")}</div>
<p class="vmut">To comment or edit, sign in.</p></div>`;

const shortcutsMarkup = (rows: readonly ShellShortcutRow[]): string =>
  `<div class="vpop pad" data-popup="shortcuts" role="dialog" aria-label="Shortcuts" hidden>
<div class="vpop-head"><h2>Shortcuts</h2><span class="sp"></span>${closeButton("Close")}</div>
${rows
  .map(
    (row) =>
      `<div class="vrow"><span>${escapeAttribute(row.label)}</span><span class="sp"></span><span class="vmut">${escapeAttribute(row.keys)}</span></div>`,
  )
  .join("\n")}
</div>`;

const navItemIcon = (popup: ShellNavPopup): IconName => (popup.label === "Slides" ? "rect" : "artboard");

const navMarkup = (popup: ShellNavPopup | null): string =>
  popup === null
    ? ""
    : `<div class="vnav" data-popup="nav" role="dialog" aria-label="${escapeAttribute(popup.label)}" hidden>${popup.items
        .map(
          (item) =>
            `<a class="vmi" href="${escapeAttribute(item.href)}"${item.current ? ' aria-current="page"' : ""}>${iconSvg(navItemIcon(popup))}<span>${escapeAttribute(item.label)}</span></a>`,
        )
        .join("")}</div>`;

const toolsMarkup = (lists: ShellLists): string => {
  const normal = trimmed(lists.tools);
  const play = trimmed(lists.playTools);
  const normalHtml =
    normal.length === 0
      ? ""
      : `<div class="vtools" data-tools="normal" role="toolbar" aria-label="Tools">${renderCells(lists.tools)}</div>`;
  const playHtml =
    play.length === 0
      ? ""
      : `<div class="vtools play" data-tools="play" role="toolbar" aria-label="Play tools">${renderCells(lists.playTools)}</div>`;
  return `${normalHtml}\n${playHtml}`;
};

const dockLabel = (lists: ShellLists): string => {
  if (lists.nav !== null) return lists.nav.label;
  return "Tools";
};

const docksMarkup = (lists: ShellLists): string => {
  if (lists.playing) return "";
  const left = trimmed(lists.dockLeft);
  const right = trimmed(lists.dockRight);
  const leftHtml =
    left.length === 0
      ? ""
      : `<div class="vdock l" role="toolbar" aria-label="${dockLabel(lists)}">${renderCells(lists.dockLeft)}</div>`;
  const rightHtml =
    right.length === 0
      ? ""
      : `<div class="vdock r" role="toolbar" aria-label="Zoom">${renderCells(lists.dockRight)}</div>`;
  return `${leftHtml}\n${rightHtml}`;
};

export type PublicShellInput = {
  readonly facts: ShellFacts;
  readonly content: string;
};

export function publicShell(input: PublicShellInput): string {
  const facts = input.facts;
  const lists = shellListsOf(facts);
  const comments = facts.comments;
  const rootClasses = ["docshell", shellCommentsClass(comments).trim(), lists.playing ? "play" : ""]
    .filter((name) => name !== "")
    .join(" ");
  return `<div class="${rootClasses}" id="docshell" data-kind="${escapeAttribute(facts.kind)}" data-scene="${lists.scene ? "true" : "false"}">
<header class="vbar">
<div class="vgrp l"><span class="vlogo">${LOGO_MARK}<span>artiflow</span></span>${renderCells(lists.left)}</div>
<div class="vgrp r">${renderCells(lists.right)}</div>
</header>
<main class="vstage" id="vstage">${input.content}</main>
${toolsMarkup(lists)}
${docksMarkup(lists)}
${commentsPanel(comments)}
${menuMarkup(lists.menu)}
${statusMarkup()}
${shortcutsMarkup(lists.shortcuts)}
${navMarkup(lists.nav)}
<button type="button" class="vveil" tabindex="-1" aria-label="Dismiss" data-action="dismiss" hidden></button>
<div class="vtoast" role="status" hidden>${iconSvg("check")}<span data-toast-text></span></div>
</div>`;
}
