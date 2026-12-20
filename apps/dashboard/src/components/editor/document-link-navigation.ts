import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";

import { followDocumentLink, linkAtSelection, linkClickDestination, linkKeyDestination } from "./link-navigation.ts";

export type DocumentLinkNavigationOptions = {
  editable: () => boolean;
  onCommentMarkerClick?: (commentId: string) => void;
};

const linkNavigationKey = new PluginKey("documentLinkNavigation");

const anchorOf = (target: EventTarget | null, view: { dom: HTMLElement }): HTMLAnchorElement | null => {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if (!view.dom.contains(anchor)) return null;
  return anchor;
};

const commentIdOf = (target: EventTarget | null): string | null => {
  if (!(target instanceof Element)) return null;
  return target.closest("[data-comment-id]")?.getAttribute("data-comment-id") ?? null;
};

const plainEnter = (event: KeyboardEvent): boolean =>
  event.key === "Enter" && !event.isComposing && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;

export const documentLinkNavigation = (options: DocumentLinkNavigationOptions) =>
  Extension.create({
    name: "documentLinkNavigation",
    priority: 1200,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: linkNavigationKey,
          props: {
            handleClick: (view, pos, event) => {
              if (event.button !== 0) return false;
              const anchor = anchorOf(event.target, view);
              if (anchor === null) return false;
              const href = anchor.getAttribute("href") ?? "";
              if (href === "") return false;
              const editing = options.editable();
              const commentId = commentIdOf(event.target);
              if (commentId !== null && !(event.metaKey || event.ctrlKey)) {
                options.onCommentMarkerClick?.(commentId);
                if (editing) {
                  try {
                    const selection = TextSelection.near(view.state.doc.resolve(pos));
                    view.dispatch(view.state.tr.setSelection(selection));
                  } catch {
                    return true;
                  }
                }
                return true;
              }
              const decision = linkClickDestination({
                href,
                editing,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
              });
              if (decision === "unsafe") return true;
              if (decision === "open") {
                followDocumentLink(view, href);
                return true;
              }
              try {
                const selection = TextSelection.near(view.state.doc.resolve(pos));
                view.dispatch(view.state.tr.setSelection(selection));
              } catch {
                return true;
              }
              view.dom.focus({ preventScroll: true });
              return true;
            },
            handleDOMEvents: {
              click: (view, event) => {
                if (event.button !== 0) return false;
                if (anchorOf(event.target, view) === null) return false;
                const editing = options.editable();
                const deliberate = event.metaKey || event.ctrlKey;
                const marker = commentIdOf(event.target) !== null;
                if (editing && !deliberate && !marker) return false;
                event.preventDefault();
                return true;
              },
              keydown: (view, event) => {
                if (!plainEnter(event)) return false;
                const editing = options.editable();
                if (editing) return false;
                const focused = anchorOf(event.target, view);
                const markerId = commentIdOf(event.target);
                if (focused !== null && markerId !== null && options.onCommentMarkerClick !== undefined) {
                  event.preventDefault();
                  options.onCommentMarkerClick(markerId);
                  return true;
                }
                const href = focused?.getAttribute("href") ?? linkAtSelection(view.state)?.href ?? "";
                if (href === "" || linkKeyDestination(href, editing) !== "open") return false;
                if (focused === null && linkAtSelection(view.state) !== null) {
                  try {
                    const at = view.domAtPos(view.state.selection.from);
                    const element = at.node instanceof Element ? at.node : at.node.parentElement;
                    const selectionMarker =
                      element?.closest("[data-comment-id]")?.getAttribute("data-comment-id") ?? null;
                    if (selectionMarker !== null) {
                      if (options.onCommentMarkerClick !== undefined) {
                        event.preventDefault();
                        options.onCommentMarkerClick(selectionMarker);
                        return true;
                      }
                      return false;
                    }
                  } catch {
                    return false;
                  }
                }
                event.preventDefault();
                followDocumentLink(view, href);
                return true;
              },
            },
          },
        }),
      ];
    },
  });
