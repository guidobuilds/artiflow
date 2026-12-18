import { artifactOf, expect, test } from "./helpers";

const TTL_MS = 6_000;

const liveBody = (input: {
  artifactId: string;
  kind: "markdown" | "canvas";
  tabId?: string;
  announcementId: string;
  target: Record<string, unknown>;
  expiresAt: string;
}) => ({
  progressSeq: 0,
  shareableSeq: 0,
  generation: null,
  shareable: null,
  announcement: {
    announcementId: input.announcementId,
    artifactId: input.artifactId,
    tabId: input.tabId ?? "main",
    kind: input.kind,
    target: input.target,
    createdAt: new Date(Date.now() - 1_000).toISOString(),
    expiresAt: input.expiresAt,
  },
});

const sseBody = (body: unknown) => `id: 0\ndata: ${JSON.stringify(body)}\n\n`;

test("an edit announcement shows the Agent cursor and blinking block in a document and expires on its own", async ({
  page,
}) => {
  const id = artifactOf("Release notes");
  const view = await page.request.get(`/api/artifacts/${id}/document-view`);
  expect(view.ok()).toBe(true);
  const body = (await view.json()) as { blocks: { id: string }[] };
  const blockId = body.blocks[0]?.id;
  if (blockId === undefined) throw new Error("the seeded document has no blocks");
  const snapshot = liveBody({
    artifactId: id,
    kind: "markdown",
    announcementId: "ann_e2e_editor",
    target: { kind: "replace-block", blockId },
    expiresAt: new Date(Date.now() + TTL_MS).toISOString(),
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/edit/${id}`);
  const cursor = page.locator("[data-agent-cursor]");
  await expect(cursor).toBeVisible();
  await expect(page.locator(".af-agent-blink")).toHaveCount(1);
  await expect(cursor).toHaveAttribute("role", "status");
  await expect(cursor).toHaveAttribute("aria-label", "Agent");
  await expect(page.locator(".af-agent-caret-label")).toHaveText("Agent");
  await expect(page.locator(".markdown-editor")).not.toContainText("Reserved");
  await expect(page.locator(".markdown-editor")).not.toContainText("Próximo");
  await expect(page.locator(".markdown-editor")).not.toContainText("Agent is editing");
  await expect(cursor).toHaveCount(0, { timeout: TTL_MS + 4_000 });
});

test("an edit announcement blinks the targeted canvas frame, shows the Agent cursor and offers no prose label", async ({
  page,
}) => {
  const id = artifactOf("Canvas boards");
  const scene = (await (await page.request.get(`/api/artifacts/${id}/scene`)).json()) as {
    scene: { frames: { id: string }[] };
  };
  const frameId = scene.scene.frames[0]?.id;
  if (frameId === undefined) throw new Error("the seeded canvas has no frames");
  const snapshot = liveBody({
    artifactId: id,
    kind: "canvas",
    announcementId: "ann_e2e_canvas",
    target: { kind: "edit-frame", frameId },
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  const cursor = page.locator("[data-agent-cursor]");
  await expect(cursor).toBeVisible();
  await expect(cursor).toHaveAttribute("role", "status");
  await expect(cursor).toHaveAttribute("aria-label", "Agent");
  await expect(cursor).toContainText("Agent");
  await expect(page.locator(`.canvas-frame[data-frame-id="${frameId}"]`)).toHaveAttribute(
    "data-agent-announcement",
    "edit-frame",
  );
  await expect(page.locator("[data-agent-blink='true']").first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Reserved screen");
  await expect(page.locator("body")).not.toContainText("The agent is working here");
});
