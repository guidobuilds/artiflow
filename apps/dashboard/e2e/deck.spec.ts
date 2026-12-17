import type { Page, Route } from "@playwright/test";

import { expect, test } from "./helpers";

const DECK_ID = "22222222-3333-4444-8555-666666666666";
const REV_CURRENT = "11111111-1111-4111-8111-111111111111";
const REV_OLD = "22222222-2222-4222-8222-222222222222";
const OWNER = { id: "owner-1", name: "E2E Owner", email: "e2e-owner@example.test", image: null };

type DeckAccess = "owner" | "editor" | "commenter" | "reader";
type SceneFrame = Record<string, unknown>;
type Reply = {
  id: string;
  authorId: string;
  author: typeof OWNER;
  anchor: null;
  quotedText: string;
  body: string;
  resolvedAt: string | null;
  createdAt: string;
  canDelete: boolean;
};
type Thread = Reply & { replies: Reply[]; tabId: null };

type DeckState = {
  access: DeckAccess;
  canComment: boolean;
  commentsCanComment: boolean;
  title: string;
  revisionNumber: number;
  revisionId: string;
  frames: SceneFrame[];
  snapshots: Record<string, { revisionNumber: number; frames: SceneFrame[] }>;
  comments: Thread[];
  createdComments: number;
  createdInputs: { body?: string; parentId?: string; expectedRevisionId?: string; anchor?: Record<string, unknown> }[];
  deleteCalls: string[];
  sceneCalls: number;
  failPublishedOnce: boolean;
  holdDetail: Promise<void> | null;
  detailRelease: (() => void) | null;
  holdPublished: Promise<void> | null;
  publishedRelease: (() => void) | null;
  holdCreate: Promise<void> | null;
  createRelease: (() => void) | null;
};

const slideFrames = (): SceneFrame[] => [
  {
    id: "slide-1",
    name: "Portada",
    x: 0,
    y: 0,
    w: 1600,
    h: 1000,
    page: "page-1",
    nodes: [
      { id: "hero", type: "rect", x: 80, y: 80, w: 1440, h: 840, fill: "#dfe9d8" },
      { id: "title", type: "text", text: "Bienvenida", x: 160, y: 200, w: 1000, h: 120 },
    ],
  },
  {
    id: "slide-2",
    name: "Un título bastante largo para comprobar que la lista recorta con puntos suspensivos",
    x: 0,
    y: 0,
    w: 900,
    h: 900,
    page: "page-1",
    nodes: [{ id: "square", type: "rect", x: 100, y: 100, w: 700, h: 700, fill: "#f5e8dd" }],
  },
  {
    id: "slide-3",
    name: "HTML",
    x: 0,
    y: 0,
    w: 1200,
    h: 700,
    page: "page-1",
    html: '<!doctype html><html><body style="margin:0"><button id="cta" style="display:block;width:100vw;height:100vh;border:0;background:#dfe9d8;font:600 42px sans-serif">Start</button></body></html>',
    mode: "fixed",
  },
];

const stateOf = (patch: Partial<DeckState> = {}): DeckState => ({
  access: "owner",
  canComment: true,
  commentsCanComment: true,
  title: "Deck de prueba",
  revisionNumber: 2,
  revisionId: REV_CURRENT,
  frames: slideFrames(),
  snapshots: {
    [REV_CURRENT]: { revisionNumber: 2, frames: slideFrames() },
    [REV_OLD]: { revisionNumber: 1, frames: slideFrames() },
  },
  comments: [],
  createdComments: 0,
  createdInputs: [],
  deleteCalls: [],
  sceneCalls: 0,
  failPublishedOnce: false,
  holdDetail: null,
  detailRelease: null,
  holdPublished: null,
  publishedRelease: null,
  holdCreate: null,
  createRelease: null,
  ...patch,
});

const revisionEntries = (state: DeckState) => [
  {
    id: state.revisionId,
    revisionNumber: state.revisionNumber,
    createdAt: "2026-01-02T10:00:00.000Z",
  },
  { id: REV_OLD, revisionNumber: 1, createdAt: "2026-01-01T10:00:00.000Z" },
];

const entry = (id: string, body: string, resolvedAt: string | null = null, anchor: unknown = null): Reply => ({
  id,
  authorId: OWNER.id,
  author: OWNER,
  anchor: anchor as null,
  quotedText: "",
  body,
  resolvedAt,
  createdAt: "2026-01-01T12:00:00.000Z",
  canDelete: true,
});

const seedThread = (state: DeckState, id: string, body: string, resolvedAt: string | null = null) => {
  const thread: Thread = {
    ...entry(id, body, resolvedAt, { kind: "slide-point", slideId: "slide-1", nodeId: "hero", x: 0.5, y: 0.5 }),
    replies: [],
    tabId: null,
  };
  state.comments.push(thread);
  return thread;
};

const pageCount = () => [{ id: "page-1", name: "Page 1" }];

const json = (route: Route, status: number, value: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(value) });

const answered = async (
  state: DeckState,
  route: Route,
  method: string,
  path: string,
  search: URLSearchParams,
  body: unknown,
) => {
  if (path === "/api/auth/get-session") return json(route, 200, { user: OWNER });
  if (path === `/api/artifacts/${DECK_ID}`) {
    return json(route, 200, {
      id: DECK_ID,
      title: state.title,
      kind: "deck",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      revision: {
        id: state.revisionId,
        revisionNumber: state.revisionNumber,
        sha256: `sha-${state.revisionNumber}`,
        sizeBytes: 100,
      },
      canEdit: state.access === "owner" || state.access === "editor",
      capabilities: { share: state.access === "owner", delete: state.access === "owner" },
      access: state.access,
    });
  }
  if (path === `/api/artifacts/${DECK_ID}/published`) {
    const revision = search.get("revision");
    const snapshot =
      revision !== null && revision !== state.revisionId
        ? (state.snapshots[revision] ?? state.snapshots[REV_OLD])
        : { revisionNumber: state.revisionNumber, frames: state.frames };
    return json(route, 200, {
      kind: "canvas",
      artifactId: DECK_ID,
      revisionId: revision ?? state.revisionId,
      revisionNumber: snapshot.revisionNumber,
      access:
        state.access === "owner" || state.access === "editor"
          ? "edit"
          : state.access === "commenter"
            ? "comment"
            : "view",
      scene: {
        formatVersion: 2,
        pages: pageCount(),
        frames: snapshot.frames,
        nodes: [],
      },
    });
  }
  if (path.startsWith(`/api/artifacts/${DECK_ID}/published/frames/`) && path.endsWith("/pick")) {
    const frameId = decodeURIComponent(path.split("/").at(-2) ?? "");
    const revision = search.get("revision");
    const snapshot =
      revision !== null && revision !== state.revisionId
        ? (state.snapshots[revision] ?? state.snapshots[REV_OLD])
        : { revisionNumber: state.revisionNumber, frames: state.frames };
    const frame = snapshot.frames.find((candidate) => candidate.id === frameId);
    if (frame === undefined || typeof frame.html !== "string") return json(route, 404, { error: "not_found" });
    return json(route, 200, {
      frameId,
      revisionId: revision ?? state.revisionId,
      htmlSha256: null,
      nonce: "deck-nonce",
      html: frame.html,
    });
  }
  if (path === `/api/artifacts/${DECK_ID}/revisions`) {
    return json(route, 200, { revisions: revisionEntries(state) });
  }
  if (path.startsWith(`/api/artifacts/${DECK_ID}/revisions/`) && path.endsWith("/restore")) {
    return json(route, 200, { revisionId: REV_CURRENT, revisionNumber: state.revisionNumber });
  }
  if (path === `/api/artifacts/${DECK_ID}/comments`) {
    if (method === "POST") {
      state.createdComments += 1;
      const payload = (body ?? {}) as {
        body?: string;
        parentId?: string;
        expectedRevisionId?: string;
        anchor?: Record<string, unknown>;
      };
      state.createdInputs.push(payload);
      const id = `created-${state.createdComments}`;
      if (typeof payload.parentId === "string") {
        const parent = state.comments.find((thread) => thread.id === payload.parentId);
        if (parent !== undefined) parent.replies.push(entry(id, payload.body ?? "", null));
        return json(route, 200, { id });
      }
      state.comments.push({
        ...entry(id, payload.body ?? "", null, payload.anchor ?? null),
        replies: [],
        tabId: null,
      });
      return json(route, 200, { id });
    }
    return json(route, 200, {
      canComment: state.commentsCanComment && state.canComment,
      comments: state.comments,
    });
  }
  if (path.includes(`/api/artifacts/${DECK_ID}/comments/`)) {
    const tail = path.slice(`/api/artifacts/${DECK_ID}/comments/`.length).split("/");
    const commentId = decodeURIComponent(tail[0] ?? "");
    const action = tail[1] ?? "";
    if (method === "POST" && (action === "resolve" || action === "unresolve")) {
      const thread = state.comments.find((candidate) => candidate.id === commentId);
      if (thread !== undefined) thread.resolvedAt = action === "resolve" ? "2026-01-03T10:00:00.000Z" : null;
      return json(route, 200, { id: commentId });
    }
    if (method === "DELETE") {
      state.deleteCalls.push(commentId);
      state.comments = state.comments.filter((thread) => {
        if (thread.id === commentId) return false;
        thread.replies = thread.replies.filter((reply) => reply.id !== commentId);
        return true;
      });
      return json(route, 200, { id: commentId });
    }
  }
  if (path === `/api/artifacts/${DECK_ID}/scene`) {
    state.sceneCalls += 1;
    return json(route, 404, { error: "not_found" });
  }
  return null;
};

const mount = async (page: Page, state: DeckState, path = `/deck/${DECK_ID}`) => {
  await page.unroute("**/api/**");
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === `/api/artifacts/${DECK_ID}` && state.holdDetail !== null) await state.holdDetail;
    if (url.pathname === `/api/artifacts/${DECK_ID}/published`) {
      if (state.failPublishedOnce) {
        state.failPublishedOnce = false;
        await route.abort();
        return;
      }
      if (state.holdPublished !== null) await state.holdPublished;
    }
    if (
      url.pathname === `/api/artifacts/${DECK_ID}/comments` &&
      request.method() === "POST" &&
      state.holdCreate !== null
    )
      await state.holdCreate;
    const raw = request.postData();
    const body = raw === null ? null : JSON.parse(raw);
    const response = await answered(state, route, request.method(), url.pathname, url.searchParams, body);
    if (response === null)
      await route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"not_found"}' });
  });
  await page.goto(path);
};

const useFallbackPresentation = async (page: Page) => {
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype, "requestFullscreen", { configurable: true, value: undefined });
  });
};

const fitOf = (viewportH: number, frameWidth: number, stageWidth: number, slideW = 1600, slideH = 1000) => {
  const stageH = viewportH - 52;
  const area = stageH - 64;
  const widthCap = frameWidth <= 680 ? 0.92 * stageWidth : Math.min(0.84 * stageWidth, 980);
  const fit = Math.min(widthCap / slideW, (0.84 * area) / slideH);
  return { fit, width: slideW * fit, height: slideH * fit, stageH, area };
};

const frameBox = (page: Page) => page.locator(".deck-frame").first();

test("cold load at 1440x900, 1280x800 and 390x844 fits before resize and keeps hit targets", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = stateOf();
  await mount(page, state);
  const first = frameBox(page);
  await expect(first).toBeVisible();
  await expect(page.locator(".artifact-empty")).toHaveCount(0);
  const wide = fitOf(900, 1440, 1440);
  const wideBox = await first.boundingBox();
  if (wideBox === null) throw new Error("no slide box");
  expect(Math.abs(wideBox.width - wide.width)).toBeLessThan(1.5);
  expect(Math.abs(wideBox.height - wide.height)).toBeLessThan(1.5);
  expect(Math.abs(wideBox.width / wideBox.height - 1.6)).toBeLessThan(0.01);
  expect(wideBox.y).toBeGreaterThanOrEqual(52);
  expect(wideBox.y + wideBox.height).toBeLessThanOrEqual(900 - 64 + 1);

  await page.setViewportSize({ width: 1280, height: 800 });
  const expected = fitOf(800, 1280, 1280);
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(expected.width - 2);
  const midBox = await first.boundingBox();
  if (midBox === null) throw new Error("no slide box");
  expect(Math.abs(midBox.width - expected.width)).toBeLessThan(2);
  expect(Math.abs(midBox.height - expected.height)).toBeLessThan(2);
  const slidesDock = page.getByRole("toolbar", { name: "Slides" });
  const slidesBox = await slidesDock.boundingBox();
  expect(Math.round(slidesBox?.width ?? 0)).toBe(48);
  expect(Math.round(slidesBox?.height ?? 0)).toBe(48);
  expect(Math.round(slidesBox?.x ?? 0)).toBe(16);
  const tools = await page.getByRole("toolbar", { name: "Tools" }).boundingBox();
  expect(Math.round(tools?.height ?? 0)).toBe(48);
  const zoomBox = await page.getByRole("toolbar", { name: "Slide zoom" }).boundingBox();
  expect(Math.round(zoomBox?.height ?? 0)).toBe(48);

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = fitOf(844, 390, 390);
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeLessThanOrEqual(narrow.width + 2);
  const narrowBox = await first.boundingBox();
  if (narrowBox === null) throw new Error("no slide box");
  expect(Math.abs(narrowBox.width - narrow.width)).toBeLessThan(2);
  expect(Math.abs(narrowBox.height - narrow.height)).toBeLessThan(2);
  const compactSlides = await slidesDock.boundingBox();
  expect(Math.round(compactSlides?.width ?? 0)).toBe(56);
  expect(Math.round(compactSlides?.height ?? 0)).toBe(56);
  expect(Math.round(compactSlides?.x ?? 0)).toBe(12);
  const compactTools = await page.getByRole("toolbar", { name: "Tools" }).boundingBox();
  expect(Math.round(compactTools?.x ?? 0)).toBe(76);
  expect(Math.round(compactTools?.height ?? 0)).toBe(56);
  await expect(page.getByRole("toolbar", { name: "Slide zoom" })).toBeHidden();
  for (const name of ["Previous slide", "Next slide", "Add comment"]) {
    const box = await page.getByRole("button", { name }).boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(42);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  const playBox = await page.getByRole("button", { name: "Play" }).boundingBox();
  expect(playBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(state.sceneCalls).toBe(0);
});

test("panel and sheet refit the stage, keep only the percentage zoom, and closing restores it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state);
  const first = frameBox(page);
  await expect(first).toBeVisible();
  await page.getByRole("button", { name: "Comments" }).click();
  await expect(page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) })).toBeVisible();
  const withPanel = fitOf(800, 1280, 960);
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeLessThanOrEqual(withPanel.width + 2);
  const panelBox = await first.boundingBox();
  if (panelBox === null) throw new Error("no slide box");
  expect(Math.abs(panelBox.width - withPanel.width)).toBeLessThan(2);
  const zoomButtons = page.getByRole("toolbar", { name: "Slide zoom" }).getByRole("button");
  await expect(zoomButtons).toHaveCount(1);
  await expect(zoomButtons.first()).toHaveAttribute("aria-label", "Back to 100%");
  await page.locator("aside").getByRole("button", { name: "Close" }).click();
  await expect.poll(async () => (await first.boundingBox())?.width ?? 0).toBeGreaterThan(withPanel.width + 50);
  await page.getByRole("button", { name: /Version history/ }).click();
  await expect(
    page.locator("aside").filter({ has: page.getByRole("heading", { name: "Version history" }) }),
  ).toBeVisible();
  await page.locator("aside").getByRole("button", { name: "Close" }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Comments" }).click();
  const sheet = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) });
  await expect(sheet).toBeVisible();
  const sheetBox = await sheet.boundingBox();
  if (sheetBox === null) throw new Error("no sheet box");
  expect(Math.abs(sheetBox.y - 844 * 0.45)).toBeLessThan(4);
  await expect
    .poll(async () => {
      const box = await first.boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
    })
    .toBeLessThanOrEqual(sheetBox.y + 1);
  const inSheet = await first.boundingBox();
  if (inSheet === null) throw new Error("no slide box");
  const toolsInert = await page
    .getByRole("toolbar", { name: "Tools" })
    .evaluate((node) => node.closest("[inert]") !== null);
  expect(toolsInert).toBe(true);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(async () => (await first.boundingBox())?.height ?? 0).toBeGreaterThan(inSheet.height);
});

test("a saved open panel loads open and the empty state keeps its docks and role copy", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await page.addInitScript(() => localStorage.setItem("artiflow:comments-visible", "shown"));
  await mount(page, state);
  await expect(page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) })).toBeVisible();

  const ownerEmpty = stateOf({ frames: [] });
  await mount(page, ownerEmpty);
  const empty = page.locator(".artifact-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toContainText("Nothing here yet");
  await expect(empty).toContainText("Or ask your agent to make it.");
  await expect(empty).not.toContainText("It shows up here as soon as someone adds it.");
  await expect(page.locator(".deck-stage")).toHaveAttribute("data-empty", "true");
  const dotted = await page.locator(".deck-stage").evaluate((node) => getComputedStyle(node).backgroundImage);
  expect(dotted).toContain("radial-gradient");
  await expect(page.locator(".deck-slide")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("button", { name: "Play" })).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("toolbar", { name: "Tools" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Slides" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Slide zoom" })).toBeVisible();
  await page.getByRole("button", { name: "Slides" }).click();
  await expect(page.getByRole("button", { name: "Slides" })).toHaveAttribute("aria-expanded", "true");
  const list = page.getByRole("listbox", { name: "Slides" });
  await expect(list).toBeAttached();
  await expect(list.getByRole("option")).toHaveCount(0);
  await expect(list.getByRole("button")).toHaveCount(0);
  await page.getByRole("button", { name: "Slides" }).click();

  const viewerEmpty = stateOf({ frames: [], access: "reader", canComment: false, commentsCanComment: false });
  await mount(page, viewerEmpty);
  await expect(page.locator(".artifact-empty")).toContainText("It shows up here as soon as someone adds it.");
  await expect(page.locator(".artifact-empty")).not.toContainText("Or ask your agent to make it.");
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Slides" })).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Slide zoom" })).toBeVisible();
});

test("delayed detail resolves to the fitted slide", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  state.holdDetail = new Promise<void>((resolve) => {
    state.detailRelease = resolve;
  });
  const navigation = mount(page, state);
  await page.waitForTimeout(150);
  state.detailRelease?.();
  await navigation;
  await expect(frameBox(page)).toBeVisible();
  await expect(page.locator("#deck-title")).toHaveText("Deck de prueba");
});

test("navigation, slides list focus, zoom bounds and shortcuts follow the role and state", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state);
  const first = frameBox(page);
  await expect(first).toBeVisible();
  await expect(page.locator(".deck-stage [role='status']")).toHaveText("1 / 3");
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(page).toHaveURL(/frame=slide-2/);
  await expect(page.locator(".deck-stage [role='status']")).toHaveText("2 / 3");
  const squareBox = await first.boundingBox();
  const squareFit = fitOf(800, 1280, 1280, 900, 900);
  expect(Math.abs((squareBox?.width ?? 0) - squareFit.width)).toBeLessThan(2);
  expect(Math.abs((squareBox?.width ?? 0) / (squareBox?.height ?? 1) - 1)).toBeLessThan(0.01);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/frame=slide-3/);
  await expect(page.getByRole("button", { name: "Next slide" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Next slide" }).focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "This is the last one" })).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowLeft");
  await expect(page).toHaveURL(/frame=slide-2/);

  const slides = page.getByRole("button", { name: "Slides" });
  await slides.click();
  const list = page.getByRole("listbox", { name: "Slides" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("option").nth(0)).toContainText("1  Portada");
  await page.keyboard.press("End");
  await expect(list.getByRole("option").nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(list.getByRole("option").nth(0)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/frame=slide-1/);
  await expect(list).toHaveCount(0);
  await expect(slides).toBeFocused();

  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  const zoomOut = page.getByRole("button", { name: "Zoom out" });
  const percent = page.getByRole("button", { name: "Back to 100%" });
  await zoomIn.click();
  await expect(percent).toHaveText("110%");
  await page.keyboard.press("Control+Equal");
  await expect(percent).toHaveText("120%");
  await page.keyboard.press("Control+Minus");
  await expect(percent).toHaveText("110%");
  for (let step = 0; step < 4; step += 1) await zoomIn.click();
  await expect(percent).toHaveText("150%");
  await expect(zoomIn).toHaveAttribute("aria-disabled", "true");
  await zoomIn.focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "This is the largest size" })).toBeVisible();
  const scroll = await page.locator(".deck-scroll").evaluate((node) => node.scrollWidth > node.clientWidth);
  expect(scroll).toBe(true);
  for (let step = 0; step < 10; step += 1) await zoomOut.click();
  await expect(percent).toHaveText("50%");
  await expect(zoomOut).toHaveAttribute("aria-disabled", "true");
  await zoomOut.focus();
  await expect(page.getByRole("tooltip").filter({ hasText: "This is the smallest size" })).toBeVisible();
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await expect(percent).toHaveText("100%");
  await zoomIn.click();
  await percent.click();
  await expect(percent).toHaveText("100%");
  await zoomIn.click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Back to 100%" })).toHaveText("100%");

  const title = page.getByRole("button", { name: "Menu: Deck de prueba" });
  await title.click();
  await page.getByRole("menuitem", { name: "Shortcuts" }).click();
  const shortcuts = page.getByRole("dialog", { name: "Shortcuts" });
  await expect(shortcuts).toBeVisible();
  for (const key of [
    "Previous slide",
    "Next slide",
    "Add comment",
    "Zoom out",
    "Zoom in",
    "Fit to screen",
    "Play",
    "Close or exit",
  ])
    await expect(shortcuts).toContainText(key);
  await expect(shortcuts).not.toContainText("Full screen");
  await page.keyboard.press("Escape");
  await expect(shortcuts).toHaveCount(0);
  await expect(title).toBeFocused();
});

test("shortcut guards respect typing, toolbars, lists and menus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  await page.getByRole("button", { name: "Add comment" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await page.locator(".scene-comment-catcher").click({ position: { x: 400, y: 300 } });
  const textarea = page.locator(".comment-new-box textarea");
  await expect(textarea).toBeVisible();
  await textarea.fill("Texto en borrador");
  await textarea.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Control+Equal");
  await expect(page).toHaveURL(`/deck/${DECK_ID}`);
  await expect(textarea).toHaveValue("Texto en borrador");
  await expect(page.getByRole("button", { name: "Back to 100%" })).toHaveText("100%");
  await page.keyboard.press("p");
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-mode", "normal");
  await expect(page.getByRole("button", { name: "Previous slide" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Previous slide" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Next slide" })).toBeFocused();
  await expect(page).toHaveURL(`/deck/${DECK_ID}`);
  await page.getByRole("button", { name: "Slides" }).click();
  const list = page.getByRole("listbox", { name: "Slides" });
  await expect(list).toBeVisible();
  await page.getByRole("option").nth(1).click();
  await expect(page).toHaveURL(`/deck/${DECK_ID}`);
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(textarea).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Slides" })).toBeFocused();
  const title = page.getByRole("button", { name: "Menu: Deck de prueba" });
  await title.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("c");
  await page.keyboard.press("p");
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-mode", "normal");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(title).toBeFocused();
});

test("comments work on ordinary and HTML slides and keep one toggle, draft and aligned pin", async ({ page }) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  const add = page.getByRole("button", { name: "Add comment" });
  await expect(add).toHaveAttribute("data-scene-comment-toggle", "");
  await add.click();
  await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
  await expect(add).toHaveAttribute("aria-pressed", "true");
  const catcher = page.locator(".scene-comment-catcher");
  await expect(catcher).toBeVisible();
  await catcher.click({ position: { x: 400, y: 300 } });
  const textarea = page.locator(".comment-new-box textarea");
  await expect(textarea).toBeVisible();
  await textarea.fill("Comentario con borrador largo");
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(textarea).toHaveValue("Comentario con borrador largo");
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Back to 100%" })).toHaveText("110%");
  await expect(textarea).toHaveValue("Comentario con borrador largo");
  await page.getByRole("button", { name: "Comments" }).click();
  const draftPanel = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) });
  await expect(draftPanel).toBeVisible();
  await expect(textarea).toBeVisible();
  await expect(textarea).toHaveValue("Comentario con borrador largo");
  await expect(page.getByRole("toolbar", { name: "Slide zoom" }).getByRole("button")).toHaveCount(1);
  await draftPanel.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await expect(page.getByRole("button", { name: "Back to 100%" })).toHaveText("100%");
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.locator("[data-scene-comment-toggle]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(add).toHaveAttribute("aria-pressed", "false");

  await page.setViewportSize({ width: 1280, height: 800 });
  await add.click();
  await page.locator(".scene-comment-catcher").click({ position: { x: 400, y: 300 } });
  await expect(textarea).toBeVisible();
  await textarea.fill("Hilo principal");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".comment-new-box")).toHaveCount(0);
  await expect.poll(() => state.createdInputs.length).toBe(1);
  expect(state.createdInputs[0]?.anchor).toMatchObject({ kind: "slide-point", slideId: "slide-1", nodeId: "hero" });
  const pin = page.locator(".scene-comment-pin");
  await expect(pin).toBeVisible();
  await expect(page.locator("[data-scene-comment-toggle]")).toHaveCount(1);
  const slide = page.locator(".deck-slide");
  const ratioOf = async () => {
    const slideBox = await slide.boundingBox();
    const pinBox = await pin.boundingBox();
    if (slideBox === null || pinBox === null) throw new Error("no box");
    return {
      x: (pinBox.x + pinBox.width / 2 - slideBox.x) / slideBox.width,
      y: (pinBox.y + pinBox.height / 2 - slideBox.y) / slideBox.height,
    };
  };
  const before = await ratioOf();
  const openPanel = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) });
  await expect(openPanel).toBeVisible();
  await openPanel.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect
    .poll(async () => (await page.getByRole("button", { name: "Back to 100%" }).textContent()) ?? "")
    .toBe("110%");
  const after = await ratioOf();
  expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
  expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
  await page.getByRole("button", { name: "Fit to screen" }).click();
  await page.getByRole("button", { name: "Comments" }).click();

  const panel = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("Hilo principal");
  await panel.getByRole("textbox", { name: "Reply" }).fill("Respuesta del hilo");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => state.createdInputs.some((input) => input.parentId !== undefined)).toBe(true);
  await expect(panel).toContainText("Respuesta del hilo");
  await panel.getByRole("button", { name: "Resolve this comment" }).click();
  await expect.poll(() => state.comments[0]?.resolvedAt).not.toBeNull();
  await panel.getByRole("button", { name: "Show resolved comments" }).click();
  await panel.getByRole("button", { name: "Reopen this comment" }).click();
  await expect.poll(() => state.comments[0]?.resolvedAt).toBeNull();
  page.once("dialog", (dialog) => void dialog.accept());
  await panel.getByRole("button", { name: "Delete this comment" }).click();
  await expect.poll(() => state.deleteCalls.length).toBe(1);
  await expect(page.locator(".scene-comment-pin")).toHaveCount(0);

  const htmlState = stateOf();
  await mount(page, htmlState, `/deck/${DECK_ID}?frame=slide-3`);
  const htmlSlide = page.locator(".deck-slide");
  await expect(htmlSlide).toBeVisible();
  const preview = htmlSlide.locator("iframe.canvas-artboard-preview");
  await expect(preview).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Add comment" }).click();
  const htmlCatcher = page.locator(".deck-slide .scene-comment-catcher");
  await expect(htmlCatcher).toBeVisible();
  await htmlCatcher.click({ position: { x: 60, y: 60 } });
  const htmlTextarea = page.locator(".comment-new-box textarea");
  await expect(htmlTextarea).toBeVisible({ timeout: 10_000 });
  await htmlTextarea.fill("Comentario HTML");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => htmlState.createdInputs.length).toBe(1);
  expect(htmlState.createdInputs[0]?.anchor).toMatchObject({ kind: "artboard-point", boardId: "slide-3" });
  await expect(page.locator("[data-scene-comment-toggle]")).toHaveCount(1);
});

test("a reader can read threads but cannot write", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf({ access: "reader", canComment: false, commentsCanComment: false });
  seedThread(state, "thread-1", "Solo lectura");
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Tools" }).getByRole("button")).toHaveCount(2);
  await page.getByRole("button", { name: "Comments" }).click();
  const panel = page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) });
  await expect(panel).toContainText("Solo lectura");
  await expect(panel.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: /Resolve this comment|Delete this comment|Reopen this comment/ }),
  ).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Resolve this comment" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Reply" })).toHaveCount(0);
});

test("old versions preserve the revision and compare keeps only its own navigator", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state, `/deck/${DECK_ID}?revision=${REV_OLD}`);
  await expect(frameBox(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to the current version" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-disabled", "true");
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(page).toHaveURL(new RegExp(`frame=slide-2.*revision=${REV_OLD}`));
  await page.goto(`/deck/${DECK_ID}?revision=${REV_OLD}&compare=${REV_CURRENT}`);
  const compare = page.getByRole("toolbar", { name: "Compare versions" });
  await expect(compare).toBeVisible();
  await expect(compare).toContainText("1 of 3");
  await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Slide zoom" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Slides" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Play" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(compare).toContainText("2 of 3");
  await page.getByRole("button", { name: "Back to the current version" }).click();
  await expect(frameBox(page)).toBeVisible();
  await expect(page).not.toHaveURL(/compare=/);
});

test("play keeps the floating tools bar, hides normal chrome, steps with arrows and exits to the Play focus", async ({
  page,
}) => {
  await useFallbackPresentation(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const state = stateOf();
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  const frame = page.locator("[data-artifact-frame]");
  await expect(frame).toHaveAttribute("data-mode", "play");
  await expect(page.getByRole("button", { name: "Exit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Slides" })).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Slide zoom" })).toHaveCount(0);
  const tools = page.getByRole("toolbar", { name: "Tools" });
  await expect(tools).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous slide" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next slide" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("data-scene-comment-toggle", "");
  await expect(page.locator("[data-scene-comment-toggle]")).toHaveCount(1);
  const row = await tools.boundingBox();
  expect((row?.x ?? 0) >= 0 && (row?.x ?? 0) + (row?.width ?? 0) <= 391).toBe(true);
  await page.keyboard.press("ArrowRight");
  await expect(page).toHaveURL(/frame=slide-2/);
  await page.keyboard.press("f");
  await expect(frame).toHaveAttribute("data-mode", "full");
  await expect(page.getByRole("button", { name: "Leave full screen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(frame).toHaveAttribute("data-mode", "play");
  await page.keyboard.press("Escape");
  await expect(frame).toHaveAttribute("data-mode", "normal");
  await expect(page.getByRole("button", { name: "Play" })).toBeFocused();
  await expect(tools).toBeVisible();
  await page.keyboard.press("p");
  await expect(frame).toHaveAttribute("data-mode", "play");
  await page.getByRole("button", { name: "Exit" }).click();
  await expect(frame).toHaveAttribute("data-mode", "normal");
});

test("dark theme uses surface tokens and keeps the slide background independent", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = stateOf();
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  const stageBg = await page.locator(".deck-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(stageBg).toBe("rgb(22, 28, 24)");
  const slideBg = await page.locator(".deck-slide").evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(slideBg).toBe("rgb(255, 255, 255)");
  const empty = stateOf({ frames: [] });
  await mount(page, empty);
  const dotted = await page.locator(".deck-stage").evaluate((node) => getComputedStyle(node).backgroundImage);
  expect(dotted).toContain("radial-gradient");
});

test("native full screen covers the frame and returns to Play when the browser leaves it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const supported = await page.evaluate(() => typeof Element.prototype.requestFullscreen === "function");
  test.skip(!supported, "native fullscreen is not available in this browser");
  const state = stateOf();
  await mount(page, state);
  await expect(frameBox(page)).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  const frame = page.locator("[data-artifact-frame]");
  await expect(frame).toHaveAttribute("data-mode", "play");
  await page.keyboard.press("f");
  await expect(frame).toHaveAttribute("data-mode", "full");
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  await expect(page.getByRole("button", { name: "Leave full screen" })).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  await expect(frame).toHaveAttribute("data-mode", "play");
  await expect(page.getByRole("button", { name: "Full screen" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(frame).toHaveAttribute("data-mode", "normal");
  await expect(page.getByRole("button", { name: "Play" })).toBeFocused();
});
