import type { Page, Route } from "@playwright/test";

import { expect, test } from "./helpers";

const ARTIFACT_ID = "11111111-2222-4333-8444-555555555555";
const NONCE = "e2e-nonce";
const BRIDGE_CHANNEL = "artiflow-comments";
const BRIDGE_VERSION = 2;

type StubPin = { id: string; number: number; selector: string; x: number; y: number };

function htmlBridgeScript({ nonce, pins }: { nonce: string; pins: StubPin[] }): string {
  return `<script data-artiflow-bridge="${BRIDGE_CHANNEL}" data-nonce="${nonce}">
(() => {
  const CHANNEL = ${JSON.stringify(BRIDGE_CHANNEL)};
  const VERSION = ${BRIDGE_VERSION};
  const NONCE = ${JSON.stringify(nonce)};
  let PINS = ${JSON.stringify(pins)};
  let mode = false;
  const layer = document.createElement("div");
  layer.setAttribute("data-artiflow-pin-layer", "");
  layer.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483647";
  const post = (message) => {
    try { window.parent.postMessage({ channel: CHANNEL, version: VERSION, nonce: NONCE, ...message }, "*"); } catch (error) {}
  };
  const pointOf = (pin) => {
    const element = pin.selector ? document.querySelector(pin.selector) : null;
    const rect = element ? element.getBoundingClientRect() : null;
    if (!rect) return { element: null, left: pin.x * window.innerWidth, top: Math.max(24, pin.y * window.innerHeight) };
    return {
      element,
      left: rect.left + window.scrollX + pin.x * rect.width,
      top: rect.top + window.scrollY + pin.y * rect.height,
    };
  };
  const measure = () => {
    for (const pin of PINS) {
      const mark = layer.querySelector('[data-pin-id="' + pin.id + '"]');
      if (!mark) continue;
      const point = pointOf(pin);
      mark.style.transform = "translate(" + Math.round(point.left) + "px," + Math.round(point.top) + "px)";
      mark.dataset.at = Math.round(point.left) + "," + Math.round(point.top);
      post({ type: "geometry", id: pin.id, x: Math.round(point.left), y: Math.round(point.top), visible: point.element !== null });
    }
  };
  let lastScrollX = 0;
  const announceScroll = () => {
    const x = Math.round(window.scrollX || 0);
    const y = Math.round(window.scrollY || 0);
    if (x !== 0 || lastScrollX !== 0) post({ type: "scroll", x, y });
    else post({ type: "scroll", y });
    lastScrollX = x;
  };
  const mount = () => {
    if (!layer.isConnected) document.documentElement.appendChild(layer);
    layer.textContent = "";
    for (const pin of PINS) {
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "artiflow-pin";
      mark.dataset.pinId = pin.id;
      mark.textContent = String(pin.number);
      mark.style.cssText = "position:absolute;top:0;left:0;width:24px;height:24px;margin:-12px 0 0 -12px;padding:0;border:0;background:transparent;pointer-events:auto;cursor:pointer";
      mark.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        post({ type: "pin-click", id: pin.id });
      });
      layer.appendChild(mark);
    }
    measure();
  };
  document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (layer.contains(target)) return;
    if (!mode) { post({ type: "dismiss" }); return; }
    event.preventDefault();
    event.stopPropagation();
    const rect = target.getBoundingClientRect();
    const selector = target.id ? "#" + target.id : target.tagName.toLowerCase();
    post({
      type: "pick",
      selector,
      textHint: (target.textContent || "").trim().slice(0, 80),
      x: rect.width === 0 ? 0 : Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: rect.height === 0 ? 0 : Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
      viewportWidth: window.innerWidth,
      viewportX: Math.round(event.clientX),
      viewportY: Math.round(event.clientY),
    });
  }, true);
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.channel !== CHANNEL || data.version !== VERSION || data.nonce !== NONCE) return;
    if (event.source !== window.parent) return;
    if (data.type === "mode") {
      mode === false && data.on === true && post({ type: "ready" });
      mode = data.on === true;
      document.documentElement.style.cursor = mode ? "crosshair" : "";
      return;
    }
    if (data.type === "pins" && Array.isArray(data.pins)) { PINS = data.pins; mount(); return; }
    if (data.type === "focus") {
      const mark = data.id ? layer.querySelector('[data-pin-id="' + data.id + '"]') : null;
      for (const other of layer.querySelectorAll("button.artiflow-pin")) other.classList.toggle("artiflow-pin-active", other === mark);
      if (!mark) return;
      const pin = PINS.find((candidate) => candidate.id === data.id);
      const point = pin ? pointOf(pin) : null;
      const target = point && point.element ? point.element : mark;
      const rect = target.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > (window.innerHeight || 0)) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches === true;
        try { target.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" }); } catch (error) {}
      }
    }
  });
  window.addEventListener("scroll", () => { announceScroll(); }, true);
  window.addEventListener("resize", () => { measure(); announceScroll(); }, true);
  if (typeof ResizeObserver === "function") new ResizeObserver(() => measure()).observe(document.documentElement);
  const start = () => { mount(); post({ type: "ready" }); announceScroll(); };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
</script>`;
}

const OWNER = { id: "owner-1", name: "E2E Owner", email: "e2e-owner@example.test", image: null };

type MockState = {
  revisionNumber: number;
  revisionId: string;
  versionCount: number | null;
  access: "owner" | "editor" | "commenter" | "reader";
  canComment: boolean;
  commentsCanComment: boolean;
  failComments: boolean;
  html: string;
  comments: unknown[];
  createdComments: number;
  createdInputs: { body?: string; expectedRevisionId?: string; anchor?: { selector?: string } }[];
  documentCalls: { revisionNumber: number }[];
  documentSnapshots: Record<string, { html: string; canComment: boolean; revisionNumber: number }>;
  conflictOnCreate: boolean;
  failDocument: boolean;
  failDocumentStatus: number;
  failDocumentError: string;
  holdDocument: Promise<void> | null;
  documentRelease: (() => void) | null;
  holdDetail: Promise<void> | null;
  detailRelease: (() => void) | null;
  holdComments: Promise<void> | null;
  commentsRelease: (() => void) | null;
  createGate: Promise<void> | null;
  createRelease: (() => void) | null;
};

const anchor = (selector: string) => ({
  kind: "element",
  selector,
  textHint: "",
  point: { x: 0.5, y: 0.5 },
  viewportWidth: 1200,
});

const thread = {
  id: "thread-1",
  authorId: OWNER.id,
  author: OWNER,
  anchor: anchor("#pricing-title"),
  quotedText: "",
  body: "Seed thread from the e2e pass",
  resolvedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  canDelete: false,
  replies: [],
  tabId: null,
};

const PAGE_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Pricing page</title></head><body><main><h1 id="pricing-title">Pricing page</h1><p id="pricing-copy">A seeded HTML page.</p><section id="pricing-tall" style="height:2400px">Tall section</section></main></body></html>';

const stateOf = (patch: Partial<MockState> = {}): MockState => ({
  revisionNumber: 1,
  revisionId: "rev-1",
  versionCount: null,
  access: "owner",
  canComment: true,
  commentsCanComment: true,
  failComments: false,
  html: PAGE_HTML,
  comments: [],
  createdComments: 0,
  createdInputs: [],
  documentCalls: [],
  documentSnapshots: {},
  conflictOnCreate: false,
  failDocument: false,
  failDocumentStatus: 500,
  failDocumentError: "internal_error",
  holdDocument: null,
  documentRelease: null,
  holdDetail: null,
  detailRelease: null,
  holdComments: null,
  commentsRelease: null,
  createGate: null,
  createRelease: null,
  ...patch,
});

const answered = (
  state: MockState,
  path: string,
  method: string,
  body: unknown,
  route: Route,
  revisionParam: string | null = null,
) => {
  const json = (status: number, value: unknown) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });
  if (path === "/api/auth/get-session") return json(200, { user: OWNER });
  if (path === `/api/artifacts/${ARTIFACT_ID}`) {
    return json(200, {
      id: ARTIFACT_ID,
      title: "Pricing page",
      kind: "html",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      observedSizeBytes: state.html.length,
      revision: {
        id: state.revisionId,
        revisionNumber: state.revisionNumber,
        sha256: `sha-${state.revisionNumber}`,
        sizeBytes: state.html.length,
      },
      canEdit: state.access === "owner" || state.access === "editor",
      capabilities: { share: state.access === "owner", delete: state.access === "owner" },
      access: state.access,
    });
  }
  if (path === `/api/artifacts/${ARTIFACT_ID}/revisions`) {
    const revisions = Array.from({ length: state.versionCount ?? state.revisionNumber }, (_, index) => ({
      id: `rev-${index + 1}`,
      revisionNumber: index + 1,
      createdAt: `2026-01-0${index + 1}T00:00:00.000Z`,
    }));
    return json(200, { revisions });
  }
  if (path === `/api/artifacts/${ARTIFACT_ID}/comments`) {
    if (method === "POST") {
      const payload = (body ?? {}) as { expectedRevisionId?: string; body?: string; anchor?: { selector?: string } };
      state.createdInputs.push(payload);
      if (state.conflictOnCreate) return json(409, { error: "revision_conflict" });
      if (payload.expectedRevisionId !== undefined && payload.expectedRevisionId !== state.revisionId)
        return json(409, { error: "revision_conflict" });
      state.createdComments += 1;
      return json(200, { id: `created-${state.createdComments}` });
    }
    if (state.failComments) return json(500, { error: "internal_error" });
    return json(200, { canComment: state.commentsCanComment && state.canComment, comments: state.comments });
  }
  if (path === `/api/artifacts/${ARTIFACT_ID}/document`) {
    if (revisionParam !== null && revisionParam !== "" && revisionParam !== state.revisionId) {
      const snapshot = state.documentSnapshots[revisionParam];
      if (snapshot === undefined) {
        state.documentCalls.push({ revisionNumber: 0 });
        return json(404, { error: "revision_not_found" });
      }
      state.documentCalls.push({ revisionNumber: snapshot.revisionNumber });
      return json(200, {
        revisionId: revisionParam,
        revisionNumber: snapshot.revisionNumber,
        sha256: `sha-${snapshot.revisionNumber}`,
        nonce: NONCE,
        html: `${snapshot.html}${htmlBridgeScript({ nonce: NONCE, pins: [] })}`,
        canComment: snapshot.canComment,
      });
    }
    state.documentSnapshots[state.revisionId] = {
      html: state.html,
      canComment: state.canComment,
      revisionNumber: state.revisionNumber,
    };
    state.documentCalls.push({ revisionNumber: state.revisionNumber });
    if (state.failDocument) return json(state.failDocumentStatus, { error: state.failDocumentError });
    return json(200, {
      revisionId: state.revisionId,
      revisionNumber: state.revisionNumber,
      sha256: `sha-${state.revisionNumber}`,
      nonce: NONCE,
      html: `${state.html}${htmlBridgeScript({ nonce: NONCE, pins: [] })}`,
      canComment: state.canComment,
    });
  }
  return null;
};

async function mount(page: Page, state: MockState): Promise<void> {
  await page.unroute("**/api/**");
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === `/api/artifacts/${ARTIFACT_ID}/document` && state.holdDocument !== null) {
      await state.holdDocument;
    }
    if (url.pathname === `/api/artifacts/${ARTIFACT_ID}` && state.holdDetail !== null) {
      await state.holdDetail;
    }
    if (
      url.pathname === `/api/artifacts/${ARTIFACT_ID}/comments` &&
      request.method() === "POST" &&
      state.createGate !== null
    ) {
      await state.createGate;
    }
    if (
      url.pathname === `/api/artifacts/${ARTIFACT_ID}/comments` &&
      request.method() === "GET" &&
      state.holdComments !== null
    ) {
      await state.holdComments;
    }
    const raw = request.postData();
    const body = raw === null ? null : JSON.parse(raw);
    const response = await answered(
      state,
      url.pathname,
      request.method(),
      body,
      route,
      url.searchParams.get("revision"),
    );
    if (response === null)
      await route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"not_found"}' });
  });
  await page.goto(`/view/${ARTIFACT_ID}`);
}

const frame = (page: Page) => page.frameLocator("iframe.html-view-frame");
const addCommentButton = (page: Page) => page.getByRole("button", { name: "Add comment" });
const reloadButton = (page: Page) => page.getByRole("button", { name: "Reload page" });
const shortcutsWindow = (page: Page) => page.getByRole("dialog", { name: "Shortcuts" });

async function pickPoint(page: Page, selector = "#pricing-copy"): Promise<void> {
  await addCommentButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator(selector).click();
  await expect(page.locator(".comment-new-box textarea")).toBeVisible();
}

test("loading shows the Page top bar, the grey bottom bar and no docks, then the page", async ({ page }) => {
  const state = stateOf();
  state.holdDocument = new Promise<void>((resolve) => {
    state.documentRelease = resolve;
  });
  await mount(page, state);
  await expect(page.locator("#editor-title")).toHaveText("Page");
  await expect(page.locator('section[aria-busy="true"]')).toBeVisible();
  await expect(page.locator(".doc-skeleton")).toHaveCount(6);
  await expect(page.getByRole("status").filter({ hasText: "Loading page…" })).toBeAttached();
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Page tools" })).toBeVisible();
  await expect(reloadButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(addCommentButton(page)).toHaveAttribute("aria-disabled", "true");
  state.documentRelease?.();
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).getByRole("heading", { name: "Pricing page" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toBeVisible();
});

test("the bottom bar shows both tools for a commenter role and the dock zoom hides there too at 390", async ({
  page,
}) => {
  const state = stateOf({ access: "commenter", canComment: true, commentsCanComment: true });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(reloadButton(page)).not.toHaveAttribute("aria-disabled", "true");
  await expect(addCommentButton(page)).toBeVisible();
  await expect(addCommentButton(page)).not.toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toBeHidden();
  const tools = await page.getByRole("toolbar", { name: "Page tools" }).boundingBox();
  expect(tools?.height).toBe(56);
  expect(tools?.x).toBe(76);
});

test("a mismatch between role and server permission hides Add comment on a ready page", async ({ page }) => {
  const state = stateOf({ access: "owner", canComment: false, commentsCanComment: false });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(reloadButton(page)).not.toHaveAttribute("aria-disabled", "true");
  await expect(addCommentButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Shortcuts" }).click();
  await expect(shortcutsWindow(page)).toBeVisible();
  await expect(shortcutsWindow(page)).not.toContainText("Add comment");
  await expect(shortcutsWindow(page)).toContainText("Reload page");
});

test("a viewer keeps only Reload page and can still zoom and open shortcuts", async ({ page }) => {
  const state = stateOf({ access: "reader", canComment: false, commentsCanComment: false });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  const box = await page.getByRole("toolbar", { name: "Page tools" }).boundingBox();
  expect(Math.round(box?.width ?? 0)).toBe(48);
  expect(Math.round(box?.height ?? 0)).toBe(48);
  await page.getByRole("button", { name: "Shortcuts" }).click();
  await expect(shortcutsWindow(page)).toBeVisible();
  await expect(shortcutsWindow(page)).not.toContainText("Add comment");
  await expect(shortcutsWindow(page)).toContainText("Zoom out");
  await page.keyboard.press("Escape");
});

test("empty pages show the role copy, the dotted stage and the right texts for raw HTML", async ({ page }) => {
  const ownerState = stateOf();
  const bridgeOnly = `${htmlBridgeScript({ nonce: NONCE, pins: [] })}`;
  (ownerState as MockState).html = `<!doctype html><html><body>${bridgeOnly}</body></html>`;
  await mount(page, ownerState);
  await expect(page.locator(".artifact-empty")).toBeVisible();
  await expect(page.locator(".artifact-empty")).toContainText("Nothing here yet");
  await expect(page.locator(".artifact-empty")).toContainText("Or ask your agent to make it.");
  await expect(page.locator(".artifact-empty")).not.toContainText("It shows up here as soon as someone adds it.");
  await expect(reloadButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(addCommentButton(page)).toHaveAttribute("aria-disabled", "true");
  const dotted = await page.locator(".html-view-stage").evaluate((node) => getComputedStyle(node).backgroundImage);
  expect(dotted).toContain("radial-gradient");
  await expect(page.locator("iframe.html-view-frame")).toHaveCount(0);

  const viewerState = stateOf({ access: "reader", canComment: false, commentsCanComment: false });
  viewerState.html = `<!doctype html><html><body>${bridgeOnly}</body></html>`;
  await mount(page, viewerState);
  await expect(page.locator(".artifact-empty")).toContainText("It shows up here as soon as someone adds it.");
  await expect(page.locator(".artifact-empty")).not.toContainText("Or ask your agent to make it.");
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  await expect(reloadButton(page)).toHaveAttribute("aria-disabled", "true");
});

test("a head script or a bare script is not empty", async ({ page }) => {
  const headState = stateOf();
  headState.html =
    "<!doctype html><html><head><script>document.addEventListener('DOMContentLoaded',() => document.body.append('Mounted from head'))</script></head><body></body></html>";
  await mount(page, headState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).getByText("Mounted from head")).toBeVisible();
  await expect(page.locator(".artifact-empty")).toHaveCount(0);

  const bareState = stateOf();
  bareState.html =
    "<!doctype html><script>document.addEventListener('DOMContentLoaded',() => document.body.append('Bare script'))</script>";
  await mount(page, bareState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).getByText("Bare script")).toBeVisible();
  await expect(page.locator(".artifact-empty")).toHaveCount(0);
});

test("picking shows the draft pin and pressed Add comment at a stored zoom, and survives reload", async ({ page }) => {
  const state = stateOf({ comments: [thread] });
  await page.addInitScript(() => localStorage.setItem("artiflow:view-page-zoom", "1.3"));
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const style = await page.locator("iframe.html-view-frame").getAttribute("style");
  expect(style).toContain("scale(1.3)");
  expect(style).toContain("76.9231%");
  await expect(frame(page).locator("button.artiflow-pin")).toHaveCount(1);
  await frame(page).locator("#pricing-tall").scrollIntoViewIfNeeded();
  await pickPoint(page, "#pricing-tall");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(frame(page).locator("button.artiflow-pin")).toHaveCount(2);
  await expect(frame(page).locator("button.artiflow-pin").nth(1)).toHaveText("2");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("A draft that must survive");
  await reloadButton(page).click();
  await expect(textarea).toHaveValue("A draft that must survive");
  await expect(textarea).toBeVisible();
  await expect(frame(page).locator("button.artiflow-pin")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  const stageBox = await page.locator(".html-view-stage").boundingBox();
  const box = await page.locator(".comment-new-box").boundingBox();
  if (stageBox === null || box === null) throw new Error("no box");
  expect(box.y).toBeGreaterThanOrEqual(stageBox.y);
  expect(box.y + box.height).toBeLessThanOrEqual(stageBox.y + stageBox.height - 80 + 1);
  expect(box.x).toBeGreaterThanOrEqual(stageBox.x);
  expect(box.x + box.width).toBeLessThanOrEqual(stageBox.x + stageBox.width + 1);
});

test("a frame click keeps typed text and a newer version waits until the draft is discarded", async ({ page }) => {
  test.setTimeout(40_000);
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page);
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Typed before republish");
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await frame(page).locator("#pricing-title").click();
  await expect(textarea).toHaveValue("Typed before republish");
  await expect(textarea).toBeVisible();
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A republished page.");
  await page.getByRole("button", { name: "Menu: Pricing page" }).click();
  await page.getByRole("menuitem", { name: "Reload" }).click();
  await expect(textarea).toHaveValue("Typed before republish");
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("A republished page.")).toHaveCount(0);
  await expect(page.locator(".comment-new-box")).toContainText(
    "This artifact was republished while your draft was open. The page reloads when you finish.",
    { timeout: 15_000 },
  );
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await reloadButton(page).click();
  await expect(textarea).toHaveValue("Typed before republish");
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await page.getByRole("button", { name: "Menu: Pricing page" }).click();
  await page.getByRole("menuitem", { name: "Reload" }).click();
  await expect(textarea).toHaveValue("Typed before republish");
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
  await expect(page.getByRole("button", { name: /Current: v2/ })).toBeVisible();
  await expect(frame(page).getByText("A republished page.")).toBeVisible();
});

test("Escape closes choosing before the panel, and clearing active selection avoids a scroll on reload", async ({
  page,
}) => {
  const noteHtml = PAGE_HTML.replace("</main>", '<p id="bottom-note">Bottom note</p></main>');
  const noteThread = {
    ...thread,
    id: "thread-bottom",
    anchor: { ...anchor("#bottom-note"), point: { x: 0.2, y: 0.5 } },
    body: "Bottom thread",
  };
  const state = stateOf({ comments: [thread, noteThread], html: noteHtml });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const firstPin = frame(page).locator('button.artiflow-pin[data-pin-id="thread-1"]');
  await firstPin.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await addCommentButton(page).click();
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#document-comments")).toBeVisible();
  await firstPin.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await page.keyboard.press("c");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.keyboard.press("c");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
  await expect(page.locator("#document-comments")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#document-comments")).toHaveCount(0);
  await frame(page)
    .locator("body")
    .evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const bottomPin = frame(page).locator('button.artiflow-pin[data-pin-id="thread-bottom"]');
  await expect(bottomPin).toBeVisible();
  await bottomPin.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expect(bottomPin).toHaveClass(/artiflow-pin-active/);
  await reloadButton(page).click();
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await page.waitForTimeout(400);
  const afterReload = await frame(page)
    .locator("body")
    .evaluate(() => window.scrollY);
  expect(afterReload).toBe(0);
  const active = await frame(page)
    .locator("button.artiflow-pin")
    .evaluateAll((nodes) => nodes.map((node) => node.className).join(" "));
  expect(active).not.toContain("artiflow-pin-active");
});

test("shortcuts focus returns to the dock with ? and to the title from the menu", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const dock = page.getByRole("button", { name: "Shortcuts" });
  await dock.click();
  await expect(shortcutsWindow(page)).toBeVisible();
  await page.keyboard.press("?");
  await expect(shortcutsWindow(page)).toHaveCount(0);
  await expect(dock).toBeFocused();
  await dock.click();
  await expect(shortcutsWindow(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shortcutsWindow(page)).toHaveCount(0);
  await expect(dock).toBeFocused();
  const title = page.getByRole("button", { name: "Menu: Pricing page" });
  await title.click();
  await page.getByRole("menuitem", { name: "Shortcuts" }).click();
  await expect(shortcutsWindow(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(shortcutsWindow(page)).toHaveCount(0);
  await expect(title).toBeFocused();
});

test("Play keeps the top bar and tools, hides the docks, suppresses zoom and closes the shortcuts window before leaving", async ({
  page,
}) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const play = page.getByRole("button", { name: "Play" });
  const exit = page.getByRole("button", { name: "Exit" });
  await play.click();
  await expect(exit).toBeVisible();
  await expect(page.locator("#editor-title")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toHaveCount(0);
  const tools = page.getByRole("toolbar", { name: "Page tools" });
  for (const name of ["Reload page", "Full screen", "Add comment"]) {
    await expect(tools.getByRole("button", { name })).toBeVisible();
  }
  const zoomBefore = await page.locator("iframe.html-view-frame").getAttribute("style");
  await page.keyboard.press("Control+Equal");
  expect(await page.locator("iframe.html-view-frame").getAttribute("style")).toBe(zoomBefore);
  await tools.getByRole("button", { name: "Full screen" }).click();
  await expect(tools.getByRole("button", { name: "Leave full screen" })).toBeVisible();
  await tools.getByRole("button", { name: "Leave full screen" }).click();
  await expect(tools.getByRole("button", { name: "Full screen" })).toBeVisible();
  await page.keyboard.press("?");
  await expect(shortcutsWindow(page)).toBeVisible();
  await expect(shortcutsWindow(page)).toContainText("Full screen");
  await expect(shortcutsWindow(page)).not.toContainText("Zoom in");
  await page.keyboard.press("Escape");
  await expect(shortcutsWindow(page)).toHaveCount(0);
  await expect(exit).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exit).toHaveCount(0);
  await expect(play).toBeVisible();
  await expect(play).toBeFocused();
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toBeVisible();
});

test("Play reloads the iframe with R and cancels choosing before leaving with Esc", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  const exit = page.getByRole("button", { name: "Exit" });
  await expect(exit).toBeVisible();
  await page.locator("iframe.html-view-frame").evaluate((node) => {
    (window as unknown as { __frame?: Element }).__frame = node;
  });
  await page.keyboard.press("r");
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __frame?: Element }).__frame !== document.querySelector("iframe.html-view-frame"),
      ),
    )
    .toBe(true);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await page.locator("iframe.html-view-frame").evaluate((node) => {
    (window as unknown as { __frame?: Element }).__frame = node;
  });
  await page.keyboard.press("c");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await page.keyboard.press("Escape");
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("");
  await expect(exit).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exit).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as unknown as { __frame?: Element }).__frame === document.querySelector("iframe.html-view-frame"),
    ),
  ).toBe(true);
});

test("Play exits with X and Esc keeping zoom, reload counter, draft and panel state", async ({ page }) => {
  const state = stateOf({ comments: [thread] });
  await page.addInitScript(() => localStorage.setItem("artiflow:view-page-zoom", "1.3"));
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const zoomStyle = await page.locator("iframe.html-view-frame").getAttribute("style");
  expect(zoomStyle).toContain("scale(1.3)");
  await frame(page).locator('button.artiflow-pin[data-pin-id="thread-1"]').click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Draft kept through Play");
  await reloadButton(page).click();
  await expect(textarea).toHaveValue("Draft kept through Play");
  await page.keyboard.press("p");
  const exit = page.getByRole("button", { name: "Exit" });
  await expect(exit).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Shortcuts" })).toHaveCount(0);
  await expect(page.locator("#document-comments")).toBeVisible();
  await expect(textarea).toHaveValue("Draft kept through Play");
  await expect(textarea).toBeVisible();
  const tools = page.getByRole("toolbar", { name: "Page tools" });
  await expect(tools.getByRole("button", { name: "Full screen" })).toBeVisible();
  await exit.click();
  await expect(exit).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Play" })).toBeFocused();
  await expect(page.getByRole("toolbar", { name: "Page zoom" })).toBeVisible();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expect(textarea).toHaveValue("Draft kept through Play");
  expect(await page.locator("iframe.html-view-frame").getAttribute("style")).toBe(zoomStyle);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(page.locator("#document-comments")).toBeVisible();
  await page.keyboard.press("p");
  await expect(exit).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#document-comments")).toHaveCount(0);
  await expect(exit).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exit).toHaveCount(0);
  expect(await page.locator("iframe.html-view-frame").getAttribute("style")).toBe(zoomStyle);
});

test("a legacy view=focus link starts the page in Play", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await page.goto(`/view/${ARTIFACT_ID}?view=focus`);
  const exit = page.getByRole("button", { name: "Exit" });
  await expect(exit).toBeVisible();
  await expect(
    page.getByRole("toolbar", { name: "Page tools" }).getByRole("button", { name: "Full screen" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(exit).toHaveCount(0);
});

test("conflict keeps the text, drops the old pin, loads the new revision and sends at a new place", async ({
  page,
}) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Conflict draft");
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(1);
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A new revision page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Current: v2/ })).toBeVisible();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(0);
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(frame(page).getByText("A new revision page.")).toBeVisible();
  await expect(frame(page).locator("[data-artiflow-pin-layer]")).toHaveCount(1);
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  const restored = page.locator(".comment-new-box textarea");

  await expect(restored).toHaveValue("Conflict draft");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const field = document.querySelector<HTMLTextAreaElement>(".comment-new-box textarea");
        return (
          field !== null &&
          field === document.activeElement &&
          field.selectionStart === field.value.length &&
          field.selectionEnd === field.value.length
        );
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect.poll(() => state.createdInputs.length).toBe(2);
  await expect(addCommentButton(page)).toBeFocused();
  expect(state.createdInputs).toHaveLength(2);
  expect(state.createdInputs[1]).toMatchObject({
    body: "Conflict draft",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("Escape while choosing after a conflict discards the kept text", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Escorted away");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A newer page.").replace('id="pricing-copy"', 'id="new-copy"');
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "false");
  await pickPoint(page, "#new-copy");
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("");
});

test("a new version that cannot load keeps the box open with the text and error, and Send retries", async ({
  page,
}) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Keep me copyable");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "The recovered page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  state.failDocument = true;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Keep me copyable");
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Couldn’t load the new version. Try again",
  );
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  state.failDocumentStatus = 404;
  state.failDocumentError = "revision_not_found";
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Keep me copyable");
  await expect(page.locator(".comment-new-box")).toBeVisible();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Couldn’t load the new version. Try again",
  );
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  state.failDocument = false;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Keep me copyable");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  expect(state.createdInputs.at(-1)).toMatchObject({
    body: "Keep me copyable",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("a new empty page or lost comment permission keeps the box open with the reason", async ({ page }) => {
  const emptyState = stateOf();
  await mount(page, emptyState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Copied from empty");
  emptyState.revisionNumber = 2;
  emptyState.revisionId = "rev-2";
  emptyState.html = `<!doctype html><html><body>${htmlBridgeScript({ nonce: NONCE, pins: [] })}</body></html>`;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Copied from empty");
  await expect(page.locator(".comment-new-box")).toBeVisible();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "This page is empty, so there is nothing to comment on.",
  );
  await expect(page.locator(".artifact-empty")).toBeVisible();
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(reloadButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(addCommentButton(page)).toBeVisible();
  await expect(addCommentButton(page)).toHaveAttribute("aria-disabled", "true");
  await addCommentButton(page).hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "There’s nothing to comment on yet" })).toBeVisible();
  await reloadButton(page).hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "Nothing to show yet" })).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();

  const readonlyState = stateOf();
  await mount(page, readonlyState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Copied from readonly");
  readonlyState.revisionNumber = 2;
  readonlyState.revisionId = "rev-2";
  readonlyState.access = "reader";
  readonlyState.canComment = false;
  readonlyState.commentsCanComment = false;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Copied from readonly");
  await expect(page.locator(".comment-new-box")).toBeVisible();
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "You can no longer comment on this page.",
  );
  await expect(addCommentButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
});

async function refreshDetail(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(80);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(80);
}

async function expectBoxGap(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const pin = await frame(page)
          .locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')
          .boundingBox();
        const box = await page.locator(".comment-new-box").boundingBox();
        if (pin === null || box === null) return 999;
        const gapY = box.y - (pin.y + pin.height / 2 + 8);
        const gapX = box.x - (pin.x + pin.width / 2);
        return Math.max(Math.abs(gapY), Math.abs(gapX));
      },
      { timeout: 5_000 },
    )
    .toBeLessThanOrEqual(2);
}

async function expectBoxInsideStageReserve(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const stage = await page.locator(".html-view-stage").boundingBox();
      const box = await page.locator(".comment-new-box").boundingBox();
      if (stage === null || box === null) return false;
      return (
        box.x >= stage.x &&
        box.x + box.width <= stage.x + stage.width + 1 &&
        box.y >= stage.y &&
        box.y + box.height <= stage.y + stage.height - 80 + 1
      );
    })
    .toBe(true);
}

test("a known waiting version loads even with delayed detail and a fast document, and ignores stray picks", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Waiting conflict");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A waiting revision page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await refreshDetail(page);
  await expect(page.locator(".comment-new-box")).toContainText(
    "This artifact was republished while your draft was open.",
  );
  state.holdDetail = new Promise<void>((resolve) => {
    state.detailRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Waiting conflict");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  await frame(page)
    .locator("html")
    .evaluate((_, payload) => window.parent.postMessage(payload, "*"), {
      channel: "artiflow-comments",
      version: 2,
      nonce: NONCE,
      type: "pick",
      selector: "#pricing-copy",
      textHint: "",
      x: 0.5,
      y: 0.5,
      viewportWidth: 1200,
      viewportX: 10,
      viewportY: 10,
    });
  await page.waitForTimeout(100);
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Waiting conflict");
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  state.detailRelease?.();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(frame(page).getByText("A waiting revision page.")).toBeVisible();
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Waiting conflict");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(2);
  expect(state.createdInputs.at(-1)).toMatchObject({
    body: "Waiting conflict",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("a delayed detail that demotes to reader keeps a copyable blocked box and ignores picks", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Delayed denial");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.access = "reader";
  state.canComment = true;
  state.commentsCanComment = true;
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A reader revision page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  state.holdDetail = new Promise<void>((resolve) => {
    state.detailRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Delayed denial");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await frame(page)
    .locator("html")
    .evaluate((_, payload) => window.parent.postMessage(payload, "*"), {
      channel: "artiflow-comments",
      version: 2,
      nonce: NONCE,
      type: "pick",
      selector: "#new-copy",
      textHint: "",
      x: 0.5,
      y: 0.5,
      viewportWidth: 1200,
      viewportX: 10,
      viewportY: 10,
    });
  await page.waitForTimeout(100);
  state.detailRelease?.();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "You can no longer comment on this page.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Delayed denial");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(addCommentButton(page)).toHaveCount(0);
  await expect(frame(page).getByText("A reader revision page.")).toBeVisible();
  await frame(page)
    .locator("html")
    .evaluate((_, payload) => window.parent.postMessage(payload, "*"), {
      channel: "artiflow-comments",
      version: 2,
      nonce: NONCE,
      type: "pick",
      selector: "#new-copy",
      textHint: "",
      x: 0.5,
      y: 0.5,
      viewportWidth: 1200,
      viewportX: 10,
      viewportY: 10,
    });
  await page.waitForTimeout(100);
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Delayed denial");
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
});

test("comments denial and HTML denial block the conflict pick with the draft kept", async ({ page }) => {
  const commentsState = stateOf();
  await mount(page, commentsState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Comments denied");
  commentsState.revisionNumber = 2;
  commentsState.revisionId = "rev-2";
  commentsState.canComment = true;
  commentsState.commentsCanComment = false;
  commentsState.html = PAGE_HTML.replace("A seeded HTML page.", "Comments denied page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "You can no longer comment on this page.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Comments denied");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);

  const htmlState = stateOf();
  await mount(page, htmlState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Html denied");
  htmlState.revisionNumber = 2;
  htmlState.revisionId = "rev-2";
  htmlState.canComment = false;
  htmlState.commentsCanComment = true;
  htmlState.html = PAGE_HTML.replace("A seeded HTML page.", "Html denied page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "You can no longer comment on this page.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Html denied");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(addCommentButton(page)).toHaveCount(0);
  await expect(frame(page).getByText("Html denied page.")).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
});

test("permission loss while conflict choosing is blocked with the text kept, never discarded", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Staying draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A staying page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  state.access = "reader";
  await refreshDetail(page);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "You can no longer comment on this page.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Staying draft");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toHaveCount(0);
  await expect(addCommentButton(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
});

test("a late conflict after editing keeps the edited text, and a late conflict after discard resurrects nothing", async ({
  page,
}) => {
  const editState = stateOf();
  await mount(page, editState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Original submit");
  editState.createGate = new Promise<void>((resolve) => {
    editState.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await textarea.fill("Edited while sending");
  editState.revisionNumber = 2;
  editState.revisionId = "rev-2";
  editState.html = PAGE_HTML.replace("A seeded HTML page.", "Edited conflict page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  editState.createRelease?.();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(frame(page).getByText("Edited conflict page.")).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Edited while sending");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => editState.createdInputs.length).toBe(2);
  expect(editState.createdInputs.at(-1)).toMatchObject({
    body: "Edited while sending",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });

  const discardState = stateOf();
  await mount(page, discardState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Discarded pending");
  discardState.createGate = new Promise<void>((resolve) => {
    discardState.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  discardState.revisionNumber = 2;
  discardState.revisionId = "rev-2";
  discardState.html = PAGE_HTML.replace("A seeded HTML page.", "Discarded conflict page.");
  discardState.createRelease?.();
  await expect.poll(() => discardState.createdInputs.length).toBe(1);
  await page.waitForTimeout(250);
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toHaveCount(0);
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(0);
  await expect(page.getByText("Discarded pending")).toHaveCount(0);
});

test("a late success after discard does not clear or focus over a replacement draft", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Pending old");
  state.createGate = new Promise<void>((resolve) => {
    state.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await pickPoint(page, "#pricing-copy");
  const replacement = page.locator(".comment-new-box textarea");
  await replacement.fill("Replacement draft");
  state.createRelease?.();
  await expect.poll(() => state.createdComments).toBe(1);
  await page.waitForTimeout(250);
  await expect(replacement).toHaveValue("Replacement draft");
  await expect(page.locator(".comment-new-box")).toBeVisible();
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(replacement).toBeFocused();
  const replacementPin = frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]');
  await expect(replacementPin).toHaveCount(1);
  await expectBoxGap(page);
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  for (let step = 0; step < 5; step += 1) await zoomIn.click();
  await expect(page.locator("iframe.html-view-frame")).toHaveAttribute("style", /scale\(1\.5\)/);
  await expectBoxGap(page);
  const commentsButton = page.getByRole("button", { name: "Comments", exact: true });
  await commentsButton.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expectBoxGap(page);

  const plainState = stateOf();
  await mount(page, plainState);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Pending discarded");
  plainState.createGate = new Promise<void>((resolve) => {
    plainState.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  plainState.createRelease?.();
  await expect.poll(() => plainState.createdComments).toBe(1);
  await page.waitForTimeout(250);
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(page.getByText("Pending discarded")).toHaveCount(0);
});

test("a bottom-edge empty conflict stays inside the stage reserve with the reason and on resize", async ({ page }) => {
  const state = stateOf({
    html: PAGE_HTML.replace(
      "</main>",
      '<p id="bottom-edge" style="margin-left: 140px; width: 160px">Bottom edge</p></main>',
    ),
  });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await frame(page)
    .locator("body")
    .evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await pickPoint(page, "#bottom-edge");
  await page.locator(".comment-new-box textarea").fill("Bottom empty draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = `<!doctype html><html><body>${htmlBridgeScript({ nonce: NONCE, pins: [] })}</body></html>`;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "This page is empty, so there is nothing to comment on.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Bottom empty draft");
  await expect(page.locator(".artifact-empty")).toBeVisible();
  await expectBoxInsideStageReserve(page);
  await page.setViewportSize({ width: 760, height: 460 });
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Bottom empty draft");
  await expectBoxInsideStageReserve(page);
});

test("the draft box follows pin geometry through zoom, the panel and reload; pin clicks open no thread", async ({
  page,
}) => {
  const state = stateOf({
    comments: [thread],
    html: PAGE_HTML.replace(
      "A seeded HTML page.",
      "A seeded HTML page with a longer sentence that wraps onto another line when the frame narrows on zoom and when the comments panel opens.",
    ).replace("</p><section", '</p><p id="second-copy" style="margin-top: 80px">Second copy</p><section'),
  });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="thread-1"]')).toHaveCount(1);
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Geometry draft");
  await expectBoxGap(page);
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  for (let step = 0; step < 5; step += 1) await zoomIn.click();
  await expect(page.locator("iframe.html-view-frame")).toHaveAttribute("style", /scale\(1\.5\)/);
  await expectBoxGap(page);
  const commentsButton = page.getByRole("button", { name: "Comments", exact: true });
  await commentsButton.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expectBoxGap(page);
  await commentsButton.click();
  await expect(page.locator("#document-comments")).toHaveCount(0);
  await expectBoxGap(page);
  await frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]').click();
  await page.waitForTimeout(150);
  await expect(page.locator("#document-comments")).toHaveCount(0);
  await expect(commentsButton).toHaveAttribute("aria-expanded", "false");
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).not.toHaveClass(
    /artiflow-pin-active/,
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Geometry draft");
  await reloadButton(page).click();
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Geometry draft");
  await expectBoxGap(page);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
  await pickPoint(page, "#second-copy");
  await expectBoxGap(page);
  await page.locator(".comment-new-box textarea").fill("Second geometry draft");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
});

test("a conflict retry after a failed comments load accepts the already-loaded new revision", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Retry loaded target");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Loaded target page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  state.failComments = true;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Couldn’t load the new version. Try again",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Retry loaded target");
  await expect(frame(page).getByText("Loaded target page.")).toBeVisible();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  state.failComments = false;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  expect(state.documentCalls.filter((call) => call.revisionNumber === 2)).toHaveLength(1);
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Retry loaded target");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(2);
  expect(state.createdInputs.at(-1)).toMatchObject({
    body: "Retry loaded target",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("a late success after more typing keeps the edited draft and focus while refreshing the posted thread", async ({
  page,
}) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Sent text");
  state.createGate = new Promise<void>((resolve) => {
    state.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await textarea.fill("Edited after send");
  state.createRelease?.();
  await expect.poll(() => state.createdInputs.length).toBe(1);
  await expect.poll(() => state.createdComments).toBe(1);
  await page.waitForTimeout(250);
  expect(state.createdInputs[0]).toMatchObject({ body: "Sent text", expectedRevisionId: "rev-1" });
  await expect(page.locator(".comment-new-box")).toBeVisible();
  await expect(textarea).toHaveValue("Edited after send");
  await expect(textarea).toBeFocused();
  await expect(addCommentButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(frame(page).locator('button.artiflow-pin[data-pin-id="artiflow-draft-comment"]')).toHaveCount(1);
  await expectBoxGap(page);
  await page.locator(".comment-new-box").getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(2);
  expect(state.createdInputs[1]).toMatchObject({ body: "Edited after send", expectedRevisionId: "rev-1" });
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
});

test("a conflict retry after a newer empty revision arrives fetches and blocks on the refreshed target", async ({
  page,
}) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Stale target draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Second revision page.").replace(
    'id="pricing-copy"',
    'id="second-copy"',
  );
  state.failComments = true;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Couldn’t load the new version. Try again",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Stale target draft");
  await expect(frame(page).getByText("Second revision page.")).toBeVisible();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  state.revisionNumber = 3;
  state.revisionId = "rev-3";
  state.html = `<!doctype html><html><body>${htmlBridgeScript({ nonce: NONCE, pins: [] })}</body></html>`;
  state.failComments = false;
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "This page is empty, so there is nothing to comment on.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Stale target draft");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(page.locator(".artifact-empty")).toBeVisible();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 3).length).toBe(1);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
});

test("a conflict validates the refreshed target when a concurrent document response disagrees", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Concurrent draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Concurrent second page.").replace(
    'id="pricing-copy"',
    'id="second-copy"',
  );
  state.holdDetail = new Promise<void>((resolve) => {
    state.detailRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  state.revisionNumber = 3;
  state.revisionId = "rev-3";
  state.html = `<!doctype html><html><body>${htmlBridgeScript({ nonce: NONCE, pins: [] })}</body></html>`;
  state.detailRelease?.();
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "This page is empty, so there is nothing to comment on.",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Concurrent draft");
  await expect(page.locator(".artifact-empty")).toBeVisible();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 3).length).toBe(1);
  expect(state.documentCalls.filter((call) => call.revisionNumber === 2)).toHaveLength(1);
});

test("opening an older revision during a conflict request cancels the plan and keeps the text", async ({ page }) => {
  const state = stateOf({ versionCount: 2 });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Route scoped draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Route revision page.").replace(
    'id="pricing-copy"',
    'id="second-copy"',
  );
  state.holdDetail = new Promise<void>((resolve) => {
    state.detailRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Route scoped draft");
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Route scoped draft");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("Route revision page.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Viewing version 1/ })).toBeVisible();
  state.detailRelease?.();
  await page.waitForTimeout(250);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Route scoped draft");
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("Route revision page.")).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toHaveCount(0);
});

test("a reload before the newer-version notice keeps v1 and posts its expected revision id", async ({ page }) => {
  test.setTimeout(40_000);
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("Still on v1");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A republished page.");
  await page.getByRole("button", { name: "Menu: Pricing page" }).click();
  await page.getByRole("menuitem", { name: "Reload" }).click();
  await expect(textarea).toHaveValue("Still on v1");
  await expect(page.getByRole("button", { name: /Current: v1/ })).toBeVisible();
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("A republished page.")).toHaveCount(0);
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]).toMatchObject({ body: "Still on v1", expectedRevisionId: "rev-1" });
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(frame(page).getByText("A republished page.")).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#pricing-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Still on v1");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(2);
  expect(state.createdInputs[1]).toMatchObject({ body: "Still on v1", expectedRevisionId: "rev-2" });
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
});

test("viewing an older revision before a delayed conflict response keeps the draft copyable with the old-version reason", async ({
  page,
}) => {
  const state = stateOf({
    revisionNumber: 2,
    revisionId: "rev-2",
    versionCount: 2,
    html: PAGE_HTML.replace("A seeded HTML page.", "Second live page."),
    documentSnapshots: {
      "rev-1": {
        html: PAGE_HTML.replace("A seeded HTML page.", "First history page."),
        canComment: true,
        revisionNumber: 1,
      },
    },
  });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Late 409 history");
  state.revisionNumber = 3;
  state.revisionId = "rev-3";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Third live page.");
  state.createGate = new Promise<void>((resolve) => {
    state.createRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Late 409 history");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(frame(page).getByText("First history page.")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toHaveCount(0);
  await expect(frame(page).getByText("Third live page.")).toHaveCount(0);
  state.createRelease?.();
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]).toMatchObject({ body: "Late 409 history", expectedRevisionId: "rev-2" });
  await page.waitForTimeout(250);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Late 409 history");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(frame(page).getByText("First history page.")).toBeVisible();
  await expect(frame(page).getByText("Third live page.")).toHaveCount(0);
  expect(state.documentCalls.filter((call) => call.revisionNumber === 3)).toHaveLength(0);
});

test("viewing an older revision before Send keeps the unsent draft copyable and non-submittable", async ({ page }) => {
  const state = stateOf({
    revisionNumber: 2,
    revisionId: "rev-2",
    versionCount: 2,
    html: PAGE_HTML.replace("A seeded HTML page.", "Second live page."),
    documentSnapshots: {
      "rev-1": {
        html: PAGE_HTML.replace("A seeded HTML page.", "First history page."),
        canComment: true,
        revisionNumber: 1,
      },
    },
  });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Unsent history");
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Unsent history");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(frame(page).getByText("First history page.")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toHaveCount(0);
  await page.locator(".comment-new-box textarea").press("Enter");
  await page.waitForTimeout(150);
  expect(state.createdInputs).toHaveLength(0);
});

test("the draft box stays aligned after a horizontal scroll and reload at non-default zoom", async ({ page }) => {
  const state = stateOf({
    html: '<!doctype html><html><head><meta charset="utf-8"><title>Pricing page</title></head><body style="margin:0;width:2400px;height:1800px"><div style="position:absolute;left:380px;top:120px;width:220px"><p id="wide-copy">Wide copy target</p></div></body></html>',
  });
  await page.addInitScript(() => localStorage.setItem("artiflow:view-page-zoom", "1.3"));
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(page.locator("iframe.html-view-frame")).toHaveAttribute("style", /scale\(1\.3\)/);
  await frame(page)
    .locator("body")
    .evaluate(() => window.scrollTo(320, 0));
  await expect
    .poll(() =>
      frame(page)
        .locator("body")
        .evaluate(() => window.scrollX),
    )
    .toBe(320);
  await pickPoint(page, "#wide-copy");
  await page.locator(".comment-new-box textarea").fill("Wide draft");
  await expectBoxGap(page);
  await reloadButton(page).click();
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Wide draft");
  await expect
    .poll(() =>
      frame(page)
        .locator("body")
        .evaluate(() => window.scrollX),
    )
    .toBe(0);
  await expectBoxGap(page);
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
  await pickPoint(page, "#wide-copy");
  await expectBoxGap(page);
});

test("a multiline draft with the republish notice stays inside the reserve with scrolling in a short panel stage", async ({
  page,
}) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 390, height: 640 });
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  await textarea.fill("one\ntwo\nthree\nfour\nfive\nsix");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "A republished page.");
  await expect(page.locator(".comment-new-box")).toContainText(
    "This artifact was republished while your draft was open.",
    { timeout: 15_000 },
  );
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expectBoxInsideStageReserve(page);
  const boxInfo = await page.locator(".comment-new-box").evaluate((node) => ({
    overflowY: getComputedStyle(node).overflowY,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
  expect(boxInfo.overflowY).toBe("auto");
  expect(boxInfo.scrollHeight).toBeGreaterThan(boxInfo.clientHeight);
  const box = page.locator(".comment-new-box");
  const notice = box.getByRole("status");
  await box.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  const boxRect = await box.boundingBox();
  const noticeRect = await notice.boundingBox();
  if (boxRect === null || noticeRect === null) throw new Error("no box or notice");
  expect(noticeRect.y).toBeGreaterThanOrEqual(boxRect.y - 1);
  expect(noticeRect.y + noticeRect.height).toBeLessThanOrEqual(boxRect.y + boxRect.height + 1);
  await box.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(page.getByRole("button", { name: "Discard" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 540 });
  await expect(textarea).toHaveValue("one\ntwo\nthree\nfour\nfive\nsix");
  await expectBoxInsideStageReserve(page);
  await expect(page.locator(".comment-new-box")).toContainText(
    "This artifact was republished while your draft was open.",
  );
});

test("returning to the current revision restores an unsent draft on the revision it started on", async ({ page }) => {
  const state = stateOf({
    revisionNumber: 2,
    revisionId: "rev-2",
    versionCount: 2,
    html: PAGE_HTML.replace("A seeded HTML page.", "Second live page."),
    documentSnapshots: {
      "rev-1": {
        html: PAGE_HTML.replace("A seeded HTML page.", "First history page."),
        canComment: true,
        revisionNumber: 1,
      },
    },
  });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Unsent return draft");
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Unsent return draft");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await page.getByRole("button", { name: "Back to the current version" }).click();
  await expect(page).not.toHaveURL(/revision=/);
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Unsent return draft");
  await expect(page.locator(".comment-new-box textarea")).not.toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]).toMatchObject({
    body: "Unsent return draft",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#pricing-copy" },
  });
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(addCommentButton(page)).toBeFocused();
});

test("returning after a new version was published starts reselection with the draft kept and sends on v2", async ({
  page,
}) => {
  const state = stateOf({ versionCount: 2 });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Unsent v2 reselect");
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Second live page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  await page.getByRole("button", { name: "Back to the current version" }).click();
  await expect(page).not.toHaveURL(/revision=/);
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Unsent v2 reselect");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]).toMatchObject({
    body: "Unsent v2 reselect",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("history while conflict comments are in flight leaves the live document original until return", async ({
  page,
}) => {
  const state = stateOf({ versionCount: 2 });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Held comments draft");
  state.revisionNumber = 2;
  state.revisionId = "rev-2";
  state.html = PAGE_HTML.replace("A seeded HTML page.", "Second live page.").replace(
    'id="pricing-copy"',
    'id="new-copy"',
  );
  state.holdComments = new Promise<void>((resolve) => {
    state.commentsRelease = resolve;
  });
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Held comments draft");
  await expect(page.locator(".comment-new-box textarea")).toHaveAttribute("readonly", "");
  await expect(page.locator(".comment-new-box").getByRole("button", { name: "Send" })).toHaveCount(0);
  await page.getByRole("button", { name: /Version history/ }).click();
  await page.getByRole("button", { name: "View version 1" }).click();
  await expect(page).toHaveURL(/revision=rev-1/);
  await expect(page.locator(".comment-new-box").getByRole("alert")).toContainText(
    "Go back to the current version to comment",
  );
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toHaveCount(0);
  state.commentsRelease?.();
  await expect.poll(() => state.documentCalls.filter((call) => call.revisionNumber === 2).length).toBe(1);
  await page.waitForTimeout(250);
  await expect(frame(page).getByText("A seeded HTML page.")).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toHaveCount(0);
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Held comments draft");
  await page.getByRole("button", { name: "Back to the current version" }).click();
  await expect(page).not.toHaveURL(/revision=/);
  await expect(
    page.getByRole("status").filter({ hasText: "The page changed. Click where you want to comment" }),
  ).toBeVisible();
  await expect(frame(page).getByText("Second live page.")).toBeVisible();
  await expect
    .poll(() =>
      frame(page)
        .locator("html")
        .evaluate((node) => node.style.cursor),
    )
    .toBe("crosshair");
  await frame(page).locator("#new-copy").click();
  await expect(page.locator(".comment-new-box textarea")).toHaveValue("Held comments draft");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.length).toBe(2);
  expect(state.createdInputs[1]).toMatchObject({
    body: "Held comments draft",
    expectedRevisionId: "rev-2",
    anchor: { selector: "#new-copy" },
  });
});

test("the shared comment field keeps Enter, Shift+Enter, Escape and disabled Send behavior", async ({ page }) => {
  const state = stateOf();
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  await pickPoint(page, "#pricing-copy");
  const textarea = page.locator(".comment-new-box textarea");
  const send = page.locator(".comment-new-box").getByRole("button", { name: "Send" });
  await expect(send).toHaveAttribute("aria-disabled", "true");
  await send.click({ force: true });
  await textarea.press("Enter");
  await expect.poll(() => state.createdInputs.length).toBe(0);
  await textarea.fill("Line one");
  await textarea.press("Shift+Enter");
  await expect(textarea).toHaveValue("Line one\n");
  await textarea.type("Line two");
  await expect(textarea).toHaveValue("Line one\nLine two");
  await textarea.press("Enter");
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]).toMatchObject({ body: "Line one\nLine two", expectedRevisionId: "rev-1" });
  await expect(addCommentButton(page)).toBeFocused();
  await pickPoint(page, "#pricing-copy");
  await page.locator(".comment-new-box textarea").fill("Escape this");
  await page.keyboard.press("Escape");
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await page.waitForTimeout(150);
  expect(state.createdInputs).toHaveLength(1);
  await expect(addCommentButton(page)).toBeFocused();
});

test("the header shows the open thread count and links the comments panel", async ({ page }) => {
  const resolved = { ...thread, id: "thread-resolved", resolvedAt: "2026-01-02T00:00:00.000Z" };
  const state = stateOf({ comments: [thread, resolved] });
  await mount(page, state);
  await expect(page.locator("iframe.html-view-frame")).toBeVisible();
  const commentsButton = page.getByRole("button", { name: "Comments", exact: true });
  await expect(commentsButton).toContainText("1");
  await expect(commentsButton).not.toContainText("2");
  await expect(commentsButton).toHaveAttribute("aria-controls", "document-comments");
  await commentsButton.click();
  await expect(page.locator("#document-comments")).toBeVisible();
  await expect(commentsButton).toHaveAttribute("aria-expanded", "true");
  await commentsButton.click();
  await expect(page.locator("#document-comments")).toHaveCount(0);
});
