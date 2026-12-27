import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Download, Page } from "@playwright/test";

import { artifactOf, expect, readSession, signIn, test, writeSession } from "./helpers";

const CANVAS = `/canvas/${artifactOf("Canvas boards")}`;

const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";
const API_ORIGIN = process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787";
const READER = { email: "e2e-reader@example.test", password: "E2e-reader-password-1" };

const ARTBOARD_HTML = (heading: string, body: string) =>
  `<!doctype html><html style="width:1280px;height:800px"><head><meta charset="utf-8"></head><body style="margin:0;width:1280px;height:800px;font:16px/1.5 system-ui"><h1 id="hero">${heading}</h1><p>${body}</p></body></html>`;

type SceneShape = {
  formatVersion: number;
  pages: { id: string; name: string }[];
  frames: Record<string, unknown>[];
  nodes: Record<string, unknown>[];
  guides?: unknown;
  system?: unknown;
};

const emptyScene = (): SceneShape => ({
  formatVersion: 2,
  pages: [{ id: "page-1", name: "Page 1" }],
  frames: [],
  nodes: [],
});

const frameOf = (
  scene: SceneShape,
  id: string,
  name: string,
  patch: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id,
  name,
  x: 0,
  y: 0,
  w: 1280,
  h: 800,
  page: scene.pages[0]?.id ?? "page-1",
  html: ARTBOARD_HTML(name, "Seeded artboard."),
  mode: "fixed",
  ...patch,
});

const noteOf = (id: string, text: string, x: number, y: number): Record<string, unknown> => ({
  id,
  type: "text",
  text,
  x,
  y,
  w: 240,
  h: 120,
  annotation: { kind: "note" },
});

async function newCanvas(page: Page, title: string, scene: SceneShape): Promise<string> {
  const created = await page.request.post("/api/artifacts/new", {
    headers: { origin: ORIGIN },
    data: { kind: "canvas" },
  });
  expect(created.status()).toBe(201);
  const { artifactId } = (await created.json()) as { artifactId: string };
  const draft = (await (await page.request.get(`/api/artifacts/${artifactId}/scene`)).json()) as { seq: number };
  const saved = await page.request.put(`/api/artifacts/${artifactId}/scene`, {
    headers: { origin: ORIGIN },
    data: { scene, expectedSeq: draft.seq, requestId: randomUUID() },
  });
  expect(saved.ok()).toBe(true);
  const renamed = await page.request.patch(`/api/artifacts/${artifactId}/metadata`, {
    headers: { origin: ORIGIN },
    data: { title },
  });
  expect(renamed.ok()).toBe(true);
  return artifactId;
}

async function sceneOf(
  page: Page,
  artifactId: string,
): Promise<{ scene: SceneShape; revisionId: string; seq: number }> {
  const response = await page.request.get(`/api/artifacts/${artifactId}/scene`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as { scene: SceneShape; revisionId: string; seq: number };
}

const sceneAccessTokenOf = async (page: Page): Promise<string> => {
  const session = await readSession(page);
  if (session === null) throw new Error("the owner has no session");
  const cookie = `artiflow.session_token=${session}`;
  const resource = `${ORIGIN}/api/v1`;
  const redirectUri = `${ORIGIN}/oauth/callback`;
  const registration = await fetch(`${API_ORIGIN}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "E2E canvas revisions",
      redirect_uris: [redirectUri],
      application_type: "native",
      token_endpoint_auth_method: "none",
      resources: [resource],
    }),
  });
  if (registration.status !== 201) throw new Error(`registration answered ${registration.status}`);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "artifacts:write artifacts:read",
    resource,
    state: randomUUID(),
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorized = await fetch(`${API_ORIGIN}/api/auth/oauth2/authorize?${params}`, {
    headers: { cookie },
    redirect: "manual",
  });
  if (authorized.status !== 200) throw new Error(`authorize answered ${authorized.status}`);
  let target = ((await authorized.json()) as { url?: string }).url ?? "";
  if (target.startsWith("/consent?")) {
    const consent = await fetch(`${API_ORIGIN}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: target.slice("/consent?".length) }),
    });
    if (!consent.ok) throw new Error(`consent answered ${consent.status}`);
    target = ((await consent.json()) as { url?: string }).url ?? "";
  }
  const code = new URL(target, ORIGIN).searchParams.get("code") ?? "";
  if (code === "") throw new Error("authorization returned no code");
  const tokenResponse = await fetch(`${API_ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource,
    }).toString(),
  });
  if (!tokenResponse.ok) throw new Error(`token answered ${tokenResponse.status}`);
  const issued = ((await tokenResponse.json()) as { access_token?: unknown }).access_token;
  if (typeof issued !== "string" || issued === "") throw new Error("token response carried no access token");
  return issued;
};

let sceneToken: Promise<string> | null = null;
const sceneTokenOf = (page: Page): Promise<string> => {
  if (sceneToken === null)
    sceneToken = sceneAccessTokenOf(page).catch((error: unknown) => {
      sceneToken = null;
      throw error;
    });
  return sceneToken;
};

async function saveSceneRevision(
  page: Page,
  artifactId: string,
  scene: SceneShape,
): Promise<{ revisionId: string; seq: number }> {
  const draft = await sceneOf(page, artifactId);
  const token = await sceneTokenOf(page);
  const response = await fetch(`${API_ORIGIN}/api/v1/artifacts/${artifactId}/scene/apply`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      baseSeq: draft.seq,
      idempotencyKey: randomUUID(),
      ops: [{ op: "replace_scene", scene }],
    }),
  });
  expect(response.ok).toBe(true);
  const saved = (await response.json()) as {
    readonly seq: number;
    readonly revisionId: unknown;
    readonly published: unknown;
    readonly publish: unknown;
  };
  expect(saved.published).toBe(true);
  expect(saved.publish).toBe("published");
  expect(typeof saved.revisionId).toBe("string");
  if (typeof saved.revisionId !== "string" || saved.revisionId === "")
    throw new Error("the applied scene returned no publication revision");
  const published = await page.request.get(`/api/artifacts/${artifactId}/published`);
  expect(published.ok()).toBe(true);
  const publication = (await published.json()) as { readonly revisionId?: unknown };
  expect(publication.revisionId).toBe(saved.revisionId);
  return { revisionId: saved.revisionId, seq: saved.seq };
}

async function addReader(page: Page, artifactId: string): Promise<string> {
  const signed = await fetch(`${API_ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(READER),
  });
  expect(signed.ok).toBe(true);
  const header = signed.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .find((value) => value.includes("session_token"));
  if (header === undefined) throw new Error("the viewer cannot sign in");
  const cookie = header.slice("artiflow.session_token=".length);
  const share = await page.request.post(`/api/artifacts/${artifactId}/shares`, {
    headers: { origin: ORIGIN },
    data: { email: READER.email, role: "reader" },
  });
  expect(share.ok()).toBe(true);
  return cookie;
}

const pngSizeOf = async (download: Download): Promise<{ width: number; height: number }> => {
  const stream = await download.createReadStream();
  if (stream === null) throw new Error("the PNG was not written to disk");
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  const bytes = Buffer.concat(chunks);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

async function revisionsOf(page: Page, artifactId: string): Promise<{ id: string; revisionNumber: number }[]> {
  const response = await page.request.get(`/api/artifacts/${artifactId}/revisions`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { revisions: { id: string; revisionNumber: number }[] }).revisions;
}

const buttonByName = (page: Page, name: string) => page.getByRole("button", { name });
const toolByName = (page: Page, name: string) =>
  page.getByRole("toolbar", { name: "Tools" }).getByRole("button", { name, exact: true });

test.describe("canvas editor", () => {
  test.beforeEach(async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
  });

  test("opens the editor with the seeded artboards and a note", async ({ page }) => {
    await page.goto(CANVAS);
    const stage = page.locator(".canvas-stage");
    await expect(stage).toBeVisible();
    await expect(page.locator("[data-frame-id]")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Note: A sticky note from the seed pass." })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Tools" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" }).getByRole("button")).toHaveCount(4);
    await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-few", "false");
    await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("data-scene-comment-toggle", "");
    const header = page.locator(".canvas-artboard-header").first();
    await expect(header.getByRole("button", { name: /^Select / })).toBeVisible();
    await expect(header.getByRole("button", { name: "Interact here" })).toBeVisible();
    await expect(header.getByRole("button", { name: "Play from here" })).toBeVisible();
  });

  test("drag moves an artboard and the status reports saved afterwards", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    await expect(frame).toBeVisible();
    const box = await frame.boundingBox();
    if (box === null) throw new Error("the artboard has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + 8, { steps: 6 });
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + 8 + 40, { steps: 6 });
    await page.mouse.up();
    const moved = await frame.boundingBox();
    if (moved === null) throw new Error("the moved artboard has no bounding box");
    expect(moved.x).toBeGreaterThan(box.x + 20);
    expect(moved.y).toBeGreaterThan(box.y + 20);
    const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
    await expect(statusButton).toHaveAttribute("aria-label", /Saved and published|Saving|Unpublished changes/, {
      timeout: 10_000,
    });
  });

  test("zoom controls change the reported level", async ({ page }) => {
    await page.goto(CANVAS);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    const level = page.getByRole("button", { name: /Zoom level, \d+%/ });
    await expect(level).toBeVisible();
    const label = (await level.getAttribute("aria-label")) ?? "";
    const before = Number(/(\d+)%/.exec(label)?.[1] ?? 0);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await expect(level).not.toHaveAttribute("aria-label", `Zoom level, ${before}%`);
    await page.getByRole("button", { name: "Zoom out" }).click();
    await expect(level).toHaveAttribute("aria-label", `Zoom level, ${before}%`);
  });

  test("the zoom menu offers the presets, fit and selection", async ({ page }) => {
    await page.goto(CANVAS);
    const level = page.getByRole("button", { name: /Zoom level, \d+%/ });
    await level.click();
    const menu = page.getByRole("menu", { name: "Zoom level" });
    await expect(menu).toBeVisible();
    for (const item of ["25%", "50%", "100%", "200%", "Fit to screen", "Zoom to selection"])
      await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Zoom to selection/ })).toHaveAttribute("aria-disabled", "true");
    await menu.getByRole("menuitem", { name: /^200%/ }).click();
    await expect(level).toHaveAttribute("aria-label", "Zoom level, 200%");
    await page.getByRole("button", { name: "Fit to screen" }).click();
    await expect(page.getByRole("button", { name: "Fit to screen" })).toHaveAttribute("aria-pressed", "true");
  });

  test("ctrl-wheel zooms and plain wheel pans without a React render per event", async ({ page }) => {
    await page.goto(CANVAS);
    const stage = page.locator(".canvas-stage");
    await expect(stage).toBeVisible();
    const level = page.getByRole("button", { name: /Zoom level, \d+%/ });
    const label = (await level.getAttribute("aria-label")) ?? "";
    const before = /(\d+)%/.exec(label)?.[1] ?? "";
    const box = await stage.boundingBox();
    if (box === null) throw new Error("the stage has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -600);
    await page.keyboard.up("Control");
    await expect(level).not.toHaveAttribute("aria-label", `Zoom level, ${before}%`);
    const zoomed = (await level.getAttribute("aria-label")) ?? "";
    const surface = page.locator(".canvas-surface");
    const transformBefore = await surface.getAttribute("style");
    const iframeBefore = await page.locator(".canvas-frame[data-frame-id]").first().locator("iframe").elementHandle();
    await page.evaluate(() => {
      const win = window as unknown as { __canvasMutations?: number; __observer?: MutationObserver };
      win.__canvasMutations = 0;
      const node = document.querySelector(".canvas-surface");
      if (node === null) return;
      win.__observer = new MutationObserver(() => {
        win.__canvasMutations = (win.__canvasMutations ?? 0) + 1;
      });
      win.__observer.observe(node, { attributes: true, attributeFilter: ["style"] });
    });
    for (let step = 0; step < 12; step += 1) await page.mouse.wheel(0, 12);
    await expect(surface).not.toHaveAttribute("style", transformBefore ?? "__absent__");
    const mutations = await page.evaluate(
      () => (window as unknown as { __canvasMutations?: number }).__canvasMutations ?? 0,
    );
    expect(mutations).toBeGreaterThanOrEqual(1);
    const iframeAfter = await page.locator(".canvas-frame[data-frame-id]").first().locator("iframe").elementHandle();
    expect(
      await iframeBefore?.evaluate((node, other) => node === other, iframeAfter),
      "the stage never remounts its iframe during a pan burst",
    ).toBe(true);
    await expect(level).toHaveAttribute("aria-label", zoomed, { timeout: 5_000 });
  });

  test("undo reverts a drag and redo reapplies it", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    await expect(frame).toBeVisible();
    const box = await frame.boundingBox();
    if (box === null) throw new Error("the artboard has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + 60, { steps: 8 });
    await page.mouse.up();
    const moved = await frame.boundingBox();
    if (moved === null) throw new Error("the moved artboard has no bounding box");

    const undo = page.getByRole("button", { name: "Undo" });
    await expect(undo).toBeEnabled({ timeout: 5_000 });
    await undo.click();
    const reverted = await frame.boundingBox();
    if (reverted === null) throw new Error("the reverted artboard has no bounding box");
    const drift = Math.abs(reverted.x - box.x) + Math.abs(reverted.y - box.y);
    const moved_ = Math.abs(moved.x - box.x) + Math.abs(moved.y - box.y);
    expect(drift).toBeLessThan(moved_ * 0.5);

    const redo = page.getByRole("button", { name: "Redo" });
    await expect(redo).toBeEnabled();
    await redo.click();
    const reapplied = await frame.boundingBox();
    if (reapplied === null) throw new Error("the reapplied artboard has no bounding box");
    expect(Math.abs(reapplied.x - moved.x) + Math.abs(reapplied.y - moved.y)).toBeLessThan(3);
  });

  test("keyboard undo (mod+z) also reverts the last edit", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    await expect(frame).toBeVisible();
    const box = await frame.boundingBox();
    if (box === null) throw new Error("the artboard has no bounding box");
    await page.mouse.move(box.x + box.width / 2, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 50, box.y + 30, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled({ timeout: 5_000 });
    await page.keyboard.press("Control+z");
    const reverted = await frame.boundingBox();
    if (reverted === null) throw new Error("the reverted artboard has no bounding box");
    expect(Math.abs(reverted.x - box.x)).toBeLessThan(3);
  });

  test("the canvas renders the artboard preview inside the frame", async ({ page }) => {
    await page.goto(CANVAS);
    const preview = page.locator(".canvas-frame[data-frame-id]").first().locator("iframe");
    await expect(preview).toBeVisible({ timeout: 10_000 });
  });

  test("real scene edits: Rectangle adds to a node frame, selects it and Undo reverts", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "node-frame", "Node frame", { html: undefined, mode: undefined, nodes: [] }));
    const id = await newCanvas(page, "Node frame canvas", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator(".canvas-frame[data-frame-id='node-frame']")).toBeVisible();
    const before = await page.locator("[data-node-id]").count();
    await buttonByName(page, "Rectangle").click();
    await expect(page.locator("[data-node-id]")).toHaveCount(before + 1);
    await expect(page.locator("[data-node-id][aria-pressed='true']")).toHaveCount(1);
    await expect(page.locator("aside[aria-label='Selection inspector'], aside").first()).toBeVisible();
    await buttonByName(page, "Undo").click();
    await expect(page.locator("[data-node-id]")).toHaveCount(before);
  });

  test("multi-select Arrange without a frame reorders and deletes loose nodes", async ({ page }) => {
    const scene = emptyScene();
    scene.nodes.push(noteOf("loose-a", "First loose note", 0, 0));
    scene.nodes.push(noteOf("loose-b", "Second loose note", 320, 0));
    scene.nodes.push(noteOf("loose-c", "Third loose note", 640, 0));
    const id = await newCanvas(page, "Loose notes canvas", scene);
    await page.goto(`/canvas/${id}`);
    const first = page.locator("[data-node-id='loose-a']");
    const second = page.locator("[data-node-id='loose-b']");
    await expect(first).toBeVisible();
    await expect(page.locator(".canvas-empty")).toHaveCount(0);
    await first.click();
    await second.click({ modifiers: ["Shift"] });
    const inspector = page.locator("aside");
    await expect(inspector).toContainText("2 selected");
    const arrange = page.getByRole("toolbar", { name: "Arrange" });
    await expect(arrange.getByRole("button", { name: "Bring selection to front" })).toBeVisible();
    await arrange.getByRole("button", { name: "Bring selection to front" }).click();
    const order = await page
      .locator(".canvas-node")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-node-id")));
    expect(order).toEqual(["loose-c", "loose-a", "loose-b"]);
    await arrange.getByRole("button", { name: "Send selection to back" }).click();
    const back = await page
      .locator(".canvas-node")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-node-id")));
    expect(back.slice(0, 2)).toEqual(["loose-a", "loose-b"]);
    await arrange.getByRole("button", { name: "Delete selection" }).click();
    await expect(page.locator("[data-node-id]")).toHaveCount(1);
    await expect(page.locator("[data-node-id='loose-c']")).toBeVisible();
  });

  test("Pages and layers opens closed, adds a page without closing, and guards rename, reorder and delete", async ({
    page,
  }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Pages canvas", scene);
    await page.goto(`/canvas/${id}`);
    const dockButton = page.getByRole("button", { name: "Pages and layers" });
    await expect(dockButton).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("listbox", { name: "Pages and layers" })).toHaveCount(0);
    await dockButton.click();
    const list = page.getByRole("listbox", { name: "Pages and layers" });
    await expect(list).toBeVisible();
    await expect(page.locator("[aria-label^='Actions for']")).toHaveCount(1);
    await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-few", "false");
    await page.getByRole("button", { name: "Add page" }).click();
    await expect(list).toBeVisible();
    await expect(list.getByRole("option")).toHaveCount(2);
    await page.getByRole("button", { name: "Actions for Page 1" }).click();
    const menu = page.getByRole("menu", { name: "Actions for Page 1" });
    await expect(menu.getByRole("menuitem", { name: /Delete/ })).toHaveAttribute("aria-disabled", "true");
    await expect(menu).toContainText("Move or delete what is on this page first.");
    await menu.getByRole("menuitem", { name: /Rename/ }).click();
    const field = page.getByRole("textbox", { name: "Name" });
    await field.fill("Inicio");
    await field.press("Enter");
    await expect(list.getByRole("option", { name: /Inicio/ })).toBeVisible();
    await page.getByRole("button", { name: "Actions for Inicio" }).click();
    await page
      .getByRole("menu", { name: "Actions for Inicio" })
      .getByRole("menuitem", { name: /Move down/ })
      .click();
    const names = await list.getByRole("option").evaluateAll((rows) => rows.map((row) => row.textContent ?? ""));
    expect(names.findIndex((text) => text.includes("Inicio"))).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Actions for Page 2" }).click();
    const emptyMenu = page.getByRole("menu", { name: "Actions for Page 2" });
    await emptyMenu.getByRole("menuitem", { name: /Delete/ }).click();
    await expect(list.getByRole("option")).toHaveCount(1);
    await list.getByRole("option").first().click();
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(dockButton).toBeFocused();
  });

  test("the last page cannot be deleted and shows the minimum-one-page reason", async ({ page }) => {
    const scene = emptyScene();
    const id = await newCanvas(page, "One page canvas", scene);
    await page.goto(`/canvas/${id}`);
    await page.getByRole("button", { name: /Pages and layers/ }).click();
    await page.getByRole("button", { name: "Actions for Page 1" }).click();
    const menu = page.getByRole("menu", { name: "Actions for Page 1" });
    await expect(menu.getByRole("menuitem", { name: /Delete/ })).toHaveAttribute("aria-disabled", "true");
    await expect(menu).toContainText("A design keeps at least one page.");
  });

  test("guides and the design system live inside the pages list and the system drills in", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Guides canvas", scene);
    await page.goto(`/canvas/${id}`);
    await page.getByRole("button", { name: "Pages and layers" }).click();
    await page.getByRole("button", { name: "Alignment guides" }).click();
    const guides = page.getByRole("menu", { name: "Alignment guides" });
    for (const item of ["No guides", "Columns", "Rows", "Grid", "Show guides"])
      await expect(guides.getByRole("menuitemcheckbox", { name: item })).toBeVisible();
    await guides.getByRole("menuitemcheckbox", { name: "Columns" }).click();
    await expect(page.locator(".canvas-guides")).toHaveCount(0);
    await page.getByRole("button", { name: "Alignment guides" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show guides" }).click();
    await expect(page.locator(".canvas-guides")).toBeVisible();
    await expect.poll(async () => (await sceneOf(page, id)).scene.guides).toMatchObject({ kind: "columns" });
    await page.getByRole("button", { name: "Design system" }).click();
    await expect(page.getByRole("button", { name: "Back to the list" })).toBeVisible();
    await expect(page.getByRole("listbox", { name: "Pages and layers" })).toHaveCount(0);
    await page.getByRole("button", { name: "Start from a starter system" }).click();
    await expect.poll(async () => (await sceneOf(page, id)).scene.system).toBeTruthy();
    await page.getByRole("button", { name: "Back to the list" }).click();
    await expect(page.getByRole("listbox", { name: "Pages and layers" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Design system" })).toBeFocused();
  });

  test("node-only, notes-only and blank pages keep their content rules", async ({ page }) => {
    const nodeScene = emptyScene();
    nodeScene.frames.push({
      id: "node-only",
      name: "Node only",
      x: 0,
      y: 0,
      w: 400,
      h: 300,
      page: nodeScene.pages[0]?.id,
      nodes: [{ id: "text-1", type: "text", x: 20, y: 20, w: 200, h: 40, text: "Only nodes" }],
    });
    const nodeId = await newCanvas(page, "Node only canvas", nodeScene);
    await page.goto(`/canvas/${nodeId}`);
    await expect(page.locator("[data-node-id='text-1']")).toBeVisible();
    await expect(buttonByName(page, "Play")).toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Add comment")).not.toHaveAttribute("aria-disabled", "true");
    await page.getByRole("button", { name: "Pages and layers" }).click();
    await expect(page.getByRole("button", { name: "Actions for Page 1" })).toBeVisible();

    const notesScene = emptyScene();
    notesScene.nodes.push(noteOf("notes-1", "A loose note", 0, 0));
    const notesId = await newCanvas(page, "Notes only canvas", notesScene);
    await page.goto(`/canvas/${notesId}`);
    await expect(page.locator("[data-node-id='notes-1']")).toBeVisible();
    await expect(page.locator(".canvas-empty")).toHaveCount(0);
    await expect(buttonByName(page, "Add comment")).toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Play")).toHaveAttribute("aria-disabled", "true");

    const blankScene = emptyScene();
    blankScene.pages.push({ id: "page-2", name: "Blank" });
    blankScene.frames.push(frameOf(blankScene, "frame-1", "Artboard 1"));
    const blankId = await newCanvas(page, "Blank page canvas", blankScene);
    await page.goto(`/canvas/${blankId}`);
    await expect(page.locator("[data-frame-id='frame-1']")).toBeVisible();
    await page.getByRole("button", { name: "Pages and layers" }).click();
    await page.getByRole("option", { name: /Blank/ }).click();
    await expect(page.getByRole("listbox", { name: "Pages and layers" })).toBeVisible();
    await expect(page.locator("[data-frame-id='frame-1']")).toHaveCount(0);
    await expect(page.locator(".canvas-empty")).toBeVisible();
    await expect(page.getByRole("listbox", { name: "Pages and layers" }).getByRole("option")).toHaveCount(2);
    await page.getByRole("option", { name: /Page 1/ }).click();
    await expect(page.locator("[data-frame-id='frame-1']")).toBeVisible();
  });

  test("a delayed draft shows the loading frame with the same bar and three skeletons", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Delayed canvas", scene);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/artifacts/${id}/scene`, async (route) => {
      await gate;
      await route.continue();
    });
    const navigation = page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artifact-frame]")).toBeVisible();
    await expect(page.locator(".canvas-loading-frame")).toHaveCount(3);
    await expect(page.getByRole("status").filter({ hasText: "Loading design…" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Tools" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pages and layers" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Select" })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Rectangle" })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("link", { name: "Back to library" })).toBeVisible();
    release();
    await navigation;
    await expect(page.locator("[data-frame-id='frame-1']")).toBeVisible();
    await expect(page.locator(".canvas-loading-frame")).toHaveCount(0);
  });

  test("an old version is read-only and compare keeps only its navigator", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    scene.frames.push(frameOf(scene, "frame-2", "Artboard 2", { x: 1380 }));
    const id = await newCanvas(page, "Versioned canvas", scene);
    const firstSave = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "frame-1" ? { ...frame, x: 12 } : frame)),
    });
    const secondSave = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "frame-1" ? { ...frame, x: 24 } : frame)),
    });
    const revisions = await revisionsOf(page, id);
    const olderNumber = revisions.find((revision) => revision.id === firstSave.revisionId)?.revisionNumber;
    const currentNumber = revisions.find((revision) => revision.id === secondSave.revisionId)?.revisionNumber;
    if (olderNumber === undefined || currentNumber === undefined) throw new Error("the saved revisions are listed");
    const older = { id: firstSave.revisionId, revisionNumber: olderNumber };
    await page.goto(`/canvas/${id}?revision=${older.id}`);
    await expect(buttonByName(page, "Back to the current version")).toBeVisible();
    await expect(toolByName(page, "Artboard")).toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Undo")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-disabled", "true");
    await page
      .locator(".canvas-frame[data-frame-id]")
      .first()
      .getByRole("button", { name: /^Select / })
      .click();
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Download PNG" })).not.toHaveAttribute("aria-disabled", "true");
    await expect(inspector.getByRole("button", { name: "Lock position" })).toHaveAttribute("aria-disabled", "true");
    await expect(inspector.getByRole("combobox", { name: "Page" })).toBeDisabled();
    await page.getByRole("button", { name: /Viewing version .* Open the history/ }).click();
    const historyPanel = page.locator("aside[aria-label='Version history']");
    await expect(historyPanel).toBeVisible();
    await historyPanel
      .getByRole("button", { name: `Compare version ${older.revisionNumber} with the current one` })
      .click();
    await expect(historyPanel).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toHaveCount(0);
    const navigator = page.getByRole("toolbar", { name: "Compare versions" });
    await expect(navigator).toBeVisible();
    await expect(navigator).toContainText("1 of 2");
    await page.getByRole("button", { name: /Viewing version .* Open the history/ }).click();
    await expect(historyPanel).toBeVisible();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
    await expect(historyPanel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(historyPanel).toHaveCount(0);
    await expect(navigator).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(navigator).toContainText("2 of 2");
    const compareUrl = new URL(page.url());
    expect(compareUrl.searchParams.get("frame")).not.toBeNull();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("toolbar", { name: "Compare versions" })).toHaveCount(0);
    const exited = new URL(page.url());
    expect(exited.searchParams.get("compare")).toBeNull();
    expect(exited.searchParams.get("frame")).toBeNull();
    await expect(page.locator("aside[aria-label='Artboard inspector']")).toHaveCount(0);
  });

  test("an agent working never locks the canvas tools and shows its notice", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1", { html: undefined, mode: undefined, nodes: [] }));
    const id = await newCanvas(page, "Agent canvas", scene);
    await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          progressSeq: 1,
          shareableSeq: 0,
          generation: {
            sessionId: "session-1",
            artifactId: id,
            tabId: "main",
            kind: "canvas",
            title: "Agent canvas",
            status: "active",
            activity: "working",
            currentIntent: null,
            progressSeq: 1,
            shareableSeq: 0,
            reservations: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            lastActivityAt: "2026-01-01T00:00:00.000Z",
            closedAt: null,
          },
          shareable: { kind: "canvas", scene: { formatVersion: 2, frames: [], pages: scene.pages }, frames: [] },
        }),
      });
    });
    await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
    });
    await page.goto(`/canvas/${id}`);
    const workingStatus = page.locator("[data-artifact-bar]").getByRole("button", { name: "An agent is working" });
    await expect(workingStatus).toBeVisible();
    const accessibleStatus = page.locator("[data-artifact-bar]").getByRole("status");
    await expect(accessibleStatus).toHaveText("An agent is working");
    await expect(accessibleStatus).toHaveClass(/sr-only/);
    await expect(page.getByRole("status").filter({ hasText: /^Agent is working$/ })).toHaveCount(0);
    await expect(
      page.getByText(/^(Agent is (working|preparing|designing|waiting)|Reserved screen:|The agent is working here)/),
    ).toHaveCount(0);
    await expect(toolByName(page, "Artboard")).not.toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Rectangle")).not.toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Add comment")).not.toHaveAttribute("aria-disabled", "true");
  });

  test("comment picking shows its notice, and sending or discarding returns focus to Add comment", async ({ page }) => {
    await page.goto(CANVAS);
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-pressed", "true");
    const catcher = page.locator(".scene-comment-catcher").first();
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the catcher has no box");
    await page.mouse.click(
      catcherBox.x + (100 / 1280) * catcherBox.width,
      catcherBox.y + (45 / 800) * catcherBox.height,
    );
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dock).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add comment" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(page.locator("aside").filter({ has: page.getByRole("heading", { name: "Comments" }) })).toBeVisible();
  });

  test("Play from an inactive frame and from the inspector open inside the canvas shell and keep the camera", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const frames = page.locator(".canvas-frame[data-frame-id]");
    const second = frames.nth(1);
    await expect(second).toBeVisible();
    const secondId = await second.getAttribute("data-frame-id");
    if (secondId === null) throw new Error("the second frame has no id");
    const playHere = second.getByRole("button", { name: "Play from here" });
    await expect(playHere).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await playHere.click();
    const playStage = page.locator(".canvas-play-stage");
    await expect(playStage).toBeVisible();
    const playUrl = new URL(page.url());
    expect(playUrl.searchParams.get("view")).toBe("play");
    expect(playUrl.searchParams.get("frame")).toBe(secondId);
    await expect(page.getByRole("button", { name: "Exit" })).toBeVisible();
    const playTools = page.getByRole("toolbar", { name: "Tools" });
    await expect(playTools.getByRole("button", { name: "Restart from the first screen" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Pages and layers" })).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toHaveCount(0);
    await page.keyboard.press("a");
    await expect(toolByName(page, "Artboard")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(playStage).toHaveCount(0);
    await expect(second).toBeVisible();
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await second.getByRole("button", { name: /^Select / }).click();
    await expect(inspector).toBeVisible();
    await inspector.getByRole("button", { name: "Play" }).click();
    await expect(playStage).toBeVisible();
    await expect(page.getByRole("button", { name: "Exit" })).toBeVisible();
    await page.getByRole("button", { name: "Exit" }).click();
    await expect(playStage).toHaveCount(0);
    await expect(second).toBeVisible();
  });

  test("Play steps, restarts, changes width, toggles full screen and exits with X", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Inicio", { mode: "fluid" }));
    scene.frames.push(frameOf(scene, "frame-2", "Reserva", { mode: "fluid" }));
    scene.frames.push(frameOf(scene, "frame-3", "Confirmada", { mode: "fluid" }));
    const id = await newCanvas(page, "Playable canvas", scene);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(`/canvas/${id}`);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const playStage = page.locator(".canvas-play-stage");
    await expect(playStage).toBeVisible();
    const opened = new URL(page.url());
    expect(opened.searchParams.get("view")).toBe("play");
    expect(opened.searchParams.get("frame")).toBe("frame-1");
    const tools = page.getByRole("toolbar", { name: "Tools" });
    await expect(tools.getByText("1 / 3")).toBeVisible();
    const previous = tools.getByRole("button", { name: "Previous screen" });
    await expect(previous).toHaveAttribute("aria-disabled", "true");
    await previous.click({ force: true });
    await expect(tools.getByText("1 / 3")).toBeVisible();
    await tools.getByRole("button", { name: "Next screen" }).click();
    await expect(tools.getByText("2 / 3")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("frame")).toBe("frame-2");
    await tools.getByRole("button", { name: "Next screen" }).click();
    await expect(tools.getByText("3 / 3")).toBeVisible();
    await expect(tools.getByRole("button", { name: "Next screen" })).toHaveAttribute("aria-disabled", "true");
    await tools.getByRole("button", { name: "Restart from the first screen" }).click();
    await expect(tools.getByText("1 / 3")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("frame")).toBe("frame-1");
    await expect(tools.getByRole("button", { name: "Desktop width" })).toHaveAttribute("aria-pressed", "true");
    await tools.getByRole("button", { name: "Phone width" }).click();
    await expect(tools.getByRole("button", { name: "Phone width" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => new URL(page.url()).searchParams.get("width")).toBe("390");
    await tools.getByRole("button", { name: "Full screen" }).click();
    await expect(tools.getByRole("button", { name: "Leave full screen" })).toBeVisible();
    await tools.getByRole("button", { name: "Leave full screen" }).click();
    await expect(tools.getByRole("button", { name: "Full screen" })).toBeVisible();
    const darkPlay = await playStage.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(darkPlay).toBe("rgb(5, 7, 6)");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? "")).toBe("light");
    const lightPlay = await playStage.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(lightPlay).toBe("rgb(228, 229, 225)");
    await page.getByRole("button", { name: "Exit" }).click();
    await expect(playStage).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("view")).toBeNull();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/canvas/${id}?view=play&frame=frame-1&width=390`);
    await expect(page.locator(".canvas-play-stage")).toBeVisible();
    await expect(page.getByRole("button", { name: "Phone width" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Desktop width" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Restart from the first screen" })).toBeVisible();
  });

  test("Play keeps a comment draft open while Esc closes draft, pick and Play in that order", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Inicio", { mode: "fluid" }));
    const id = await newCanvas(page, "Play comments canvas", scene);
    await page.goto(`/canvas/${id}?view=play&frame=frame-1`);
    const playStage = page.locator(".canvas-play-stage");
    await expect(playStage).toBeVisible();
    const add = page.getByRole("button", { name: "Add comment" });
    await add.click();
    await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
    await expect(add).toHaveAttribute("aria-pressed", "true");
    const catcher = page.locator(".canvas-play-stage .scene-comment-catcher");
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the play catcher has no box");
    await page.mouse.click(
      catcherBox.x + (100 / 1280) * catcherBox.width,
      catcherBox.y + (45 / 800) * catcherBox.height,
    );
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dock).toHaveCount(0);
    await expect(playStage).toBeVisible();
    await expect(add).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(add).toHaveAttribute("aria-pressed", "false");
    await expect(playStage).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(playStage).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("view")).toBeNull();
  });

  test("the name button selects one artboard, reopens the same inspector and replaces other panels", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const name = frame.getByRole("button", { name: /^Select / });
    await name.focus();
    await page.keyboard.press("Enter");
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await expect(inspector).toBeVisible();
    await expect(page.locator("aside")).toHaveCount(1);
    await inspector.getByRole("button", { name: "Close" }).click();
    await expect(inspector).toHaveCount(0);
    await name.click();
    await expect(inspector).toBeVisible();
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(page.locator("aside")).toHaveCount(1);
    await expect(inspector).toHaveCount(0);
    await name.click();
    await expect(inspector).toBeVisible();
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(inspector).toHaveCount(0);
  });

  test("a first click selects the artboard and a second click on the rendered heading selects the element", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    await expect(frame.locator("iframe")).toBeVisible({ timeout: 10_000 });
    const box = await frame.boundingBox();
    if (box === null) throw new Error("the artboard has no bounding box");
    const headingX = box.x + (90 / 1280) * box.width;
    const headingY = box.y + (40 / 800) * box.height;
    await page.mouse.click(headingX, headingY);
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await expect(inspector).toBeVisible();
    await page.mouse.click(headingX, headingY);
    await expect(page.locator("aside[aria-label='Element inspector']")).toBeVisible({ timeout: 5_000 });
  });

  test("entering Interact clears selection and inspector, and one iframe Escape returns focus", async ({ page }) => {
    await page.goto(CANVAS);
    const frames = page.locator(".canvas-frame[data-frame-id]");
    const first = frames.first();
    const second = frames.nth(1);
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toBeVisible();
    const firstInteract = first.getByRole("button", { name: "Interact here" });
    await expect(firstInteract).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await firstInteract.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Click where you want to comment" })).toHaveCount(0);
    await expect(page.locator(".scene-comment-catcher, .canvas-comments-catcher")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "You’re using this screen" })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(first.locator("iframe")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName ?? "")).toBe("IFRAME");
    await page.keyboard.press("Escape");
    await expect(first.getByRole("button", { name: "Interact here" })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(first.getByRole("button", { name: "Interact here" })).toBeFocused();

    await second.getByRole("button", { name: /^Select / }).click();
    await expect(inspector).toBeVisible();
    const secondInteract = second.getByRole("button", { name: "Interact here" });
    await expect(secondInteract).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await secondInteract.click();
    await expect(inspector).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Stop interacting" })).toHaveAttribute("aria-pressed", "true");
    await expect(second.locator("iframe")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName ?? "")).toBe("IFRAME");
    await page.keyboard.press("Escape");
    await expect(second.getByRole("button", { name: "Interact here" })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Interact here" })).toBeFocused();
  });

  test("opening the menu while interacting dismisses the menu first and keeps the live frame", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const interact = frame.getByRole("button", { name: "Interact here" });
    await expect(interact).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await interact.click();
    await expect(page.getByRole("status").filter({ hasText: "You’re using this screen" })).toBeVisible();
    await expect(frame.getByRole("button", { name: "Stop interacting" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: /^Menu:/ }).click();
    const menu = page.getByRole("menu", { name: /^Menu:/ });
    await expect(menu).toBeVisible();
    const shield = page.locator("[data-canvas-dismiss]");
    await expect(shield).toBeVisible();
    const shieldBox = await shield.boundingBox();
    if (shieldBox === null) throw new Error("the dismiss shield has no box");
    await page.mouse.click(shieldBox.x + shieldBox.width / 2, shieldBox.y + shieldBox.height / 2);
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "You’re using this screen" })).toBeVisible();
    await expect(page.locator("[data-canvas-dismiss]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(frame.getByRole("button", { name: "Interact here" })).toBeVisible();
  });

  test("outside presses on the shield dismiss the status and Share windows without hitting the stage", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
    await statusButton.click();
    const statusWindow = page.locator("#artifact-status-window");
    await expect(statusWindow).toBeVisible();
    let shield = page.locator("[data-canvas-dismiss]");
    await expect(shield).toBeVisible();
    let shieldBox = await shield.boundingBox();
    if (shieldBox === null) throw new Error("the dismiss shield has no box");
    await page.mouse.click(shieldBox.x + shieldBox.width / 2, shieldBox.y + shieldBox.height / 2);
    await expect(statusWindow).toHaveCount(0);
    await expect(page.locator("[data-canvas-dismiss]")).toHaveCount(0);

    await page.getByRole("button", { name: "Share" }).click();
    const share = page.getByRole("dialog", { name: "Share" });
    await expect(share).toBeVisible();
    shield = page.locator("[data-canvas-dismiss]");
    await expect(shield).toBeVisible();
    shieldBox = await shield.boundingBox();
    if (shieldBox === null) throw new Error("the dismiss shield has no box");
    await page.mouse.click(shieldBox.x + shieldBox.width / 2, shieldBox.y + shieldBox.height / 2);
    await expect(share).toHaveCount(0);
    await expect(page.locator("[data-canvas-dismiss]")).toHaveCount(0);
  });

  test("comment placement stays inside the stage after a zoom and resize", async ({ page }) => {
    await page.goto(CANVAS);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("button", { name: "Add comment" }).click();
    const catcher = page.locator(".scene-comment-catcher").first();
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the catcher has no box");
    await page.mouse.click(catcherBox.x + 30, catcherBox.y + 30);
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    const stageBox = await page.locator(".canvas-stage").boundingBox();
    const dockBox = await dock.boundingBox();
    if (stageBox === null || dockBox === null) throw new Error("the dock or stage has no box");
    expect(dockBox.x).toBeGreaterThanOrEqual(stageBox.x + 7);
    expect(dockBox.x + dockBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width - 7);
    await page.setViewportSize({ width: 1100, height: 760 });
    await expect(dock).toBeVisible();
    const resized = await page.locator(".canvas-stage").boundingBox();
    const dockResized = await dock.boundingBox();
    if (resized === null || dockResized === null) throw new Error("the resized dock has no box");
    expect(dockResized.x).toBeGreaterThanOrEqual(resized.x + 7);
    expect(dockResized.x + dockResized.width).toBeLessThanOrEqual(resized.x + resized.width - 7);
    await page.keyboard.press("Escape");
    await expect(dock).toHaveCount(0);
  });

  test("copy link from the title and from the artboard inspector reopen the intended view", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    scene.frames.push(frameOf(scene, "frame-2", "Artboard 2", { x: 1380 }));
    const id = await newCanvas(page, "Copy link canvas", scene);
    const saved = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "frame-1" ? { ...frame, x: 16 } : frame)),
    });
    await page.addInitScript(() => {
      const store = window as unknown as { __copied?: string };
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            store.__copied = text;
          },
        },
      });
    });
    await page.goto(`/canvas/${id}?frame=frame-1&page=page-1`);
    await page.getByRole("button", { name: /^Menu:/ }).click();
    await page.getByRole("menuitem", { name: /Copy link to this artifact/ }).click();
    await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
    const artifactLink = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? "");
    const artifactUrl = new URL(artifactLink);
    expect(artifactUrl.pathname).toBe(`/canvas/${id}`);
    expect(artifactUrl.search).toBe("");
    expect(artifactUrl.hash).toBe("");

    await page.goto(`/canvas/${id}?revision=${saved.revisionId}&page=page-1`);
    const frame = page.locator(".canvas-frame[data-frame-id='frame-1']");
    await expect(frame).toBeVisible();
    await frame.getByRole("button", { name: /^Select / }).click();
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await expect(inspector).toBeVisible();
    await inspector.getByRole("button", { name: "Copy link to this artboard" }).click();
    await expect(inspector.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
    const artboardLink = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? "");
    const artboardUrl = new URL(artboardLink);
    expect(artboardUrl.pathname).toBe(`/canvas/${id}`);
    expect(artboardUrl.searchParams.get("frame")).toBe("frame-1");
    expect(artboardUrl.searchParams.get("page")).toBe("page-1");
    expect(artboardUrl.searchParams.get("revision")).toBe(saved.revisionId);
    expect([...artboardUrl.searchParams.keys()].sort()).toEqual(["frame", "page", "revision"]);
    expect(artboardUrl.hash).toBe("");
    await page.goto(artboardLink);
    await expect(page.locator(".canvas-frame[data-frame-id='frame-1']")).toHaveAttribute(
      "data-artboard-selected",
      "true",
    );
    await expect(inspector).toBeVisible();
    const reopened = new URL(page.url());
    expect(reopened.searchParams.get("frame")).toBe("frame-1");
    expect(reopened.searchParams.get("page")).toBe("page-1");
    expect(reopened.searchParams.get("revision")).toBe(saved.revisionId);
    expect([...reopened.searchParams.keys()].sort()).toEqual(["frame", "page", "revision"]);
  });

  test("comparison exit clears the frame and inspector for return, revision choice, restore and error", async ({
    page,
  }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    scene.frames.push(frameOf(scene, "frame-2", "Artboard 2", { x: 1380 }));
    const id = await newCanvas(page, "Compare exit canvas", scene);
    const firstSave = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "frame-1" ? { ...frame, x: 12 } : frame)),
    });
    const secondSave = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "frame-1" ? { ...frame, x: 24 } : frame)),
    });
    const revisions = await revisionsOf(page, id);
    const olderNumber = revisions.find((revision) => revision.id === firstSave.revisionId)?.revisionNumber;
    const currentNumber = revisions.find((revision) => revision.id === secondSave.revisionId)?.revisionNumber;
    if (olderNumber === undefined || currentNumber === undefined) throw new Error("the saved revisions are listed");
    const older = { id: firstSave.revisionId, revisionNumber: olderNumber };
    const current = { id: secondSave.revisionId, revisionNumber: currentNumber };
    const compareUrl = `/canvas/${id}?revision=${older.id}&compare=${current.id}&frame=frame-1`;
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    const expectCleared = async (revision: string | null) => {
      await expect.poll(() => new URL(page.url()).searchParams.get("compare")).toBeNull();
      await expect.poll(() => new URL(page.url()).searchParams.get("frame")).toBeNull();
      await expect.poll(() => new URL(page.url()).searchParams.get("revision")).toBe(revision);
      await expect(page.getByRole("toolbar", { name: "Compare versions" })).toHaveCount(0);
      await expect(inspector).toHaveCount(0);
      await expect(page.locator("aside[aria-label='Version history']")).toHaveCount(0);
    };

    await page.goto(compareUrl);
    await expect(page.getByRole("toolbar", { name: "Compare versions" })).toBeVisible();
    await page.getByRole("button", { name: "Back to the current version" }).click();
    await expectCleared(null);

    await page.goto(compareUrl);
    await page.getByRole("button", { name: /Viewing version .* Open the history/ }).click();
    await page.getByRole("button", { name: `View version ${older.revisionNumber}` }).click();
    await expectCleared(older.id);

    await page.goto(compareUrl);
    await page.route(`**/api/artifacts/${id}/revisions/${older.id}/restore`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ revisionId: current.id, revisionNumber: current.revisionNumber + 1 }),
      });
    });
    await page.getByRole("button", { name: /Viewing version .* Open the history/ }).click();
    await page.getByRole("button", { name: `Restore version ${older.revisionNumber}` }).click();
    await expectCleared(null);
    await page.unroute(`**/api/artifacts/${id}/revisions/${older.id}/restore`);

    await page.route(`**/api/artifacts/${id}/published**`, async (route) => {
      const requested = new URL(route.request().url()).searchParams.get("revision");
      if (requested === current.id) {
        await route.fulfill({
          status: 404,
          contentType: "application/json",
          body: JSON.stringify({ error: "not_found" }),
        });
        return;
      }
      await route.continue();
    });
    await page.goto(compareUrl);
    await page.getByText("Back to current").click();
    await expectCleared(null);
    await page.unroute(`**/api/artifacts/${id}/published**`);
  });

  test("a reader downloads real PNGs at both scales from the displayed revision without draft requests", async ({
    page,
    browser,
  }) => {
    test.setTimeout(60_000);
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Export canvas", scene);
    const saved = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => ({ ...frame, x: 16 })),
    });
    const cookie = await addReader(page, id);
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: "artiflow.session_token",
        value: cookie,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const viewer = await context.newPage();
    try {
      const picks: string[] = [];
      const writes: string[] = [];
      viewer.on("request", (request) => {
        const url = request.url();
        if (!url.includes(`/api/artifacts/${id}`)) return;
        if (url.includes("/pick")) picks.push(url);
        if (request.method() !== "GET") writes.push(`${request.method()} ${url}`);
      });
      await viewer.goto(`${ORIGIN}/canvas/${id}`);
      await expect(viewer.locator(".canvas-frame[data-frame-id='frame-1']")).toBeVisible({ timeout: 10_000 });
      await expect(viewer.getByRole("button", { name: "Share" })).toHaveCount(0);
      await expect(viewer.getByRole("button", { name: "Add comment" })).toHaveCount(0);
      const frame = viewer.locator(".canvas-frame[data-frame-id='frame-1']");
      await frame.getByRole("button", { name: /^Select / }).click();
      const inspector = viewer.locator("aside[aria-label='Artboard inspector']");
      const download = inspector.getByRole("button", { name: "Download PNG" });
      await expect(download).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
      const scale = inspector.getByRole("group", { name: "Export scale" });
      for (const value of ["1", "2"]) {
        const choice = scale.getByRole("button", { name: `${value}x` });
        await choice.click();
        await expect(choice).toHaveAttribute("aria-pressed", "true");
        const [savedFile] = await Promise.all([viewer.waitForEvent("download"), download.click()]);
        expect(savedFile.suggestedFilename()).toMatch(/\.png$/);
        if (value === "2") expect(savedFile.suggestedFilename()).toContain("-2x.png");
        expect(await pngSizeOf(savedFile)).toEqual({
          width: 1280 * Number(value),
          height: 800 * Number(value),
        });
      }
      expect(picks.length).toBeGreaterThan(0);
      expect(picks.every((url) => url.includes(`/published/frames/frame-1/pick?revision=${saved.revisionId}`))).toBe(
        true,
      );
      expect(picks.some((url) => !url.includes("/published/frames/"))).toBe(false);
      expect(writes).toEqual([]);

      await viewer.route(`**/api/artifacts/${id}/published/frames/frame-1/pick**`, async (route) => {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "artboard_unavailable" }),
        });
      });
      await scale.getByRole("button", { name: "1x" }).click();
      await download.click();
      await expect(inspector.getByRole("alert")).toContainText("The PNG could not be captured from this artboard.");
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("menu, status and Share dismiss on card presses in design and live modes and the next press reaches the card", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
    const windows = [
      async () => {
        await page.getByRole("button", { name: /^Menu:/ }).click();
        return page.getByRole("menu", { name: /^Menu:/ });
      },
      async () => {
        await statusButton.click();
        return page.locator("#artifact-status-window");
      },
      async () => {
        await page.getByRole("button", { name: "Share" }).click();
        return page.getByRole("dialog", { name: "Share" });
      },
    ];
    for (const live of [false, true]) {
      if (live) {
        const interact = frame.getByRole("button", { name: "Interact here" });
        await expect(interact).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
        await interact.click();
        await expect(page.getByRole("status").filter({ hasText: "You’re using this screen" })).toBeVisible();
      }
      for (const open of windows) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const windowLocator = await open();
          await expect(windowLocator).toBeVisible();
          const shield = page.locator("[data-canvas-dismiss]");
          await expect(shield).toBeVisible();
          const box = await frame.boundingBox();
          if (box === null) throw new Error("the card has no box");
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          await page.mouse.click(x, y);
          await expect(windowLocator).toHaveCount(0);
          await expect(page.locator("[data-canvas-dismiss]")).toHaveCount(0);
          if (live) {
            await expect(frame.getByRole("button", { name: "Stop interacting" })).toHaveAttribute(
              "aria-pressed",
              "true",
            );
            await expect
              .poll(() =>
                page.evaluate(({ px, py }) => document.elementFromPoint(px, py)?.tagName ?? "", { px: x, py: y }),
              )
              .toBe("IFRAME");
            await page.mouse.click(x, y);
            await expect(frame.getByRole("button", { name: "Stop interacting" })).toHaveAttribute(
              "aria-pressed",
              "true",
            );
          } else {
            await expect(inspector).toHaveCount(0);
            await page.mouse.click(x, y);
            await expect(inspector).toBeVisible();
            await inspector.getByRole("button", { name: "Close" }).click();
            await expect(inspector).toHaveCount(0);
            await page.keyboard.press("Escape");
          }
        }
      }
      if (live) {
        await frame.getByRole("button", { name: "Stop interacting" }).click();
        await expect(frame.getByRole("button", { name: "Interact here" })).toBeVisible();
      }
    }
  });

  test("agent reservations withdraw by id with failure notice and Follow resumes", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Reserved canvas", scene);
    const liveSnapshot = () => ({
      progressSeq: 1,
      shareableSeq: 0,
      generation: {
        sessionId: "session-1",
        artifactId: id,
        tabId: "main",
        kind: "canvas",
        title: "Reserved canvas",
        status: "active",
        activity: "working",
        currentIntent: { label: "Booking", reservationId: "res-1" },
        progressSeq: 1,
        shareableSeq: 0,
        reservations: [
          {
            id: "res-1",
            label: "Booking",
            state: "pending",
            placement: { pageId: "page-1", x: 1400, y: 0, w: 390, h: 844 },
          },
        ],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        lastActivityAt: "2026-01-01T00:00:00.000Z",
        closedAt: null,
      },
      shareable: { kind: "canvas", scene: { formatVersion: 2, frames: [], pages: scene.pages }, frames: [] },
    });
    await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(liveSnapshot()) });
    });
    await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "" });
    });
    const withdrawBodies: { reservationId?: string }[] = [];
    let refuse = true;
    await page.route(`**/api/artifacts/${id}/generation/withdraw`, async (route) => {
      withdrawBodies.push(route.request().postDataJSON() as { reservationId?: string });
      if (refuse) {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "operation_rejected" }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(liveSnapshot()) });
    });
    await page.goto(`/canvas/${id}`);
    const reservation = page.locator("[data-reservation-id='res-1']");
    await expect(reservation).toBeVisible();
    const stage = page.locator(".canvas-stage");
    const stageBox = await stage.boundingBox();
    if (stageBox === null) throw new Error("the stage has no box");
    const inView = (box: { x: number; y: number; width: number; height: number }) =>
      box.x + box.width > stageBox.x &&
      box.x < stageBox.x + stageBox.width &&
      box.y + box.height > stageBox.y &&
      box.y < stageBox.y + stageBox.height;
    await page.mouse.click(stageBox.x + stageBox.width - 40, stageBox.y + 80);
    await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
    await page.mouse.wheel(1600, 1200);
    await page.waitForTimeout(300);
    const panned = await reservation.boundingBox();
    if (panned === null) throw new Error("the reservation has no box");
    expect(inView(panned)).toBe(false);
    const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
    await statusButton.click();
    const statusWindow = page.locator("#artifact-status-window");
    await expect(statusWindow).toBeVisible();
    const follow = statusWindow.getByRole("button", { name: "Follow" });
    await expect(follow).toBeVisible();
    const surface = page.locator(".canvas-surface");
    const beforeFollow = await surface.getAttribute("style");
    await follow.click();
    await expect(statusWindow).toHaveCount(0);
    await expect.poll(() => surface.getAttribute("style")).not.toBe(beforeFollow);
    await expect
      .poll(async () => {
        const box = await reservation.boundingBox();
        return box !== null && inView(box);
      })
      .toBe(true);
    await statusButton.click();
    await expect(statusWindow).toBeVisible();
    const remove = statusWindow.getByRole("button", { name: "Remove reserved screen Booking" });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect(statusWindow.getByRole("alert")).toContainText(
      "The Agent is already delivering this screen, so it stays.",
    );
    await expect(page.locator("[data-reservation-id='res-1']")).toBeVisible();
    refuse = false;
    await remove.click();
    await expect(page.locator("[data-reservation-id='res-1']")).toHaveCount(0);
    expect(withdrawBodies.map((body) => body.reservationId)).toEqual(["res-1", "res-1"]);
  });

  test("keyboard close restores the artboard name, replacement keeps focus, and a removed opener falls back to the stage", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const opener = frame.getByRole("button", { name: /^Select / });
    const inspector = page.locator("aside[aria-label='Artboard inspector']");
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await inspector.getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(opener).toBeFocused();

    const secondOpener = page
      .locator(".canvas-frame[data-frame-id]")
      .nth(1)
      .getByRole("button", { name: /^Select / });
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await secondOpener.focus();
    await page.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole("heading", { name: /Artboard 2/ })).toBeVisible();
    await inspector.getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(secondOpener).toBeFocused();

    await opener.click();
    await expect(inspector).toBeVisible();
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(inspector).toHaveCount(0);
    await expect(opener).not.toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("aside[aria-label='Comments']")).toHaveCount(0);

    await opener.click();
    await expect(inspector).toBeVisible();
    await opener.evaluate((node) => node.remove());
    await inspector.getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    expect(await page.locator(".canvas-stage").evaluate((node) => node === document.activeElement)).toBe(true);
  });

  test("Add comment pressed before the comments load still starts picking", async ({ page }) => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/artifacts/**/comments", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(CANVAS);
    const add = page.getByRole("button", { name: "Add comment" });
    await add.click();
    const loaded = page.waitForResponse((response) => response.url().endsWith("/comments"));
    release();
    await loaded;
    await expect(page.locator(".scene-comment-catcher").first()).toBeVisible();
    await expect(add).toHaveAttribute("aria-pressed", "true");
  });

  test("a failed comment send keeps the typed text and its inline error", async ({ page }) => {
    await page.route("**/api/artifacts/**/comments", async (route) => {
      if (route.request().method() === "POST") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "server_error" }),
        });
        return;
      }
      await route.continue();
    });
    await page.goto(CANVAS);
    await page.getByRole("button", { name: "Add comment" }).click();
    const catcher = page.locator(".scene-comment-catcher").first();
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the catcher has no box");
    await page.mouse.click(
      catcherBox.x + (100 / 1280) * catcherBox.width,
      catcherBox.y + (45 / 800) * catcherBox.height,
    );
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    const field = dock.locator('textarea[aria-label="Comment"]');
    await field.fill("Keep this");
    await dock.getByRole("button", { name: "Send" }).click();
    await expect(dock.getByRole("alert")).toBeVisible();
    await expect(field).toHaveValue("Keep this");
    await page.keyboard.press("Escape");
    await expect(dock).toHaveCount(0);
  });

  test("header actions leave an unsent comment draft untouched", async ({ page }) => {
    await page.goto(CANVAS);
    await page.getByRole("button", { name: "Add comment" }).click();
    const catcher = page.locator(".scene-comment-catcher").first();
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the catcher has no box");
    await page.mouse.click(
      catcherBox.x + (100 / 1280) * catcherBox.width,
      catcherBox.y + (45 / 800) * catcherBox.height,
    );
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    const field = dock.locator('textarea[aria-label="Comment"]');
    await field.fill("Keep this");
    const other = page.locator(".canvas-frame[data-frame-id]").nth(1);
    const otherPlay = other.getByRole("button", { name: "Play from here" });
    const otherInteract = other.getByRole("button", { name: "Interact here" });
    await expect(otherPlay).toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await expect(otherInteract).toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await expect(other.getByRole("button", { name: /^Select / })).toHaveAttribute("aria-disabled", "true");
    await other.getByRole("button", { name: /^Select / }).click({ force: true });
    await otherPlay.click({ force: true });
    await otherInteract.click({ force: true });
    await expect(dock).toBeVisible();
    await expect(field).toHaveValue("Keep this");
    await expect(page.locator("aside[aria-label='Artboard inspector']")).toHaveCount(0);
    await expect(page.locator(".canvas-play-stage")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: "You’re using this screen" })).toHaveCount(0);
  });

  test("the mobile Comments sheet takes and returns focus when the comment trigger is inert", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(CANVAS);
    const trigger = page.getByRole("button", { name: "Add comment" });
    await trigger.click();
    const catcher = page.locator(".scene-comment-catcher").first();
    await expect(catcher).toBeVisible({ timeout: 10_000 });
    const catcherBox = await catcher.boundingBox();
    if (catcherBox === null) throw new Error("the catcher has no box");
    await page.mouse.click(
      catcherBox.x + (100 / 1280) * catcherBox.width,
      catcherBox.y + (45 / 800) * catcherBox.height,
    );
    const dock = page.locator("[data-scene-comment-dock]");
    await expect(dock).toBeVisible();
    await dock.locator('textarea[aria-label="Comment"]').fill("Keep this");
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(page.locator("aside[aria-label='Comments']")).toBeVisible();
    await dock.locator('button[aria-label="Discard"]').click();
    await expect(dock).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.id ?? "")).toBe("document-comments");
    await page.locator("aside[aria-label='Comments']").getByRole("button", { name: "Close" }).click();
    await expect(page.locator("aside[aria-label='Comments']")).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("desktop panel offsets keep the tools centred and the zoom at 336 with only the percentage", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(CANVAS);
    await page.getByRole("button", { name: "Comments" }).click();
    const tools = page.getByRole("toolbar", { name: "Tools" });
    const box = await tools.boundingBox();
    if (box === null) throw new Error("the tools bar has no box");
    expect(Math.abs(box.x + box.width / 2 - 480)).toBeLessThan(3);
    expect(Math.abs(box.y + box.height - (800 - 16))).toBeLessThan(3);
    const zoom = page.getByRole("toolbar", { name: "Canvas zoom" });
    const zoomBox = await zoom.boundingBox();
    if (zoomBox === null) throw new Error("the zoom dock has no box");
    expect(Math.abs(1280 - (zoomBox.x + zoomBox.width) - 336)).toBeLessThan(3);
    await expect(zoom.getByRole("button")).toHaveCount(1);
    await expect(zoom.getByRole("button", { name: /Zoom level, \d+%/ })).toBeVisible();
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const frameBox = await frame.boundingBox();
    const stage = page.locator(".canvas-stage");
    const stageBox = await stage.boundingBox();
    if (frameBox === null || stageBox === null) throw new Error("the stage has no box");
    const panel = page.locator("aside").first();
    const panelBox = await panel.boundingBox();
    if (panelBox === null) throw new Error("the panel has no box");
    expect(Math.abs(panelBox.x - (1280 - 320))).toBeLessThan(2);
    expect(Math.abs(stageBox.x + stageBox.width - panelBox.x)).toBeLessThan(2);
  });

  test("canvas pins render 28px and preserve Deck's 20px base at non-unit zoom", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(CANVAS);
    await page.getByRole("button", { name: /Zoom level, \d+%/ }).click();
    await page.getByRole("menuitem", { name: /^200%/ }).click();
    for (const scheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? "")).toBe(scheme);
      const pins = await page.evaluate(() => {
        const frame = document.querySelector(".canvas-frame");
        if (frame === null) throw new Error("missing frame");
        const pin = document.createElement("button");
        pin.type = "button";
        pin.className = "scene-comment-pin";
        pin.textContent = "1";
        frame.appendChild(pin);
        const rect = pin.getBoundingClientRect();
        const pinStyle = getComputedStyle(pin);
        const deck = document.createElement("div");
        deck.className = "deck-slide";
        const deckPin = document.createElement("button");
        deckPin.type = "button";
        deckPin.className = "scene-comment-pin";
        deckPin.textContent = "1";
        deck.appendChild(deckPin);
        document.body.appendChild(deck);
        const deckRect = deckPin.getBoundingClientRect();
        const deckStyle = getComputedStyle(deckPin);
        const result = {
          canvas: [rect.width, rect.height],
          deck: [deckRect.width, deckRect.height],
          canvasColors: [pinStyle.backgroundColor, pinStyle.color],
          deckColors: [deckStyle.backgroundColor, deckStyle.color],
        };
        pin.remove();
        deck.remove();
        return result;
      });
      expect(Math.round(pins.canvas[0] ?? 0)).toBe(28);
      expect(Math.round(pins.canvas[1] ?? 0)).toBe(28);
      expect(Math.round(pins.deck[0] ?? 0)).toBe(20);
      expect(Math.round(pins.deck[1] ?? 0)).toBe(20);
      expect(pins.deckColors).toEqual(["rgb(255, 106, 43)", "rgb(23, 11, 5)"]);
      expect(pins.canvasColors).toEqual(
        scheme === "dark" ? ["rgb(255, 106, 43)", "rgb(23, 11, 5)"] : ["rgb(250, 90, 30)", "rgb(255, 255, 255)"],
      );
    }
  });
  test("the dark theme uses the design tokens", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(CANVAS);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    const stageColor = await page.locator(".canvas-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(stageColor).toBe("rgb(22, 28, 24)");
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme ?? "")).toBe("light");
    const lightColor = await page.locator(".canvas-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(lightColor).toBe("rgb(244, 244, 243)");
  });

  test("390px keeps the bars reachable, hides the zoom dock, and the sheet covers without focus leaks", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(CANVAS);
    const tools = page.getByRole("toolbar", { name: "Tools" });
    await expect(tools).toBeVisible();
    const toolsBox = await tools.boundingBox();
    if (toolsBox === null) throw new Error("the tools bar has no box");
    expect(Math.abs(toolsBox.height - 56)).toBeLessThan(2);
    expect(Math.abs(toolsBox.x - 76)).toBeLessThan(3);
    expect(Math.abs(390 - (toolsBox.x + toolsBox.width) - 12)).toBeLessThan(3);
    const lastTool = tools.getByRole("button").last();
    expect(await lastTool.evaluate((node) => getComputedStyle(node).position)).toBe("sticky");
    const scrollable = await tools.evaluate((node) => node.scrollWidth >= node.clientWidth);
    expect(scrollable).toBe(true);
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toBeHidden();
    const back = page.getByRole("link", { name: "Back to library" }).first();
    const backBox = await back.boundingBox();
    if (backBox === null) throw new Error("the back button has no box");
    expect(backBox.height).toBeGreaterThanOrEqual(44);
    expect(backBox.width).toBeGreaterThanOrEqual(40);
    const dock = page.getByRole("toolbar", { name: "Pages and layers" });
    const dockBox = await dock.boundingBox();
    if (dockBox === null) throw new Error("the dock has no box");
    expect(Math.abs(dockBox.x - 12)).toBeLessThan(2);
    expect(Math.abs(dockBox.width - 56)).toBeLessThan(2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const headerButton = page.locator(".canvas-artboard-header button").nth(1);
    const headerBox = await headerButton.boundingBox();
    if (headerBox === null) throw new Error("the header button has no box");
    expect(headerBox.height).toBeGreaterThanOrEqual(32);
    expect(Math.round(headerBox.width)).toBeGreaterThanOrEqual(40);
    const frame = page.locator("[data-frame-id]").first();
    await frame.click({ position: { x: 40, y: 6 } });
    const inspector = page.locator("aside").first();
    await expect(inspector).toBeVisible();
    for (const name of ["Lock position", "Download PNG", "Copy link to this artboard", "Play"]) {
      const actionBox = await inspector.getByRole("button", { name }).boundingBox();
      if (actionBox === null) throw new Error(`the ${name} action has no box`);
      expect(actionBox.height).toBeGreaterThanOrEqual(44);
      expect(actionBox.width).toBeGreaterThanOrEqual(44);
    }
    const panelBox = await inspector.boundingBox();
    if (panelBox === null) throw new Error("the sheet has no box");
    expect(panelBox.y).toBeGreaterThanOrEqual(844 * 0.45 - 2);
    const stageBox = await page.locator(".canvas-stage").boundingBox();
    if (stageBox === null) throw new Error("the stage has no box");
    expect(Math.abs(stageBox.y + stageBox.height - panelBox.y)).toBeLessThan(2);
    const focused = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>('[aria-label="Rectangle"]');
      button?.focus();
      return document.activeElement?.getAttribute("aria-label") ?? "";
    });
    expect(focused).not.toBe("Rectangle");
  });
});
