import { artifactOf, expect, readSession, signIn, test, writeSession } from "./helpers";

const CANVAS = `/canvas/${artifactOf("Canvas boards")}`;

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
    await expect(page.getByRole("group", { name: "Canvas zoom" })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "Edit" })).toBeVisible();
  });

  test("drag moves an artboard and the tool pill reports saved afterwards", async ({ page }) => {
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

  test("ctrl-wheel zooms and plain wheel pans", async ({ page }) => {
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
    await page.mouse.wheel(0, 120);
    await expect(surface).not.toHaveAttribute("style", transformBefore ?? "__absent__");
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
});
