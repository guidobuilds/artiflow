import { artifactOf, expect, test } from "./helpers";

const TTL_MS = 6_000;
const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";

const liveBody = (input: {
  artifactId: string;
  kind: "doc" | "canvas";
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
  ownerPage: page,
}) => {
  const id = artifactOf("Release notes");
  const view = await page.request.get(`/api/artifacts/${id}/document`);
  expect(view.ok()).toBe(true);
  const body = (await view.json()) as { doc?: { content?: { attrs?: { nodeId?: string } }[] } };
  const blockId = body.doc?.content?.[0]?.attrs?.nodeId;
  if (blockId === undefined) throw new Error("the seeded document has no blocks");
  const snapshot = liveBody({
    artifactId: id,
    kind: "doc",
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
  await expect(cursor).toHaveCount(1);
  await expect(cursor).toHaveAttribute("data-agent-announcement", "replace-block");
  await expect(page.locator(".af-agent-blink")).toHaveCount(1);
  await expect(page.locator(`[data-node-id="${blockId}"]`)).toHaveAttribute("data-agent-announcement", "replace-block");
  await expect(cursor).toHaveAttribute("role", "status");
  await expect(cursor).toHaveAttribute("aria-label", "Agent");
  const editorLabel = page.locator(".af-agent-caret-label");
  await expect(editorLabel).toBeVisible();
  await expect(editorLabel).toHaveText("Agent");
  const editorAnimation = await page.evaluate(
    () => getComputedStyle(document.querySelector(".af-agent-caret")!).animationName,
  );
  expect(editorAnimation).toContain("af-agent-blink");
  await expect(page.locator(".markdown-editor")).not.toContainText("Reserved");
  await expect(page.locator(".markdown-editor")).not.toContainText("Próximo");
  await expect(page.locator(".markdown-editor")).not.toContainText("Agent is editing");
  await expect(page.getByRole("status").filter({ hasText: "Agent is working" })).toHaveCount(0);
  await expect(cursor).toHaveCount(0, { timeout: TTL_MS + 4_000 });
  await expect(page.locator(".af-agent-blink")).toHaveCount(0);
  await expect(editorLabel).toHaveCount(0);
  await expect(page.locator(`[data-node-id="${blockId}"]`)).not.toHaveAttribute(
    "data-agent-announcement",
    "replace-block",
  );
});

test("an edit announcement leaves content, history, selection, focus and scroll untouched on its own", async ({
  ownerPage: page,
}) => {
  const paragraphs = Array.from({ length: 80 }, (_, index) => `Paragraph ${index + 1} for announcement stability.`);
  const longText = `# Announcement stability\n\n${paragraphs.join("\n\n")}\n`;
  const created = await page.request.post("/api/artifacts/import", {
    headers: { origin: ORIGIN },
    data: { filename: "announcement-stability.md", title: "Announcement stability", text: longText },
  });
  expect(created.status()).toBe(201);
  const { artifactId: id } = (await created.json()) as { artifactId: string };
  try {
    const read = (await (await page.request.get(`/api/artifacts/${id}/document`)).json()) as {
      doc?: { content?: { attrs?: { nodeId?: string } }[] };
    };
    const blocks = read.doc?.content ?? [];
    const firstParagraphId = blocks[1]?.attrs?.nodeId;
    const lastParagraphId = blocks[blocks.length - 1]?.attrs?.nodeId;
    if (firstParagraphId === undefined || lastParagraphId === undefined)
      throw new Error("the stability document has no paragraphs");
    const snapshot = liveBody({
      artifactId: id,
      kind: "doc",
      announcementId: "ann_e2e_stability",
      target: { kind: "replace-block", blockId: lastParagraphId },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    let releaseLive: () => void = () => {};
    const liveGate = new Promise<void>((resolve) => {
      releaseLive = resolve;
    });
    await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
      await liveGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
    });
    await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
      await liveGate;
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
    });
    await page.goto(`/edit/${id}`);
    const editor = page.locator(".markdown-editor");
    await expect(editor).toContainText("Paragraph 1 for announcement stability.", { timeout: 15_000 });
    await expect(page.locator('[data-testid="doc-connection"]')).toHaveText("Connected", { timeout: 15_000 });
    await expect(page.locator('[data-testid="doc-save"]')).toHaveText("Saved", { timeout: 15_000 });
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("!");
    await expect(editor).toContainText("!");
    await expect(page.locator('[data-testid="doc-save"]')).toHaveText("Saved", { timeout: 15_000 });
    const scroller = page.locator(".doc-editor-scroller");
    await page.locator(`[data-node-id="${firstParagraphId}"]`).click();
    for (let press = 0; press < 12; press += 1) await page.keyboard.press("Shift+ArrowLeft");
    const selectionLengthInFirstParagraph = () =>
      page.evaluate((nodeId) => {
        const paragraph = document.querySelector(`[data-node-id="${nodeId}"]`);
        const selection = window.getSelection();
        if (paragraph === null || selection === null || selection.rangeCount === 0) return 0;
        const anchor = selection.anchorNode;
        const focus = selection.focusNode;
        if (anchor === null || focus === null) return 0;
        if (!paragraph.contains(anchor) || !paragraph.contains(focus)) return 0;
        return selection.toString().trim().length;
      }, firstParagraphId);
    await expect.poll(selectionLengthInFirstParagraph).toBeGreaterThan(5);
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.waitForTimeout(100);
    const documentBefore = JSON.stringify(
      ((await (await page.request.get(`/api/artifacts/${id}/document`)).json()) as { doc?: unknown }).doc,
    );
    const snapshotOfPage = () =>
      page.evaluate(() => {
        const root = document.querySelector(".markdown-editor");
        if (root === null) return { content: "", selection: "", active: "", scrollTop: -1 };
        const clone = root.cloneNode(true) as HTMLElement;
        clone.querySelectorAll("[data-agent-cursor]").forEach((node) => node.remove());
        return {
          content: clone.textContent ?? "",
          selection: window.getSelection()?.toString() ?? "",
          active: document.activeElement instanceof HTMLElement ? document.activeElement.className : "",
          scrollTop: document.querySelector(".doc-editor-scroller")?.scrollTop ?? -1,
        };
      });
    const before = await snapshotOfPage();
    expect(before.content).toContain("!");
    expect(before.selection.trim().length).toBeGreaterThan(5);
    expect(before.selection).toMatch(/[A-Za-z]/);
    expect(before.active).toContain("markdown-editor");
    expect(before.scrollTop).toBe(0);
    releaseLive();
    await expect(page.locator("[data-agent-cursor]")).toHaveCount(1, { timeout: 8_000 });
    await expect(page.locator(".af-agent-blink")).toHaveCount(1);
    await expect(page.locator(`[data-node-id="${lastParagraphId}"]`)).toHaveAttribute(
      "data-agent-announcement",
      "replace-block",
    );
    await page.waitForTimeout(300);
    const after = await snapshotOfPage();
    expect(after.content).toBe(before.content);
    expect(after.selection).toBe(before.selection);
    expect(after.active).toBe(before.active);
    expect(after.scrollTop).toBe(before.scrollTop);
    const documentAfter = JSON.stringify(
      ((await (await page.request.get(`/api/artifacts/${id}/document`)).json()) as { doc?: unknown }).doc,
    );
    expect(documentAfter).toBe(documentBefore);
    await expect(page.locator('[data-testid="doc-save"]')).toHaveText("Saved");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(editor).not.toContainText("!");
    await expect(page.locator("[data-agent-cursor]")).toHaveCount(1);
    await expect(page.locator(".af-agent-blink")).toHaveCount(1);
    await expect(page.locator('[data-testid="doc-save"]')).toHaveText("Saved", { timeout: 15_000 });
  } finally {
    await page.request.delete(`/api/artifacts/${id}`, { headers: { origin: ORIGIN }, data: {} });
  }
});

test("an edit announcement stays hidden on another tab, for a lost block and in embedded view", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Release notes");
  const view = await page.request.get(`/api/artifacts/${id}/document`);
  expect(view.ok()).toBe(true);
  const body = (await view.json()) as { doc?: { content?: { attrs?: { nodeId?: string } }[] } };
  const blockId = body.doc?.content?.[0]?.attrs?.nodeId;
  if (blockId === undefined) throw new Error("the seeded document has no blocks");
  const routeLive = async (snapshot: unknown) => {
    await page.unroute(`**/api/artifacts/${id}/generation/live**`);
    await page.unroute(`**/api/artifacts/${id}/generation/events**`);
    await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
    });
    await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
    });
  };
  await routeLive(
    liveBody({
      artifactId: id,
      kind: "doc",
      tabId: "chapter",
      announcementId: "ann_e2e_other_tab",
      target: { kind: "replace-block", blockId },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  );
  await page.goto(`/edit/${id}`);
  await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
    timeout: 15_000,
  });
  await page.waitForTimeout(800);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  await expect(page.locator(".af-agent-blink")).toHaveCount(0);
  await routeLive(
    liveBody({
      artifactId: id,
      kind: "doc",
      announcementId: "ann_e2e_missing_block",
      target: { kind: "replace-block", blockId: "n_deadbeefdeadbeefdeadbeefdeadbeef" },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  );
  await page.reload();
  await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
    timeout: 15_000,
  });
  await page.waitForTimeout(800);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  await expect(page.locator(".af-agent-blink")).toHaveCount(0);
  await routeLive(
    liveBody({
      artifactId: id,
      kind: "doc",
      announcementId: "ann_e2e_embed",
      target: { kind: "replace-block", blockId },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  );
  await page.goto(`/edit/${id}?embed=1`);
  await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
    timeout: 15_000,
  });
  await page.waitForTimeout(800);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  await expect(page.locator(".af-agent-blink")).toHaveCount(0);
});

test("a reduced-motion session keeps the Agent cursor visible without animations", async ({ ownerPage: page }) => {
  const id = artifactOf("Release notes");
  const view = await page.request.get(`/api/artifacts/${id}/document`);
  expect(view.ok()).toBe(true);
  const body = (await view.json()) as { doc?: { content?: { attrs?: { nodeId?: string } }[] } };
  const blockId = body.doc?.content?.[0]?.attrs?.nodeId;
  if (blockId === undefined) throw new Error("the seeded document has no blocks");
  const snapshot = liveBody({
    artifactId: id,
    kind: "doc",
    announcementId: "ann_e2e_reduced_motion",
    target: { kind: "replace-block", blockId },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/edit/${id}`);
  const cursor = page.locator("[data-agent-cursor]");
  await expect(cursor).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator(".af-agent-caret-label")).toBeVisible();
  await expect(page.locator(".af-agent-caret-label")).toHaveText("Agent");
  const animations = await page.evaluate(() => ({
    caret: getComputedStyle(document.querySelector(".af-agent-caret")!).animationName,
    blink: getComputedStyle(document.querySelector(".af-agent-blink")!).animationName,
  }));
  expect(animations.caret).toBe("none");
  expect(animations.blink).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("an edit announcement blinks the targeted canvas frame, shows the Agent cursor and offers no prose label", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const scene = (await sceneResponse.json()) as {
    scene: { frames: { id: string }[] };
  };
  const frameId = scene.scene.frames[0]?.id;
  if (frameId === undefined) throw new Error("the seeded canvas has no frames");
  const snapshot = liveBody({
    artifactId: id,
    kind: "canvas",
    announcementId: "ann_e2e_canvas",
    target: { kind: "edit-frame", frameId },
    expiresAt: new Date(Date.now() + TTL_MS).toISOString(),
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  const cursor = page.locator("[data-agent-cursor]");
  await expect(cursor).toHaveCount(1);
  await expect(cursor).toHaveAttribute("role", "status");
  await expect(cursor).toHaveAttribute("aria-label", "Agent");
  const cursorLabel = page.locator(".canvas-agent-cursor-label");
  await expect(cursorLabel).toBeVisible();
  await expect(cursorLabel).toHaveText("Agent");
  const frameLocator = page.locator(`.canvas-frame[data-frame-id="${frameId}"]`);
  await expect(frameLocator).toHaveAttribute("data-agent-announcement", "edit-frame");
  await expect(frameLocator).toHaveClass(/canvas-frame-agent/);
  await expect(page.locator("[data-agent-blink='true']").first()).toBeVisible();
  const canvasAnimation = await frameLocator.evaluate((node) => getComputedStyle(node).animationName);
  expect(canvasAnimation).toContain("canvas-agent-blink");
  await expect(page.locator("body")).not.toContainText("Reserved screen");
  await expect(page.locator("body")).not.toContainText("The agent is working here");
  await expect(page.getByRole("status").filter({ hasText: "Agent is working" })).toHaveCount(0);
  await expect(cursor).toHaveCount(0, { timeout: TTL_MS + 4_000 });
  await expect(frameLocator).not.toHaveClass(/canvas-frame-agent/);
});

test("an add-frame outline overlaps a frame above it and both outline and cursor expire together", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const sceneBody = (await sceneResponse.json()) as {
    scene: {
      pages?: { id: string }[];
      frames: { id: string; x: number; y: number; w: number; h: number; page?: string }[];
    };
  };
  const frame = sceneBody.scene.frames[0];
  if (frame === undefined) throw new Error("the seeded canvas has no frames");
  const snapshot = liveBody({
    artifactId: id,
    kind: "canvas",
    announcementId: "ann_e2e_canvas_expiry",
    target: {
      kind: "add-frame",
      pageId: frame.page ?? sceneBody.scene.pages?.[0]?.id ?? "page-1",
      placement: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
    },
    expiresAt: new Date(Date.now() + TTL_MS).toISOString(),
  });
  let active = true;
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    if (!active) {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "not_found" }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  const cursor = page.locator("[data-agent-cursor]");
  const ghost = page.locator(".canvas-reservation-announcement");
  await expect(cursor).toHaveCount(1);
  await expect(page.locator(".canvas-agent-cursor-label")).toBeVisible();
  await expect(ghost).toHaveCount(1);
  await expect(ghost).toBeVisible();
  const ghostAnimation = await ghost.evaluate((node) => getComputedStyle(node).animationName);
  expect(ghostAnimation).toContain("canvas-agent-blink");
  const layering = await page.evaluate((frameId) => {
    const frameNode = document.querySelector(`.canvas-frame[data-frame-id="${frameId}"]`);
    const ghostNode = document.querySelector(".canvas-reservation-announcement");
    if (frameNode === null || ghostNode === null) return null;
    const ghostStyle = getComputedStyle(ghostNode);
    const frameStyle = getComputedStyle(frameNode);
    const z = (value: string): number => (value === "auto" || value === "" ? 0 : Number(value));
    return {
      afterFrame: Boolean(frameNode.compareDocumentPosition(ghostNode) & Node.DOCUMENT_POSITION_FOLLOWING),
      ghostPointerEvents: ghostStyle.pointerEvents,
      ghostZ: z(ghostStyle.zIndex),
      frameZ: z(frameStyle.zIndex),
      ghostBox: ghostNode.getBoundingClientRect().toJSON() as { width: number; height: number },
      frameBox: frameNode.getBoundingClientRect().toJSON() as { width: number; height: number },
    };
  }, frame.id);
  expect(layering).not.toBeNull();
  if (layering === null) return;
  expect(layering.afterFrame).toBe(true);
  expect(layering.ghostPointerEvents).toBe("none");
  expect(layering.ghostZ).toBeGreaterThanOrEqual(layering.frameZ);
  expect(layering.ghostBox.width).toBeGreaterThan(0);
  expect(layering.ghostBox.height).toBeGreaterThan(0);
  active = false;
  await expect(cursor).toHaveCount(0, { timeout: TTL_MS + 5_000 });
  await expect(ghost).toHaveCount(0);
});

test("an explicit canvas announcement owns the single cursor while a progressive intent is also active", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const sceneBody = (await sceneResponse.json()) as {
    scene: { pages?: { id: string }[]; frames?: { page?: string }[] } & Record<string, unknown>;
  };
  const pageId = sceneBody.scene.frames?.[0]?.page ?? sceneBody.scene.pages?.[0]?.id ?? "page-1";
  const snapshot = {
    progressSeq: 1,
    shareableSeq: 0,
    generation: {
      sessionId: "session-1",
      artifactId: id,
      tabId: "main",
      kind: "canvas",
      title: "Canvas boards",
      status: "active",
      activity: "working",
      currentIntent: { label: "Next", reservationId: "res-intent" },
      progressSeq: 1,
      shareableSeq: 0,
      reservations: [
        {
          id: "res-intent",
          label: "Next",
          state: "pending",
          placement: { pageId, x: 2400, y: 0, w: 400, h: 300 },
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      closedAt: null,
    },
    shareable: {
      kind: "canvas",
      scene: sceneBody.scene,
      frames: [],
    },
    announcement: {
      announcementId: "ann_e2e_canvas_priority",
      artifactId: id,
      tabId: "main",
      kind: "canvas",
      target: { kind: "add-frame", pageId, placement: { x: 100, y: 880, w: 400, h: 200 } },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
    },
  };
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  const cursors = page.locator("[data-agent-cursor]");
  await expect(cursors).toHaveCount(1);
  const ghost = page.locator(".canvas-reservation-announcement");
  await expect(ghost).toHaveCount(1);
  await expect(ghost).toHaveAttribute("data-active", "true");
  const target = await cursors.first().getAttribute("data-target");
  const ghostId = await ghost.getAttribute("data-reservation-id");
  expect(target).toBe(ghostId);
  await expect(page.locator(".canvas-reservation[data-reservation-id='res-intent']")).toHaveAttribute(
    "data-active",
    "false",
  );
  await expect(page.getByRole("status").filter({ hasText: /^Agent is working$/ })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "An agent is working" })).toHaveCount(1);
  await expect(page.locator("[data-artifact-bar]").getByRole("button", { name: "An agent is working" })).toBeVisible();
});

test("a clean canvas refetches and adopts the new frame when an edit announcement clears", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const base = (await sceneResponse.json()) as {
    artifactId: string;
    revisionId: string;
    seq: number;
    publishedSeq: number;
    kind: string;
    scene: { pages: { id: string }[]; frames: Record<string, unknown>[] } & Record<string, unknown>;
  };
  const pageId = base.scene.pages[0]?.id;
  const template = base.scene.frames[0];
  if (pageId === undefined || template === undefined) throw new Error("the seeded canvas has no frames");
  const appliedSeq = base.seq + 1;
  const updated = {
    ...base,
    seq: appliedSeq,
    publishedSeq: appliedSeq,
    revisionId: "revision-e2e-announcement-apply",
    scene: {
      ...base.scene,
      frames: [
        ...base.scene.frames,
        { ...template, id: "frm_e2e_announce", name: "Announced frame", x: 1400, y: 0, page: pageId },
      ],
    },
  };
  const snapshot = liveBody({
    artifactId: id,
    kind: "canvas",
    announcementId: "ann_e2e_apply_refresh",
    target: { kind: "add-frame", pageId, placement: { x: 0, y: 900, w: 400, h: 300 } },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  let applied = false;
  await page.route(`**/api/artifacts/${id}/scene**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(applied ? updated : base),
    });
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    if (applied) {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "not_found", message: "generation_not_found" }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length);
  await expect(page.locator(".canvas-reservation-announcement")).toHaveCount(1);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(1);
  await page.evaluate(() => {
    (window as unknown as { __noReloadMarker?: boolean }).__noReloadMarker = true;
  });
  applied = true;
  const newFrame = page.locator(`.canvas-frame[data-frame-id="frm_e2e_announce"]`);
  await expect(newFrame).toHaveCount(1, { timeout: 8_000 });
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length + 1);
  await expect(page.locator(".canvas-reservation-announcement")).toHaveCount(0);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  const stillSameDocument = await page.evaluate(
    () => (window as unknown as { __noReloadMarker?: boolean }).__noReloadMarker === true,
  );
  expect(stillSameDocument).toBe(true);
});

const updatedSceneOf = (
  base: {
    artifactId: string;
    revisionId: string;
    seq: number;
    publishedSeq: number;
    kind: string;
    scene: { pages: { id: string }[]; frames: Record<string, unknown>[] } & Record<string, unknown>;
  },
  input: { frameId: string; frameName: string; x: number },
) => {
  const pageId = base.scene.pages[0]?.id;
  const template = base.scene.frames[0];
  if (pageId === undefined || template === undefined) throw new Error("the seeded canvas has no frames");
  const seq = base.seq + 1;
  return {
    updated: {
      ...base,
      seq,
      publishedSeq: seq,
      revisionId: `revision-e2e-${input.frameId}`,
      scene: {
        ...base.scene,
        frames: [
          ...base.scene.frames,
          { ...template, id: input.frameId, name: input.frameName, x: input.x, y: 0, page: pageId },
        ],
      },
    },
    pageId,
  };
};

test("a frame applied after the edit announcement expired appears without a page reload", async ({
  ownerPage: page,
}) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const base = (await sceneResponse.json()) as {
    artifactId: string;
    revisionId: string;
    seq: number;
    publishedSeq: number;
    kind: string;
    scene: { pages: { id: string }[]; frames: Record<string, unknown>[] } & Record<string, unknown>;
  };
  const { updated, pageId } = updatedSceneOf(base, { frameId: "frm_e2e_late", frameName: "Late frame", x: 2900 });
  const snapshot = liveBody({
    artifactId: id,
    kind: "canvas",
    announcementId: "ann_e2e_expires_before_apply",
    target: { kind: "add-frame", pageId, placement: { x: 0, y: 900, w: 400, h: 300 } },
    expiresAt: new Date(Date.now() + 2_500).toISOString(),
  });
  let applied = false;
  await page.route(`**/api/artifacts/${id}/scene**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(applied ? updated : base),
    });
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  await expect(page.locator(".canvas-frame").first()).toBeVisible();
  await expect(page.locator(".canvas-reservation-announcement")).toHaveCount(1);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(1);
  await expect(page.locator(".canvas-reservation-announcement")).toHaveCount(0, { timeout: 8_000 });
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as { __noReloadLate?: boolean }).__noReloadLate = true;
  });
  applied = true;
  const newFrame = page.locator(`.canvas-frame[data-frame-id="frm_e2e_late"]`);
  await expect(newFrame).toHaveCount(1, { timeout: 9_000 });
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length + 1);
  const stillSameDocument = await page.evaluate(
    () => (window as unknown as { __noReloadLate?: boolean }).__noReloadLate === true,
  );
  expect(stillSameDocument).toBe(true);
});

test("an unannounced external frame appears on an open canvas without a page reload", async ({ ownerPage: page }) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const base = (await sceneResponse.json()) as {
    artifactId: string;
    revisionId: string;
    seq: number;
    publishedSeq: number;
    kind: string;
    scene: { pages: { id: string }[]; frames: Record<string, unknown>[] } & Record<string, unknown>;
  };
  const { updated } = updatedSceneOf(base, {
    frameId: "frm_e2e_unannounced",
    frameName: "Unannounced frame",
    x: 4300,
  });
  let applied = false;
  await page.route(`**/api/artifacts/${id}/scene**`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(applied ? updated : base),
    });
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) });
  });
  await page.goto(`/canvas/${id}`);
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as { __noReloadUnannounced?: boolean }).__noReloadUnannounced = true;
  });
  applied = true;
  const newFrame = page.locator(`.canvas-frame[data-frame-id="frm_e2e_unannounced"]`);
  await expect(newFrame).toHaveCount(1, { timeout: 9_000 });
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length + 1);
  const stillSameDocument = await page.evaluate(
    () => (window as unknown as { __noReloadUnannounced?: boolean }).__noReloadUnannounced === true,
  );
  expect(stillSameDocument).toBe(true);
});

test("an active canvas target does not move the view until Follow is clicked", async ({ ownerPage: page }) => {
  const id = artifactOf("Canvas boards");
  const sceneResponse = await page.request.get(`/api/artifacts/${id}/scene`);
  expect(sceneResponse.ok()).toBe(true);
  const base = (await sceneResponse.json()) as {
    scene: { pages: { id: string }[]; frames: Record<string, unknown>[] } & Record<string, unknown>;
  };
  const pageId = base.scene.pages[0]?.id;
  if (pageId === undefined) throw new Error("the seeded canvas has no page");
  const now = new Date().toISOString();
  const snapshot = {
    progressSeq: 1,
    shareableSeq: 0,
    generation: {
      sessionId: "session-follow-view",
      artifactId: id,
      tabId: "main",
      kind: "canvas",
      title: "Canvas boards",
      status: "active",
      activity: "working",
      currentIntent: { label: "Far screen", reservationId: "res-far" },
      progressSeq: 1,
      shareableSeq: 0,
      reservations: [
        {
          id: "res-far",
          label: "Far screen",
          state: "pending",
          placement: { pageId, x: 6000, y: 4000, w: 400, h: 300 },
        },
      ],
      createdAt: now,
      updatedAt: now,
      lastActivityAt: now,
      closedAt: null,
    },
    shareable: { kind: "canvas", scene: base.scene, frames: [] },
    announcement: {
      announcementId: "ann_follow_view",
      artifactId: id,
      tabId: "main",
      kind: "canvas",
      target: { kind: "add-frame", pageId, placement: { x: 100, y: 5000, w: 400, h: 300 } },
      createdAt: now,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
  };
  let releaseLive: () => void = () => {};
  const liveGate = new Promise<void>((resolve) => {
    releaseLive = resolve;
  });
  await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
    await liveGate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
  });
  await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
    await liveGate;
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
  });
  await page.goto(`/canvas/${id}`);
  await expect(page.locator(".canvas-frame")).toHaveCount(base.scene.frames.length);
  await page.waitForTimeout(400);
  const surface = page.locator(".canvas-surface");
  const baseline = await surface.getAttribute("style");
  releaseLive();
  await expect(page.locator(".canvas-reservation-announcement")).toHaveCount(1);
  await expect(page.locator("[data-agent-cursor]")).toHaveCount(1);
  await page.waitForTimeout(900);
  expect(await surface.getAttribute("style")).toBe(baseline);
  await page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first().click();
  const statusWindow = page.locator("#artifact-status-window");
  await expect(statusWindow).toBeVisible();
  const follow = statusWindow.getByRole("button", { name: "Follow" });
  await expect(follow).toBeVisible();
  await follow.click();
  await expect.poll(() => surface.getAttribute("style")).not.toBe(baseline);
});

test("an active document target does not scroll the editor until Follow is clicked", async ({ ownerPage: page }) => {
  const paragraphs = Array.from({ length: 80 }, (_, index) => `Paragraph ${index + 1} for viewport stability.`);
  const longText = `# Long follow doc\n\n${paragraphs.join("\n\n")}\n\n> [!pending] Bottom section\n`;
  const created = await page.request.post("/api/artifacts/import", {
    headers: { origin: ORIGIN },
    data: { filename: "long-follow.md", title: "Long follow doc", text: longText },
  });
  expect(created.status()).toBe(201);
  const { artifactId: id, kind } = (await created.json()) as { artifactId: string; kind: string };
  expect(kind).toBe("doc");
  try {
    const read = (await (await page.request.get(`/api/artifacts/${id}/document`)).json()) as {
      doc?: { content?: unknown[] };
    };
    const pending = (read.doc?.content ?? []).find((block) =>
      JSON.stringify(block).includes("[!pending] Bottom section"),
    ) as { attrs?: { nodeId?: string } } | undefined;
    const reservationId = pending?.attrs?.nodeId;
    if (reservationId === undefined) throw new Error("the pending block is indexed");
    const now = new Date().toISOString();
    const snapshot = {
      progressSeq: 1,
      shareableSeq: 0,
      generation: {
        sessionId: "session-follow-doc",
        artifactId: id,
        tabId: "main",
        kind: "doc",
        title: "Long follow doc",
        status: "active",
        activity: "working",
        currentIntent: { label: "Bottom", reservationId },
        progressSeq: 1,
        shareableSeq: 0,
        reservations: [{ id: reservationId, label: "Bottom section", state: "pending" }],
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
        closedAt: null,
      },
      shareable: { kind: "doc", formatVersion: 2, text: longText, blocks: [] },
    };
    let releaseLive: () => void = () => {};
    const liveGate = new Promise<void>((resolve) => {
      releaseLive = resolve;
    });
    await page.route(`**/api/artifacts/${id}/generation/live**`, async (route) => {
      await liveGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
    });
    await page.route(`**/api/artifacts/${id}/generation/events**`, async (route) => {
      await liveGate;
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: sseBody(snapshot) });
    });
    await page.goto(`/edit/${id}`);
    const scroller = page.locator(".doc-editor-scroller");
    await expect(scroller).toBeVisible();
    await page.waitForTimeout(400);
    releaseLive();
    const target = page.locator(`[data-node-id="${reservationId}"]`);
    await expect(target).toHaveCount(1, { timeout: 8_000 });
    await expect(target).toHaveAttribute("data-agent-target", "true", { timeout: 8_000 });
    await expect(target).toHaveClass(/doc-reservation-active/);
    await expect(target.locator(".doc-reservation-badge")).toHaveText("Agent is writing: Bottom section");
    await expect(page.locator('[data-testid="doc-generation-status"]')).toHaveText("Agent is writing Bottom");
    const follow = page.locator('[data-testid="doc-presence-follow"]');
    await expect(follow).toBeVisible();
    const dims = await scroller.evaluate((node) => ({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }));
    expect(dims.scrollHeight).toBeGreaterThan(dims.clientHeight);
    await scroller.evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.waitForTimeout(900);
    expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
    await follow.click();
    await expect.poll(() => scroller.evaluate((node) => node.scrollTop), { timeout: 5_000 }).toBeGreaterThan(0);
    await expect(follow).toHaveText("Stop following");
  } finally {
    await page.request.delete(`/api/artifacts/${id}`, { headers: { origin: ORIGIN }, data: {} });
  }
});
