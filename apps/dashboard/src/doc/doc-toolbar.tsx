import {
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type Ref,
  type RefObject,
} from "react";

import { DropdownMenu, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu.tsx";
import type { ControlHint } from "@/components/ui/hint.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@/components/ui/toolbar.tsx";
import { STYLE_ITEMS, type InsertItemId } from "./doc-controls.ts";
import type { BlockActionKind } from "./doc-actions.ts";
import { TABLE_ACTION_ITEMS, type TableActionId } from "./doc-table-actions.ts";
import { DocInsertMenu } from "./doc-insert-menu.tsx";

export type DocActiveTools = {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  highlight: boolean;
  subscript: boolean;
  superscript: boolean;
  code: boolean;
  link: boolean;
  bulletList: boolean;
  orderedList: boolean;
  taskList: boolean;
  codeBlock: boolean;
};

export type DocToolbarProps = {
  activeTools: DocActiveTools | null;
  activeBlockLabel: string;
  disabledReason?: string;
  canUndo: boolean;
  canRedo: boolean;
  linkOpen: boolean;
  linkHint?: ControlHint;
  listsHint?: ControlHint;
  onUndo: () => void;
  onRedo: () => void;
  onConvert: (kind: BlockActionKind) => void;
  onCommand: (
    command: "bold" | "italic" | "underline" | "strike" | "highlight" | "subscript" | "superscript" | "code",
  ) => void;
  onLink: () => void;
  onIndent: (direction: -1 | 1) => void;
  onInsert: (kind: InsertItemId) => void;
  activeAlignment?: "left" | "center" | "right" | null;
  alignmentDisabledReason?: string;
  onAlign?: (alignment: "left" | "center" | "right") => void;
  onInsertImage?: () => void;
  tableCellActive?: boolean;
  tableActionDisabled?: (id: TableActionId) => string | undefined;
  onTableAction?: (id: TableActionId) => void;
  tablePanelOpen?: boolean;
  onToggleTableData?: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
  keepFocusOnPointerOpen?: boolean;
  linkButtonRef?: Ref<HTMLButtonElement>;
};

export function DocToolbar({
  activeTools,
  activeBlockLabel,
  disabledReason,
  canUndo,
  canRedo,
  linkOpen,
  linkHint,
  listsHint,
  onUndo,
  onRedo,
  onConvert,
  onCommand,
  onLink,
  onIndent,
  onInsert,
  returnFocus,
  keepFocusOnPointerOpen = false,
  linkButtonRef,
  activeAlignment = null,
  alignmentDisabledReason,
  onAlign,
  onInsertImage,
  tableCellActive = false,
  tableActionDisabled,
  onTableAction,
  tablePanelOpen = false,
  onToggleTableData,
}: DocToolbarProps) {
  const stop = (event: ReactMouseEvent): void => event.preventDefault();
  const alignIcon =
    activeAlignment === "center" ? "align-center" : activeAlignment === "right" ? "align-right" : "align-left";
  const scrollRef = useRef<HTMLDivElement>(null);
  const [toolbarNav, setToolbarNav] = useState({ left: false, right: false });
  const updateToolbarNav = (): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setToolbarNav((current) => (current.left === left && current.right === right ? current : { left, right }));
  };
  useEffect(() => {
    updateToolbarNav();
  });
  useEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const onChange = (): void => updateToolbarNav();
    const observer = new ResizeObserver(onChange);
    observer.observe(el);
    const mutations = new MutationObserver(onChange);
    mutations.observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
    el.addEventListener("scroll", onChange, { passive: true });
    window.addEventListener("resize", onChange);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      el.removeEventListener("scroll", onChange);
      window.removeEventListener("resize", onChange);
    };
  }, []);
  const scrollToolbar = (direction: -1 | 1): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const amount = Math.max(120, Math.round(el.clientWidth * 0.6));
    const reduced =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: direction * amount, behavior: reduced ? "auto" : "smooth" });
  };
  const keepToolbarControlVisible = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const el = scrollRef.current;
    if (target === null || el === null) return;
    const control = target.getBoundingClientRect();
    const viewport = el.getBoundingClientRect();
    if (control.left < viewport.left) el.scrollLeft -= viewport.left - control.left + 12;
    else if (control.right > viewport.right) el.scrollLeft += control.right - viewport.right + 12;
  };
  return (
    <Toolbar label="Formatting" className="doc-toolbar doc-toolbar-pill" onMouseDown={stop}>
      {toolbarNav.left ? (
        <button
          type="button"
          className="doc-toolbar-nav"
          aria-label="Show earlier formatting"
          onMouseDown={stop}
          onClick={() => scrollToolbar(-1)}
        >
          <Icon name="prev" className="size-4" />
        </button>
      ) : null}
      <div ref={scrollRef} className="doc-toolbar-scroll" onFocus={keepToolbarControlVisible}>
        <ToolbarButton
          label="Undo"
          icon="undo"
          shortcut="⌘Z"
          disabledReason={canUndo ? undefined : (disabledReason ?? "Nothing to undo")}
          onMouseDown={stop}
          onClick={onUndo}
        />
        <ToolbarButton
          label="Redo"
          icon="redo"
          shortcut="⇧⌘Z"
          disabledReason={canRedo ? undefined : (disabledReason ?? "Nothing to redo")}
          onMouseDown={stop}
          onClick={onRedo}
        />
        <ToolbarSeparator />
        <DropdownMenu
          label="Text style"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={<ToolbarButton label="Text style" text={activeBlockLabel} chevron disabledReason={disabledReason} />}
        >
          {STYLE_ITEMS.map((item) => (
            <DropdownMenuItem
              key={item.id}
              icon={item.icon}
              onSelect={() => {
                if (disabledReason === undefined) onConvert(item.id);
              }}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
        <ToolbarSeparator />
        <ToolbarButton
          label="Bold"
          icon="bold"
          shortcut="⌘B"
          pressed={activeTools?.bold === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("bold")}
        />
        <ToolbarButton
          label="Italic"
          icon="italic"
          shortcut="⌘I"
          pressed={activeTools?.italic === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("italic")}
        />
        <ToolbarButton
          label="Underline"
          icon="underline"
          shortcut="⌘U"
          pressed={activeTools?.underline === true}
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={() => onCommand("underline")}
        />
        <DropdownMenu
          label="More text formatting"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={<ToolbarButton label="More text formatting" icon="more" chevron disabledReason={disabledReason} />}
        >
          <DropdownMenuItem
            icon="strike"
            shortcut="⌘⇧S"
            disabledReason={disabledReason}
            onSelect={() => onCommand("strike")}
          >
            Strikethrough
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="highlight"
            shortcut="⌘⇧H"
            disabledReason={disabledReason}
            onSelect={() => onCommand("highlight")}
          >
            Highlight
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="subscript"
            shortcut="⌘⌥S"
            disabledReason={disabledReason}
            onSelect={() => onCommand("subscript")}
          >
            Subscript
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="superscript"
            shortcut="⌘⌥X"
            disabledReason={disabledReason}
            onSelect={() => onCommand("superscript")}
          >
            Superscript
          </DropdownMenuItem>
          <DropdownMenuItem
            icon="code"
            shortcut="⌘E"
            disabledReason={disabledReason}
            onSelect={() => onCommand("code")}
          >
            Inline code
          </DropdownMenuItem>
        </DropdownMenu>
        <ToolbarButton
          ref={linkButtonRef}
          label="Link"
          icon="link"
          shortcut="⌘K"
          pressed={linkOpen || activeTools?.link === true}
          hint={linkHint}
          data-doc-link-control="toolbar"
          disabledReason={disabledReason}
          onMouseDown={stop}
          onClick={onLink}
        />
        <ToolbarSeparator />
        <DropdownMenu
          label="Alignment"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={
            <ToolbarButton
              label="Alignment"
              icon={alignIcon}
              chevron
              disabledReason={alignmentDisabledReason ?? disabledReason}
            />
          }
        >
          {(
            [
              { id: "left", label: "Align left", icon: "align-left" },
              { id: "center", label: "Align center", icon: "align-center" },
              { id: "right", label: "Align right", icon: "align-right" },
            ] as const
          ).map((item) => (
            <DropdownMenuItem
              key={item.id}
              icon={item.icon}
              disabledReason={alignmentDisabledReason ?? disabledReason}
              onSelect={() => onAlign?.(item.id)}
            >
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenu>
        <DropdownMenu
          label="Lists and indentation"
          className="doc-scroll-menu"
          returnFocus={returnFocus}
          keepFocusOnPointerOpen={keepFocusOnPointerOpen}
          trigger={
            <ToolbarButton
              label="Lists and indentation"
              icon={activeTools?.taskList ? "check" : activeTools?.orderedList ? "numbers" : "list"}
              chevron
              hint={listsHint}
              data-doc-lists-control="toolbar"
              disabledReason={disabledReason}
            />
          }
        >
          <DropdownMenuItem icon="list" disabledReason={disabledReason} onSelect={() => onConvert("bulletList")}>
            Bullet list
          </DropdownMenuItem>
          <DropdownMenuItem icon="numbers" disabledReason={disabledReason} onSelect={() => onConvert("orderedList")}>
            Numbered list
          </DropdownMenuItem>
          <DropdownMenuItem icon="check" disabledReason={disabledReason} onSelect={() => onConvert("taskList")}>
            Task list
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem icon="right" disabledReason={disabledReason} onSelect={() => onIndent(1)}>
            Indent
          </DropdownMenuItem>
          <DropdownMenuItem icon="left" disabledReason={disabledReason} onSelect={() => onIndent(-1)}>
            Outdent
          </DropdownMenuItem>
        </DropdownMenu>
        {tableCellActive ? (
          <>
            <DropdownMenu
              label="Table"
              className="doc-scroll-menu"
              returnFocus={returnFocus}
              keepFocusOnPointerOpen={keepFocusOnPointerOpen}
              trigger={<ToolbarButton label="Table" icon="grid" chevron disabledReason={disabledReason} />}
            >
              {TABLE_ACTION_ITEMS.map((item) => (
                <DropdownMenuItem
                  key={item.id}
                  disabledReason={disabledReason ?? tableActionDisabled?.(item.id)}
                  onSelect={() => {
                    if (disabledReason !== undefined) return;
                    onTableAction?.(item.id);
                  }}
                >
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
            <ToolbarButton
              label="Table data"
              icon="sliders"
              pressed={tablePanelOpen}
              disabledReason={disabledReason}
              onMouseDown={stop}
              onClick={onToggleTableData}
            />
          </>
        ) : null}
        <div className="doc-toolbar-insert">
          <ToolbarButton
            label="Image"
            icon="image"
            disabledReason={disabledReason}
            onMouseDown={stop}
            onClick={() => onInsertImage?.()}
          />
          <DocInsertMenu disabledReason={disabledReason} onInsert={onInsert} onInsertImage={onInsertImage} />
        </div>
      </div>
      {toolbarNav.right ? (
        <button
          type="button"
          className="doc-toolbar-nav"
          aria-label="Show more formatting"
          onMouseDown={stop}
          onClick={() => scrollToolbar(1)}
        >
          <Icon name="right" className="size-4" />
        </button>
      ) : null}
    </Toolbar>
  );
}
