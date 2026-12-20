import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { Editor } from "@tiptap/core";
import { history } from "@tiptap/pm/history";

import { artifactControlsOf } from "@artiflow/domain/artifact-controls";
import { markdown, markdownExtensions } from "@artiflow/domain/markdown-doc";

import {
  documentEditorPhase,
  documentEffectiveEditing,
  documentIdleActive,
  documentPanelShown,
  readingNavigation,
} from "../../apps/dashboard/src/components/editor/document-reading.ts";
import { readingKeyAction, writingTarget } from "../../apps/dashboard/src/components/editor/document-keys.ts";
import { Autosave } from "../../apps/dashboard/src/editor-autosave.ts";
import { DISMISS_LEVEL, type DismissStack } from "../../apps/dashboard/src/components/ui/dismiss-stack.ts";

type Element = { type: unknown; props: Record<string, unknown>; key: string | number | null };
type HookCell = {
  value?: unknown;
  ready?: boolean;
  deps?: readonly unknown[];
  cleanup?: (() => void) | null;
  set?: (next: unknown) => void;
};

export type ShellHarness = {
  render: () => void;
  setProps: (props: Record<string, unknown>) => void;
  editor: () => Editor | null;
  scroller: () => Record<string, unknown> | null;
  autosave: () => Autosave | null;
  childKey: () => string | number | null;
  childProps: () => Record<string, unknown> | null;
  scrollerAttributes: () => { tabIndex?: unknown; ariaLabel?: unknown } | null;
  frameProps: () => Record<string, unknown> | null;
  navigations: () => Record<string, unknown>[];
  setReading: (reading: boolean) => void;
  unmount: () => void;
};

type Harness = ShellHarness & {
  tabId: string;
  currentReading: () => boolean;
  idleState: { idle: boolean } | undefined;
  dismissStack: DismissStack | undefined;
  onSave: (
    artifactId: string,
    text: string,
    revision: string | null,
    expectedSeq: number | undefined,
    tabId: string,
  ) => Promise<unknown>;
};

let current: Instance | null = null;
let activeInstance: Instance | null = null;

class Instance {
  cells: HookCell[] = [];
  index = 0;
  pending: { cell: HookCell; effect: () => void | (() => void) }[] = [];
  active = true;
  editor: Editor | null = null;
  scroller: Record<string, unknown> | null = null;
  scrollerRef: unknown = null;
  autosave: Autosave | null = null;
  scrollerAttributes: { tabIndex?: unknown; ariaLabel?: unknown } | null = null;
  frame: Record<string, unknown> | null = null;
  component: unknown;
  props: Record<string, unknown>;
  key: string | number | null;
  harness: Harness;
  constructor(component: unknown, props: Record<string, unknown>, key: string | number | null, harness: Harness) {
    this.component = component;
    this.props = props;
    this.key = key;
    this.harness = harness;
  }
  slot(): HookCell {
    const cell = this.cells[this.index] ?? (this.cells[this.index] = {});
    this.index += 1;
    return cell;
  }
  requestRender() {
    if (this.active) this.harness.render();
  }
  cleanup() {
    this.active = false;
    for (const cell of this.cells) {
      if (typeof cell.cleanup === "function") {
        const cleanup = cell.cleanup;
        cell.cleanup = null;
        cleanup();
      }
    }
  }
}

const sameDeps = (left: readonly unknown[] | undefined, right: readonly unknown[] | undefined): boolean =>
  left !== undefined &&
  right !== undefined &&
  left.length === right.length &&
  left.every((value, index) => Object.is(value, right[index]));

const hooks = {
  useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
    const instance = current;
    if (instance === null) throw new Error("hook outside render");
    const cell = instance.slot();
    if (cell.ready !== true) {
      cell.value = typeof initial === "function" ? (initial as () => T)() : initial;
      cell.set = (next: unknown) => {
        const value = typeof next === "function" ? (next as (previous: unknown) => unknown)(cell.value) : next;
        if (Object.is(value, cell.value)) return;
        cell.value = value;
        instance.requestRender();
      };
      cell.ready = true;
    }
    return [cell.value as T, cell.set as (next: T | ((previous: T) => T)) => void];
  },
  useRef<T>(initial: T): { current: T } {
    const instance = current;
    if (instance === null) throw new Error("hook outside render");
    const cell = instance.slot();
    if (cell.ready !== true) {
      cell.value = { current: initial };
      cell.ready = true;
    }
    return cell.value as { current: T };
  },
  useCallback<T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]): T {
    const instance = current;
    if (instance === null) throw new Error("hook outside render");
    const cell = instance.slot();
    if (cell.ready !== true || !sameDeps(cell.deps, deps)) {
      cell.value = callback;
      cell.deps = deps;
      cell.ready = true;
    }
    return cell.value as T;
  },
  useMemo<T>(compute: () => T, deps: readonly unknown[]): T {
    const instance = current;
    if (instance === null) throw new Error("hook outside render");
    const cell = instance.slot();
    if (cell.ready !== true || !sameDeps(cell.deps, deps)) {
      cell.value = compute();
      cell.deps = deps;
      cell.ready = true;
    }
    return cell.value as T;
  },
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
    const instance = current;
    if (instance === null) throw new Error("hook outside render");
    const cell = instance.slot();
    if (cell.ready === true && deps !== undefined && sameDeps(cell.deps, deps)) return;
    cell.deps = deps;
    cell.ready = true;
    instance.pending.push({ cell, effect });
  },
};

const jsx = (type: unknown, props: Record<string, unknown> | null, key?: string | number) => ({
  type,
  props: props ?? {},
  key: key ?? null,
});

const jsxRuntime = {
  jsx,
  jsxs: jsx,
  Fragment: Symbol("Fragment"),
};

const generic: unknown = new Proxy(function genericStub() {}, {
  get(_target, property) {
    if (property === "__esModule") return true;
    if (property === "default") return generic;
    if (property === "then") return undefined;
    if (property === Symbol.toPrimitive) return () => "";
    return generic;
  },
  apply() {
    return generic as never;
  },
  construct() {
    return generic as object;
  },
} as ProxyHandler<() => void>);

const genericModule: unknown = new Proxy(
  {},
  {
    get(_target, property) {
      if (property === "__esModule") return true;
      if (property === "default") return generic;
      if (property === "then") return undefined;
      return generic;
    },
  },
);

const placeholderComponent = () => null;

const ArtifactFrame = (_props: Record<string, unknown>) => null;

const stableCommentList = {
  list: { comments: [], canComment: true },
  status: "ready",
  canComment: true,
  refetch: () => Promise.resolve(),
};

const stableHistory = { versions: [], status: "ready" };
const stablePanel = { panel: null as string | null, open: () => {}, toggle: () => {}, close: () => {} };
const stableToast = { toast: () => {} };
const stableIdle = { idle: false, wake: () => {} };
const stableQueryClient = {
  invalidateQueries: () => Promise.resolve(),
  refetchQueries: () => Promise.resolve(),
  setQueryData: () => {},
  getQueryData: () => undefined,
};

const followState = (state: Record<string, unknown>) => ({ state, scrollTo: null });

const requireModule =
  (harness: Harness) =>
  (specifier: string): unknown => {
    if (specifier.startsWith("@/")) specifier = `./${specifier.slice(2)}`;
    if (specifier === "react") return { ...hooks, __esModule: true };
    if (specifier === "react/jsx-runtime") return jsxRuntime;
    if (specifier === "@artiflow/domain/artifact-controls") return { artifactControlsOf };
    if (specifier === "@artiflow/domain/markdown-doc") return { markdown, markdownExtensions };
    if (specifier === "@tiptap/react") {
      const useEditor = (config: Record<string, unknown>) => {
        const ref = hooks.useRef<Editor | null>(null);
        if (activeInstance !== null && activeInstance.editor === null) {
          const content = typeof config.content === "string" ? config.content : "";
          const editor = new Editor({
            element: null,
            extensions: markdownExtensions,
            content: markdown.parse(content),
            onUpdate: config.onUpdate as never,
            onSelectionUpdate: config.onSelectionUpdate as never,
          });
          editor.registerPlugin(history());
          ref.current = editor;
          activeInstance.editor = editor;
        }
        hooks.useEffect(
          () => () => {
            ref.current?.destroy();
          },
          [],
        );
        return ref.current;
      };
      return {
        EditorContent: placeholderComponent,
        BubbleMenu: placeholderComponent,
        useEditor,
        useEditorState: (input: { editor: Editor; selector: (context: { editor: Editor }) => unknown }) =>
          input.selector({ editor: input.editor }),
      };
    }
    if (specifier === "@tanstack/react-query") {
      return {
        useQueryClient: () => stableQueryClient,
        useQuery: () => ({
          data: undefined,
          dataUpdatedAt: 0,
          isPlaceholderData: false,
          refetch: () => Promise.resolve(),
        }),
        keepPreviousData: {},
      };
    }
    if (specifier === "@tanstack/react-router") {
      return {
        useSearch: (searchOptions?: { select?: (search: Record<string, unknown>) => unknown }) => {
          const search: Record<string, unknown> = { tab: harness.tabId };
          if (harness.currentReading()) search.view = "read";
          return typeof searchOptions?.select === "function" ? searchOptions.select(search) : search;
        },
        useNavigate: () => (next: Record<string, unknown>) => {
          harness.navigations().push(next);
          return Promise.resolve();
        },
      };
    }
    if (specifier === "./editor-autosave.ts") {
      class CapturedAutosave extends Autosave {
        constructor(...args: ConstructorParameters<typeof Autosave>) {
          super(...args);
          if (activeInstance !== null) activeInstance.autosave = this;
        }
      }
      return { Autosave: CapturedAutosave };
    }
    if (specifier === "./editor-api.ts") {
      return {
        saveDocument: harness.onSave,
        getDocument: () => Promise.resolve({ ok: false, code: "not_found" }),
        getArtifactDetail: () => Promise.resolve({ ok: false, code: "not_found" }),
        artifactRoleOf: () => "owner",
        isDocV2Document: () => false,
      };
    }
    if (specifier === "./doc-v2/doc-v2-editor-page.tsx") {
      return { DocV2EditorPage: placeholderComponent };
    }
    if (specifier === "./artifact-status.ts") {
      return {
        documentStatus: () => ({
          state: "saved",
          icon: "check",
          hot: false,
          title: "Saved and published",
          text: "",
          actions: [],
          opensItself: false,
        }),
      };
    }
    if (specifier === "./components/editor/document-reading.ts") {
      return {
        documentEditorPhase,
        documentEffectiveEditing,
        documentIdleActive,
        documentPanelShown,
        readingNavigation,
      };
    }
    if (specifier === "./components/editor/document-keys.ts") return { readingKeyAction, writingTarget };
    if (specifier === "./components/ui/dismiss-stack.ts") return { DISMISS_LEVEL };
    if (specifier === "./components/ui/use-dismiss-layer.ts") {
      const stack = harness.dismissStack;
      if (stack === undefined) return { useDismissLayer: () => {} };
      return {
        useDismissLayer: (open: boolean, close: () => void, level: number) => {
          const latest = hooks.useRef(close);
          hooks.useEffect(() => {
            latest.current = close;
          }, [close]);
          hooks.useEffect(() => {
            if (!open) return;
            return stack.register(level, () => latest.current());
          }, [open, level]);
        },
      };
    }
    if (specifier === "./components/chrome/use-idle-bars.ts")
      return { useIdleBars: () => harness.idleState ?? stableIdle };
    if (specifier === "./components/chrome/use-artifact-panel.ts") {
      return { useArtifactPanel: () => stablePanel, narrowPanelViewport: () => false };
    }
    if (specifier === "./components/comments/use-artifact-comments.ts") {
      return { useArtifactComments: () => stableCommentList };
    }
    if (specifier === "./components/ui/toast.tsx")
      return { useToast: () => stableToast, ToastProvider: placeholderComponent };
    if (specifier === "./lib/use-online.ts") return { useOnline: () => true };
    if (specifier === "./components/editor/agent-presence.tsx") {
      return {
        useActiveAnnouncement: () => null,
        useAgentStatusPhase: () => ({ kind: "none" }),
        useGenerationLive: () => null,
      };
    }
    if (specifier === "./components/editor/document-suggestions.tsx") {
      return { default: placeholderComponent, useOpenSuggestions: () => ({ data: undefined }) };
    }
    if (specifier === "./components/editor/selection-menu-key.ts") return { SELECTION_MENU_KEY: "selectionMenu" };
    if (specifier === "./components/editor/pending-blocks.ts") {
      return {
        PendingBlocks: { configure: () => generic },
        PENDING_PRESENCE_META: "pendingPresence",
      };
    }
    if (specifier === "./components/editor/reveal-blocks.ts") return { REVEAL_META: "reveal", RevealBlocks: generic };
    if (specifier === "./components/editor/suggestion-marks.ts") {
      return { SUGGESTION_META: "suggestions", SuggestionMarks: { configure: () => generic } };
    }
    if (specifier === "./components/editor/suggestion-widget.ts") return { suggestionWidget: generic };
    if (specifier === "./components/editor/editor-actions.ts") return { linkShortcut: () => generic };
    if (specifier === "./components/editor/selection-menu.tsx") {
      return {
        SelectionMenu: placeholderComponent,
        selectionCommentShortcut: () => generic,
      };
    }
    if (specifier === "./components/editor/document-bar.tsx") return { DocumentBar: placeholderComponent };
    if (specifier === "./components/editor/document-zoom-bar.tsx") return { DocumentZoomBar: placeholderComponent };
    if (specifier === "./components/editor/document-tabs.tsx") return { DocumentTabSwitcher: placeholderComponent };
    if (specifier === "./components/editor/document-states.tsx") {
      return {
        DocumentEmptyPlaceholder: placeholderComponent,
        DocumentEmptyReadOnly: placeholderComponent,
        DocumentLoadingColumn: placeholderComponent,
      };
    }
    if (specifier === "./components/comments/markdown-comments.tsx") return { default: placeholderComponent };
    if (specifier === "./components/chrome/agent-pill.tsx") return { AgentPill: placeholderComponent };
    if (specifier === "./components/chrome/artifact-top-bar.tsx") return { ArtifactTopBar: placeholderComponent };
    if (specifier === "./components/chrome/artifact-frame.tsx") return { ArtifactFrame };
    if (specifier === "./components/chrome/artifact-people.tsx") return { ArtifactPeople: placeholderComponent };
    if (specifier === "./components/ui/tooltip.tsx") return { TooltipProvider: placeholderComponent };
    if (specifier === "./components/ui/text-link.tsx") return { TextLink: placeholderComponent };
    if (specifier === "./access/access-failure-screen.tsx") return { AccessFailureScreen: placeholderComponent };
    if (specifier === "./revisions/use-version-history.ts") return { useVersionHistory: () => stableHistory };
    if (specifier === "./revisions/version-history-panel.tsx") return { VersionHistoryPanel: placeholderComponent };
    if (specifier === "./revisions/editor-revisions.ts") {
      return {
        activeDocumentCollab: () => null,
        documentRestoreBlockedReason: () => null,
        documentRevisionNumberOf: ({ initial }: { initial: number }) => initial,
        editRefusedOf: () => false,
        editorRevisionMode: () => ({ pinned: false, readOnly: false, autosave: true, collab: true }),
        permissionRefusedOf: () => false,
        permissionRereadOnce: () => () => {},
        REVISION_NOT_FOUND_CODE: "revision_not_found",
        restoreExpectedRevisionOf: () => null,
        restoredDocumentState: (state: unknown) => state,
      };
    }
    if (specifier === "./editor-markdown.ts") {
      return {
        currentBlockType: () => "Text",
        documentIsEmpty: (doc: { textContent: string }) => doc.textContent.trim() === "",
        editorCommands: [],
        markdownExtensions,
      };
    }
    if (specifier === "./document-page.ts") {
      return {
        browserPageZoomStorage: () => null,
        clampPageZoom: (value: number) => value,
        fitPageZoom: () => 1,
        nextPageZoom: (value: number) => value,
        readPageZoom: () => 1,
        writePageZoom: () => true,
      };
    }
    if (specifier === "./comment-visibility.ts") {
      return {
        browserCommentStorage: () => null,
        openThreadCount: () => 0,
      };
    }
    if (specifier === "./viewer-tabs.ts") return { DEFAULT_TAB_ID: "main", tabRevisionIdOf: () => null };
    if (specifier === "./lib/editor-freshness.ts") {
      return {
        createEditorFreshness: () => new Promise(() => {}),
        loadRemoteText: () => Promise.resolve(null),
        metadataFromDetail: () => null,
      };
    }
    if (specifier === "./generation-presence.ts") {
      return {
        agentTargetOf: () => null,
        followKeep: (state: Record<string, unknown>) => ({ state }),
        followManual: (state: Record<string, unknown>) => ({ state: { ...state, mode: "paused" } }),
        followResume: (state: Record<string, unknown>) => ({ state, scrollTo: null }),
        followTarget: (state: Record<string, unknown>) => followState(state),
        generationPhaseLabel: () => "",
        generationPhaseOf: () => ({ kind: "none" }),
        initialFollow: () => ({ mode: "following" }),
        isPhaseLive: () => false,
        MANUAL_KEYS_IGNORED: new Set(),
        OWN_SCROLL_TAIL_MS: 0,
        createScrollGuard: () => ({ own: () => {}, isManual: () => false }),
        planReveal: () => [],
        readerBlocksOf: () => [],
        revealBlocksOf: () => [],
        revealTargetsOf: () => [],
        shareableOwnsReader: () => false,
        topLevelGroupsOf: () => [],
      };
    }
    if (specifier === "./collab.ts") {
      return {
        awarenessPeople: () => [],
        COLLAB_UNAVAILABLE_MESSAGE: "",
        openCollabSession: () => Promise.resolve({ ok: false }),
        presenceCursor: () => ({}),
        presenceSelection: () => ({}),
      };
    }
    if (specifier === "./comment-anchor-ranges.ts") return { placeableThreadsOf: () => [] };
    if (specifier === "@artiflow/domain/comment-anchors") {
      return {
        commentDecorations: () => [],
        commentThreadAtPosition: () => null,
        selectionMenuVisible: () => true,
        sourceBlockSpan: () => ({ start: 0, end: 0 }),
      };
    }
    if (specifier === "@artiflow/domain/comment-permissions") return genericModule;
    if (specifier === "@artiflow/sdk/poll") return genericModule;
    if (specifier === "@tiptap/core") {
      return {
        Extension: { create: () => generic },
      };
    }
    if (specifier === "@tiptap/pm/state" || specifier === "@tiptap/pm/view") return genericModule;
    if (specifier === "./query/keys.ts") return genericModule;
    return genericModule;
  };

const walk = (node: unknown, visit: (element: Element) => void): void => {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const element = node as Element;
  if ("type" in element && "props" in element) {
    visit(element);
    walk(element.props.children, visit);
  }
};

export function createDocumentShellHarness(options: {
  props: Record<string, unknown>;
  tabId?: string;
  initialScrollTop?: number;
  onSave: (
    artifactId: string,
    text: string,
    revision: string | null,
    expectedSeq: number | undefined,
    tabId: string,
  ) => Promise<unknown>;
  page?: boolean;
  reading?: boolean;
  idleState?: { idle: boolean };
  dismissStack?: DismissStack;
}): ShellHarness {
  let shellInstance: Instance | null = null;
  let editorInstance: Instance | null = null;
  let rendering = false;
  let dirty = false;
  let readingState = options.reading === true;
  const navigations: Record<string, unknown>[] = [];

  const harness = {
    render,
    setProps(next: Record<string, unknown>) {
      if (shellInstance === null) return;
      shellInstance.props = { ...shellInstance.props, ...next };
      render();
    },
    editor: () => editorInstance?.editor ?? null,
    scroller: () => editorInstance?.scroller ?? null,
    autosave: () => editorInstance?.autosave ?? null,
    childKey: () => editorInstance?.key ?? null,
    childProps: () => editorInstance?.props ?? null,
    scrollerAttributes: () => editorInstance?.scrollerAttributes ?? null,
    frameProps: () => editorInstance?.frame ?? shellInstance?.frame ?? null,
    navigations: () => navigations,
    setReading(next: boolean) {
      readingState = next;
      render();
    },
    currentReading: () => readingState,
    unmount() {
      editorInstance?.cleanup();
      shellInstance?.cleanup();
      editorInstance = null;
      shellInstance = null;
    },
    tabId: options.tabId ?? "main",
    onSave: options.onSave,
    idleState: options.idleState,
    dismissStack: options.dismissStack,
  } as Harness;
  const require = requireModule(harness);
  const source = readFileSync(
    fileURLToPath(new URL("../../apps/dashboard/src/EditorPage.tsx", import.meta.url)),
    "utf8",
  );
  const compiled = transpileModule(source, {
    compilerOptions: {
      jsx: JsxEmit.ReactJSX,
      module: ModuleKind.CommonJS,
      target: ScriptTarget.ES2022,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
  }).outputText;
  const module = { exports: {} as Record<string, unknown> };
  const factory = compileFunction(
    `${compiled}\nexports.DocumentShell = DocumentShell;\nexports.DocumentEditor = DocumentEditor;`,
    ["require", "module", "exports"],
  );
  factory(require, module, module.exports);
  const DocumentShell = module.exports.DocumentShell;
  const DocumentEditor = module.exports.DocumentEditor;

  const shellComponent = options.page === true ? module.exports.default : DocumentShell;
  shellInstance = new Instance(shellComponent, options.props, null, harness);

  function renderComponent(instance: Instance, component: unknown, props: Record<string, unknown>): unknown {
    const previous = current;
    const previousActive = activeInstance;
    current = instance;
    activeInstance = instance;
    instance.index = 0;
    instance.pending = [];
    const element = (component as (props: Record<string, unknown>) => unknown)(props);
    current = previous;
    activeInstance = previousActive;
    return element;
  }

  function flushEffects(instance: Instance) {
    const pending = instance.pending.splice(0);
    const previous = current;
    const previousActive = activeInstance;
    current = instance;
    activeInstance = instance;
    for (const item of pending) {
      if (typeof item.cell.cleanup === "function") {
        const cleanup = item.cell.cleanup;
        item.cell.cleanup = null;
        cleanup();
      }
      const cleanup = item.effect();
      item.cell.cleanup = typeof cleanup === "function" ? cleanup : null;
    }
    current = previous;
    activeInstance = previousActive;
  }

  function renderOnce() {
    if (shellInstance === null) return;
    const shellRendered = renderComponent(shellInstance, shellInstance.component, shellInstance.props);
    const childHolder: { current: Element | null } = { current: null };
    walk(shellRendered, (element) => {
      if (element.type === DocumentEditor && childHolder.current === null) childHolder.current = element;
    });
    const child = childHolder.current;
    if (child !== null) {
      if (editorInstance === null || editorInstance.component !== child.type || editorInstance.key !== child.key) {
        editorInstance?.cleanup();
        editorInstance = new Instance(child.type, child.props, child.key, harness);
        const scroller: Record<string, unknown> = {
          scrollTop: options.initialScrollTop ?? 0,
          clientWidth: 800,
          focusCalls: [],
        };
        scroller.focus = (focusOptions?: { preventScroll?: boolean }) => {
          (scroller.focusCalls as { preventScroll?: boolean }[]).push(focusOptions ?? {});
          if (focusOptions?.preventScroll !== true) scroller.scrollTop = 0;
        };
        editorInstance.scroller = scroller;
      }
      editorInstance.props = child.props;
      const renderedInstance = editorInstance;
      const editorRendered = renderComponent(renderedInstance, child.type, child.props);
      walk(editorRendered, (element) => {
        if (element.type === ArtifactFrame) renderedInstance.frame = element.props;
      });
      const scrollerHolder: { current: Element | null } = { current: null };
      walk(editorRendered, (element) => {
        if (
          element.type === "div" &&
          element.props.className === "document-editor" &&
          typeof element.props.ref === "function" &&
          scrollerHolder.current === null
        ) {
          scrollerHolder.current = element;
        }
      });
      const scrollerElement = scrollerHolder.current;
      editorInstance.scrollerAttributes =
        scrollerElement === null
          ? null
          : { tabIndex: scrollerElement.props.tabIndex, ariaLabel: scrollerElement.props["aria-label"] };
      if (scrollerElement !== null && editorInstance.scrollerRef !== scrollerElement.props.ref) {
        editorInstance.scrollerRef = scrollerElement.props.ref;
        (scrollerElement.props.ref as (node: unknown) => void)(editorInstance.scroller);
      }
      flushEffects(editorInstance);
      flushEffects(shellInstance);
    } else {
      flushEffects(shellInstance);
    }
  }

  function render() {
    if (rendering) {
      dirty = true;
      return;
    }
    rendering = true;
    let guard = 0;
    dirty = true;
    try {
      while (dirty) {
        if (guard >= 30) throw new Error("document harness render loop did not settle");
        dirty = false;
        renderOnce();
        guard += 1;
      }
    } finally {
      rendering = false;
    }
  }

  render();
  return harness;
}
