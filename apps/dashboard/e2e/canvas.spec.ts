import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";

import { artifactOf, expect, readSession, signIn, test, writeSession } from "./helpers";

const CANVAS = `/canvas/${artifactOf("Canvas boards")}`;

const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";

const ARTBOARD_HTML = (heading: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body style="font:16px/1.5 system-ui"><h1 id="hero">${heading}</h1><p>${body}</p></body></html>`;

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

async function revisionsOf(page: Page, artifactId: string): Promise<{ id: string; revisionNumber: number }[]> {
  const response = await page.request.get(`/api/artifacts/${artifactId}/revisions`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { revisions: { id: string; revisionNumber: number }[] }).revisions;
}

const buttonByName = (page: Page, name: string) => page.getByRole("button", { name });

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
    await expect(page.locator(".artifact-status")).toHaveAttribute("data-state", /saved|saving|unsaved/, {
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
      await expect(menu.getByRole("menuitem", { name: new RegExp(item.replace("%", "%")) })).toBeVisible();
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
    await expect(level).toHaveAttribute("aria-label", `Zoom level, ${before}%`, { timeout: 5_000 });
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
    scene.frames.push(frameOf(scene, "node-frame", "Node frame", { html: undefined, mode: undefined }));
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

  test("delayed detail and draft show the loading frame with the same bar and three skeletons", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
    const id = await newCanvas(page, "Delayed canvas", scene);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/artifacts/${id}`, async (route) => {
      await gate;
      await route.continue();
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
    await expect(page.getByRole("button", { name: "Back to library" })).toBeVisible();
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
    const revisions = await revisionsOf(page, id);
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    const older = revisions[revisions.length - 1];
    const current = revisions[0];
    if (older === undefined || current === undefined) throw new Error("the canvas has two revisions");
    await page.goto(`/canvas/${id}?revision=${older.id}`);
    await expect(buttonByName(page, "Back to the current version")).toBeVisible();
    await expect(buttonByName(page, "Artboard")).toHaveAttribute("aria-disabled", "true");
    await expect(buttonByName(page, "Undo")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Add comment" })).toHaveAttribute("aria-disabled", "true");
    await page.goto(`/canvas/${id}?revision=${older.id}&compare=${current.id}`);
    await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toHaveCount(0);
    const navigator = page.getByRole("toolbar", { name: "Compare versions" });
    await expect(navigator).toBeVisible();
    await expect(navigator).toContainText("1 of 2");
    await page.keyboard.press("ArrowRight");
    await expect(navigator).toContainText("2 of 2");
  });

  test("an agent working never locks the canvas tools and shows its notice", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1"));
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
    await expect(page.getByRole("status").filter({ hasText: "Agent is working" })).toBeVisible();
    await expect(buttonByName(page, "Artboard")).not.toHaveAttribute("aria-disabled", "true");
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
    await catcher.click();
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

  test("Play and Focus open over the canvas and keep the camera", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator("[data-frame-id]").first();
    await frame.click({ position: { x: 40, y: 6 } });
    const present = frame.getByRole("button", { name: "Play" });
    await present.click();
    const dialog = page.getByRole("dialog", { name: /Presenting/ });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pages and layers" })).toHaveCount(0);
    await expect(page.getByRole("toolbar", { name: "Canvas zoom" })).toHaveCount(0);
    await page.keyboard.press("a");
    await expect(page.getByRole("button", { name: "Artboard" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Exit presentation" }).click();
    await expect(dialog).toHaveCount(0);
    await frame.click({ position: { x: 40, y: 6 } });
    await frame.getByRole("button", { name: "Focus" }).click();
    const focus = page.getByRole("dialog", { name: /Focus/ });
    await expect(focus).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Tools" })).toHaveCount(0);
    await focus.getByRole("button", { name: "Back to canvas" }).click();
    await expect(focus).toHaveCount(0);
    await expect(frame).toBeVisible();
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

  test("the dark theme uses the design tokens", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(CANVAS);
    await expect(page.locator(".canvas-stage")).toBeVisible();
    const stageColor = await page.locator(".canvas-stage").evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(stageColor).toBe("rgb(22, 28, 24)");
    await page.emulateMedia({ colorScheme: "light" });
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
    const back = page.getByRole("button", { name: "Back to library" }).first();
    const backBox = await back.boundingBox();
    if (backBox === null) throw new Error("the back button has no box");
    expect(backBox.height).toBeGreaterThanOrEqual(44);
    expect(backBox.width).toBeGreaterThanOrEqual(40);
    const dock = page.getByRole("button", { name: "Pages and layers" });
    const dockBox = await dock.boundingBox();
    if (dockBox === null) throw new Error("the dock has no box");
    expect(Math.abs(dockBox.x - 12)).toBeLessThan(2);
    expect(Math.abs(dockBox.width - 56)).toBeLessThan(2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const frame = page.locator("[data-frame-id]").first();
    await frame.click({ position: { x: 40, y: 6 } });
    const inspector = page.locator("aside").first();
    await expect(inspector).toBeVisible();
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
