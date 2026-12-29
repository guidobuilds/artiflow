import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createServer } from "vite";

import { queryKeys } from "../apps/dashboard/src/query/keys.ts";

const configFile = fileURLToPath(new URL("../apps/dashboard/vite.config.ts", import.meta.url));
const server = await createServer({
  configFile,
  appType: "custom",
  server: { middlewareMode: true },
  logLevel: "silent",
});

const loaded: Record<string, Record<string, unknown>> = {};
try {
  for (const path of [
    "share/share-state.ts",
    "share/share-root.tsx",
    "share/share-links.tsx",
    "components/ui/tooltip.tsx",
    "components/ui/toast.tsx",
  ])
    loaded[path] = await server.ssrLoadModule(`/src/${path}`);
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

type State = Record<string, unknown>;
type Screen = { title: string; body: ReactNode; footer?: ReactNode };
const part = <T>(path: string, name: string): T => loaded[path]?.[name] as T;
const useShare = part<(input: State) => State>("share/share-state.ts", "useShare");
const ShareRoot = part<ComponentType<State>>("share/share-root.tsx", "ShareRoot");
const createScreen = part<(input: State) => Screen>("share/share-links.tsx", "createScreen");
const createdScreen = part<(input: State) => Screen>("share/share-links.tsx", "createdScreen");
const linkScreen = part<(input: State) => Screen>("share/share-links.tsx", "linkScreen");
const confirmScreen = part<(input: State) => Screen>("share/share-links.tsx", "confirmScreen");
const TooltipProvider = part<ComponentType<{ children?: ReactNode }>>("components/ui/tooltip.tsx", "TooltipProvider");
const ToastProvider = part<ComponentType<{ children?: ReactNode }>>("components/ui/toast.tsx", "ToastProvider");

const share = (id: string, email: string, role: string) => ({ id, email, createdLabel: "2026-10-19", role });
const link = (patch: Record<string, unknown> = {}) => ({
  id: "link-1",
  name: null,
  createdLabel: "2026-10-19",
  revokedLabel: null,
  tabs: ["main"],
  downloads: false,
  showComments: false,
  showGeneration: true,
  pinnedRevisionId: null,
  pinnedRevisions: null,
  pinnedRevisionNumber: null,
  pinnedTitle: null,
  ...patch,
});
const failure = { ok: false, error: "Could not load who has access.", code: "network", signInRequired: false };
const tab = (tabId: string, name: string, position: number) => ({ tabId, name, position });
const DRAFT = { name: "", tabs: ["main"], content: { mode: "live" }, downloads: false, comments: false };

type Data = { kind?: string; shares?: unknown; links?: unknown; touch?: boolean };
type View = (state: State, touch: boolean) => ReactNode;
const root: View = (state, touch) => createElement(ShareRoot, { share: state, touch });
const screen =
  (build: (input: State) => Screen, extra: State, change: State = {}): View =>
  (state, touch) => {
    const built = build({ share: { ...state, ...change }, touch, ...extra });
    return createElement("div", null, createElement("h2", null, built.title), built.body, built.footer);
  };

const render = (view: View, { kind = "doc", shares, links, touch = false }: Data = {}) => {
  const artifactId = "artifact-1";
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  client.setQueryData(queryKeys.auth.session, {
    id: "user-1",
    name: "Olivia Park",
    email: "olivia@example.com",
    image: null,
  });
  if (shares !== undefined) client.setQueryData(queryKeys.artifact.shares(artifactId), shares);
  if (links !== undefined) client.setQueryData(queryKeys.artifact.links(artifactId), links);
  client.setQueryData(queryKeys.artifact.revisions(artifactId), { ok: true, value: [] });
  client.setQueryData(["artifact-tabs", artifactId], {
    ok: true,
    value: { tabs: [tab("main", "Overview", 0), tab("budget", "Budget", 1)] },
  });
  const Harness = () =>
    view(
      useShare({
        artifactId,
        title: "Launch plan",
        kind,
        onClose: () => {},
        rootRef: { current: null },
        titleRef: { current: null },
      }),
      touch,
    );
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(TooltipProvider, null, createElement(ToastProvider, null, createElement(Harness))),
    ),
  );
};
const none = { ok: true, value: [] };
type MarkupElement = {
  attributes: Iterable<[string, string]>;
  onEndTag: (handler: () => void) => void;
};
type MarkupReader = {
  on: (
    selector: string,
    handlers: { element: (element: MarkupElement) => void; text: (chunk: { text: string }) => void },
  ) => MarkupReader;
  transform: (html: string) => string;
};
declare const HTMLRewriter: new () => MarkupReader;

type ButtonMarkup = { name: string; attributes: ReadonlyMap<string, string> };
const buttonsOf = (html: string): ButtonMarkup[] => {
  const found: ButtonMarkup[] = [];
  let text = "";
  new HTMLRewriter()
    .on("button", {
      element: (element) => {
        const attributes = new Map(element.attributes);
        text = "";
        element.onEndTag(() => found.push({ name: attributes.get("aria-label") ?? text.trim(), attributes }));
      },
      text: (chunk) => {
        text += chunk.text;
      },
    })
    .transform(html);
  return found;
};
const requireButton = (html: string, name: string): ReadonlyMap<string, string> => {
  const buttons = buttonsOf(html);
  const match = buttons.find((candidate) => candidate.name === name);
  assert.ok(match, `no button is named "${name}"; found ${buttons.map((candidate) => candidate.name).join(", ")}`);
  return match.attributes;
};

test("an artifact nobody else can open says so and offers both next steps", () => {
  const html = render(root, { shares: none, links: none });
  assert.match(html, /Only you can open this/);
  assert.match(html, /Olivia Park \(you\)/);
  assert.match(html, />Owner</);
  assert.match(html, /aria-label="Email"/);
  assert.match(html, /role="combobox"[^>]*aria-label="Role for the invitation"/);
  assert.equal(requireButton(html, "Invite").get("type"), "submit");
  assert.equal(requireButton(html, "Invite").has("disabled"), false, "Invite explains what is missing when used");
  assert.match(html, /No public link/);
  requireButton(html, "Create link");
  assert.equal(html.includes("<select"), false);
});

test("people and links are listed with their own controls", () => {
  const html = render(root, {
    shares: {
      ok: true,
      value: [share("s1", "emma@example.com", "commenter"), share("s2", "carla@example.com", "editor")],
    },
    links: {
      ok: true,
      value: [
        link({ name: "Board" }),
        link({
          id: "link-2",
          tabs: ["main", "budget"],
          pinnedRevisionId: "r4",
          pinnedRevisions: { main: "r4", budget: "b1" },
          pinnedRevisionNumber: 4,
        }),
        link({ id: "link-3", name: "Old one", revokedLabel: "2026-10-20" }),
      ],
    },
  });
  assert.match(html, /Anyone with a link can view/);
  assert.match(html, /2 public links are on\. 2 people also have access\./);
  assert.match(html, /aria-label="Role for emma@example\.com"/);
  assert.match(html, /aria-label="Role for carla@example\.com"/);
  assert.match(html, /Live · 1 tab/);
  assert.match(html, /Overview, Budget/, "a link without a name is named after its tabs");
  assert.match(html, /Pinned, version 4 · 2 tabs/);
  assert.equal((html.match(/Address hidden/g) ?? []).length, 2);
  requireButton(html, "Open Board");
  assert.equal(html.includes("Old one"), false, "a link that was turned off is not listed");
});

test("access is never guessed while it loads or when it cannot be read", () => {
  const loading = render(root, { links: none });
  assert.match(loading, /Checking who has access/);
  assert.equal(loading.match(/data-share-skeleton=""/g)?.length, 2);
  assert.equal(loading.includes("Only you can open this"), false);
  const failed = render(root, { shares: failure, links: none });
  assert.match(failed, /role="alert"[\s\S]*We could not check who has access/);
  assert.match(failed, />(?:Try again|Checking…)</);
  assert.equal(failed.includes("Only you can open this"), false);
  const links = render(root, { shares: none, links: failure });
  assert.match(links, /We could not check who has access/);
  assert.equal(links.includes("No public link"), false);
});

test("creating a link shows what people will see before it exists", () => {
  const html = render(screen(createScreen, { view: { name: "create", customize: false } }), {
    shares: none,
    links: none,
  });
  assert.match(html, /Create public link/);
  assert.match(html, /Anyone with this link can view, without an account\./);
  assert.match(html, /Tabs shown<\/dt><dd[^>]*>Overview</);
  assert.match(html, /Live, including unpublished edits/);
  for (const name of ["Customize", "Preview as recipient", "Cancel", "Create link"]) requireButton(html, name);
});

test("a design, a deck and a page only show the settings they have", () => {
  const view = screen(createScreen, { view: { name: "create", customize: true } });
  for (const kind of ["canvas", "deck"]) {
    const html = render(view, { kind, shares: none, links: none });
    for (const setting of ["Tabs shown", "Allow downloads", "Show comments"])
      assert.equal(html.includes(setting), false, `${kind}: ${setting}`);
    assert.match(html, /People always see the latest version\./);
  }
  const page = render(view, { kind: "html", shares: none, links: none });
  assert.match(page, /Show comments/);
  assert.equal(page.includes("Allow downloads"), false);
  const doc = render(view, { shares: none, links: none });
  for (const setting of ["Tabs shown", "Allow downloads", "Show comments", "Link name"])
    assert.ok(doc.includes(setting), setting);
});

test("comments are off and explained on a pinned link", () => {
  const draft = { ...DRAFT, content: { mode: "version", versionId: "current" } };
  const html = render(
    screen(createScreen, { view: { name: "create", customize: true } }, { createDraft: draft, createDirty: true }),
    { shares: none, links: none },
  );
  assert.match(html, /Not available on a pinned link/);
  const control = /<button[^>]*aria-label="Show comments"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(control, /aria-checked="false"/);
  assert.match(control, /disabled=""/);
  assert.equal(control.includes("aria-description"), false);
  const describedBy = /aria-describedby="([^"]+)"/.exec(control)?.[1] ?? "";
  assert.ok(describedBy, "the switch points at its visible hint");
  const escaped = describedBy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.equal((html.match(new RegExp(`id="${escaped}"`, "g")) ?? []).length, 1);
  assert.match(html, new RegExp(`<span[^>]*id="${escaped}"[^>]*>Not available on a pinned link</span>`));
  const live = render(screen(createScreen, { view: { name: "create", customize: true } }), {
    shares: none,
    links: none,
  });
  const liveControl = /<button[^>]*aria-label="Show comments"[^>]*>/.exec(live)?.[0] ?? "";
  assert.equal(liveControl.includes("aria-describedby"), false);
});

test("a created link keeps its address visible when the clipboard refuses", () => {
  const created = (copied: boolean) =>
    render(
      screen(createdScreen, {
        view: {
          name: "created",
          linkId: "link-1",
          url: "https://example.test/share/abc",
          copied,
          renewed: false,
          draft: DRAFT,
          pinnedNumber: null,
        },
      }),
      { shares: none, links: none },
    );
  assert.match(created(true), /Link created and copied/);
  assert.match(created(true), /You can copy it again from this browser tab only\./);
  const blocked = created(false);
  assert.equal(blocked.includes("Link created and copied"), false);
  assert.match(blocked, /readOnly=""[^>]*value="https:\/\/example\.test\/share\/abc"/);
  assert.match(blocked, /role="alert"[^>]*>Copy it now\. You cannot see it again after you close this browser tab\./);
});

test("a link whose address is gone explains the two ways forward and saves only real changes", () => {
  const links = { ok: true, value: [link({ name: "Board" })] };
  const view = { name: "link", linkId: "link-1" };
  const clean = render(
    screen(linkScreen, { view }, { edit: { linkId: "link-1", baseline: DRAFT, draft: DRAFT }, editDirty: false }),
    { shares: none, links },
  );
  assert.match(clean, /The address cannot be shown again here/);
  for (const name of ["Create another link", "Renew address", "Preview as recipient", "Turn off link"])
    requireButton(clean, name);
  assert.match(clean, /No changes/);
  assert.equal(requireButton(clean, "Save changes").has("disabled"), true);
  const draft = { ...DRAFT, downloads: true };
  const dirty = render(
    screen(linkScreen, { view }, { edit: { linkId: "link-1", baseline: DRAFT, draft }, editDirty: true }),
    { shares: none, links },
  );
  assert.match(dirty, /Unsaved changes/);
  assert.equal(requireButton(dirty, "Save changes").has("disabled"), false);
});

test("each confirmation names its result and a safe way out", () => {
  const data = { shares: none, links: { ok: true, value: [link({ name: "Board" })] } };
  const from = { name: "link", linkId: "link-1" };
  const confirm = (value: State, change: State = {}) => render(screen(confirmScreen, { confirm: value }, change), data);
  const off = confirm({ kind: "turn-off", from, linkId: "link-1" });
  assert.match(off, /Turn off “Board”\?/);
  requireButton(off, "Keep link");
  requireButton(off, "Turn off link");
  const failed = confirm(
    { kind: "turn-off", from, linkId: "link-1" },
    { error: "The link is still on. We could not reach the server." },
  );
  assert.match(failed, /role="alert"[\s\S]*>The link is still on<[\s\S]*We could not reach the server\./);
  requireButton(confirm({ kind: "renew", from, linkId: "link-1" }), "Keep address");
  const edit = { linkId: "link-1", baseline: DRAFT, draft: { ...DRAFT, tabs: ["main", "budget"] } };
  assert.match(
    confirm({ kind: "add-tabs", from, linkId: "link-1" }, { edit }),
    /Everyone who already has this link will also see Budget\./,
  );
  const remove = confirm({ kind: "remove", grant: share("s1", "emma@example.com", "reader") });
  assert.match(remove, /emma@example\.com/);
  assert.match(remove, /A public link that is on keeps working/);
  requireButton(confirm({ kind: "discard", from, to: "root", focus: null }), "Keep editing");
});

test("touch controls are at least 44 px high", () => {
  const html = render(root, {
    shares: { ok: true, value: [share("s1", "emma@example.com", "reader")] },
    links: { ok: true, value: [link({ name: "Board" })] },
    touch: true,
  });
  for (const name of ["Invite", "Role for emma@example.com", "Create link", "Open Board"])
    assert.match(requireButton(html, name).get("class") ?? "", /(?:^|\s)(?:h-11|size-11)(?:\s|$)/, name);
});

test("the email field opts out of password managers and long emails truncate", () => {
  const html = render(root, {
    shares: { ok: true, value: [share("s1", "commenter@example.test", "commenter")] },
    links: none,
  });
  const field = /<input[^>]*aria-label="Email"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(field, /data-1p-ignore/);
  assert.match(field, /data-lpignore="true"/);
  assert.match(field, /data-form-type="other"/);
  assert.match(html, /min-w-0 flex-1 truncate[^>]*title="commenter@example\.test"/);
});
