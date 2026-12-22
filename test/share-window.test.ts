import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

let shareModule: Record<string, unknown>;
let tooltipModule: Record<string, unknown>;
let toastModule: Record<string, unknown>;
try {
  shareModule = await server.ssrLoadModule("/src/share/ShareModal.tsx");
  tooltipModule = await server.ssrLoadModule("/src/components/ui/tooltip.tsx");
  toastModule = await server.ssrLoadModule("/src/components/ui/toast.tsx");
} catch (error) {
  await server.close();
  throw error;
}

after(async () => {
  await server.close();
});

const ShareContent = shareModule.ShareContent as ComponentType<{
  artifactId: string;
  kind?: string;
  frame?: "container" | "viewport";
}>;
const TooltipProvider = tooltipModule.TooltipProvider as ComponentType<{ children?: ReactNode }>;
const ToastProvider = toastModule.ToastProvider as ComponentType<{ children?: ReactNode }>;
const source = readFileSync(new URL("../apps/dashboard/src/share/ShareModal.tsx", import.meta.url), "utf8");

const share = (id: string, email: string, role: string) => ({
  id,
  email,
  createdLabel: "2026-10-19",
  role,
});
const link = (patch: Record<string, unknown> = {}) => ({
  id: "link-1",
  createdLabel: "2026-10-19",
  revokedLabel: null,
  showComments: false,
  pinnedRevisionId: null,
  pinnedRevisionNumber: null,
  ...patch,
});

const render = ({
  artifactId = "artifact-1",
  kind = "markdown",
  frame,
  shares,
  links,
}: {
  artifactId?: string;
  kind?: string;
  frame?: "container" | "viewport";
  shares?: unknown;
  links?: unknown;
} = {}) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  client.setQueryData(queryKeys.auth.session, {
    id: "user-1",
    name: "Olivia",
    email: "olivia@example.com",
    image: null,
  });
  if (shares !== undefined) client.setQueryData(queryKeys.artifact.shares(artifactId), shares);
  if (links !== undefined) client.setQueryData(queryKeys.artifact.links(artifactId), links);
  client.setQueryData(queryKeys.artifact.revisions(artifactId), { ok: true, value: [] });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        TooltipProvider,
        null,
        createElement(ToastProvider, null, createElement(ShareContent, { artifactId, kind, frame })),
      ),
    ),
  );
};

test("the share window with only the owner shows the invite controls and no link actions", () => {
  const html = render({
    shares: { ok: true, value: [] },
    links: { ok: true, value: [] },
  });
  assert.match(html, /aria-label="Email"/);
  assert.match(html, /placeholder="Email"/);
  assert.match(
    html,
    /<button[^>]*type="button"[^>]*role="combobox"[^>]*aria-label="Role for the invitation"[^>]*aria-haspopup="listbox"[^>]*aria-expanded="false"/,
  );
  assert.match(html, /aria-label="Role for the invitation"[\s\S]*?<span[^>]*>Can view<\/span>/);
  const inviteRole = /<button[^>]*aria-label="Role for the invitation"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(inviteRole, /border-0/);
  assert.match(inviteRole, /bg-transparent/);
  assert.match(inviteRole, /ring-0/);
  assert.match(inviteRole, /focus-visible:ring-0/);
  assert.match(inviteRole, /focus:bg-surface-3/);
  assert.match(inviteRole, /aria-expanded:bg-surface-3/);
  assert.match(inviteRole, /ml-1\.5/);
  assert.equal(inviteRole.includes("focus-visible:ring-[3px]"), false);
  assert.match(inviteRole, /max-\[681px\]:h-8/);
  assert.equal(inviteRole.includes("@max-[681px]:h-11"), false);
  assert.equal(html.includes("<select"), false, "no native select is rendered in the share window");
  assert.equal(html.includes("<option"), false, "role choices are rendered by the select component");
  assert.match(html, /aria-label="Invite"/);
  assert.match(html, /aria-label="Invite"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Invite"/);
  assert.match(html, /Olivia/);
  assert.match(html, />Owner</);
  assert.match(html, /No public link/);
  assert.match(html, /aria-label="Create public link"/);
  assert.equal(html.includes('aria-label="Copy public link"'), false);
  assert.equal(html.includes('aria-label="Turn off this link"'), false);
  assert.match(html, /Link options/);
  assert.match(html, /aria-expanded="false"/);
  assert.equal(html.includes("Show comments to visitors"), false);
  assert.match(source, /"Write an email first"/);
  assert.match(source, /"One moment"/);
});

test("the share window lists people with role selects and actions for an active link", () => {
  const html = render({
    shares: {
      ok: true,
      value: [
        share("share-1", "emma@example.com", "commenter"),
        share("share-2", "carla@example.com", "editor"),
        share("share-3", "rita@example.com", "reader"),
      ],
    },
    links: { ok: true, value: [link({ showComments: true })] },
  });
  for (const email of ["emma@example.com", "carla@example.com", "rita@example.com"]) {
    assert.match(html, new RegExp(`aria-label="Role for ${email.replaceAll(".", "\\.")}"`));
  }
  assert.equal((html.match(/role="combobox"/g) ?? []).length, 4, "the invitation and three people have selects");
  assert.match(html, />Can comment</);
  assert.match(html, />Can edit</);
  assert.match(html, />Can view</);
  const personRole = /<button[^>]*aria-label="Role for emma@example\.com"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(personRole, /border-line-strong/);
  assert.equal(personRole.includes("border-0"), false);
  assert.match(source, /action=\{\{ label: "Remove", danger: true, onSelect: \(\) => removeGrant\(grant\) \}\}/);
  assert.match(html, /Anyone with the link can view/);
  assert.match(html, /aria-label="Copy public link"/);
  assert.match(
    html,
    /aria-label="Copy public link"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*aria-label="Copy public link"/,
  );
  assert.match(html, /aria-label="Turn off this link"/);
  assert.match(html, /Show comments to visitors/);
  assert.match(html, /type="checkbox"/);
  assert.ok(html.indexOf("Show comments to visitors") < html.indexOf("Link options"), "Link options is the last row");
});

test("the people list renders two skeleton rows while loading and a message with Retry on failure", () => {
  const loading = render({ links: { ok: true, value: [] } });
  assert.equal(loading.match(/data-share-skeleton=""/g)?.length, 2);
  const failed = render({
    shares: { ok: false, error: "Could not load who has access.", code: "network", signInRequired: false },
    links: { ok: true, value: [] },
  });
  assert.match(failed, /role="alert"[^>]*>Sharing could not be loaded\. Could not load who has access\.</);
  assert.match(failed, />Retry</);
});

test("a deck and a design never show the comments row, while a document does", () => {
  const withLink = { ok: true, value: [link({ showComments: true })] };
  const ready = { ok: true, value: [] };
  for (const kind of ["deck", "canvas"]) {
    const html = render({ kind, shares: ready, links: withLink });
    assert.equal(html.includes("Show comments to visitors"), false, kind);
  }
  assert.match(render({ kind: "doc", shares: ready, links: withLink }), /Show comments to visitors/);
});

test("the turn-off confirmation replaces the comments row and hides the link options row", () => {
  assert.match(source, /Turn off this link\? It stops working right away for everyone who has it\./);
  assert.match(source, /Turn off/);
  assert.match(source, /Keep it/);
  assert.match(source, /\{turnOffOpen \? null : \(/, "the Link options row hides while confirming");
  assert.match(source, /\{!turnOffOpen \? \(/, "the comments row is replaced while confirming");
  assert.match(source, /useDismissLayer\(/, "the confirmation uses the shared dismiss stack");
  assert.match(source, /DISMISS_LEVEL\.confirmation/);
  assert.equal(source.includes('addEventListener("keydown"'), false, "no private Escape listener remains");
});

test("the address is copied after creating or renewing a link and renew offers the only copy of an unknown address", () => {
  assert.match(source, /copyAddress\(result\.value\.url\)/);
  assert.match(source, /toast\.toast\("Link copied"\)/);
  assert.match(source, /const LINK_COPY_REASON = "Renew the link to copy it: the address is only shown once";/);
  assert.match(source, /disabledReason=\{knownUrl === null \? LINK_COPY_REASON : undefined\}/);
  assert.match(source, /readOnly/);
});

test("the people list and its skeletons constrain the grid column so a long email truncates", () => {
  const people = render({
    shares: { ok: true, value: [share("share-1", "commenter@example.test", "commenter")] },
    links: { ok: true, value: [] },
  });
  const grid = "grid grid-cols-[minmax(0,1fr)] gap-2";
  const emailAt = people.indexOf("commenter@example.test");
  assert.ok(emailAt > 0, "the long address is listed");
  assert.ok(people.lastIndexOf(grid, emailAt) >= 0, "the list grid holds the people rows inside its column");
  const loading = render({ links: { ok: true, value: [] } });
  const skeletonAt = loading.indexOf('data-share-skeleton=""');
  assert.ok(skeletonAt > 0);
  assert.ok(loading.lastIndexOf(grid, skeletonAt) >= 0, "the skeleton list constrains its column as well");
});

test("the checkbox and radios keep their drawn size at every width", () => {
  const html = render({
    shares: { ok: true, value: [] },
    links: { ok: true, value: [link({ showComments: true })] },
  });
  const checkbox = /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0] ?? "";
  assert.match(checkbox, /class="m-0 mr-\[9px\] size-\[18px\][^"]*"/);
  assert.equal(checkbox.includes("size-11"), false);
  assert.equal(source.includes("size-11"), false, "no control grows to 44 px by itself");
  assert.equal((source.match(/type="radio"/g) ?? []).length, 2);
  assert.equal((source.match(/className="size-4 accent-\[var\(--fg\)\]"/g) ?? []).length, 2);
});

test("the library window takes its compact sizes from the viewport, not the dialog container", () => {
  assert.match(source, /frame="viewport"/);
  assert.equal(source.includes("@container"), false, "the dialog no longer makes itself the size container");
  assert.match(source, /max-\[681px\]:h-11/);
  assert.match(source, /max-\[681px\]:min-h-11/);
  assert.match(source, /max-\[681px\]:w-11/);
  const compact = render({
    frame: "viewport",
    shares: { ok: true, value: [share("share-1", "someone@example.com", "reader")] },
    links: { ok: true, value: [] },
  });
  assert.match(compact, /max-\[681px\]:min-h-11/, "the library rows use the viewport compact height");
  assert.match(compact, /max-\[681px\]:w-11/, "the library buttons use the viewport compact size");
  assert.match(compact, /max-\[681px\]:h-11/, "the library selects use the viewport compact height");
  assert.equal(compact.includes("@max-[681px]:min-h-11"), false, "the library rows never use the container query");
  assert.equal(compact.includes("@max-[681px]:w-11"), false, "the library buttons never use the container query");
  assert.match(compact, /min-h-\[34px\]/);
  assert.match(compact, /class="[^"]*h-8 w-8[^"]*"/, "the link button keeps its 32 px size");
  assert.match(compact, /class="[^"]*h-9 w-9[^"]*max-\[681px\]:h-11/, "the invite button keeps its 36 px size");
  const frame = render({ shares: { ok: true, value: [] }, links: { ok: true, value: [] } });
  assert.match(frame, /@max-\[681px\]:h-11/, "the views keep the frame container query");
});

test("focus moves to the matching control after each link action and confirmation", () => {
  const turnOn = source.slice(source.indexOf("const turnOn = () => {"), source.indexOf("const turnOff = () => {"));
  const turnOff = source.slice(source.indexOf("const turnOff = () => {"), source.indexOf("const renew = () => {"));
  const renew = source.slice(source.indexOf("const renew = () => {"), source.indexOf("const toggleComments"));
  const closeTurnOff = source.slice(
    source.indexOf("const closeTurnOff = () => {"),
    source.indexOf("const closeRenew = () => {"),
  );
  const closeRenew = source.slice(source.indexOf("const closeRenew = () => {"), source.indexOf("useDismissLayer("));
  assert.match(turnOn, /setFocusAfter\("copy-link"\)/);
  assert.match(turnOff, /setFocusAfter\("create-link"\)/);
  assert.match(renew, /setFocusAfter\("copy-link"\)/);
  assert.match(closeTurnOff, /setFocusAfter\("turn-off-link"\)/);
  assert.match(closeRenew, /setFocusAfter\("renew-link"\)/);
  assert.match(source, /setFocusAfter\("keep-it"\)/);
  assert.match(source, /setFocusAfter\("cancel-renew"\)/);
  for (const ref of ["copyLinkRef", "createLinkRef", "turnOffLinkRef", "renewLinkRef", "keepItRef", "cancelRenewRef"]) {
    assert.match(source, new RegExp(`ref=\\{${ref}\\}`), `${ref} is bound to its control`);
  }
});

test("the email field opts out of password managers", () => {
  const html = render({ shares: { ok: true, value: [] }, links: { ok: true, value: [] } });
  const field = /<input[^>]*aria-label="Email"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(field.length > 0);
  assert.match(field, /data-1p-ignore/);
  assert.match(field, /data-lpignore="true"/);
  assert.match(field, /data-form-type="other"/);
});

test("the version selector spans the row and searches only past eight versions", () => {
  assert.match(source, /label="Version the link stays on"/);
  assert.match(source, /className=\{cn\("w-full", sizes\.h\)\}/);
  assert.match(source, /search=\{revisions\.length > 8 \? "Search versions" : undefined\}/);
  assert.match(source, /Version \$\{revision\.number\} · \$\{dayOf\(revision\.createdAt\)\}/);
});
