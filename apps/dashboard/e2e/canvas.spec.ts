import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Browser, Download, Locator, Page, Route } from "@playwright/test";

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

async function addUserWithRole(page: Page, artifactId: string, role: "reader" | "commenter"): Promise<string> {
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
    data: { email: READER.email, role },
  });
  expect(share.ok()).toBe(true);
  return cookie;
}

const addReader = (page: Page, artifactId: string): Promise<string> => addUserWithRole(page, artifactId, "reader");

const addCommenter = (page: Page, artifactId: string): Promise<string> =>
  addUserWithRole(page, artifactId, "commenter");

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

const PROPERTIES_HTML = (name: string) =>
  `<!doctype html><html style="width:640px;height:420px"><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;width:640px;height:420px;box-sizing:border-box;font:16px/1.5 system-ui"><h1 style="margin:0;width:320px">${name} title</h1><p style="margin:16px 0;width:300px">${name} text</p><button style="width:160px;height:48px">${name} button</button></body></html>`;

const propertiesScene = (): SceneShape => {
  const scene = emptyScene();
  scene.pages.push({ id: "page-2", name: "Second page" });
  const size = { w: 640, h: 420 };
  scene.frames.push(frameOf(scene, "orders", "Orders", { ...size, html: PROPERTIES_HTML("Orders") }));
  scene.frames.push(frameOf(scene, "checkout", "Checkout", { ...size, x: 720, html: PROPERTIES_HTML("Checkout") }));
  scene.nodes.push(noteOf("note-1", "A review note", 0, 520));
  return scene;
};

const duplicateHeadingsScene = (): SceneShape => {
  const scene = propertiesScene();
  const heading = '<h1 style="margin:0;width:320px">Orders title</h1>';
  scene.frames[0]!.html = String(scene.frames[0]!.html).replace(heading, `${heading}${heading}`);
  return scene;
};

const nativeCard = {
  id: "card",
  type: "rect",
  x: 24,
  y: 24,
  w: 160,
  h: 80,
  fill: "#22c55e",
  radius: 8,
};

const nativeFrameOf = (scene: SceneShape, x = 720, patch: Record<string, unknown> = {}): Record<string, unknown> =>
  frameOf(scene, "native", "Native frame", {
    w: 640,
    h: 420,
    x,
    html: undefined,
    mode: undefined,
    nodes: [{ ...nativeCard }],
    ...patch,
  });

const elementPropertiesScene = (patch: Record<string, unknown> = {}): SceneShape => {
  const scene = emptyScene();
  const size = { w: 640, h: 420 };
  scene.frames.push(frameOf(scene, "orders", "Orders", { ...size, html: PROPERTIES_HTML("Orders"), ...patch }));
  scene.frames.push(nativeFrameOf(scene));
  return scene;
};

const frameNodeOf = async (page: Page, artifactId: string, frameId: string, nodeId: string) => {
  const { scene } = await sceneOf(page, artifactId);
  const frame = scene.frames.find((entry) => entry.id === frameId) as { nodes?: Record<string, unknown>[] } | undefined;
  return frame?.nodes?.find((node) => node.id === nodeId);
};

const frameHtmlOf = async (page: Page, artifactId: string, frameId: string): Promise<string> => {
  const { scene } = await sceneOf(page, artifactId);
  const frame = scene.frames.find((entry) => entry.id === frameId) as { html?: unknown } | undefined;
  return typeof frame?.html === "string" ? frame.html : "";
};

const framePageOf = async (page: Page, artifactId: string, frameId: string): Promise<string> => {
  const { scene } = await sceneOf(page, artifactId);
  const frame = scene.frames.find((entry) => entry.id === frameId) as { page?: unknown } | undefined;
  return typeof frame?.page === "string" ? frame.page : "";
};

const LONG_LAYER_NAME = "A very long heading name that should wrap instead of being cut on touch";

const LAYERS_HTML = `<!doctype html><html style="width:1200px;height:900px"><head><meta charset="utf-8"><title>Orders</title></head><body style="margin:0;width:1200px;height:900px;font:16px/1.4 system-ui"><section style="display:flex;flex-direction:column;gap:8px;width:460px;padding:16px;box-sizing:border-box"><h2 style="margin:0">Recent purchases this week</h2><article style="display:flex;flex-direction:row;gap:12px;align-items:center"><p style="margin:0">Juniper desk lamp</p><button style="width:96px;height:32px">View order</button></article><article style="display:flex;flex-direction:row;gap:12px;align-items:center"><p style="margin:0">Oak side table</p><button style="width:96px;height:32px">View order</button></article><div style="display:flex;flex-direction:row;gap:12px;align-items:center"><div><button aria-label="Close" style="width:32px;height:32px"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 2 L14 14" stroke="currentColor"></path></svg></button></div><img alt="Walnut tray" width="80" height="60" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></div><p hidden>Hidden note for reviewers</p><input type="password" placeholder="Password" value="fictional-secret"><p style="margin:0">A very long heading name that should wrap instead of being cut on touch</p></section><script>const token = "fictional-token";</script></body></html>`;

const layersScene = (): SceneShape => {
  const scene = emptyScene();
  scene.frames.push(frameOf(scene, "orders", "Orders", { w: 1200, h: 900, html: LAYERS_HTML }));
  return scene;
};

const layersSceneOf = (html: string, width = 1200, height = 900): SceneShape => {
  const scene = emptyScene();
  scene.frames.push(frameOf(scene, "orders", "Orders", { w: width, h: height, html }));
  return scene;
};

const PARENT_WRAPPER_HTML = `<!doctype html><html style="width:640px;height:420px"><head><meta charset="utf-8"></head><body style="margin:0;width:640px;height:420px;font:16px/1.5 system-ui"><div><p>Wrapped text</p></div><p>Other text</p></body></html>`;

const SVG_STROKE_HTML = `<!doctype html><html style="width:640px;height:420px"><head><meta charset="utf-8"></head><body style="margin:0;width:640px;height:420px;font:16px/1.5 system-ui"><h1>Icon card</h1><svg width="64" height="64" viewBox="0 0 64 64" style="display:block"><g><path d="M12 12 L52 52" stroke="#111111" stroke-width="6" fill="none"></path></g></svg><p>Icon caption</p></body></html>`;

const LARGE_LAYERS_HTML = `<!doctype html><html style="width:1200px;height:900px"><head><meta charset="utf-8"></head><body style="margin:0;width:1200px;height:900px;font:16px/1.4 system-ui"><div><p style="margin:0">Wrapped near top</p></div>${Array.from(
  { length: 305 },
  () => `<p style="margin:0">Repeated</p>`,
).join("")}</body></html>`;

const SCROLL_LAYERS_HTML = `<!doctype html><html style="width:1200px;height:900px"><head><meta charset="utf-8"></head><body style="margin:0;width:1200px;height:900px;font:16px/1.4 system-ui">${Array.from(
  { length: 40 },
  (_, index) => `<p style="margin:0">Short ${index}</p>`,
).join("")}</body></html>`;

const ORDER_ROWS = [
  "Orders",
  "Column Recent purchases this week",
  "Heading Recent purchases this week",
  "Row Juniper desk lamp",
  "Text Juniper desk lamp",
  "Button View order",
  "Row Oak side table",
  "Text Oak side table",
  "Button View order",
  "Row",
  "Button Close",
  "Image Walnut tray",
  "Hidden text",
  "Password field Password",
  "Text A very long heading name that should wrap instead of being cut on touch",
];

const elementLayersTree = (page: Page) => page.getByRole("tree", { name: "Element layers" });

const layerCount = (page: Page) => page.locator(".canvas-element-layers .canvas-interior-count");

const layerFooter = (page: Page) => page.locator(".canvas-element-layers .canvas-interior-footer");

const layerShowMore = (page: Page) => page.locator(".canvas-element-layers .canvas-interior-more");

const openOrdersLayers = async (page: Page): Promise<Locator> => {
  await page.getByRole("button", { name: "Pages and layers", exact: true }).click();
  const tree = elementLayersTree(page);
  await expect(tree).toBeVisible();
  await expect(tree.getByRole("treeitem").first()).toHaveAttribute("aria-label", "Orders");
  return tree;
};

const expandOrdersRows = async (tree: Locator): Promise<void> => {
  for (const label of ["Column Recent purchases this week", "Row Juniper desk lamp", "Row Oak side table", "Row"]) {
    const row = tree.getByRole("treeitem", { name: label, exact: true });
    await expect(row).toBeVisible();
    if ((await row.getAttribute("aria-expanded")) === "false") await row.locator(".canvas-interior-toggle").click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
  }
};

const selectFrame = (page: Page, name: string) =>
  page
    .locator(".canvas-artboard-header")
    .getByRole("button", { name: `Select ${name}`, exact: true })
    .click();

const canvasPlace = (page: Page) =>
  page.evaluate(() => {
    const box = (selector: string) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect === undefined ? null : [rect.x, rect.y, rect.width, rect.height].map(Math.round);
    };
    return {
      stage: box(".canvas-stage"),
      transform: document.querySelector<HTMLElement>(".canvas-surface")?.style.transform ?? null,
      tools: box('[role="toolbar"][aria-label="Tools"]'),
      zoom: box('[role="toolbar"][aria-label="Canvas zoom"]'),
      fit: document.querySelector('[aria-label="Fit to screen"]')?.getAttribute("aria-pressed") ?? null,
    };
  });

const propertiesOf = (page: Page) => page.getByRole("region", { name: "Properties", exact: true });

const propertiesToggle = (page: Page) =>
  page.getByRole("toolbar", { name: "Properties" }).getByRole("button", { name: "Properties", exact: true });

const INTERIOR_NAMES: Record<string, RegExp> = {
  h1: /^Actions for Heading/,
  p: /^Actions for (Text|Paragraph)/,
  button: /^Actions for Button/,
  div: /^Actions for (Column|Row|Group|Box|Container|Block)/,
};

const elementSpot = async (page: Page, frameId: string, x: number, y: number) => {
  const box = await page.locator(`.canvas-frame[data-frame-id='${frameId}']`).boundingBox();
  if (box === null) throw new Error("the artboard has no box");
  return { x: box.x + (x / 640) * box.width, y: box.y + (y / 420) * box.height };
};

const selectNativeFrame = async (page: Page, frameId: string) => {
  const at = await elementSpot(page, frameId, 320, 320);
  await page.mouse.click(at.x, at.y);
};

const waitForPick = async (page: Page, frameId: string) => {
  await expect
    .poll(
      () =>
        page.evaluate((id) => {
          const entries = performance.getEntriesByType("resource") as Array<{ name: string; responseEnd: number }>;
          return entries.some(
            (entry) => decodeURIComponent(entry.name).includes(`/frames/${id}/pick`) && entry.responseEnd > 0,
          );
        }, frameId),
      { timeout: 10_000 },
    )
    .toBe(true);
};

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

  const scaleOf = (style: string | null): number => Number(/scale\(([\d.]+)\)/.exec(style ?? "")?.[1] ?? 0);

  for (const layout of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`wheel over Properties scrolls the panel and never moves the canvas at ${layout.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(layout);
      const id = await newCanvas(page, `Properties wheel ${layout.width}`, propertiesScene());
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      await selectFrame(page, "Orders");
      const spot = await elementSpot(page, "orders", 60, 45);
      await page.mouse.click(spot.x, spot.y);
      await expect(page.getByRole("button", { name: "Element actions for h1", exact: true })).toBeVisible();
      if ((await propertiesOf(page).count()) === 0) await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders title");
      await expect(panel.getByRole("textbox", { name: "Content" })).toBeVisible();
      const scroller = panel.locator(":scope > div.overflow-y-auto");
      const surface = page.locator(".canvas-surface");
      const transform = await surface.getAttribute("style");
      expect(await scroller.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
      const box = await scroller.boundingBox();
      if (box === null) throw new Error("the Properties body has no box");
      const inside = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.mouse.move(inside.x, inside.y);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      expect(await surface.getAttribute("style")).toBe(transform);
      await scroller.evaluate((node) => {
        node.scrollTop = node.scrollHeight;
      });
      const bottom = await scroller.evaluate((node) => node.scrollTop);
      expect(bottom).toBeGreaterThan(0);
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(200);
      expect(await scroller.evaluate((node) => node.scrollTop)).toBe(bottom);
      expect(await surface.getAttribute("style")).toBe(transform);
      await scroller.evaluate((node) => {
        node.scrollTop = 0;
      });
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(200);
      expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
      expect(await surface.getAttribute("style")).toBe(transform);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -400);
      await page.keyboard.up("Control");
      await page.waitForTimeout(200);
      expect(await surface.getAttribute("style")).toBe(transform);
      const stageBox = await page.locator(".canvas-stage").boundingBox();
      if (stageBox === null) throw new Error("the stage has no box");
      await page.mouse.move(stageBox.x + 24, stageBox.y + 24);
      await page.mouse.wheel(0, 300);
      await expect.poll(() => surface.getAttribute("style")).not.toBe(transform);
      const panned = await surface.getAttribute("style");
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -600);
      await page.keyboard.up("Control");
      await expect.poll(() => surface.getAttribute("style")).not.toBe(panned);
      expect(scaleOf(await surface.getAttribute("style"))).not.toBe(scaleOf(panned));
    });
  }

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
    await expect(propertiesOf(page)).toHaveCount(0);
    await propertiesToggle(page).click();
    await expect(propertiesOf(page).getByRole("heading", { level: 2 })).toHaveText("Rectangle");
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
    await propertiesToggle(page).click();
    const inspector = propertiesOf(page);
    await expect(inspector.getByRole("heading", { level: 2 })).toHaveText("2 notes");
    await expect(inspector.getByRole("group", { name: "Actions" })).toHaveCount(0);
    const actions = page.getByRole("toolbar", { name: "Actions for 2 selected items" });
    await expect(actions.getByRole("button", { name: "Bring to front", exact: true })).toBeVisible();
    await actions.getByRole("button", { name: "Bring to front", exact: true }).click();
    const order = await page
      .locator(".canvas-node")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-node-id")));
    expect(order).toEqual(["loose-c", "loose-a", "loose-b"]);
    await actions.getByRole("button", { name: "Send to back", exact: true }).click();
    const back = await page
      .locator(".canvas-node")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-node-id")));
    expect(back.slice(0, 2)).toEqual(["loose-a", "loose-b"]);
    await actions.getByRole("button", { name: "Delete", exact: true }).click();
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
    const inspector = propertiesOf(page);
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    await expect(inspector).toContainText("You’re viewing an old version.");
    await expect(inspector.getByRole("button", { name: "Go to current version" })).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Download PNG" })).not.toHaveAttribute("aria-disabled", "true");
    await expect(inspector.getByRole("group", { name: "Arrange" })).toContainText("Lock artboard");
    await expect(inspector.getByRole("combobox", { name: "Page" })).toHaveCount(0);
    await expect(inspector.getByRole("switch", { name: "Lock artboard" })).toHaveCount(0);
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
    await expect(propertiesOf(page)).toHaveCount(0);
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
    const inspector = propertiesOf(page);
    await second.getByRole("button", { name: /^Select / }).click();
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    await second.getByRole("button", { name: "Play from here" }).click();
    await expect(playStage).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(propertiesToggle(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Exit" })).toBeVisible();
    await page.getByRole("button", { name: "Exit" }).click();
    await expect(playStage).toHaveCount(0);
    await expect(second).toBeVisible();
    await expect(inspector).toBeVisible();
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

  test("the name button only selects, and Comments and Properties replace each other", async ({ page }) => {
    await page.goto(CANVAS);
    const frame = page.locator(".canvas-frame[data-frame-id]").first();
    const name = frame.getByRole("button", { name: /^Select / });
    const inspector = propertiesOf(page);
    const comments = page.locator("aside[aria-label='Comments']");
    await name.focus();
    await page.keyboard.press("Enter");
    await expect(frame).toHaveAttribute("data-artboard-selected", "true");
    await expect(inspector).toHaveCount(0);
    await page.keyboard.press("i");
    await expect(inspector).toBeVisible();
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(comments).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await name.click();
    await expect(comments).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(propertiesToggle(page)).toHaveAttribute("aria-pressed", "false");
    await propertiesToggle(page).click();
    await expect(comments).toHaveCount(0);
    await expect(inspector).toBeVisible();
    await page.getByRole("button", { name: "Comments" }).click();
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(comments).toHaveCount(0);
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
    const inspector = propertiesOf(page);
    await propertiesToggle(page).click();
    await expect(inspector.getByRole("heading", { level: 2, name: /Artboard 1/ })).toBeVisible();
    await page.mouse.click(headingX, headingY);
    await expect(inspector.getByRole("heading", { level: 2, name: "Board one" })).toBeVisible({ timeout: 5_000 });
  });

  test("entering Interact clears selection and inspector, and one iframe Escape returns focus", async ({ page }) => {
    await page.goto(CANVAS);
    const frames = page.locator(".canvas-frame[data-frame-id]");
    const first = frames.first();
    const second = frames.nth(1);
    const inspector = propertiesOf(page);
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
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    const secondInteract = second.getByRole("button", { name: "Interact here" });
    await expect(secondInteract).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await secondInteract.focus();
    await page.keyboard.press("Enter");
    await expect(inspector).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Stop interacting" })).toHaveAttribute("aria-pressed", "true");
    await expect(second.locator("iframe")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName ?? "")).toBe("IFRAME");
    await page.keyboard.press("Escape");
    await expect(second.getByRole("button", { name: "Interact here" })).toBeVisible();
    await expect(inspector).toContainText("Nothing selected");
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

  test("copy link from the title and from the artboard bar reopen the intended view", async ({ page }) => {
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
    const inspector = propertiesOf(page);
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await page
      .getByRole("toolbar", { name: "Actions for Artboard 1" })
      .getByRole("button", { name: "Copy link to this artboard", exact: true })
      .click();
    await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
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
    await expect(inspector).toHaveCount(0);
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
    const inspector = propertiesOf(page);
    const expectCleared = async (revision: string | null) => {
      await expect.poll(() => new URL(page.url()).searchParams.get("compare")).toBeNull();
      await expect.poll(() => new URL(page.url()).searchParams.get("frame")).toBeNull();
      await expect.poll(() => new URL(page.url()).searchParams.get("revision")).toBe(revision);
      await expect(page.getByRole("toolbar", { name: "Compare versions" })).toHaveCount(0);
      await expect(inspector).toHaveCount(0);
      await expect(page.locator("aside[aria-label='Version history']")).toHaveCount(0);
    };

    await page.goto(`/canvas/${id}`);
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    await page.evaluate((url) => {
      history.pushState(history.state, "", url);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    }, compareUrl);
    await expect(page.getByRole("toolbar", { name: "Compare versions" })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(propertiesToggle(page)).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole("toolbar", { name: "Compare versions" })).toHaveCount(0);
    await expect(inspector).toBeVisible();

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
      const inspector = propertiesOf(viewer);
      await expect(inspector).toHaveCount(0);
      await propertiesToggle(viewer).click();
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
    const inspector = propertiesOf(page);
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
            await expect(frame).toHaveAttribute("data-artboard-selected", "true");
            await expect(inspector).toHaveCount(0);
            await page.keyboard.press("Escape");
            await expect(frame).not.toHaveAttribute("data-artboard-selected", "true");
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

  test("closing Properties from inside returns focus to the toggle, and closing from the canvas moves nothing", async ({
    page,
  }) => {
    await page.goto(CANVAS);
    const opener = page
      .locator(".canvas-frame[data-frame-id]")
      .first()
      .getByRole("button", { name: /^Select / });
    const inspector = propertiesOf(page);
    const toggle = propertiesToggle(page);
    await opener.focus();
    await page.keyboard.press("Enter");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(inspector).toBeVisible();
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-controls", "canvas-properties");
    await page.keyboard.press("Tab");
    await expect(inspector.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await opener.focus();
    await page.keyboard.press("i");
    await expect(inspector).toBeVisible();
    await expect(opener).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(page.locator(".canvas-frame[data-artboard-selected='true']")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".canvas-frame[data-artboard-selected='true']")).toHaveCount(0);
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
    await expect(propertiesOf(page)).toHaveCount(0);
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
    const inspector = propertiesOf(page);
    await expect(inspector).toHaveCount(0);
    const stageBefore = await page.locator(".canvas-stage").boundingBox();
    await propertiesToggle(page).click();
    await expect(inspector).toBeVisible();
    const downloadBox = await inspector.getByRole("button", { name: "Download PNG" }).boundingBox();
    if (downloadBox === null) throw new Error("the Download PNG action has no box");
    expect(downloadBox.height).toBeGreaterThanOrEqual(44);
    expect(downloadBox.width).toBeGreaterThanOrEqual(44);
    for (const name of ["Copy link", "Play"]) await expect(inspector.getByRole("button", { name })).toHaveCount(0);
    const lockBox = await inspector.getByRole("switch", { name: "Lock artboard" }).boundingBox();
    if (lockBox === null) throw new Error("the Lock artboard action has no box");
    expect(lockBox.height).toBeGreaterThanOrEqual(44);
    expect(lockBox.width).toBeGreaterThanOrEqual(44);
    const panelBox = await inspector.boundingBox();
    if (panelBox === null) throw new Error("the sheet has no box");
    expect(panelBox.y).toBeGreaterThanOrEqual(844 * 0.45 - 2);
    const stageBox = await page.locator(".canvas-stage").boundingBox();
    expect(stageBox).toEqual(stageBefore);
    const focused = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>('[aria-label="Rectangle"]');
      button?.focus();
      return document.activeElement?.getAttribute("aria-label") ?? "";
    });
    expect(focused).not.toBe("Rectangle");
  });

  test("selecting never opens a panel and never moves the canvas", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties closed", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const loaded = await canvasPlace(page);
    for (const name of ["Orders", "Checkout", "Orders"]) {
      await selectFrame(page, name);
      await expect(page.locator(".canvas-frame[data-artboard-selected='true']")).toHaveCount(1);
      await expect(page.locator("aside")).toHaveCount(0);
      await expect(propertiesOf(page)).toHaveCount(0);
      expect(await canvasPlace(page)).toEqual(loaded);
    }
    await page.locator("[data-node-id='note-1']").click();
    await expect(page.locator("[data-node-id='note-1']")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("aside")).toHaveCount(0);
    await expect(propertiesOf(page)).toHaveCount(0);
    expect(await canvasPlace(page)).toEqual(loaded);
  });

  test("a link to one artboard selects it with the panel closed, also after a reload", async ({ page }) => {
    const id = await newCanvas(page, "Properties link", propertiesScene());
    await page.goto(`/canvas/${id}?frame=checkout`);
    for (const visit of ["link", "reload"]) {
      if (visit === "reload") await page.reload();
      await expect(page.locator(".canvas-frame[data-frame-id='checkout']")).toHaveAttribute(
        "data-artboard-selected",
        "true",
      );
      await expect(page.locator("[data-artboard-preview='ready']").first()).toBeVisible();
      await expect(page.locator("aside")).toHaveCount(0);
      await expect(propertiesOf(page)).toHaveCount(0);
    }
  });

  test("one Properties panel follows two targets, then stays closed, and nothing behind it moves", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties sequence", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const panel = propertiesOf(page);
    const toggle = propertiesToggle(page);
    const place = await canvasPlace(page);
    expect(place.fit).toBe("true");
    await expect(
      page.locator("[data-artifact-bar]").getByRole("button", { name: "Properties", exact: true }),
    ).toHaveCount(0);
    await toggle.click();
    await expect(panel).toContainText("Nothing selected");
    await toggle.click();
    await selectFrame(page, "Orders");
    await expect(panel).toHaveCount(0);
    await toggle.click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
    expect(await canvasPlace(page)).toEqual(place);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.y ?? 0)).toBe(124);
    const box = await panel.boundingBox();
    const corner = await page.getByRole("toolbar", { name: "Properties" }).boundingBox();
    if (box === null || corner === null) throw new Error("Properties has no box");
    expect([box.x, box.y, box.width].map(Math.round)).toEqual([1440 - 16 - 320, 124, 320]);
    expect([corner.x + corner.width, corner.y].map(Math.round)).toEqual([1440 - 16, 68]);
    expect(corner.y + corner.height).toBeLessThan(box.y);
    await panel.evaluate((node) => {
      (node as HTMLElement & { kept?: boolean }).kept = true;
    });
    await selectFrame(page, "Checkout");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout");
    expect(await panel.evaluate((node) => (node as HTMLElement & { kept?: boolean }).kept)).toBe(true);
    await expect(panel.getByRole("status").filter({ hasText: "Checkout" })).toHaveCount(1);
    expect(await canvasPlace(page)).toEqual(place);
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(250);
    expect(await canvasPlace(page)).toEqual(place);
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await selectFrame(page, "Orders");
    await expect(panel).toHaveCount(0);
    expect(await canvasPlace(page)).toEqual(place);
  });

  test("a valid unfinished width is saved on its own element after every way of leaving it", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties edits", propertiesScene());
    const htmlOf = async (frame: string) => {
      const answer = await page.request.get(`/api/artifacts/${id}/frames/${frame}/pick`);
      return ((await answer.json()) as { html: string }).html;
    };
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const panel = propertiesOf(page);
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    const heading = panel.getByRole("heading", { level: 2 });
    const pickText = async (frame: string, name: string) => {
      await selectFrame(page, name);
      const at = await elementSpot(page, frame, 60, 90);
      await page.mouse.click(at.x, at.y);
      if ((await panel.count()) === 0) await propertiesToggle(page).click();
      await expect(heading).toHaveText("Orders text");
      await expect(width).toBeEnabled();
    };
    const second = async () => {
      const at = await elementSpot(page, "orders", 60, 140);
      await page.mouse.click(at.x, at.y);
      await expect(heading).toHaveText("Orders button");
    };
    const leaves: readonly (readonly [string, string, () => Promise<void>])[] = [
      ["another element", "201", second],
      [
        "a layer",
        "208",
        async () => {
          await page.getByRole("button", { name: "Pages and layers" }).click();
          await page.getByRole("treeitem").first().click();
          await expect(heading).toHaveText("Orders");
          await page.getByRole("button", { name: "Pages and layers" }).click();
        },
      ],
      ["another artboard", "202", () => selectFrame(page, "Checkout")],
      ["Close", "203", () => panel.getByRole("button", { name: "Close" }).click()],
      ["Tab", "204", () => page.keyboard.press("Tab")],
      ["Comments", "205", () => page.getByRole("button", { name: "Comments" }).click()],
    ];
    for (const [way, value, leave] of leaves) {
      await pickText("orders", "Orders");
      await width.fill(value);
      await leave();
      await expect.poll(() => htmlOf("orders"), { message: way }).toMatch(new RegExp(`<p [^>]*width: ?${value}px`));
      expect(await htmlOf("checkout"), way).toContain("width:300px");
      expect(await htmlOf("orders"), way).toContain("width:160px");
      if (way === "Comments") await page.getByRole("button", { name: "Comments" }).click();
    }

    await pickText("orders", "Orders");
    await width.fill("999");
    await page.keyboard.press("Escape");
    await expect(width).toHaveValue("205");
    await expect(panel).toBeVisible();
    expect(await htmlOf("orders")).toMatch(/<p [^>]*width: ?205px/);

    await pickText("orders", "Orders");
    await width.fill("abc");
    await width.press("Enter");
    await expect(panel.getByText("W must be a number.")).toBeVisible();
    await expect(width).toHaveAttribute("aria-invalid", "true");
    await second();
    await expect(panel.getByText("W must be a number.")).toHaveCount(0);
    await expect(width).toHaveValue("160");
    expect(await htmlOf("orders")).toMatch(/<p [^>]*width: ?205px/);

    await pickText("orders", "Orders");
    await width.fill("206");
    await page.getByRole("button", { name: "Pages and layers" }).click();
    await page.getByRole("option", { name: /Second page/ }).click();
    await expect(panel).toContainText("Nothing selected");
    await expect.poll(() => htmlOf("orders")).toMatch(/<p [^>]*width: ?206px/);
    await page.getByRole("option", { name: /Page 1/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickText("orders", "Orders");
    await expect(width).toHaveValue("206");
    await page.route(`**/api/artifacts/${id}/frames/orders/html**`, async (route) => {
      await page.waitForTimeout(1500);
      await route.continue();
    });
    await width.fill("207");
    await page.getByRole("option", { name: /Second page/ }).click();
    await page.getByRole("option", { name: /Page 1/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    for (const visit of ["slow return", "reload"]) {
      if (visit === "reload") {
        await page.reload();
        await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      }
      await pickText("orders", "Orders");
      await expect(width, visit).toHaveValue("207");
    }
  });

  test("a save the server refuses names its element in the canvas notice, not under the next one", async ({ page }) => {
    const id = await newCanvas(page, "Properties refusal", propertiesScene());
    await page.route(`**/api/artifacts/${id}/frames/*/html**`, (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 422,
            contentType: "application/json",
            body: JSON.stringify({ error: "invalid_ops" }),
          })
        : route.continue(),
    );
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    const at = await elementSpot(page, "orders", 60, 90);
    await page.mouse.click(at.x, at.y);
    await page.keyboard.press("i");
    const panel = propertiesOf(page);
    await panel.getByRole("textbox", { name: "W", exact: true }).fill("222");
    await selectFrame(page, "Checkout");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout");
    const status = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
    await expect(status).toHaveAttribute("aria-label", "Couldn’t save");
    await expect(page.locator("#artifact-status-window")).toContainText("Text “Orders text” in Orders");
    await expect(panel.getByRole("alert")).toHaveCount(0);
  });

  test("while an element is being read Properties shows only its name", async ({ page }) => {
    await page.addInitScript(() => {
      const hold = window as unknown as { __holdReads?: boolean; __releaseReads?: () => void };
      const waiting: MessageEvent[] = [];
      window.addEventListener(
        "message",
        (event) => {
          const data = event.data as { type?: string } | null;
          if (hold.__holdReads !== true || data?.type !== "artboard:snapshot:result") return;
          event.stopImmediatePropagation();
          waiting.push(event);
        },
        true,
      );
      hold.__releaseReads = () => {
        hold.__holdReads = false;
        for (const event of waiting.splice(0))
          window.dispatchEvent(
            new MessageEvent("message", { data: event.data, source: event.source, origin: event.origin }),
          );
      };
    });
    const id = await newCanvas(page, "Properties reading", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    await propertiesToggle(page).click();
    await page.evaluate(() => {
      (window as unknown as { __holdReads?: boolean }).__holdReads = true;
    });
    await selectFrame(page, "Checkout");
    const at = await elementSpot(page, "checkout", 60, 90);
    await page.mouse.click(at.x, at.y);
    const panel = propertiesOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Element");
    await expect(panel).toContainText("Reading properties…");
    await expect(panel.getByRole("textbox")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Download PNG" })).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { __releaseReads: () => void }).__releaseReads());
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout text");
    await expect(panel.getByRole("textbox", { name: "W", exact: true })).toHaveValue("300");
  });

  test("deleting the target empties Properties, keeps focus on the canvas, and undo brings no old values", async ({
    page,
  }) => {
    const id = await newCanvas(page, "Properties deletion", propertiesScene());
    await page.goto(`/canvas/${id}`);
    const note = page.locator("[data-node-id='note-1']");
    await selectFrame(page, "Orders");
    await note.click();
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel.getByRole("textbox", { name: "Content" })).toHaveValue("A review note");
    await expect(panel.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await page
      .getByRole("toolbar", { name: /^Actions for Note/ })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(note).toHaveCount(0);
    await expect(panel).toContainText("Nothing selected");
    await expect(page.locator(".canvas-stage")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(note).toHaveCount(1);
    await expect(panel).toContainText("Nothing selected");
    await note.click();
    await page.locator(".canvas-stage").focus();
    await page.keyboard.press("Delete");
    await expect(note).toHaveCount(0);
    await expect(panel).toContainText("Nothing selected");
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });

  test("I never fires while typing, and Escape closes a menu, then Properties, then the selection", async ({
    page,
  }) => {
    const id = await newCanvas(page, "Properties keys", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await selectFrame(page, "Orders");
    await page.keyboard.press("ControlOrMeta+i");
    const panel = propertiesOf(page);
    await expect(panel).toHaveCount(0);
    await page.keyboard.press("i");
    await expect(panel).toBeVisible();
    const picker = panel.getByRole("combobox", { name: "Page" });
    await picker.click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.locator("[data-artboard-selected='true']")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-artboard-selected='true']")).toHaveCount(0);
    await page.locator("[data-node-id='note-1']").click();
    await page.keyboard.press("i");
    const content = panel.getByRole("textbox", { name: "Content" });
    await content.focus();
    await content.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(node.value.length, node.value.length));
    await page.keyboard.type("i");
    await expect(content).toHaveValue("A review notei");
    await expect(panel).toBeVisible();
  });

  test("Italic keeps its shortcut while text is edited on the canvas", async ({ page }) => {
    const id = await newCanvas(page, "Properties italic", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    const at = await elementSpot(page, "orders", 60, 100);
    await page.mouse.click(at.x, at.y);
    await page.mouse.dblclick(at.x, at.y);
    const italic = page.getByRole("button", { name: "Italic", exact: true });
    await expect(italic).toBeVisible();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+i");
    await expect(italic).toHaveAttribute("aria-pressed", "true");
    await expect(propertiesOf(page)).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("i");
    await expect(propertiesOf(page)).toHaveCount(0);
  });

  test("Interact and placing a comment hide Properties and give it back", async ({ page }) => {
    const id = await newCanvas(page, "Properties modes", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await selectFrame(page, "Orders");
    const panel = propertiesOf(page);
    const toggle = propertiesToggle(page);
    await toggle.click();
    const interact = page.locator("[data-frame-id='orders']").getByRole("button", { name: "Interact here" });
    await expect(interact).not.toHaveAttribute("aria-disabled", "true", { timeout: 10_000 });
    await interact.click();
    await expect(panel).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await page.locator("[data-frame-id='orders']").getByRole("button", { name: "Stop interacting" }).click();
    await expect(panel).toBeVisible();
    await page.getByRole("button", { name: "Add comment" }).click();
    await expect(panel).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    await toggle.click();
    await page.getByRole("button", { name: "Add comment" }).click();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  });

  const openSecondEditor = async (page: Page, browser: Browser, id: string) => {
    const session = await readSession(page);
    if (session === null) throw new Error("the owner has no session");
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const other = await context.newPage();
    await writeSession(other, session);
    await other.goto(`${ORIGIN}/canvas/${id}`);
    await expect(other.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    return { other, context };
  };

  const pickElement = async (page: Page, frame: string, name: string, y: number, tag: string) => {
    await selectFrame(page, name);
    await waitForPick(page, frame);
    const at = await elementSpot(page, frame, 60, y);
    await page.mouse.click(at.x, at.y);
    await expect(page.getByRole("toolbar", { name: INTERIOR_NAMES[tag] })).toBeVisible();
  };

  const deleteElement = async (page: Page, frame: string, name: string, y: number, tag: string) => {
    await pickElement(page, frame, name, y, tag);
    const toolbar = page.getByRole("toolbar", { name: INTERIOR_NAMES[tag] });
    await expect(toolbar.getByRole("button", { name: "Edit text", exact: true })).toBeVisible();
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
  };

  const artboardHtmlOf = async (page: Page, id: string, frame: string) =>
    String((await sceneOf(page, id)).scene.frames.find((entry) => entry.id === frame)?.html ?? "");

  const holdWrites = async (page: Page, id: string) => {
    let release = () => {};
    const open = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    await page.route(`**/api/artifacts/${id}/frames/*/html**`, async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      sent += 1;
      await open;
      await route.continue().catch(() => {});
    });
    return { release, sent: () => sent };
  };

  const conflictTitle = (page: Page) => page.locator("#artifact-status-window");
  const closeConflict = async (page: Page) => {
    await conflictTitle(page).getByRole("button", { name: "Close" }).click();
    await expect(conflictTitle(page)).toHaveCount(0);
  };

  const closeStatusWindow = async (page: Page) => {
    if ((await conflictTitle(page).count()) === 0) return;
    await expect(conflictTitle(page)).not.toContainText("Someone changed the same part");
    const close = conflictTitle(page).getByRole("button", { name: "Close" });
    await Promise.race([
      close.click().catch(() => {}),
      conflictTitle(page)
        .waitFor({ state: "detached" })
        .catch(() => {}),
    ]);
  };

  const clickTryAgainIfPresent = async (status: Locator) => {
    const [button] = await status.getByRole("button", { name: "Try again" }).elementHandles();
    if (button === undefined) return;
    try {
      await button.click();
    } catch (error) {
      if (await button.evaluate((node) => node.isConnected)) throw error;
    }
  };

  const cutOrdersAnswer = async (page: Page, id: string, options: { readonly abortOpIdGets?: () => boolean } = {}) => {
    let puts = 0;
    await page.route(`**/api/artifacts/${id}/frames/orders/html**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "GET" && url.searchParams.has("opId") && options.abortOpIdGets?.() === true) {
        await route.abort("failed");
        return;
      }
      if (request.method() !== "PUT") return route.continue();
      puts += 1;
      if (puts > 1) return route.continue();
      await route.fetch();
      await route.abort("connectionreset");
    });
    return { puts: () => puts };
  };

  type AnswerMode = "lost" | "slow";
  type FirstEditKind = "delete" | "opacity" | "content";
  const ANSWER_MODES: readonly AnswerMode[] = ["lost", "slow"];
  const FIRST_EDIT_KINDS: readonly FirstEditKind[] = ["delete", "opacity", "content"];

  const holdOrdersAnswer = async (page: Page, id: string, mode: AnswerMode) => {
    let puts = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/artifacts/${id}/frames/orders/html**`, async (route) => {
      const request = route.request();
      if (request.method() !== "PUT") return route.continue();
      puts += 1;
      if (puts > 1) return route.continue();
      const response = await route.fetch();
      await held;
      if (mode === "lost") await route.abort("connectionreset").catch(() => {});
      else await route.fulfill({ response }).catch(() => {});
    });
    return {
      puts: () => puts,
      release,
      unroute: () => page.unroute(`**/api/artifacts/${id}/frames/orders/html**`),
    };
  };

  const holdSceneReads = async (page: Page, id: string) => {
    let holding = false;
    let held = 0;
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holdRead = async (route: Route) => {
      if (route.request().method() === "GET" && holding) {
        held += 1;
        await blocked;
        held -= 1;
      }
      await route.continue().catch(() => {});
    };
    const scenePattern = `**/api/artifacts/${id}/scene`;
    await page.route(scenePattern, holdRead);
    return {
      hold: () => {
        holding = true;
      },
      held: () => held,
      release,
      unroute: async () => {
        await page.unroute(scenePattern);
      },
    };
  };

  const openPropertiesScene = async (page: Page, title: string, scene: SceneShape = propertiesScene()) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, title, scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    return id;
  };

  const applyFirstEdit = async (page: Page, kind: FirstEditKind) => {
    if (kind === "delete") {
      await deleteElement(page, "orders", "Orders", 45, "h1");
      return;
    }
    await pickElement(page, "orders", "Orders", 45, "h1");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    if (kind === "opacity") {
      const opacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
      await opacity.fill("50");
      await opacity.press("Enter");
      return;
    }
    const content = panel.getByRole("textbox", { name: "Content" });
    await content.fill("Orders heading edited");
    await content.press("ControlOrMeta+Enter");
  };

  const waitFirstEditOnServer = async (page: Page, id: string, kind: FirstEditKind) => {
    if (kind === "delete") {
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).not.toContain("Orders title");
      return;
    }
    if (kind === "opacity") {
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).toMatch(/<h1[^>]*style="[^"]*opacity: ?0\.5/);
      return;
    }
    await expect.poll(() => artboardHtmlOf(page, id, "orders")).toContain("Orders heading edited");
  };

  const paragraphChangeData = async (page: Page, id: string, text: string) => {
    const current = await sceneOf(page, id);
    return {
      scene: {
        ...current.scene,
        frames: current.scene.frames.map((entry) =>
          entry.id === "orders" ? { ...entry, html: String(entry.html).replace("Orders text", text) } : entry,
        ),
      },
      expectedSeq: current.seq,
      requestId: randomUUID(),
    };
  };

  const saveParagraphChange = async (page: Page, id: string, data: unknown) => {
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data,
    });
    expect(saved.ok()).toBe(true);
  };

  const ordersElement = (page: Page, selector: string) =>
    page.frameLocator("iframe[title='Artboard Orders']").locator(selector).first();

  const pickOrdersElement = async (page: Page, selector: string) => {
    await closeStatusWindow(page);
    await selectFrame(page, "Orders");
    const box = await ordersElement(page, selector).boundingBox();
    if (box === null) throw new Error(`the ${selector} has no box`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };

  const ensureProperties = async (page: Page) => {
    const panel = propertiesOf(page);
    if ((await panel.count()) === 0) await propertiesToggle(page).click();
    return panel;
  };

  const waitForBParagraph = async (page: Page) => {
    await expect(ordersElement(page, "p")).toContainText("Orders text from B", { timeout: 20_000 });
  };

  const sceneReadWithB = async (page: Page, id: string) => {
    for (;;) {
      const response = await page.waitForResponse(
        (answer) => answer.request().method() === "GET" && answer.url().endsWith(`/api/artifacts/${id}/scene`),
        { timeout: 20_000 },
      );
      const body = (await response.json()) as { readonly scene?: SceneShape };
      if (JSON.stringify(body.scene ?? {}).includes("Orders text from B")) return;
    }
  };

  const ordersReceiptRead = (page: Page) =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().includes("/frames/orders/html") &&
        response.url().includes("opId="),
      { timeout: 15_000 },
    );

  type ReleaseAt = "b-saved" | "b-shown";
  const RELEASE_AT: readonly ReleaseAt[] = ["b-saved", "b-shown"];
  const RELEASE_LABEL: Record<ReleaseAt, string> = {
    "b-saved": "right after B's change is saved",
    "b-shown": "after the canvas already shows B's text",
  };

  const runLostOrSlowAnswer = async (
    page: Page,
    input: {
      readonly title: string;
      readonly mode: AnswerMode;
      readonly kind: FirstEditKind;
      readonly releaseAt: ReleaseAt;
      readonly holdScenes?: boolean;
      readonly scene?: SceneShape;
      readonly firstEdit?: (page: Page) => Promise<void>;
      readonly firstEditLanded?: (page: Page, id: string) => Promise<void>;
    },
  ) => {
    test.slow();
    const id = await openPropertiesScene(page, input.title, input.scene);
    const cut = await holdOrdersAnswer(page, id, input.mode);
    const scenes = input.holdScenes === true ? await holdSceneReads(page, id) : null;
    try {
      if (scenes !== null) {
        scenes.hold();
        await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
      }
      const firstRead = ordersReceiptRead(page);
      void firstRead.catch(() => {});
      if (input.firstEdit === undefined) await applyFirstEdit(page, input.kind);
      else await input.firstEdit(page);
      await expect.poll(() => cut.puts()).toBe(1);
      if (input.firstEditLanded === undefined) await waitFirstEditOnServer(page, id, input.kind);
      else await input.firstEditLanded(page, id);
      if (scenes === null) await firstRead;
      await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
      if (scenes !== null) {
        scenes.release();
        await firstRead;
      }
      if (input.releaseAt === "b-saved") cut.release();
      await waitForBParagraph(page);
      if (input.releaseAt === "b-shown") cut.release();
      await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
      expect(cut.puts()).toBe(1);

      await pickOrdersElement(page, "p");
      const panel = await ensureProperties(page);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text from B");
      const content = panel.getByRole("textbox", { name: "Content" });
      await content.fill("Orders text after B");
      await content.press("ControlOrMeta+Enter");
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).toContain("Orders text after B");
      const undo = buttonByName(page, "Undo");
      await expect(undo).toBeEnabled({ timeout: 5_000 });
      await undo.click();
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).not.toContain("Orders text after B");
      const redo = buttonByName(page, "Redo");
      await expect(redo).toBeEnabled({ timeout: 5_000 });
      await redo.click();
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).toContain("Orders text after B");
    } finally {
      cut.release();
      if (scenes !== null) {
        scenes.release();
        await scenes.unroute();
      }
      await cut.unroute();
    }
  };

  for (const mode of ANSWER_MODES) {
    for (const kind of FIRST_EDIT_KINDS) {
      for (const releaseAt of RELEASE_AT) {
        test(`a lost or slow first-element answer released ${RELEASE_LABEL[releaseAt]} shows B's paragraph without a conflict and a paragraph edit saves, undoes and redoes (${mode}, ${kind})`, async ({
          page,
        }) => {
          await runLostOrSlowAnswer(page, {
            title: `Lost ${mode} ${kind} ${releaseAt}`,
            mode,
            kind,
            releaseAt,
          });
        });
      }

      test(`a paragraph edit before the lost or slow scene read conflicts and keeps B's text (${mode}, ${kind})`, async ({
        page,
      }) => {
        test.slow();
        const id = await openPropertiesScene(page, `Before read ${mode} ${kind}`);
        const cut = await holdOrdersAnswer(page, id, mode);
        const scenes = await holdSceneReads(page, id);
        try {
          await applyFirstEdit(page, kind);
          await expect.poll(() => cut.puts()).toBe(1);
          await waitFirstEditOnServer(page, id, kind);
          const data = await paragraphChangeData(page, id, "Orders text from B");
          scenes.hold();
          await saveParagraphChange(page, id, data);
          if (mode === "lost") {
            const receiptDone = page.waitForResponse(
              (response) =>
                response.request().method() === "GET" &&
                response.url().includes("/frames/orders/html") &&
                response.url().includes("opId="),
            );
            cut.release();
            const status = conflictTitle(page);
            await expect(status.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 20_000 });
            await clickTryAgainIfPresent(status);
            const receipt = (await (await receiptDone).json()) as {
              readonly htmlDigest: string;
              readonly opHtmlDigest: string;
            };
            expect(receipt.htmlDigest).not.toBe(receipt.opHtmlDigest);
            await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
          } else {
            const putDone = page.waitForResponse(
              (response) => response.request().method() === "PUT" && response.url().includes("/frames/orders/html"),
            );
            cut.release();
            await putDone;
            await expect(ordersElement(page, "p")).toContainText("Orders text");
            await expect(ordersElement(page, "p")).not.toContainText("Orders text from B");
          }
          await pickOrdersElement(page, "p");
          const panel = await ensureProperties(page);
          await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
          const content = panel.getByRole("textbox", { name: "Content" });
          await content.fill("Orders text before read");
          if (mode === "lost") expect(scenes.held()).toBeGreaterThan(0);
          await content.press("ControlOrMeta+Enter");
          await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
          if (mode === "lost") expect(scenes.held()).toBeGreaterThan(0);
          expect(await artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
          expect(await artboardHtmlOf(page, id, "orders")).not.toContain("Orders text before read");
        } finally {
          cut.release();
          scenes.release();
          await cut.unroute();
          await scenes.unroute();
        }
      });

      test(`a draft typed in another element while the lost or slow answer is pending survives (${mode}, ${kind})`, async ({
        page,
      }) => {
        test.slow();
        const id = await openPropertiesScene(page, `Draft ${mode} ${kind}`);
        const cut = await holdOrdersAnswer(page, id, mode);
        try {
          const firstRead = mode === "lost" ? ordersReceiptRead(page) : null;
          if (firstRead !== null) void firstRead.catch(() => {});
          await applyFirstEdit(page, kind);
          await expect.poll(() => cut.puts()).toBe(1);
          await waitFirstEditOnServer(page, id, kind);
          await pickOrdersElement(page, "button");
          const panel = await ensureProperties(page);
          await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders button");
          const width = panel.getByRole("textbox", { name: "W", exact: true });
          await width.fill("555");
          await expect(width).toHaveValue("555");
          const bRead = sceneReadWithB(page, id);
          await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
          cut.release();
          await bRead;
          if (firstRead !== null) await firstRead;
          await page.waitForTimeout(350);
          await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders button");
          await expect(width).toHaveValue("555");
          await expect(ordersElement(page, "p")).not.toContainText("Orders text from B");
          expect(await artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
          expect(cut.puts()).toBe(1);
          if (mode === "lost") {
            const status = conflictTitle(page);
            if ((await status.count()) > 0) {
              try {
                await Promise.race([
                  status.getByRole("button", { name: "Close" }).dispatchEvent("click"),
                  status.waitFor({ state: "detached" }),
                ]);
              } catch (error) {
                if ((await status.count()) > 0) throw error;
              }
            }
            await expect(status).toHaveCount(0);
            await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders button");
            await expect(width).toHaveValue("555");
          }
          await width.press("Escape");
          await waitForBParagraph(page);
        } finally {
          cut.release();
          await cut.unroute();
        }
      });
    }
  }

  for (const mode of ANSWER_MODES) {
    for (const kind of ["delete", "content"] as const) {
      for (const releaseAt of RELEASE_AT) {
        test(`a lost or slow first-element answer released ${RELEASE_LABEL[releaseAt]} while the first scene read waits for B shows B's paragraph without a conflict and a paragraph edit saves, undoes and redoes (${mode}, ${kind})`, async ({
          page,
        }) => {
          await runLostOrSlowAnswer(page, {
            title: `Held scene ${mode} ${kind} ${releaseAt}`,
            mode,
            kind,
            releaseAt,
            holdScenes: true,
          });
        });
      }
    }
  }

  for (const field of ["width", "opacity"] as const) {
    const label = field === "width" ? "W" : "Opacity";
    const value = field === "width" ? "555" : "50";

    test(`a ${label} draft in the same artboard survives another element changing and Escape shows B's text`, async ({
      page,
    }) => {
      test.slow();
      const id = await openPropertiesScene(page, `Same artboard ${label} escape`);
      await pickElement(page, "orders", "Orders", 45, "h1");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const input = panel.getByRole("textbox", { name: label, exact: true });
      await input.fill(value);
      await expect(input).toHaveValue(value);
      const bRead = sceneReadWithB(page, id);
      await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
      await bRead;
      await page.waitForTimeout(350);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders title");
      await expect(input).toHaveValue(value);
      await expect(ordersElement(page, "p")).not.toContainText("Orders text from B");
      await input.press("Escape");
      await waitForBParagraph(page);
    });

    test(`a ${label} draft in the same artboard confirms with the version it saw and the server keeps B's text`, async ({
      page,
    }) => {
      test.slow();
      const id = await openPropertiesScene(page, `Same artboard ${label} enter`);
      await pickElement(page, "orders", "Orders", 45, "h1");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const input = panel.getByRole("textbox", { name: label, exact: true });
      await input.fill(value);
      await expect(input).toHaveValue(value);
      const bRead = sceneReadWithB(page, id);
      await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
      await bRead;
      await page.waitForTimeout(350);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders title");
      await expect(input).toHaveValue(value);
      const put = page.waitForResponse(
        (answer) =>
          answer.request().method() === "PUT" && answer.url().includes(`/api/artifacts/${id}/frames/orders/html`),
      );
      await input.press("Enter");
      const refused = await put;
      expect(refused.status()).toBe(409);
      expect(((await refused.json()) as { readonly error?: string }).error).toBe("stale_artboard");
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      const stored = await artboardHtmlOf(page, id, "orders");
      expect(stored).toContain("Orders text from B");
      if (field === "width") expect(stored).not.toContain("555");
      else expect(stored).not.toMatch(/opacity:\s*0?\.5/);
    });
  }

  test("a text draft on the canvas survives another element changing in the same artboard and Escape shows B's text", async ({
    page,
  }) => {
    test.slow();
    const id = await openPropertiesScene(page, "Same artboard text escape");
    await selectFrame(page, "Orders");
    const heading = ordersElement(page, "h1");
    const box = await heading.boundingBox();
    if (box === null) throw new Error("the Orders heading has no box");
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Orders title draft");
    await expect(heading).toContainText("Orders title draft");
    const bRead = sceneReadWithB(page, id);
    await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
    await bRead;
    await page.waitForTimeout(350);
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(1);
    await expect(heading).toContainText("Orders title draft");
    await expect(ordersElement(page, "p")).not.toContainText("Orders text from B");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Orders title");
    await expect(heading).toHaveText("Orders title");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(0);
    await waitForBParagraph(page);
  });

  test("a text draft on the canvas confirms with the version it saw and the server keeps B's text", async ({
    page,
  }) => {
    test.slow();
    const id = await openPropertiesScene(page, "Same artboard text confirm");
    await selectFrame(page, "Orders");
    const heading = ordersElement(page, "h1");
    const box = await heading.boundingBox();
    if (box === null) throw new Error("the Orders heading has no box");
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Orders title draft");
    await expect(heading).toContainText("Orders title draft");
    const bRead = sceneReadWithB(page, id);
    await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
    await bRead;
    await page.waitForTimeout(350);
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(1);
    await expect(heading).toContainText("Orders title draft");
    const put = page.waitForResponse(
      (answer) =>
        answer.request().method() === "PUT" && answer.url().includes(`/api/artifacts/${id}/frames/orders/html`),
    );
    await page.keyboard.press("Escape");
    const refused = await put;
    expect(refused.status()).toBe(409);
    await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
    const stored = await artboardHtmlOf(page, id, "orders");
    expect(stored).toContain("Orders text from B");
    expect(stored).not.toContain("Orders title draft");
  });

  test("a lost or slow deletion of the first of two identical headings shows B's paragraph without a conflict and the later edit saves, undoes and redoes", async ({
    page,
  }) => {
    await runLostOrSlowAnswer(page, {
      title: "Lost duplicate headings",
      mode: "lost",
      kind: "delete",
      releaseAt: "b-shown",
      scene: duplicateHeadingsScene(),
      firstEdit: async (target) => {
        await pickOrdersElement(target, "h1");
        await target.locator("[data-selection-bar]").getByRole("button", { name: "Delete", exact: true }).click();
      },
      firstEditLanded: async (target, id) => {
        await expect
          .poll(async () => ((await artboardHtmlOf(target, id, "orders")).match(/<h1/g) ?? []).length)
          .toBe(1);
      },
    });
  });

  for (const release of [false, true]) {
    test(`B's paragraph and an edit of another artboard while the scene read is held ${release ? "adopts after the read" : "conflicts before the read"}`, async ({
      page,
    }) => {
      test.slow();
      const id = await openPropertiesScene(page, `Another artboard ${release}`);
      const scenes = await holdSceneReads(page, id);
      const puts: { url: string; opId: string; status: number }[] = [];
      page.on("response", (response) => {
        if (response.request().method() !== "PUT" || !response.url().includes(`/api/artifacts/${id}/frames/`)) return;
        const body = response.request().postDataJSON() as { opId?: unknown } | null;
        puts.push({ url: response.url(), opId: String(body?.opId ?? ""), status: response.status() });
      });
      try {
        scenes.hold();
        await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
        await saveParagraphChange(page, id, await paragraphChangeData(page, id, "Orders text from B"));
        await pickElement(page, "checkout", "Checkout", 90, "p");
        const panel = await ensureProperties(page);
        const content = panel.getByRole("textbox", { name: "Content" });
        await expect(content).toHaveValue("Checkout text");
        await content.fill("Checkout text from A");
        await content.press("ControlOrMeta+Enter");
        await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toContain("Checkout text from A");
        if (!release) {
          await pickOrdersElement(page, "p");
          const ordersPanel = await ensureProperties(page);
          await expect(ordersPanel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
          const ordersContent = ordersPanel.getByRole("textbox", { name: "Content" });
          await ordersContent.fill("Orders text before read");
          await ordersContent.press("ControlOrMeta+Enter");
          await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
          expect(await artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
          expect(await artboardHtmlOf(page, id, "orders")).not.toContain("Orders text before read");
          expect(await artboardHtmlOf(page, id, "checkout")).toContain("Checkout text from A");
        } else {
          const putsBeforeRelease = puts.length;
          scenes.release();
          await waitForBParagraph(page);
          await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
          await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toContainText(
            "Checkout text from A",
          );
          expect(await artboardHtmlOf(page, id, "checkout")).toContain("Checkout text from A");
          expect(await artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
          expect(puts.length).toBe(putsBeforeRelease);
        }
        const applied = puts.filter((put) => put.status === 200);
        const checkoutApplied = applied.filter((put) => put.url.includes("/frames/checkout/html"));
        expect(checkoutApplied).toHaveLength(1);
        expect(new Set(checkoutApplied.map((put) => put.opId)).size).toBe(1);
        if (!release) {
          const orders = puts.filter((put) => put.url.includes("/frames/orders/html"));
          expect(orders).toHaveLength(1);
          expect(orders[0]?.status).toBe(409);
        }
      } finally {
        scenes.release();
        await scenes.unroute();
      }
    });
  }

  test("a deletion whose answer is lost is saved without a conflict and a later edit still saves", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties lost deletion", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel).toContainText("Orders title");
    const cut = await cutOrdersAnswer(page, id);
    await deleteElement(page, "orders", "Orders", 45, "h1");
    await expect.poll(() => cut.puts()).toBe(1);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders", { timeout: 20_000 });
    await expect(panel).toContainText("Artboard · Page 1");
    await expect(panel).not.toContainText("Orders title");
    await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
    await expect.poll(() => artboardHtmlOf(page, id, "orders")).not.toContain("Orders title");
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0, {
      timeout: 15_000,
    });
    expect(cut.puts()).toBe(1);
    await closeStatusWindow(page);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    await width.fill("333");
    await width.press("Enter");
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toMatch(/<p [^>]*width: ?333px/);
    expect(cut.puts()).toBe(1);
    await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
  });

  test("a duplicate whose answer is lost is saved without a conflict and keeps two headings", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties lost duplicate", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const cut = await cutOrdersAnswer(page, id);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await page
      .getByRole("toolbar", { name: INTERIOR_NAMES["h1"] })
      .getByRole("button", { name: "Duplicate", exact: true })
      .click();
    await expect.poll(() => cut.puts()).toBe(1);
    await expect.poll(async () => ((await artboardHtmlOf(page, id, "orders")).match(/<h1/g) ?? []).length).toBe(2);
    const preview = page.frameLocator("iframe[title='Artboard Orders']");
    await expect(preview.locator("h1")).toHaveCount(2, { timeout: 15_000 });
    expect(cut.puts()).toBe(1);
    await closeStatusWindow(page);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    await propertiesToggle(page).click();
    const width = propertiesOf(page).getByRole("textbox", { name: "W", exact: true });
    await width.fill("333");
    await width.press("Enter");
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toMatch(/<p [^>]*width: ?333px/);
    expect(cut.puts()).toBe(1);
    await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
    await expect.poll(async () => ((await artboardHtmlOf(page, id, "orders")).match(/<h1/g) ?? []).length).toBe(2);
  });

  test("a real removal by somebody else still shows the conflict after an aborted opacity edit", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties aborted opacity", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const opacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = false;
    await page.route(`**/api/artifacts/${id}/frames/checkout/html**`, async (route) => {
      if (route.request().method() !== "PUT" || intercepted) return route.continue();
      intercepted = true;
      await hold;
      await route.abort("failed");
    });
    await opacity.fill("50");
    await opacity.press("Enter");
    await expect.poll(() => intercepted).toBe(true);
    const current = await sceneOf(page, id);
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) =>
            entry.id === "checkout" ? { ...entry, html: String(entry.html).replace(/<p.*<\/p>/, "") } : entry,
          ),
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
    release();
    await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
    await expect(conflictTitle(page)).toContainText("Your edit was not saved and nothing was overwritten.");
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
    await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(panel).toContainText("Nothing selected", { timeout: 15_000 });
  });

  test("a removed element's refused field notice goes away after closing the conflict and selecting another element", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties removed notice", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const opacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    let intercepted = false;
    await page.route(`**/api/artifacts/${id}/frames/checkout/html**`, async (route) => {
      if (route.request().method() !== "PUT" || intercepted) return route.continue();
      intercepted = true;
      await hold;
      await route.abort("failed");
    });
    await opacity.fill("50");
    await opacity.press("Enter");
    await expect.poll(() => intercepted).toBe(true);
    const current = await sceneOf(page, id);
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) =>
            entry.id === "checkout" ? { ...entry, html: String(entry.html).replace(/<p.*<\/p>/, "") } : entry,
          ),
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
    release();
    await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
    await closeConflict(page);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders title");
    await expect(panel).not.toContainText("was not saved");
  });

  test("a lost answer with aborted state reads keeps Try again and settles saved once the reads work", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties unknown deletion", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    let abortGets = true;
    const cut = await cutOrdersAnswer(page, id, { abortOpIdGets: () => abortGets });
    await deleteElement(page, "orders", "Orders", 45, "h1");
    await expect.poll(() => cut.puts()).toBe(1);
    const status = page.locator("#artifact-status-window");
    await expect(status.getByRole("button", { name: "Try again" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
    await expect.poll(() => artboardHtmlOf(page, id, "orders")).not.toContain("Orders title");
    abortGets = false;
    await clickTryAgainIfPresent(status);
    await expect(status.getByRole("button", { name: "Try again" })).toHaveCount(0, { timeout: 20_000 });
    expect(cut.puts()).toBe(1);
    await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
    await expect.poll(() => artboardHtmlOf(page, id, "orders")).not.toContain("Orders title");
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0, {
      timeout: 15_000,
    });
    const orders = await artboardHtmlOf(page, id, "orders");
    expect(orders).toContain("Orders text");
    expect(orders).toContain("Orders button");
    const checkout = await artboardHtmlOf(page, id, "checkout");
    expect(checkout).toContain("Checkout title");
    expect(checkout).toContain("Checkout text");
  });

  for (const hold of [0, 3500])
    test(`a save refused because someone deleted the element empties Properties and the canvas, held ${hold} ms`, async ({
      page,
      browser,
    }) => {
      test.slow();
      await page.setViewportSize({ width: 1440, height: 900 });
      const scene = propertiesScene();
      scene.frames[1]!.html = String(scene.frames[1]!.html).replace(/<button.*<\/button>/, "");
      const id = await newCanvas(page, "Properties remote deletion", scene);
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      const { other, context } = await openSecondEditor(page, browser, id);
      try {
        await pickElement(page, "checkout", "Checkout", 90, "p");
        await propertiesToggle(page).click();
        const panel = propertiesOf(page);
        const width = panel.getByRole("textbox", { name: "W", exact: true });
        await expect(width).toHaveValue("300");
        const writes = await holdWrites(page, id);
        await width.fill("499");
        await width.press("Enter");
        await expect.poll(writes.sent).toBe(1);
        await deleteElement(other, "checkout", "Checkout", 90, "p");
        await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
        const before = { checkout: await artboardHtmlOf(page, id, "checkout"), orders: scene.frames[0]!.html };
        await page.waitForTimeout(hold);
        writes.release();
        await expect(panel).toContainText("Nothing selected", { timeout: 20_000 });
        await expect(width).toHaveCount(0);
        await expect(page.locator(".canvas-stage")).toBeFocused();
        await expect(conflictTitle(page)).toContainText("Someone changed the same part");
        await expect(conflictTitle(page)).toContainText("Your edit was not saved and nothing was overwritten.");
        const shown = page.frameLocator("iframe[title='Artboard Checkout']");
        await expect(shown.locator("h1")).toHaveText("Checkout title");
        await expect(shown.locator("p")).toHaveCount(0);
        expect(await artboardHtmlOf(page, id, "checkout")).toBe(before.checkout);
        expect(await artboardHtmlOf(page, id, "orders")).toBe(before.orders);

        await page.unroute(`**/api/artifacts/${id}/frames/*/html**`);
        await closeConflict(page);
        await pickElement(page, "checkout", "Checkout", 45, "h1");
        await expect(width).toHaveValue("320");
        await width.fill("333");
        await width.press("Enter");
        await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toMatch(/<h1 [^>]*width: ?333px/);
        await expect(page.getByText("Someone changed the same part")).toHaveCount(0);
        await page.locator("[data-node-id='note-1']").click();
        await page.locator(".canvas-stage").focus();
        await page.keyboard.press("Delete");
        await expect.poll(async () => (await sceneOf(page, id)).scene.nodes.length).toBe(0);
        expect(await artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      } finally {
        await context.close().catch(() => {});
      }
    });

  test("a deleted element never hands its unsaved width to the sibling that takes its place", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = propertiesScene();
    scene.frames[1]!.html = String(scene.frames[1]!.html).replace(
      "<button",
      '<p style="margin:16px 0;width:280px">Second text</p><button',
    );
    const id = await newCanvas(page, "Properties replaced sibling", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await expect(width).toHaveValue("300");
      const writes = await holdWrites(page, id);
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(writes.sent).toBe(1);
      await deleteElement(other, "checkout", "Checkout", 90, "p");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      writes.release();
      await expect(panel).toContainText("Nothing selected", { timeout: 20_000 });
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(["Second text"]);
      expect(await artboardHtmlOf(page, id, "checkout")).toMatch(/<p style="margin:16px 0;width:280px">Second text/);
      await closeConflict(page);
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await expect(width).toHaveValue("280");
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("a refused save on an element that still exists keeps its selection, its value and the conflict", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties plain conflict", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      const writes = await holdWrites(page, id);
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(writes.sent).toBe(1);
      await pickElement(other, "checkout", "Checkout", 90, "p");
      await propertiesToggle(other).click();
      const text = propertiesOf(other).getByRole("textbox", { name: "H", exact: true });
      await text.fill("61");
      await text.press("Enter");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toContain("61px");
      writes.release();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      await page.waitForTimeout(3000);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout text");
      await expect(width).toHaveValue("499");
      expect(await artboardHtmlOf(page, id, "checkout")).not.toContain("499px");
    } finally {
      await context.close().catch(() => {});
    }
  });

  const forestScene = (): SceneShape => {
    const scene = propertiesScene();
    scene.frames[1]!.html = String(scene.frames[1]!.html).replace("Checkout text", "Forest");
    return scene;
  };

  type SavedConflictField = "content" | "opacity";
  const SAVED_CONFLICT_FIELDS: readonly SavedConflictField[] = ["content", "opacity"];
  const savedConflictValueOf = (field: SavedConflictField) =>
    field === "content"
      ? { label: "Content", draft: "Draft of A", bValue: "Forest by B", oldSaved: "Forest", heading: "Forest by B" }
      : { label: "Opacity", draft: "50", bValue: "40", oldSaved: "100%", heading: "Forest" };
  const savedConflictInput = (panel: Locator, field: SavedConflictField) =>
    field === "content"
      ? panel.getByRole("textbox", { name: "Content" })
      : panel.getByRole("textbox", { name: "Opacity", exact: true });
  const savedConflictConfirm = async (input: Locator, field: SavedConflictField) => {
    if (field === "content") await input.press("ControlOrMeta+Enter");
    else await input.press("Enter");
  };
  const savedConflictBEdit = async (other: Page, id: string, field: SavedConflictField, value: string) => {
    await pickElement(other, "checkout", "Checkout", 90, "p");
    const panel = await ensureProperties(other);
    const input = savedConflictInput(panel, field);
    await input.fill(value);
    await savedConflictConfirm(input, field);
    if (field === "content") await expect.poll(() => artboardHtmlOf(other, id, "checkout")).toContain(value);
    else await expect.poll(() => artboardHtmlOf(other, id, "checkout")).toMatch(/opacity: ?0\.4/);
  };
  const sceneReadWith = async (page: Page, id: string, matches: (text: string) => boolean) => {
    for (;;) {
      const response = await page.waitForResponse(
        (answer) => answer.request().method() === "GET" && answer.url().endsWith(`/api/artifacts/${id}/scene`),
        { timeout: 20_000 },
      );
      const body = (await response.json()) as { readonly scene?: SceneShape };
      if (matches(JSON.stringify(body.scene ?? {}))) return;
    }
  };
  const expectSavedConflictValue = async (
    page: Page,
    panel: Locator,
    field: SavedConflictField,
    expected: ReturnType<typeof savedConflictValueOf>,
  ) => {
    await expect(savedConflictInput(panel, field)).toHaveValue(expected.bValue);
    const shown = page.frameLocator("iframe[title='Artboard Checkout']").locator("p");
    if (field === "content") await expect(shown).toHaveText(expected.bValue);
    else await expect(shown).toHaveCSS("opacity", "0.4");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(expected.heading);
  };
  const countSavedConflictPuts = (page: Page, id: string) => {
    let total = 0;
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().includes(`/api/artifacts/${id}/`)) total += 1;
    });
    return () => total;
  };

  for (const field of SAVED_CONFLICT_FIELDS) {
    test(`Use saved value on a ${field} conflict before B's change arrives shows B's value without writes`, async ({
      page,
      browser,
    }) => {
      test.slow();
      await page.setViewportSize({ width: 1440, height: 900 });
      const expected = savedConflictValueOf(field);
      const id = await newCanvas(page, `Saved value before read ${field}`, forestScene());
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      const { other, context } = await openSecondEditor(page, browser, id);
      const puts = countSavedConflictPuts(page, id);
      const scenes = await holdSceneReads(page, id);
      try {
        await pickElement(page, "checkout", "Checkout", 90, "p");
        await ensureProperties(page);
        const panel = propertiesOf(page);
        const input = savedConflictInput(panel, field);
        await input.fill(expected.draft);
        await expect(input).toHaveValue(expected.draft);
        scenes.hold();
        await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
        await savedConflictBEdit(other, id, field, expected.bValue);
        const put = page.waitForResponse(
          (response) =>
            response.request().method() === "PUT" &&
            response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
        );
        await savedConflictConfirm(input, field);
        expect((await put).status()).toBe(409);
        await expect(panel).toContainText(`${expected.label} was not saved. Someone changed it.`, {
          timeout: 20_000,
        });
        await expect(panel).not.toContainText(`The saved value is ${expected.oldSaved}`);
        scenes.release();
        const before = puts();
        await page.getByRole("button", { name: "Use saved value" }).click();
        await expectSavedConflictValue(page, panel, field, expected);
        await expect(conflictTitle(page)).toHaveCount(0);
        await page.waitForTimeout(350);
        expect(puts() - before).toBe(0);
        expect(await artboardHtmlOf(page, id, "checkout")).toContain(expected.bValue);
        expect(await artboardHtmlOf(page, id, "checkout")).not.toContain(expected.draft);
      } finally {
        scenes.release();
        await scenes.unroute();
        await context.close().catch(() => {});
      }
    });

    test(`Use saved value on a ${field} conflict after B's change arrived keeps the selection and shows B's value`, async ({
      page,
      browser,
    }) => {
      test.slow();
      await page.setViewportSize({ width: 1440, height: 900 });
      const expected = savedConflictValueOf(field);
      const id = await newCanvas(page, `Saved value after read ${field}`, forestScene());
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      const { other, context } = await openSecondEditor(page, browser, id);
      const puts = countSavedConflictPuts(page, id);
      try {
        await pickElement(page, "checkout", "Checkout", 90, "p");
        await ensureProperties(page);
        const panel = propertiesOf(page);
        const input = savedConflictInput(panel, field);
        await input.fill(expected.draft);
        await expect(input).toHaveValue(expected.draft);
        const received = sceneReadWith(page, id, (text) =>
          field === "content" ? text.includes(expected.bValue) : /opacity: ?0\.4/.test(text),
        );
        await savedConflictBEdit(other, id, field, expected.bValue);
        await received;
        await page.waitForTimeout(350);
        const put = page.waitForResponse(
          (response) =>
            response.request().method() === "PUT" &&
            response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
        );
        await savedConflictConfirm(input, field);
        expect((await put).status()).toBe(409);
        await expect(panel).toContainText(`${expected.label} was not saved. Someone changed it.`, {
          timeout: 20_000,
        });
        await expect(panel).not.toContainText(`The saved value is ${expected.oldSaved}`);
        const before = puts();
        await page.getByRole("button", { name: "Use saved value" }).click();
        await expectSavedConflictValue(page, panel, field, expected);
        await expect(conflictTitle(page)).toHaveCount(0);
        await page.waitForTimeout(350);
        expect(puts() - before).toBe(0);
        expect(await artboardHtmlOf(page, id, "checkout")).toContain(expected.bValue);
      } finally {
        await context.close().catch(() => {});
      }
    });
  }

  test("a draft in another field stays after Use saved value, B's value appears when it ends, and a new edit saves and undoes on top", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Saved value draft waits", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenes = await holdSceneReads(page, id);
    let releaseRead = () => {};
    let holding = false;
    const scenePattern = `**/api/artifacts/${id}/scene`;
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = panel.getByRole("textbox", { name: "Content" });
      await content.fill("Draft of A");
      scenes.hold();
      await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
      await savedConflictBEdit(other, id, "content", "Forest by B");
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await content.press("ControlOrMeta+Enter");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      scenes.release();
      await scenes.unroute();
      let held = 0;
      const gate = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      holding = true;
      await page.route(scenePattern, async (route) => {
        if (route.request().method() === "GET" && holding) {
          held += 1;
          await gate;
        }
        await route.continue().catch(() => {});
      });
      const refreshRead = page.waitForResponse(
        (response) => response.request().method() === "GET" && response.url().endsWith(`/api/artifacts/${id}/scene`),
      );
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      await expect.poll(() => held, { timeout: 10_000 }).toBeGreaterThan(0);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await width.fill("450");
      await expect(width).toHaveValue("450");
      holding = false;
      releaseRead();
      await refreshRead;
      await page.waitForTimeout(350);
      await expect(width).toHaveValue("450");
      await expect(panel).not.toContainText("Nothing selected");
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).not.toHaveText("Forest by B");
      await expect(content).not.toHaveValue("Forest by B");
      expect(puts() - before).toBe(0);
      await width.press("Escape");
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText("Forest by B", {
        timeout: 20_000,
      });
      await expect(content).toHaveValue("Forest by B");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Forest by B");
      await expect(width).toHaveValue("300");
      expect(puts() - before).toBe(0);
      await width.fill("333");
      await width.press("Enter");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toContain("Forest by B");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toMatch(/width: ?333px/);
      const undo = buttonByName(page, "Undo");
      await expect(undo).toBeEnabled({ timeout: 5_000 });
      await undo.click();
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toContain("Forest by B");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toMatch(/width: ?333px/);
    } finally {
      holding = false;
      releaseRead();
      await page.unroute(scenePattern).catch(() => {});
      scenes.release();
      await scenes.unroute().catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("Use saved value keeps another element selected after the click while the server read is held", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value reselect same artboard", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenes = await holdSceneReads(page, id);
    const scenePattern = `**/api/artifacts/${id}/scene`;
    let secondHolding = false;
    let secondHeld = 0;
    let releaseSecond = () => {};
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = panel.getByRole("textbox", { name: "Content" });
      await content.fill(expected.draft);
      scenes.hold();
      await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
      await savedConflictBEdit(other, id, "content", expected.bValue);
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await content.press("ControlOrMeta+Enter");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      scenes.release();
      await scenes.unroute();
      let firstHolding = true;
      let firstHeld = 0;
      let releaseFirst = () => {};
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      await page.route(scenePattern, async (route) => {
        if (route.request().method() === "GET" && firstHolding) {
          firstHeld += 1;
          await firstGate;
          firstHeld -= 1;
        }
        await route.continue().catch(() => {});
      });
      const refreshRead = page.waitForResponse(
        (response) => response.request().method() === "GET" && response.url().endsWith(`/api/artifacts/${id}/scene`),
      );
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      await expect.poll(() => firstHeld, { timeout: 10_000 }).toBeGreaterThan(0);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await width.fill("450");
      firstHolding = false;
      releaseFirst();
      await refreshRead;
      await page.waitForTimeout(350);
      await expect(width).toHaveValue("450");
      await page.unroute(scenePattern);
      secondHolding = true;
      await page.route(scenePattern, async (route) => {
        if (route.request().method() === "GET" && secondHolding) {
          secondHeld += 1;
          await secondGate;
          secondHeld -= 1;
        }
        await route.continue().catch(() => {});
      });
      await width.press("Escape");
      await expect.poll(() => secondHeld, { timeout: 10_000 }).toBeGreaterThan(0);
      await pickElement(page, "checkout", "Checkout", 45, "h1");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout title");
      secondHolding = false;
      releaseSecond();
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
        timeout: 20_000,
      });
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout title", { timeout: 10_000 });
      await expect(page.getByRole("button", { name: "Element actions for h1", exact: true })).toBeVisible();
      await page.waitForTimeout(350);
      expect(puts() - before).toBe(0);
    } finally {
      secondHolding = false;
      releaseSecond();
      await page.unroute(scenePattern).catch(() => {});
      scenes.release();
      await scenes.unroute().catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("Use saved value keeps the other artboard selected after the click and returning does not select the old element", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value reselect other artboard", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenes = await holdSceneReads(page, id);
    const scenePattern = `**/api/artifacts/${id}/scene`;
    let secondHolding = false;
    let secondHeld = 0;
    let releaseSecond = () => {};
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = panel.getByRole("textbox", { name: "Content" });
      await content.fill(expected.draft);
      scenes.hold();
      await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
      await savedConflictBEdit(other, id, "content", expected.bValue);
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await content.press("ControlOrMeta+Enter");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      scenes.release();
      await scenes.unroute();
      let firstHolding = true;
      let firstHeld = 0;
      let releaseFirst = () => {};
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      await page.route(scenePattern, async (route) => {
        if (route.request().method() === "GET" && firstHolding) {
          firstHeld += 1;
          await firstGate;
          firstHeld -= 1;
        }
        await route.continue().catch(() => {});
      });
      const refreshRead = page.waitForResponse(
        (response) => response.request().method() === "GET" && response.url().endsWith(`/api/artifacts/${id}/scene`),
      );
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      await expect.poll(() => firstHeld, { timeout: 10_000 }).toBeGreaterThan(0);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await width.fill("450");
      firstHolding = false;
      releaseFirst();
      await refreshRead;
      await page.waitForTimeout(350);
      await expect(width).toHaveValue("450");
      await page.unroute(scenePattern);
      secondHolding = true;
      await page.route(scenePattern, async (route) => {
        if (route.request().method() === "GET" && secondHolding) {
          secondHeld += 1;
          await secondGate;
          secondHeld -= 1;
        }
        await route.continue().catch(() => {});
      });
      await width.press("Escape");
      await expect.poll(() => secondHeld, { timeout: 10_000 }).toBeGreaterThan(0);
      await selectFrame(page, "Orders");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
      secondHolding = false;
      releaseSecond();
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
        timeout: 20_000,
      });
      await expect(page.locator("[data-frame-id='orders']")).toHaveAttribute("data-artboard-selected", "true");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
      await selectFrame(page, "Checkout");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout", { timeout: 10_000 });
      await expect(page.getByRole("button", { name: "Element actions for p", exact: true })).toHaveCount(0);
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue);
      await page.waitForTimeout(350);
      expect(puts() - before).toBe(0);
    } finally {
      secondHolding = false;
      releaseSecond();
      await page.unroute(scenePattern).catch(() => {});
      scenes.release();
      await scenes.unroute().catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("Use saved value shows the offline status when the server read fails and shows B's value when the connection is back", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value read fails", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenePattern = `**/api/artifacts/${id}/scene`;
    let failing = false;
    await page.route(scenePattern, async (route) => {
      if (route.request().method() === "GET" && failing) {
        await route.abort("failed").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = panel.getByRole("textbox", { name: "Content" });
      await content.fill(expected.draft);
      const received = sceneReadWith(page, id, (text) => text.includes(expected.bValue));
      await savedConflictBEdit(other, id, "content", expected.bValue);
      await received;
      await page.waitForTimeout(350);
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await content.press("ControlOrMeta+Enter");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      failing = true;
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
      await expect(statusButton).toHaveAttribute("aria-label", "You’re offline", { timeout: 20_000 });
      await expect(content).toHaveValue(expected.oldSaved, { timeout: 10_000 });
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.oldSaved);
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).not.toHaveText(expected.draft);
      await statusButton.click();
      await expect(page.locator("#artifact-status-window").getByRole("button", { name: "Try again" })).toBeVisible();
      failing = false;
      await clickTryAgainIfPresent(page.locator("#artifact-status-window"));
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
        timeout: 20_000,
      });
      await expect(statusButton).not.toHaveAttribute("aria-label", "You’re offline");
      await page.waitForTimeout(350);
      expect(puts() - before).toBe(0);
    } finally {
      failing = false;
      await page.unroute(scenePattern).catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("Use saved value keeps the element selected and shows B's text after a failed read and Try again", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value failed read try again", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenePattern = `**/api/artifacts/${id}/scene`;
    let failing = false;
    await page.route(scenePattern, async (route) => {
      if (route.request().method() === "GET" && failing) {
        await route.abort("failed").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = savedConflictInput(panel, "content");
      await content.fill(expected.draft);
      const received = sceneReadWith(page, id, (text) => text.includes(expected.bValue));
      await savedConflictBEdit(other, id, "content", expected.bValue);
      await received;
      await page.waitForTimeout(350);
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await savedConflictConfirm(content, "content");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      failing = true;
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
      await expect(statusButton).toHaveAttribute("aria-label", "You’re offline", { timeout: 20_000 });
      await expect(content).toHaveValue(expected.oldSaved, { timeout: 10_000 });
      await statusButton.click();
      await expect(page.locator("#artifact-status-window").getByRole("button", { name: "Try again" })).toBeVisible();
      failing = false;
      await clickTryAgainIfPresent(page.locator("#artifact-status-window"));
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
        timeout: 20_000,
      });
      await expect(content).toHaveValue(expected.bValue);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText(expected.heading);
      await expect(page.getByRole("button", { name: "Element actions for p", exact: true })).toBeVisible();
      await expect(statusButton).not.toHaveAttribute("aria-label", "You’re offline");
      await page.waitForTimeout(350);
      expect(puts() - before).toBe(0);
    } finally {
      failing = false;
      await page.unroute(scenePattern).catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("Use saved value keeps a changed element selected at its new position and edits it on the server", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value inserted sibling", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const puts = countSavedConflictPuts(page, id);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    await ensureProperties(page);
    const panel = propertiesOf(page);
    const content = savedConflictInput(panel, "content");
    await content.fill(expected.draft);
    const current = await sceneOf(page, id);
    const checkout = current.scene.frames.find((entry) => entry.id === "checkout")!;
    const html = String(checkout.html).replace(
      '<p style="margin:16px 0;width:300px">Forest</p>',
      `<div>Inserted by B</div><p style="margin:16px 0;width:300px">${expected.bValue}</p>`,
    );
    expect(html).toContain("Inserted by B");
    const received = sceneReadWith(page, id, (text) => text.includes("Inserted by B"));
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) => (entry.id === "checkout" ? { ...entry, html } : entry)),
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await received;
    await page.waitForTimeout(350);
    const put = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
    );
    await savedConflictConfirm(content, "content");
    expect((await put).status()).toBe(409);
    await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
    const before = puts();
    await page.getByRole("button", { name: "Use saved value" }).click();
    await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
      timeout: 20_000,
    });
    await expect(content).toHaveValue(expected.bValue);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText(expected.heading);
    await expect(page.getByRole("button", { name: "Element actions for p", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Element actions for div", exact: true })).toHaveCount(0);
    await page.waitForTimeout(350);
    expect(puts() - before).toBe(0);
    await content.fill("Changed by A");
    await content.press("ControlOrMeta+Enter");
    await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toContain("Changed by A");
    const stored = await artboardHtmlOf(page, id, "checkout");
    expect(stored).toContain("<div>Inserted by B</div>");
    expect(stored).toMatch(/<p style="margin:16px 0;width:300px">Changed by A<\/p>/);
  });

  test("Use saved value selects nothing when the element is removed and another of the same tag is added", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value removed and replaced", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const puts = countSavedConflictPuts(page, id);
    await pickElement(page, "checkout", "Checkout", 90, "p");
    await ensureProperties(page);
    const panel = propertiesOf(page);
    const content = savedConflictInput(panel, "content");
    await content.fill(expected.draft);
    const current = await sceneOf(page, id);
    const checkout = current.scene.frames.find((entry) => entry.id === "checkout")!;
    const html = String(checkout.html)
      .replace('<p style="margin:16px 0;width:300px">Forest</p>', "")
      .replace("</button>", '</button><p style="margin:16px 0;width:300px">Another paragraph by B</p>');
    expect(html).toContain("Another paragraph by B");
    expect(html).not.toContain(">Forest<");
    const received = sceneReadWith(page, id, (text) => text.includes("Another paragraph by B"));
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) => (entry.id === "checkout" ? { ...entry, html } : entry)),
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await received;
    await page.waitForTimeout(350);
    const put = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
    );
    await savedConflictConfirm(content, "content");
    expect((await put).status()).toBe(409);
    await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
    const before = puts();
    await page.getByRole("button", { name: "Use saved value" }).click();
    await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(
      "Another paragraph by B",
      { timeout: 20_000 },
    );
    await expect(panel).toContainText("Nothing selected", { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Element actions for p", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Element actions for button", exact: true })).toHaveCount(0);
    await page.waitForTimeout(350);
    expect(puts() - before).toBe(0);
  });

  test("Use saved value after a failed read keeps a selection made during the failure", async ({ page, browser }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const expected = savedConflictValueOf("content");
    const id = await newCanvas(page, "Saved value failed read selection", forestScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    const puts = countSavedConflictPuts(page, id);
    const scenePattern = `**/api/artifacts/${id}/scene`;
    let failing = false;
    await page.route(scenePattern, async (route) => {
      if (route.request().method() === "GET" && failing) {
        await route.abort("failed").catch(() => {});
        return;
      }
      await route.continue().catch(() => {});
    });
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await ensureProperties(page);
      const panel = propertiesOf(page);
      const content = savedConflictInput(panel, "content");
      await content.fill(expected.draft);
      const received = sceneReadWith(page, id, (text) => text.includes(expected.bValue));
      await savedConflictBEdit(other, id, "content", expected.bValue);
      await received;
      await page.waitForTimeout(350);
      const put = page.waitForResponse(
        (response) =>
          response.request().method() === "PUT" && response.url().includes(`/api/artifacts/${id}/frames/checkout/html`),
      );
      await savedConflictConfirm(content, "content");
      expect((await put).status()).toBe(409);
      await expect(panel).toContainText("Content was not saved. Someone changed it.", { timeout: 20_000 });
      failing = true;
      const before = puts();
      await page.getByRole("button", { name: "Use saved value" }).click();
      const statusButton = page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();
      await expect(statusButton).toHaveAttribute("aria-label", "You’re offline", { timeout: 20_000 });
      await expect(content).toHaveValue(expected.oldSaved, { timeout: 10_000 });
      await pickElement(page, "checkout", "Checkout", 45, "h1");
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout title");
      await statusButton.click();
      await expect(page.locator("#artifact-status-window").getByRole("button", { name: "Try again" })).toBeVisible();
      failing = false;
      await clickTryAgainIfPresent(page.locator("#artifact-status-window"));
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveText(expected.bValue, {
        timeout: 20_000,
      });
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout title");
      await expect(page.getByRole("button", { name: "Element actions for h1", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Element actions for p", exact: true })).toHaveCount(0);
      await expect(content).toHaveValue("Checkout title");
      await expect(statusButton).not.toHaveAttribute("aria-label", "You’re offline");
      await page.waitForTimeout(350);
      expect(puts() - before).toBe(0);
    } finally {
      failing = false;
      await page.unroute(scenePattern).catch(() => {});
      await context.close().catch(() => {});
    }
  });

  test("a refused save keeps an element that moved while its identical copy was deleted", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = propertiesScene();
    const text = '<p style="margin:16px 0;width:300px">Checkout text</p>';
    const heading = '<h1 style="margin:0;width:320px">Checkout title</h1>';
    const bodyOf = (content: string) => String(scene.frames[1]!.html).replace(/<h1.*<\/button>/, () => content);
    const before = bodyOf(`${text}<div>${text}</div>${heading}`);
    const after = bodyOf(`<div></div>${heading}${text}`);
    scene.frames[1]!.html = before;
    const id = await newCanvas(page, "Properties moved twin", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickElement(page, "checkout", "Checkout", 52, "p");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    await expect(width).toHaveValue("300");
    const writes = await holdWrites(page, id);
    await width.fill("499");
    await width.press("Enter");
    await expect.poll(writes.sent).toBe(1);
    const current = await sceneOf(page, id);
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) => (entry.id === "checkout" ? { ...entry, html: after } : entry)),
        },
        expectedSeq: current.seq,
        requestId: crypto.randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    writes.release();
    await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
    await page.waitForTimeout(3000);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout text");
    await expect(width).toHaveValue("499");
    await expect(conflictTitle(page).getByRole("button", { name: "Reload" })).toBeVisible();
    expect(await artboardHtmlOf(page, id, "checkout")).toBe(after);
  });

  test("edits waiting on other elements survive the deletion of the one being saved", async ({ page, browser }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties other edits", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      const writes = await holdWrites(page, id);
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(writes.sent).toBe(1);
      await pickElement(page, "orders", "Orders", 90, "p");
      await expect(width).toHaveValue("300");
      await width.fill("288");
      await width.press("Enter");
      await pickElement(page, "orders", "Orders", 45, "h1");
      await expect(width).toHaveValue("320");
      await width.fill("277");
      await deleteElement(other, "checkout", "Checkout", 90, "p");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      writes.release();
      await expect.poll(() => artboardHtmlOf(page, id, "orders"), { timeout: 20_000 }).toMatch(/<p [^>]*width: ?288px/);
      await expect(conflictTitle(page)).toContainText("Someone changed the same part");
      await expect(width).toHaveValue("277");
      await width.press("Enter");
      await expect.poll(() => artboardHtmlOf(page, id, "orders")).toMatch(/<h1 [^>]*width: ?277px/);
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveCount(0, {
        timeout: 15_000,
      });
      expect(await artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      expect(await artboardHtmlOf(page, id, "checkout")).not.toContain("499px");
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("an edit to a sibling of the deleted element stays under the conflict instead of being dropped", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties sibling edits", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      const writes = await holdWrites(page, id);
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(writes.sent).toBe(1);
      await pickElement(page, "checkout", "Checkout", 45, "h1");
      await expect(width).toHaveValue("320");
      await width.fill("355");
      await width.press("Enter");
      await deleteElement(other, "checkout", "Checkout", 90, "p");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      const kept = await artboardHtmlOf(page, id, "checkout");
      writes.release();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      await page.waitForTimeout(3000);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout title");
      await expect(width).toHaveValue("355");
      await closeConflict(page);
      const at = await elementSpot(page, "checkout", 220, 90);
      await page.mouse.click(at.x, at.y);
      await expect(panel).toContainText("Nothing selected");
      expect(await artboardHtmlOf(page, id, "checkout")).toBe(kept);
      const asked: string[] = [];
      page.on("dialog", (dialog) => {
        asked.push(dialog.message());
        void dialog.accept();
      });
      await page.getByRole("button", { name: "Someone changed the same part", exact: true }).click();
      await conflictTitle(page).getByRole("button", { name: "Reload" }).click();
      await expect.poll(() => asked).toEqual(["Load the server version and discard the changes kept in this tab?"]);
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveCount(0);
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("a canvas change after an element edit keeps that edit", async ({ page }) => {
    const id = await newCanvas(page, "Properties then canvas", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await propertiesToggle(page).click();
    const width = propertiesOf(page).getByRole("textbox", { name: "W", exact: true });
    await width.fill("333");
    await width.press("Enter");
    await expect.poll(() => artboardHtmlOf(page, id, "orders")).toMatch(/<h1 [^>]*width: ?333px/);
    await page.locator("[data-node-id='note-1']").click();
    await page.locator(".canvas-stage").focus();
    await page.keyboard.press("Delete");
    await expect.poll(async () => (await sceneOf(page, id)).scene.nodes.length).toBe(0);
    expect(await artboardHtmlOf(page, id, "orders")).toMatch(/<h1 [^>]*width: ?333px/);
  });

  test("a canvas change made while the server version is still loading never brings the deleted element back", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties canvas change", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "checkout", "Checkout", 90, "p");
      await propertiesToggle(page).click();
      const width = propertiesOf(page).getByRole("textbox", { name: "W", exact: true });
      const writes = await holdWrites(page, id);
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(writes.sent).toBe(1);
      await pickElement(page, "orders", "Orders", 90, "p");
      await expect(width).toHaveValue("300");
      await width.fill("288");
      await width.press("Enter");
      await page.locator("[data-node-id='note-1']").click();
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Delete");
      await expect(page.locator("[data-node-id='note-1']")).toHaveCount(0);
      await deleteElement(other, "checkout", "Checkout", 90, "p");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      writes.release();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      await expect.poll(async () => (await sceneOf(page, id)).scene.nodes.length, { timeout: 20_000 }).toBe(0);
      await expect(page.frameLocator("iframe[title='Artboard Checkout']").locator("p")).toHaveCount(0, {
        timeout: 15_000,
      });
      expect(await artboardHtmlOf(page, id, "checkout")).not.toContain("Checkout text");
      expect(await artboardHtmlOf(page, id, "orders")).toMatch(/<p [^>]*width: ?288px/);
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("B adds a note, A edits another artboard before the read, then deletes another note and B's note stays on the server", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties gap note", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const current = await sceneOf(page, id);
    const scenes = await holdSceneReads(page, id);
    try {
      scenes.hold();
      await expect.poll(() => scenes.held(), { timeout: 10_000 }).toBeGreaterThan(0);
      const withNote = {
        ...current.scene,
        nodes: [...current.scene.nodes, noteOf("note-2", "B added note", 280, 520)],
      };
      const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
        headers: { origin: ORIGIN },
        data: { scene: withNote, expectedSeq: current.seq, requestId: randomUUID() },
      });
      expect(saved.ok()).toBe(true);
      await pickElement(page, "checkout", "Checkout", 90, "p");
      const panel = await ensureProperties(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await width.fill("499");
      await width.press("Enter");
      await expect.poll(() => artboardHtmlOf(page, id, "checkout")).toMatch(/<p [^>]*width: ?499px/);
      await page.locator("[data-node-id='note-1']").click();
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Delete");
      await expect(page.locator("[data-node-id='note-1']")).toHaveCount(0);
      scenes.release();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      const stored = await sceneOf(page, id);
      expect(stored.scene.nodes.some((node) => node.id === "note-2")).toBe(true);
      expect(stored.scene.nodes.some((node) => node.id === "note-1")).toBe(true);
      expect(await artboardHtmlOf(page, id, "checkout")).toMatch(/<p [^>]*width: ?499px/);
    } finally {
      scenes.release();
      await scenes.unroute();
    }
  });

  test("a draft in W left by deleting another note keeps B's note on the server", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openPropertiesScene(page, "Properties gap draft note");
    const current = await sceneOf(page, id);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    await width.fill("555");
    await expect(width).toHaveValue("555");
    const readWithNote = async () => {
      for (;;) {
        const response = await page.waitForResponse(
          (answer) => answer.request().method() === "GET" && answer.url().endsWith(`/api/artifacts/${id}/scene`),
          { timeout: 20_000 },
        );
        const body = (await response.json()) as { readonly scene?: SceneShape };
        if (JSON.stringify(body.scene ?? {}).includes("B added note")) return;
      }
    };
    const bRead = readWithNote();
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          nodes: [...current.scene.nodes, noteOf("note-2", "B added note", 280, 520)],
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await bRead;
    await page.waitForTimeout(350);
    const writes = await holdWrites(page, id);
    try {
      await page.locator("[data-node-id='note-1']").click();
      await expect.poll(() => writes.sent()).toBe(1);
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Delete");
      await expect(page.locator("[data-node-id='note-1']")).toHaveCount(0);
      writes.release();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part", { timeout: 20_000 });
      const stored = await sceneOf(page, id);
      expect(stored.scene.nodes.some((node) => node.id === "note-2")).toBe(true);
      expect(stored.scene.nodes.some((node) => node.id === "note-1")).toBe(true);
    } finally {
      writes.release();
      await page.unroute(`**/api/artifacts/${id}/frames/*/html**`).catch(() => {});
    }
  });

  test("a draft in W left by deleting a note keeps B's paragraph from another artboard", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openPropertiesScene(page, "Properties gap another artboard");
    const current = await sceneOf(page, id);
    await pickElement(page, "orders", "Orders", 45, "h1");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    await width.fill("555");
    await expect(width).toHaveValue("555");
    const readWithB = async () => {
      for (;;) {
        const response = await page.waitForResponse(
          (answer) => answer.request().method() === "GET" && answer.url().endsWith(`/api/artifacts/${id}/scene`),
          { timeout: 20_000 },
        );
        const body = (await response.json()) as { readonly scene?: SceneShape };
        if (JSON.stringify(body.scene ?? {}).includes("Orders text from B")) return;
      }
    };
    const bRead = readWithB();
    const saved = await page.request.put(`/api/artifacts/${id}/scene`, {
      headers: { origin: ORIGIN },
      data: {
        scene: {
          ...current.scene,
          frames: current.scene.frames.map((entry) =>
            entry.id === "orders"
              ? { ...entry, html: String(entry.html).replace("Orders text", "Orders text from B") }
              : entry,
          ),
        },
        expectedSeq: current.seq,
        requestId: randomUUID(),
      },
    });
    expect(saved.ok()).toBe(true);
    await bRead;
    await page.waitForTimeout(350);
    const writes = await holdWrites(page, id);
    try {
      await page.locator("[data-node-id='note-1']").click();
      await expect.poll(() => writes.sent()).toBe(1);
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Delete");
      await expect(page.locator("[data-node-id='note-1']")).toHaveCount(0);
      writes.release();
      await expect
        .poll(
          async () => {
            const stored = await sceneOf(page, id);
            const conflict = (await conflictTitle(page).count()) > 0;
            return conflict || !stored.scene.nodes.some((node) => node.id === "note-1");
          },
          { timeout: 20_000 },
        )
        .toBe(true);
      const stored = await sceneOf(page, id);
      const conflict = (await conflictTitle(page).count()) > 0;
      expect(conflict || !stored.scene.nodes.some((node) => node.id === "note-1")).toBe(true);
      expect(await artboardHtmlOf(page, id, "orders")).toContain("Orders text from B");
    } finally {
      writes.release();
      await page.unroute(`**/api/artifacts/${id}/frames/*/html**`).catch(() => {});
    }
  });

  test("a deletion made elsewhere moves a focused field to the canvas, any other change moves it to Properties", async ({
    page,
    browser,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Properties remote focus", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      let sent = 0;
      page.on("request", (request) => {
        if (request.method() === "PUT" && request.url().includes("/frames/")) sent += 1;
      });
      await pickElement(page, "orders", "Orders", 45, "h1");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      const width = panel.getByRole("textbox", { name: "W", exact: true });
      await width.fill("622");
      await expect(width).toBeFocused();
      await deleteElement(other, "orders", "Orders", 45, "h1");
      await expect(panel).toContainText("Nothing selected", { timeout: 15_000 });
      await expect(page.locator(".canvas-stage")).toBeFocused();
      await expect(conflictTitle(page)).toContainText("Someone changed the same part");
      await expect(conflictTitle(page)).toContainText("Your edit was not saved and nothing was overwritten.");
      await closeConflict(page);
      expect(sent).toBe(0);
      expect(await artboardHtmlOf(page, id, "orders")).not.toContain("622px");

      await pickElement(page, "checkout", "Checkout", 45, "h1");
      await width.focus();
      await page
        .getByRole("button", { name: "Select Orders", exact: true })
        .evaluate((node: HTMLButtonElement) => node.click());
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
      await expect(panel).toBeFocused();

      await pickElement(page, "checkout", "Checkout", 45, "h1");
      await width.focus();
      await pickElement(other, "checkout", "Checkout", 45, "h1");
      await propertiesToggle(other).click();
      const theirs = propertiesOf(other).getByRole("textbox", { name: "H", exact: true });
      await theirs.fill("61");
      await theirs.press("Enter");
      await expect(panel).toContainText("Nothing selected", { timeout: 15_000 });
      await expect(panel).toBeFocused();
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("a deletion made elsewhere reaches an artboard with deeply nested content", async ({ page, browser }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = propertiesScene();
    const rows = Array.from({ length: 40 }, (_, row) => `<i title='"${row}"'>${row}</i>`).join("");
    scene.frames[0]!.html = String(scene.frames[0]!.html).replace(
      "</body>",
      `${"<div>".repeat(40)}${rows}${"</div>".repeat(40)}</body>`,
    );
    const id = await newCanvas(page, "Properties nested", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const { other, context } = await openSecondEditor(page, browser, id);
    try {
      await pickElement(page, "orders", "Orders", 45, "h1");
      await propertiesToggle(page).click();
      const panel = propertiesOf(page);
      await panel.getByRole("textbox", { name: "W", exact: true }).fill("622");
      await deleteElement(other, "orders", "Orders", 45, "h1");
      await expect(panel).toContainText("Nothing selected", { timeout: 15_000 });
      await expect(page.locator(".canvas-stage")).toBeFocused();
      await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0);
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("I only works from the canvas, not from the header or another panel", async ({ page }) => {
    const id = await newCanvas(page, "Properties key scope", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const panel = propertiesOf(page);
    const back = page.locator("[data-artifact-bar]").getByRole("link", { name: "Back to library" });
    await back.focus();
    await page.keyboard.press("i");
    await expect(back).toBeFocused();
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Comments" }).click();
    const comments = page.locator("aside").getByRole("button").first();
    await comments.focus();
    await page.keyboard.press("i");
    await expect(page.locator("aside")).toHaveCount(1);
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Comments" }).click();
    await expect(page.locator("aside")).toHaveCount(0);
    await selectFrame(page, "Orders");
    for (const shortcut of ["ControlOrMeta+i", "Alt+i"]) {
      await page.keyboard.press(shortcut);
      await expect(panel).toHaveCount(0);
    }
    for (const place of [
      page.locator(".canvas-stage"),
      page.getByRole("button", { name: "Select Orders", exact: true }),
      propertiesToggle(page),
    ]) {
      await place.focus();
      await page.keyboard.press("i");
      await expect(panel).toBeVisible();
      await page.keyboard.press("i");
      await expect(panel).toHaveCount(0);
    }
  });

  test("a short window scrolls Properties inside and leaves the zoom controls free", async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 480 });
    const id = await newCanvas(page, "Properties short", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    const box = await panel.boundingBox();
    const zoom = await page.getByRole("toolbar", { name: "Canvas zoom" }).boundingBox();
    if (box === null || zoom === null) throw new Error("the short window has no boxes");
    expect(box.y + box.height).toBeLessThanOrEqual(zoom.y);
    const last = panel.getByRole("button", { name: "Download PNG" });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await expect(panel.getByRole("button", { name: "Close" })).toBeInViewport();
  });

  test("element layer names show readable roles and names without tags, hidden text, script text or field values", async ({
    page,
  }) => {
    const id = await newCanvas(page, "Orders layers names", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const desktopMetrics = await tree.evaluate((node) => ({
      rows: Array.from(node.querySelectorAll('[role="treeitem"]')).map((entry) => entry.getBoundingClientRect().height),
      toggles: Array.from(
        node.querySelectorAll('[role="treeitem"] .canvas-interior-toggle:not(.canvas-interior-toggle-empty)'),
      ).map((entry) => entry.getBoundingClientRect().height),
    }));
    expect(desktopMetrics.rows.length).toBeGreaterThan(0);
    expect(desktopMetrics.toggles.length).toBeGreaterThan(0);
    for (const height of desktopMetrics.rows) expect.soft(height).toBeCloseTo(26, 1);
    for (const height of desktopMetrics.toggles) expect.soft(height).toBeCloseTo(26, 1);
    const rows = tree.getByRole("treeitem");
    const labels = await rows.evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
    expect(labels).toEqual(ORDER_ROWS);
    for (const label of labels) {
      expect(label).not.toMatch(/<\/?[a-z]/i);
      for (const secret of ["fictional-token", "Hidden note", "fictional-secret"])
        expect(label.includes(secret), `${secret} in ${label}`).toBe(false);
    }
    const visible = await tree.innerText();
    for (const forbidden of ["<button>", "<div>", "<section>", "fictional-token", "Hidden note", "fictional-secret"])
      expect(visible.includes(forbidden), forbidden).toBe(false);
    const viewOrder = tree.getByRole("treeitem", { name: "Button View order", exact: true }).first();
    await viewOrder.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("View order");
    const tag = tooltip.locator(".canvas-interior-tooltip-tag");
    await expect(tag).toHaveText("<button>");
    await expect(tooltip.locator("h3")).toHaveCount(0);
    await expect(tooltip.locator("button")).toHaveCount(0);
    const tip = await tooltip.innerText();
    for (const secret of ["fictional-token", "Hidden note", "fictional-secret"])
      expect(tip.includes(secret), `${secret} in ${tip}`).toBe(false);
  });

  test("the second View order selects with the mouse or the keyboard, outlines its element and keeps Properties closed", async ({
    page,
  }) => {
    const id = await newCanvas(page, "Orders layers selection", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const viewOrders = tree.getByRole("treeitem", { name: "Button View order", exact: true });
    await expect(viewOrders).toHaveCount(2);
    const heading = tree.getByRole("treeitem", { name: "Heading Recent purchases this week", exact: true });
    const secondId = await viewOrders.nth(1).getAttribute("data-node-id");
    if (secondId === null) throw new Error("the second View order has no node id");
    const outline = page.locator(".canvas-interior-outline");
    const secondButton = page
      .frameLocator(".canvas-frame[data-frame-id='orders'] iframe")
      .getByRole("button", { name: "View order", exact: true })
      .nth(1);
    const assertOutlineOnSecond = async () => {
      await expect(outline).toHaveCount(1);
      await expect(outline).toHaveAttribute("data-interior-element", secondId);
      await expect(outline).toHaveAttribute("data-interior-tag", "button");
      const target = await secondButton.boundingBox();
      const box = await outline.boundingBox();
      if (target === null || box === null) throw new Error("the outline or the second button has no box");
      expect(Math.abs(box.x + box.width / 2 - (target.x + target.width / 2))).toBeLessThan(3);
      expect(Math.abs(box.y + box.height / 2 - (target.y + target.height / 2))).toBeLessThan(3);
    };
    await viewOrders.nth(1).click();
    await expect(viewOrders.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(heading).toHaveAttribute("aria-selected", "false");
    await expect(propertiesOf(page)).toHaveCount(0);
    await assertOutlineOnSecond();
    await heading.click();
    await expect(heading).toHaveAttribute("aria-selected", "true");
    await expect(outline).toHaveAttribute("data-interior-tag", "h2");
    await tree.getByRole("treeitem").first().focus();
    await expect(tree.getByRole("treeitem").first()).toBeFocused();
    for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowDown");
    await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute("data-node-id", secondId);
    await page.keyboard.press("Enter");
    await expect(viewOrders.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(heading).toHaveAttribute("aria-selected", "false");
    await expect(propertiesOf(page)).toHaveCount(0);
    await assertOutlineOnSecond();
  });

  test("typing i and pressing Right in the tree neither open Properties nor change the artboard", async ({ page }) => {
    const id = await newCanvas(page, "Orders layers keys", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const before = await frameHtmlOf(page, id, "orders");
    const orders = tree.getByRole("treeitem", { name: "Orders", exact: true });
    await orders.click();
    await expect(orders).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".canvas-frame[data-frame-id='orders']")).toHaveAttribute(
      "data-artboard-selected",
      "true",
    );
    await page.keyboard.press("i");
    await expect(tree.getByRole("treeitem", { name: "Image Walnut tray", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(propertiesOf(page)).toHaveCount(0);
    await expect(orders).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".canvas-frame[data-frame-id='orders']")).toHaveAttribute(
      "data-artboard-selected",
      "true",
    );
    expect(await frameHtmlOf(page, id, "orders")).toBe(before);
  });

  test("a saved heading edit updates its row and keeps selection, branches, scroll and focus", async ({ page }) => {
    const id = await newCanvas(page, "Orders layers edit", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const headingRow = tree.getByRole("treeitem", { name: "Heading Recent purchases this week", exact: true });
    await headingRow.click();
    const headingId = await headingRow.getAttribute("data-node-id");
    if (headingId === null) throw new Error("the heading row has no node id");
    await expect(headingRow).toHaveAttribute("aria-selected", "true");
    const list = page.locator(".canvas-interior-tree");
    await list.evaluate((node) => {
      (node as HTMLElement).scrollTop = 40;
    });
    const scroll = await list.evaluate((node) => (node as HTMLElement).scrollTop);
    expect(scroll).toBeGreaterThan(0);
    const rowsBefore = await tree
      .getByRole("treeitem")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
    const headingBox = await page
      .frameLocator(".canvas-frame[data-frame-id='orders'] iframe")
      .getByRole("heading", { name: "Recent purchases this week" })
      .boundingBox();
    if (headingBox === null) throw new Error("the heading has no box");
    const held = await holdWrites(page, id);
    await page.mouse.dblclick(headingBox.x + 20, headingBox.y + headingBox.height / 2);
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Updated purchases");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-text-editing='true']")).toHaveCount(0);
    await expect.poll(() => held.sent()).toBeGreaterThan(0);
    const focusOf = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return {
          tag: el?.tagName ?? "",
          role: el?.getAttribute("role") ?? "",
          id: el?.getAttribute("data-node-id") ?? "",
        };
      });
    const focusBefore = await focusOf();
    held.release();
    const updated = tree.getByRole("treeitem", { name: "Heading Updated purchases", exact: true });
    await expect(updated).toBeVisible();
    await expect(updated).toHaveAttribute("data-node-id", headingId);
    await expect(updated).toHaveAttribute("aria-selected", "true");
    await expect(tree.getByRole("treeitem", { name: "Heading Recent purchases this week", exact: true })).toHaveCount(
      0,
    );
    await expect.poll(async () => await frameHtmlOf(page, id, "orders")).toContain("Updated purchases");
    const rowsAfter = await tree
      .getByRole("treeitem")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
    expect(rowsAfter).toEqual(
      rowsBefore.map((label) =>
        label === "Heading Recent purchases this week"
          ? "Heading Updated purchases"
          : label === "Column Recent purchases this week"
            ? "Column Updated purchases"
            : label,
      ),
    );
    expect(await list.evaluate((node) => (node as HTMLElement).scrollTop)).toBe(scroll);
    const focusAfter = await focusOf();
    expect(focusAfter).toEqual(focusBefore);
    expect(focusAfter.role).not.toBe("treeitem");
  });

  test("Select parent shows a wrapper row and the row goes away when the selection changes", async ({ page }) => {
    const id = await newCanvas(page, "Orders layers parent", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const close = tree.getByRole("treeitem", { name: "Button Close", exact: true });
    await close.click();
    await expect(close).toHaveAttribute("aria-selected", "true");
    await expect(close).toHaveAttribute("aria-level", "4");
    await page.getByRole("button", { name: "Select parent", exact: true }).click();
    const wrapper = tree.getByRole("treeitem", { name: "Column", exact: true });
    await expect(wrapper).toBeVisible();
    await expect(wrapper).toHaveAttribute("aria-selected", "true");
    await expect(wrapper).toHaveAttribute("aria-expanded", "true");
    await expect(tree.getByRole("treeitem", { name: "Button Close", exact: true })).toHaveAttribute("aria-level", "5");
    await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-tag", "div");
    await tree.getByRole("treeitem", { name: "Heading Recent purchases this week", exact: true }).click();
    await expect(tree.getByRole("treeitem", { name: "Column", exact: true })).toHaveCount(0);
    await expect(tree.getByRole("treeitem", { name: "Button Close", exact: true })).toHaveAttribute("aria-level", "4");
  });

  test("Select parent from a text inside a collapsed wrapper keeps the header at N/N", async ({ page }) => {
    const id = await newCanvas(page, "Orders wrapper count", layersSceneOf(PARENT_WRAPPER_HTML, 640, 420));
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expect(layerCount(page)).toHaveText("3/3");
    const wrapped = tree.getByRole("treeitem", { name: "Text Wrapped text", exact: true });
    await wrapped.click();
    await expect(wrapped).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "Select parent", exact: true }).click();
    const wrapper = tree.getByRole("treeitem", { name: "Column", exact: true });
    await expect(wrapper).toBeVisible();
    await expect(wrapper).toHaveAttribute("aria-selected", "true");
    await expect(layerCount(page)).toHaveText("3/3");
    await tree.getByRole("treeitem", { name: "Text Other text", exact: true }).click();
    await expect(tree.getByRole("treeitem", { name: "Column", exact: true })).toHaveCount(0);
    await expect(layerCount(page)).toHaveText("3/3");
  });

  test("clicking an svg stroke selects the path inside the g and keeps the svg row in place at N/N", async ({
    page,
  }) => {
    const id = await newCanvas(page, "Orders svg count", layersSceneOf(SVG_STROKE_HTML, 640, 420));
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expect(layerCount(page)).toHaveText("4/4");
    const icon = tree.getByRole("treeitem", { name: "Icon", exact: true });
    const iconId = await icon.getAttribute("data-node-id");
    if (iconId === null) throw new Error("the svg row has no node id");
    await expect(icon).toHaveAttribute("aria-level", "2");
    await selectFrame(page, "Orders");
    const path = page.frameLocator(".canvas-frame[data-frame-id='orders'] iframe").locator("svg path");
    await expect(path).toHaveCount(1);
    const box = await path.boundingBox();
    if (box === null) throw new Error("the svg stroke has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const selected = tree.locator('[role="treeitem"][aria-selected="true"]');
    await expect(selected).toHaveCount(1);
    await expect(selected).toBeVisible();
    await expect(selected).toHaveAttribute("aria-label", "Group");
    await expect(selected).toHaveAttribute("aria-level", "4");
    await expect(layerCount(page)).toHaveText("4/4");
    await expect(icon).toHaveAttribute("data-node-id", iconId);
    await expect(icon).toHaveAttribute("aria-level", "2");
    await expect(tree.getByRole("treeitem", { name: "Column", exact: true })).toBeVisible();
    const labels = await tree
      .getByRole("treeitem")
      .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
    expect(labels.slice(0, 4)).toEqual(["Orders", "Heading Icon card", "Icon", "Column"]);
  });

  test("a selected wrapper in a large tree keeps its selection, numbers and N/N after Show more", async ({ page }) => {
    const id = await newCanvas(page, "Orders large count", layersSceneOf(LARGE_LAYERS_HTML));
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expect(layerCount(page)).toHaveText("300/307");
    await expect(layerFooter(page)).toHaveText("… 7 more not shown");
    await expect(layerShowMore(page)).toHaveText("Show more (7)");
    const repeatedLabels = async () =>
      tree
        .getByRole("treeitem")
        .evaluateAll((items) =>
          items
            .map((item) => [item.getAttribute("data-node-id"), item.getAttribute("aria-label")] as const)
            .filter((entry) => (entry[1] ?? "").startsWith("Text Repeated, ")),
        );
    const before = new Map(await repeatedLabels());
    expect(before.size).toBe(298);
    const wrapped = tree.getByRole("treeitem", { name: "Text Wrapped near top", exact: true });
    await wrapped.click();
    await page.getByRole("button", { name: "Select parent", exact: true }).click();
    const wrapper = tree.getByRole("treeitem", { name: "Column", exact: true });
    await expect(wrapper).toBeVisible();
    await expect(wrapper).toHaveAttribute("aria-selected", "true");
    await expect(layerCount(page)).toHaveText("299/307");
    await expect(layerFooter(page)).toHaveText("… 8 more not shown");
    await expect(layerShowMore(page)).toHaveText("Show more (8)");
    for (const [entryId, label] of await repeatedLabels()) expect(before.get(entryId)).toBe(label);
    await layerShowMore(page).click();
    await expect(layerCount(page)).toHaveText("307/307");
    await expect(layerFooter(page)).toHaveCount(0);
    await expect(layerShowMore(page)).toHaveCount(0);
    await expect(wrapper).toBeVisible();
    await expect(wrapper).toHaveAttribute("aria-selected", "true");
    const after = await repeatedLabels();
    expect(after.length).toBe(305);
    for (const [index, [entryId, label]] of after.entries()) {
      expect(label).toBe(`Text Repeated, ${index + 1} of 305`);
      const beforeLabel = before.get(entryId);
      if (beforeLabel !== undefined) expect(label).toBe(beforeLabel);
    }
  });

  test("a layer row moves as the editor", async ({ page }) => {
    const id = await newCanvas(page, "Orders layers move", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const tree = await openOrdersLayers(page);
    await expandOrdersRows(tree);
    const juniper = tree.getByRole("treeitem", { name: "Row Juniper desk lamp", exact: true });
    const oak = tree.getByRole("treeitem", { name: "Row Oak side table", exact: true });
    await expect(juniper).toHaveAttribute("draggable", "true");
    await expect(oak).toHaveAttribute("draggable", "true");
    await oak.dragTo(juniper, { targetPosition: { x: 40, y: 2 } });
    await expect
      .poll(async () => {
        const labels = await tree
          .getByRole("treeitem")
          .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
        return labels.indexOf("Row Oak side table") < labels.indexOf("Row Juniper desk lamp");
      })
      .toBe(true);
    await expect
      .poll(async () => {
        const html = await frameHtmlOf(page, id, "orders");
        return html.indexOf("Oak side table") < html.indexOf("Juniper desk lamp");
      })
      .toBe(true);
  });

  test("a view-only reader sees the same layer names and cannot drag rows", async ({ page, browser }) => {
    const scene = layersScene();
    const id = await newCanvas(page, "Orders layers reader", scene);
    await saveSceneRevision(page, id, scene);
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
    const reader = await context.newPage();
    try {
      await reader.goto(`${ORIGIN}/canvas/${id}`);
      await expect(reader.locator("[data-artboard-preview='ready']")).toHaveCount(1);
      await selectFrame(reader, "Orders");
      const tree = await openOrdersLayers(reader);
      await expandOrdersRows(tree);
      const labels = await tree
        .getByRole("treeitem")
        .evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
      expect(labels).toEqual(ORDER_ROWS);
      const draggable = await tree
        .getByRole("treeitem")
        .evaluateAll((items) => items.map((item) => (item as HTMLElement).draggable));
      expect(draggable.every((value) => value === false)).toBe(true);
      await expect(tree.getByRole("treeitem").first()).not.toHaveAttribute("draggable", "true");
      const viewOrder = tree.getByRole("treeitem", { name: "Button View order", exact: true }).nth(1);
      await viewOrder.click();
      await expect(viewOrder).toHaveAttribute("aria-selected", "true");
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("a reader opens Properties and cannot edit from it", async ({ page, browser }) => {
    const scene = propertiesScene();
    const id = await newCanvas(page, "Properties reader", scene);
    await saveSceneRevision(page, id, scene);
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
    const reader = await context.newPage();
    try {
      await reader.goto(`${ORIGIN}/canvas/${id}`);
      await selectFrame(reader, "Orders");
      await expect(propertiesOf(reader)).toHaveCount(0);
      await propertiesToggle(reader).click();
      const panel = propertiesOf(reader);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
      await expect(panel.getByRole("group", { name: "Size" })).toContainText("640");
      await expect(panel.getByRole("combobox", { name: "Page" })).toHaveCount(0);
      await expect(panel.getByRole("switch", { name: "Lock artboard" })).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Copy link" })).toHaveCount(0);
      await expect(
        reader
          .getByRole("toolbar", { name: "Actions for Orders" })
          .getByRole("button", { name: "Copy link to this artboard", exact: true }),
      ).toBeVisible();
      await expect(panel.getByRole("button", { name: "Download PNG" })).toBeVisible();
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("an HTML element edits its opacity, reloads, undoes and redoes, and keeps its gradient", async ({ page }) => {
    const scene = emptyScene();
    const html = `<!doctype html><html style="width:640px;height:420px"><head><meta charset="utf-8"><style>#copy { opacity: 0.6; background-image: linear-gradient(red, blue); }</style></head><body style="margin:0;padding:24px;width:640px;height:420px;box-sizing:border-box;font:16px/1.5 system-ui"><h1 style="margin:0;width:320px">Orders title</h1><p id="copy" style="margin:16px 0;width:300px">Orders text</p><button style="width:160px;height:48px">Orders button</button></body></html>`;
    scene.frames.push(frameOf(scene, "orders", "Orders", { w: 640, h: 420, html }));
    const id = await newCanvas(page, "Properties gradient", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    await selectFrame(page, "Orders");
    const at = await elementSpot(page, "orders", 60, 100);
    await page.mouse.click(at.x, at.y);
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
    const appearance = panel.getByRole("group", { name: "Appearance" });
    await expect(appearance).toContainText("Gradient");
    const opacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
    await expect(opacity).toHaveValue("60");
    const paragraph = page.frameLocator("iframe[title='Artboard Orders']").locator("#copy");
    await expect(paragraph).toHaveCSS("opacity", "0.6");

    await opacity.fill("50");
    await opacity.press("Enter");
    await expect(opacity).toHaveValue("50");
    await expect(paragraph).toHaveCSS("opacity", "0.5");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).toMatch(/<p[^>]*style="[^"]*opacity: ?0\.5/);
    expect(await frameHtmlOf(page, id, "orders")).toContain("linear-gradient(red, blue)");

    const undo = buttonByName(page, "Undo");
    await expect(undo).toBeEnabled({ timeout: 5_000 });
    await undo.click();
    await expect(opacity).toHaveValue("60");
    await expect(paragraph).toHaveCSS("opacity", "0.6");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).not.toMatch(/<p[^>]*style="[^"]*opacity/);
    expect(await frameHtmlOf(page, id, "orders")).toContain("linear-gradient(red, blue)");

    const redo = buttonByName(page, "Redo");
    await expect(redo).toBeEnabled({ timeout: 5_000 });
    await redo.click();
    await expect(opacity).toHaveValue("50");
    await expect(paragraph).toHaveCSS("opacity", "0.5");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).toMatch(/<p[^>]*style="[^"]*opacity: ?0\.5/);

    await page.reload();
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    await selectFrame(page, "Orders");
    const again = await elementSpot(page, "orders", 60, 100);
    await page.mouse.click(again.x, again.y);
    await propertiesToggle(page).click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
    const reloadedOpacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
    await expect(reloadedOpacity).toHaveValue("50");
    await expect(panel.getByRole("group", { name: "Appearance" })).toContainText("Gradient");
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("#copy")).toHaveCSS("opacity", "0.5");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).toMatch(/<p[^>]*style="[^"]*opacity: ?0\.5/);

    await panel.getByRole("button", { name: "Reset opacity", exact: true }).click();
    await expect(reloadedOpacity).toHaveValue("60");
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("#copy")).toHaveCSS("opacity", "0.6");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).not.toMatch(/<p[^>]*style="[^"]*opacity/);
    await expect(panel.getByRole("group", { name: "Appearance" })).toContainText("Gradient");
  });

  test("a native frame and a rectangle show their values, edit and undo", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(nativeFrameOf(scene, 0));
    const id = await newCanvas(page, "Properties native", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator(".canvas-frame[data-frame-id='native']")).toBeVisible();
    await selectNativeFrame(page, "native");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Native frame");
    const size = panel.getByRole("group", { name: "Size" });
    await expect(size).toContainText("640");
    await expect(size).toContainText("420");
    await expect(size).toContainText("Read only");
    const pagePicker = panel.getByRole("combobox", { name: "Page" });
    await expect(pagePicker).toBeVisible();
    await expect(pagePicker).toHaveText("Page 1");
    await expect(pagePicker).toBeDisabled();
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).not.toBeChecked();

    await page.locator("[data-node-id='card']").click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Rectangle");
    const position = panel.getByRole("group", { name: "Position and size" });
    await expect(position).toContainText("24");
    await expect(position).toContainText("160");
    await expect(position).toContainText("80");
    await expect(position).toContainText("Read only");
    await expect(panel.getByRole("textbox", { name: "X", exact: true })).toHaveCount(0);
    await expect(panel.getByRole("textbox", { name: "Fill hex", exact: true })).toHaveValue("#22c55e");
    const radius = panel.getByRole("textbox", { name: "Radius", exact: true });
    await expect(radius).toHaveValue("8");

    await radius.fill("16");
    await radius.press("Enter");
    await expect(radius).toHaveValue("16");
    await expect.poll(async () => (await frameNodeOf(page, id, "native", "card"))?.radius).toBe(16);
    await expect(page.locator("[data-node-id='card']")).toHaveCSS("border-radius", "16px");

    const undo = buttonByName(page, "Undo");
    await expect(undo).toBeEnabled({ timeout: 5_000 });
    await undo.click();
    await expect(radius).toHaveValue("8");
    await expect.poll(async () => (await frameNodeOf(page, id, "native", "card"))?.radius).toBe(8);
    await expect(page.locator("[data-node-id='card']")).toHaveCSS("border-radius", "8px");
  });

  test("a native frame with two pages moves to the second page and undo brings it back", async ({ page }) => {
    const scene = emptyScene();
    scene.pages.push({ id: "page-2", name: "Second page" });
    scene.frames.push(nativeFrameOf(scene, 0));
    const id = await newCanvas(page, "Properties page move", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator(".canvas-frame[data-frame-id='native']")).toBeVisible();
    await selectNativeFrame(page, "native");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Native frame");
    const picker = panel.getByRole("combobox", { name: "Page" });
    await expect(picker).toBeEnabled();
    await expect(picker).toHaveText("Page 1");
    await picker.click();
    await page
      .getByRole("listbox", { name: "Page" })
      .getByRole("option", { name: /Second page/ })
      .click();
    await expect.poll(async () => await framePageOf(page, id, "native")).toBe("page-2");
    await expect(panel).toContainText("Nothing selected");

    const undo = buttonByName(page, "Undo");
    await expect(undo).toBeEnabled({ timeout: 5_000 });
    await undo.click();
    await expect.poll(async () => await framePageOf(page, id, "native")).toBe("page-1");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Native frame");
    await expect(picker).toHaveText("Page 1");
  });

  test("a locked HTML and native artboard show values, unlock to edit and lock again", async ({ page }) => {
    const scene = emptyScene();
    const size = { w: 640, h: 420 };
    scene.frames.push(frameOf(scene, "orders", "Orders", { ...size, html: PROPERTIES_HTML("Orders"), locked: true }));
    scene.frames.push(nativeFrameOf(scene, 720, { locked: true }));
    const id = await newCanvas(page, "Properties lock", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const panel = propertiesOf(page);
    const frameLocked = async (frameId: string) => {
      const { scene: stored } = await sceneOf(page, id);
      return stored.frames.find((entry) => entry.id === frameId)?.locked === true;
    };
    const cardRadius = async () => (await frameNodeOf(page, id, "native", "card"))?.radius;

    await selectFrame(page, "Orders");
    await propertiesToggle(page).click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
    await expect(panel).toContainText("This artboard is locked.");
    await expect(panel.getByRole("button", { name: "Unlock artboard" })).toBeVisible();
    await expect(panel.getByRole("group", { name: "Size" })).toContainText("640");
    await expect(panel.getByRole("combobox", { name: "Page" })).toBeDisabled();
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).toBeChecked();
    const spot = await elementSpot(page, "orders", 60, 90);
    await page.mouse.click(spot.x, spot.y);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
    await expect(panel).toContainText("This artboard is locked.");
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    const opacity = panel.getByRole("textbox", { name: "Opacity", exact: true });
    await expect(width).toBeDisabled();
    await expect(width).toHaveValue("300");
    await expect(opacity).toBeDisabled();
    await expect(panel.getByRole("textbox", { name: "Content" })).toBeDisabled();
    await panel.getByRole("button", { name: "Unlock artboard" }).click();
    await expect.poll(() => frameLocked("orders")).toBe(false);
    await expect(panel.getByRole("button", { name: "Unlock artboard" })).toHaveCount(0);
    await expect(width).toBeEnabled();
    await opacity.fill("50");
    await opacity.press("Enter");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).toMatch(/opacity: ?0\.5/);
    await selectFrame(page, "Orders");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).not.toBeChecked();
    await panel.getByRole("switch", { name: "Lock artboard" }).click();
    await expect.poll(() => frameLocked("orders")).toBe(true);
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).toBeChecked();

    await selectNativeFrame(page, "native");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Native frame");
    await expect(panel).toContainText("This artboard is locked.");
    await expect(panel.getByRole("button", { name: "Unlock artboard" })).toBeVisible();
    await expect(panel.getByRole("group", { name: "Size" })).toContainText("640");
    await page.locator("[data-node-id='card']").click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Rectangle");
    await expect(panel).toContainText("This artboard is locked.");
    await expect(panel.getByRole("group", { name: "Position and size" })).toContainText("160");
    const fill = panel.getByRole("textbox", { name: "Fill hex", exact: true });
    const radius = panel.getByRole("textbox", { name: "Radius", exact: true });
    await expect(fill).toBeDisabled();
    await expect(fill).toHaveValue("#22c55e");
    await expect(radius).toBeDisabled();
    await expect(radius).toHaveValue("8");
    await panel.getByRole("button", { name: "Unlock artboard" }).click();
    await expect.poll(() => frameLocked("native")).toBe(false);
    await expect(radius).toBeEnabled();
    await radius.fill("16");
    await radius.press("Enter");
    await expect.poll(cardRadius).toBe(16);
    await selectNativeFrame(page, "native");
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).not.toBeChecked();
    await panel.getByRole("switch", { name: "Lock artboard" }).click();
    await expect.poll(() => frameLocked("native")).toBe(true);
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).toBeChecked();
    await page.locator("[data-node-id='card']").click();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Rectangle");
    await expect(panel.getByRole("textbox", { name: "Radius", exact: true })).toBeDisabled();
    await expect(panel.getByRole("textbox", { name: "Radius", exact: true })).toHaveValue("16");
  });

  test("a reader and a commenter read an element and a rectangle without edit controls", async ({ page, browser }) => {
    for (const role of ["reader", "commenter"] as const) {
      const scene = elementPropertiesScene();
      const id = await newCanvas(page, `Properties ${role}`, scene);
      await saveSceneRevision(page, id, scene);
      const cookie = role === "reader" ? await addReader(page, id) : await addCommenter(page, id);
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
        await viewer.goto(`${ORIGIN}/canvas/${id}`);
        await expect(viewer.locator("[data-artboard-preview='ready']")).toHaveCount(1);
        await selectFrame(viewer, "Orders");
        const at = await elementSpot(viewer, "orders", 60, 90);
        await viewer.mouse.click(at.x, at.y);
        await expect(propertiesOf(viewer)).toHaveCount(0);
        await propertiesToggle(viewer).click();
        const panel = propertiesOf(viewer);
        await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
        await expect(panel.getByRole("group", { name: "Size" })).toContainText("300");
        await expect(panel.getByRole("group", { name: "Content" })).toContainText("Orders text");
        await expect(panel.locator("input, textarea, select, [role='combobox'], [role='switch']")).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Fill", exact: true })).toHaveCount(0);

        await selectNativeFrame(viewer, "native");
        await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Native frame");
        await viewer.locator("[data-node-id='card']").click();
        await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Rectangle");
        await expect(panel.getByRole("group", { name: "Position and size" })).toContainText("160");
        await expect(panel.getByRole("group", { name: "Appearance" })).toContainText("#22c55e");
        await expect(panel.locator("input, textarea, select, [role='combobox'], [role='switch']")).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Fill", exact: true })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Bring to front", exact: true })).toHaveCount(0);
      } finally {
        await context.close().catch(() => {});
      }
    }
  });

  test("an old version shows the old-version notice, values and Go to current version", async ({ page }) => {
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "frame-1", "Artboard 1", { w: 640, h: 420 }));
    const id = await newCanvas(page, "Properties old version", scene);
    const first = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => ({ ...frame, w: 700 })),
    });
    await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => ({ ...frame, w: 760 })),
    });
    await page.goto(`/canvas/${id}?revision=${first.revisionId}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    await selectFrame(page, "Artboard 1");
    await propertiesToggle(page).click();
    const panel = propertiesOf(page);
    await expect(panel).toContainText("You’re viewing an old version.");
    await expect(panel.getByRole("group", { name: "Size" })).toContainText("700");
    await expect(panel.getByRole("group", { name: "Arrange" })).toContainText("Lock artboard");
    await expect(panel.getByRole("combobox", { name: "Page" })).toHaveCount(0);
    await expect(panel.getByRole("switch", { name: "Lock artboard" })).toHaveCount(0);
    const goCurrent = panel.getByRole("button", { name: "Go to current version" });
    await expect(goCurrent).toBeVisible();
    await goCurrent.click();
    await expect.poll(() => new URL(page.url()).searchParams.get("revision")).toBeNull();
    await expect(page.getByRole("button", { name: "Back to the current version" })).toHaveCount(0);
  });
});

test.describe("contextual actions", () => {
  test.beforeEach(async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
  });

  const selectionBar = (page: Page) => page.locator("[data-selection-bar]");
  const barToolbar = (page: Page, name: string | RegExp) =>
    page.getByRole("toolbar", typeof name === "string" ? { name, exact: true } : { name });
  const activeInBarOrStage = (page: Page) =>
    page.evaluate(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) return false;
      return active.closest("[data-selection-bar]") !== null || active.closest(".canvas-stage") !== null;
    });
  const withinStage = async (page: Page, locator: ReturnType<Page["locator"]>) => {
    const stage = await page.locator(".canvas-stage").boundingBox();
    const box = await locator.boundingBox();
    if (stage === null || box === null) throw new Error("the stage or the bar has no box");
    expect(box.x).toBeGreaterThanOrEqual(stage.x + 7);
    expect(box.y).toBeGreaterThanOrEqual(stage.y + 7);
    expect(box.x + box.width).toBeLessThanOrEqual(stage.x + stage.width - 7);
    expect(box.y + box.height).toBeLessThanOrEqual(stage.y + stage.height - 7);
  };
  const openReady = async (page: Page, title: string, scene: SceneShape, readyCount = 2) => {
    const id = await newCanvas(page, title, scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(readyCount);
    return id;
  };
  const frameHtml = async (page: Page, id: string, frame: string) =>
    String((await sceneOf(page, id)).scene.frames.find((entry) => entry.id === frame)?.html ?? "");
  const pickElement = async (page: Page, frame: string, name: string, x: number, y: number, tag: string) => {
    await selectFrame(page, name);
    await waitForPick(page, frame);
    const at = await elementSpot(page, frame, x, y);
    await page.mouse.click(at.x, at.y);
    const toolbar = barToolbar(page, INTERIOR_NAMES[tag] ?? "");
    await expect(toolbar).toBeVisible();
    return toolbar;
  };
  const NESTED_HTML = `<!doctype html><html style="width:640px;height:420px"><head><meta charset="utf-8"></head><body style="margin:0;padding:24px;width:640px;height:420px;box-sizing:border-box;font:16px/1.5 system-ui"><div id="card" style="width:320px;padding:16px"><p id="copy" style="margin:0">Nested line</p><button style="margin-top:12px;width:160px;height:48px">Nested button</button></div></body></html>`;

  test("Duplicate duplicates in one press and Delete removes the element", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openReady(page, "Actions duplicate", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    await toolbar.getByRole("button", { name: "Duplicate", exact: true }).click();
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(2);
    expect(await activeInBarOrStage(page)).toBe(true);
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(1);
    await expect(page.locator(".canvas-stage")).toBeFocused();
    expect(await activeInBarOrStage(page)).toBe(true);
  });

  test("Delete removes a note with the bar and undo brings it back", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions note undo", propertiesScene());
    const note = page.locator("[data-node-id='note-1']");
    await note.click();
    const toolbar = barToolbar(page, "Actions for Note “A review note”");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(note).toHaveCount(0);
    await expect(page.locator(".canvas-stage")).toBeFocused();
    expect(await activeInBarOrStage(page)).toBe(true);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator("[data-node-id='note-1']")).toBeVisible();
  });

  test("Duplicate duplicates in one press and Delete leaves, and undo brings back", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openReady(page, "Actions duplicate", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    await toolbar.getByRole("button", { name: "Duplicate", exact: true }).click();
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(2);
    expect(await activeInBarOrStage(page)).toBe(true);
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(1);
    await expect(page.locator(".canvas-stage")).toBeFocused();
    expect(await activeInBarOrStage(page)).toBe(true);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(2);
  });

  test("Delete with a held pick answer saves, undo reverts a later scene edit first, then restores across reloads", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await newCanvas(page, "Actions undo integration", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const before = await frameHtml(page, id, "orders");
    let releasePick = () => {};
    const pickHeld = new Promise<void>((resolve) => {
      releasePick = resolve;
    });
    let held = false;
    let hitPick = () => {};
    const pickHit = new Promise<void>((resolve) => {
      hitPick = resolve;
    });
    await page.route(`**/api/artifacts/${id}/frames/orders/pick**`, async (route) => {
      if (!held) {
        held = true;
        hitPick();
        await pickHeld;
      }
      await route.continue().catch(() => {});
    });
    await selectFrame(page, "Checkout");
    await selectFrame(page, "Orders");
    await pickHit;
    const at = await elementSpot(page, "orders", 60, 45);
    await page.mouse.click(at.x, at.y);
    const toolbar = barToolbar(page, INTERIOR_NAMES["h1"] ?? "");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    releasePick();
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(0);
    const deleted = await frameHtml(page, id, "orders");
    expect(deleted).not.toContain("Orders title");

    const headingsIn = (target: Page) => target.frameLocator("iframe[title='Artboard Orders']").locator("h1");
    await expect(headingsIn(page)).toHaveCount(0);
    const fresh = await page.context().newPage();
    try {
      await fresh.goto(`${ORIGIN}/canvas/${id}`);
      await expect(fresh.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      expect(await frameHtml(fresh, id, "orders")).toBe(deleted);
      await expect(headingsIn(fresh)).toHaveCount(0);
      await fresh.reload();
      await expect(fresh.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      expect(await frameHtml(fresh, id, "orders")).toBe(deleted);
      await expect(headingsIn(fresh)).toHaveCount(0);
    } finally {
      await fresh.close();
    }

    const note = page.locator("[data-node-id='note-1']");
    await note.click();
    await propertiesToggle(page).click();
    const content = propertiesOf(page).getByRole("textbox", { name: "Content" });
    await content.fill("A review note changed");
    await content.blur();
    await expect
      .poll(async () => (await sceneOf(page, id)).scene.nodes?.find((entry) => entry.id === "note-1")?.text)
      .toBe("A review note changed");
    await page.locator(".canvas-stage").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await sceneOf(page, id)).scene.nodes?.find((entry) => entry.id === "note-1")?.text)
      .toBe("A review note");
    expect(await frameHtml(page, id, "orders")).toBe(deleted);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => await frameHtml(page, id, "orders")).toBe(before);
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(1);
    await expect(headingsIn(page)).toHaveCount(1);
    await page.reload();
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    expect(await frameHtml(page, id, "orders")).toBe(before);
    await expect(headingsIn(page)).toHaveCount(1);
  });

  test.describe("undo of Delete with the saved queue", () => {
    const bar = (page: Page) => page.locator("[data-selection-bar]");
    const press = async (page: Page, keys: string) => {
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press(keys);
    };
    const undo = (page: Page) => press(page, "ControlOrMeta+z");
    const redo = (page: Page) => press(page, "ControlOrMeta+Shift+z");
    const isHtml = (page: Page, id: string, html: string) =>
      expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toBe(html);
    const changed = async (page: Page, id: string, from: string) => {
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toBe(from);
      return frameHtml(page, id, "orders");
    };
    const pick = async (page: Page, selector: string) => {
      const target = page.frameLocator("iframe[title='Artboard Orders']").locator(selector).first();
      const box = await target.boundingBox();
      if (box === null) throw new Error(`${selector} has no box`);
      await page.mouse.click(box.x + Math.min(20, box.width / 2), box.y + box.height / 2);
      await expect(bar(page).getByRole("button", { name: "Delete", exact: true })).toBeVisible();
    };
    const remove = async (page: Page, selector: string, via: "bar" | "key" = "bar") => {
      await pick(page, selector);
      if (via === "bar") await bar(page).getByRole("button", { name: "Delete", exact: true }).click();
      else await press(page, "Delete");
    };
    const open = async (page: Page, title: string) => {
      test.slow();
      await page.setViewportSize({ width: 1440, height: 900 });
      const id = await openReady(page, title, propertiesScene());
      await selectFrame(page, "Orders");
      await waitForPick(page, "orders");
      return id;
    };
    const editText = async (page: Page, selector: string, value: string) => {
      await pick(page, selector);
      await press(page, "Enter");
      await expect(page.locator("[data-text-bar='editing']")).toBeVisible();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(value);
      await page.locator("[data-text-bar]").getByRole("button", { name: "Done", exact: true }).click();
      await expect(page.locator("[data-text-bar]")).toHaveCount(0);
    };

    test("two deletes, by bar and by key, are undone and redone one by one and survive a reload", async ({ page }) => {
      const id = await open(page, "Undo two deletes");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const one = await changed(page, id, before);
      await remove(page, "p", "key");
      const two = await changed(page, id, one);
      for (let cycle = 0; cycle < 2; cycle += 1) {
        await undo(page);
        await isHtml(page, id, one);
        await undo(page);
        await isHtml(page, id, before);
        await redo(page);
        await isHtml(page, id, one);
        await redo(page);
        await isHtml(page, id, two);
      }
      await undo(page);
      await isHtml(page, id, one);
      await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("p")).toHaveCount(1);
      await page.reload();
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      expect(await frameHtml(page, id, "orders")).toBe(one);
    });

    test("the outline of the parent follows its size through Delete, Undo and Redo", async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const scene = emptyScene();
      const html =
        "<!doctype html><html><head></head><body style='margin:0'>" +
        "<main style='margin:24px;padding:20px;background:#eee'>" +
        "<h1 style='margin:0 0 20px;height:60px'>Orders</h1><p style='margin:0;height:40px'>Orders text</p>" +
        "</main></body></html>";
      scene.frames.push(frameOf(scene, "orders", "Orders", { w: 640, h: 420, html }));
      const id = await openReady(page, "Undo outline", scene, 1);
      await selectFrame(page, "Orders");
      await waitForPick(page, "orders");
      const main = page.frameLocator("iframe[title='Artboard Orders']").locator("main");
      const outline = page.locator(".canvas-interior-outline[data-interior-tag='main']");
      const gap = async () => {
        const [real, drawn] = [await main.boundingBox(), await outline.boundingBox()];
        if (real === null || drawn === null) return Number.POSITIVE_INFINITY;
        return Math.max(
          Math.abs(real.x - drawn.x),
          Math.abs(real.y - drawn.y),
          Math.abs(real.width - drawn.width),
          Math.abs(real.height - drawn.height),
        );
      };
      const height = async () => Math.round((await main.boundingBox())?.height ?? 0);
      const fits = () => expect.poll(gap, { timeout: 5_000 }).toBeLessThan(1.5);
      const full = await height();
      await remove(page, "h1");
      await expect(outline).toBeVisible();
      await fits();
      const short = await height();
      expect(short).toBeLessThan(full);
      const removed = await frameHtml(page, id, "orders");
      expect(removed).not.toContain("<h1");
      for (let cycle = 0; cycle < 2; cycle += 1) {
        await undo(page);
        await expect.poll(height, { timeout: 10_000 }).toBe(full);
        await fits();
        await redo(page);
        await expect.poll(height, { timeout: 10_000 }).toBe(short);
        await fits();
      }
      await isHtml(page, id, removed);
    });

    for (const tag of ["h1", "p"] as const)
      test(`a selected element stays selected when a deleted ${tag} before it comes and goes`, async ({ page }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        const scene = emptyScene();
        const html =
          "<!doctype html><html><head></head><body style='margin:0'>" +
          "<main style='margin:24px;padding:20px;background:#eee'>" +
          `<${tag} style='margin:0 0 20px;height:60px'>First</${tag}>` +
          "<p id='kept' style='margin:0;height:40px'>Second</p><p style='margin:0;height:30px'>Third</p>" +
          "</main></body></html>";
        scene.frames.push(frameOf(scene, "orders", "Orders", { w: 640, h: 420, html }));
        const id = await openReady(page, `Undo beside ${tag}`, scene, 1);
        await selectFrame(page, "Orders");
        await waitForPick(page, "orders");
        const kept = page.frameLocator("iframe[title='Artboard Orders']").locator("#kept");
        const outline = page.locator(".canvas-interior-outline[data-interior-tag='p']");
        const top = async () => Math.round((await kept.boundingBox())?.y ?? 0);
        const fits = () =>
          expect
            .poll(
              async () => {
                const [real, drawn] = [await kept.boundingBox(), await outline.boundingBox()];
                if (real === null || drawn === null) return Number.POSITIVE_INFINITY;
                return Math.max(Math.abs(real.y - drawn.y), Math.abs(real.height - drawn.height));
              },
              { timeout: 5_000 },
            )
            .toBeLessThan(1.5);
        const low = await top();
        await remove(page, tag);
        await expect.poll(top, { timeout: 10_000 }).toBeLessThan(low);
        const high = await top();
        await expect(page.locator(".canvas-interior-outline[data-interior-tag='main']")).toBeVisible();
        await selectFrame(page, "Orders");
        await pick(page, "#kept");
        await fits();
        for (let cycle = 0; cycle < 2; cycle += 1) {
          await undo(page);
          await expect.poll(top, { timeout: 10_000 }).toBe(low);
          await fits();
          await redo(page);
          await expect.poll(top, { timeout: 10_000 }).toBe(high);
          await fits();
        }
        await undo(page);
        await expect.poll(top, { timeout: 10_000 }).toBe(low);
        await fits();
        await press(page, "Delete");
        await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toContain("Second");
        const left = await frameHtml(page, id, "orders");
        expect(left).toContain("First");
        expect(left).toContain("Third");
      });

    test("two deletes in a hurry both come back", async ({ page }) => {
      const id = await open(page, "Undo quick deletes");
      const before = await frameHtml(page, id, "orders");
      await pick(page, "h1");
      const text = await page.frameLocator("iframe[title='Artboard Orders']").locator("p").first().boundingBox();
      if (text === null) throw new Error("the text has no box");
      await bar(page).getByRole("button", { name: "Delete", exact: true }).click();
      await page.mouse.click(text.x + 20, text.y + text.height / 2);
      await expect(barToolbar(page, /^Actions for Button/)).toBeVisible();
      await press(page, "Delete");
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toContain("<button");
      await undo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toContain("<button");
      expect(await frameHtml(page, id, "orders")).not.toContain("<h1");
      await undo(page);
      await isHtml(page, id, before);
    });

    test("a text edit, then a delete, are undone in order", async ({ page }) => {
      const id = await open(page, "Undo edit and delete");
      const before = await frameHtml(page, id, "orders");
      await editText(page, "p", "Edited copy");
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toContain("Edited copy");
      const edited = await frameHtml(page, id, "orders");
      await remove(page, "p");
      const removed = await changed(page, id, edited);
      await undo(page);
      await isHtml(page, id, edited);
      await redo(page);
      await isHtml(page, id, removed);
      await undo(page);
      await isHtml(page, id, edited);
      await undo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toContain("Edited copy");
      expect((await frameHtml(page, id, "orders")).replaceAll(/ data-[a-z-]+="[^"]*"/g, "")).toBe(before);
    });

    test("a delete, a text edit on another element, undone and redone in order", async ({ page }) => {
      const id = await open(page, "Undo delete and edit");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      await editText(page, "p", "Edited copy");
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toContain("Edited copy");
      await undo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toContain("Edited copy");
      await undo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toContain("<h1");
      await redo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).not.toContain("<h1");
      await redo(page);
      await expect.poll(() => frameHtml(page, id, "orders"), { timeout: 10_000 }).toContain("Edited copy");
      expect(removed).not.toContain("<h1");
    });

    test("a duplicate made after a delete is kept when the delete is undone", async ({ page }) => {
      const id = await open(page, "Undo with duplicate");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      await pick(page, "p");
      await bar(page).getByRole("button", { name: "Duplicate", exact: true }).click();
      const duplicated = await changed(page, id, removed);
      await undo(page);
      const after = await changed(page, id, duplicated);
      expect(after).toContain("<h1");
      expect(after.split("<p").length).toBe(duplicated.split("<p").length);
    });

    test("another person's change is kept and Undo says why it did nothing", async ({ page }) => {
      const id = await open(page, "Undo conflict");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      await page.route(`**/api/artifacts/${id}/scene**`, (route) =>
        route.request().method() === "GET" ? route.abort() : route.continue(),
      );
      const current = (await sceneOf(page, id).catch(() => null)) ?? null;
      expect(current).not.toBeNull();
      if (current === null) return;
      const theirs = removed.replace("Orders text", "Their text");
      expect(theirs).not.toBe(removed);
      await saveSceneRevision(page, id, {
        ...current.scene,
        frames: current.scene.frames.map((frame) => (frame.id === "orders" ? { ...frame, html: theirs } : frame)),
      } as SceneShape);
      await undo(page);
      await expect(page.getByText("The artboard changed, so this could not be undone.")).toBeVisible();
      expect(await frameHtml(page, id, "orders")).toBe(theirs);
    });

    const FALSE_CONFLICT = "Someone changed the same part";
    const watchConflict = (page: Page) =>
      page.evaluate((text) => {
        const seen = window as unknown as { __conflictSeen?: boolean };
        const look = () => {
          if (document.body.textContent?.includes(text)) seen.__conflictSeen = true;
        };
        seen.__conflictSeen = false;
        new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
        look();
      }, FALSE_CONFLICT);
    const conflictSeen = (page: Page) =>
      page.evaluate(() => (window as unknown as { __conflictSeen?: boolean }).__conflictSeen);
    const cutFirstAnswer = async (page: Page, id: string, beforeCut: () => Promise<void> = async () => {}) => {
      const seen = { puts: 0, cut: false };
      await page.route(`**/api/artifacts/${id}/frames/orders/html**`, async (route) => {
        if (route.request().method() !== "PUT") return route.continue();
        seen.puts += 1;
        if (seen.puts > 1) return route.continue();
        await route.fetch();
        await beforeCut();
        await route.abort("connectionreset");
        seen.cut = true;
      });
      return seen;
    };
    const settled = (page: Page) =>
      expect(page.getByRole("button", { name: "Undo", exact: true })).toBeEnabled({ timeout: 15_000 });

    for (const via of ["bar", "key"] as const)
      test(`a lost answer to Delete from the ${via} writes once, shows no conflict, and undoes and redoes`, async ({
        page,
      }) => {
        const id = await open(page, `Lost delete ${via}`);
        const before = await frameHtml(page, id, "orders");
        await watchConflict(page);
        const seen = await cutFirstAnswer(page, id);
        await remove(page, "h1", via);
        const removed = await changed(page, id, before);
        await expect.poll(() => seen.cut).toBe(true);
        await expect(page.locator(".canvas-stage")).toBeFocused();
        await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0);
        await settled(page);
        await page.waitForTimeout(1_500);
        expect(seen.puts).toBe(1);
        expect(await frameHtml(page, id, "orders")).toBe(removed);
        await undo(page);
        await isHtml(page, id, before);
        await redo(page);
        await isHtml(page, id, removed);
        await undo(page);
        await isHtml(page, id, before);
        expect(seen.puts).toBe(4);
        expect(await conflictSeen(page)).toBe(false);
      });

    test("a lost answer to Duplicate writes once and shows no conflict", async ({ page }) => {
      const id = await open(page, "Lost duplicate");
      const before = await frameHtml(page, id, "orders");
      await watchConflict(page);
      const seen = await cutFirstAnswer(page, id);
      await pick(page, "h1");
      await bar(page).getByRole("button", { name: "Duplicate", exact: true }).click();
      const duplicated = await changed(page, id, before);
      await expect.poll(() => seen.cut).toBe(true);
      await page.waitForTimeout(3_000);
      expect(seen.puts).toBe(1);
      expect(duplicated.split("<h1").length).toBe(3);
      expect(await frameHtml(page, id, "orders")).toBe(duplicated);
      await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(2);
      expect(await conflictSeen(page)).toBe(false);
    });

    test("somebody else's change during a lost answer to Delete is never overwritten", async ({ page }) => {
      const id = await open(page, "Lost delete and change");
      let theirs = "";
      const seen = await cutFirstAnswer(page, id, async () => {
        const current = await sceneOf(page, id);
        theirs = (await frameHtml(page, id, "orders")).replace("Orders text", "Their text");
        await saveSceneRevision(page, id, {
          ...current.scene,
          frames: current.scene.frames.map((frame) => (frame.id === "orders" ? { ...frame, html: theirs } : frame)),
        } as SceneShape);
      });
      await remove(page, "h1");
      await expect.poll(() => seen.cut).toBe(true);
      await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("p").first()).toContainText(
        "Their text",
        {
          timeout: 15_000,
        },
      );
      await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
      expect(theirs).toContain("Their text");
      expect(await frameHtml(page, id, "orders")).toBe(theirs);
      expect(seen.puts).toBe(1);
      await undo(page);
      await page.waitForTimeout(1_500);
      expect(await frameHtml(page, id, "orders")).toBe(theirs);
    });

    test("a draft in another element stays while a lost answer to Delete is confirmed", async ({ page }) => {
      const id = await open(page, "Lost delete and draft");
      await propertiesToggle(page).click();
      const before = await frameHtml(page, id, "orders");
      await watchConflict(page);
      let release = () => {};
      const typed = new Promise<void>((resolve) => {
        release = resolve;
      });
      const seen = await cutFirstAnswer(page, id, () => typed);
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0);
      await pick(page, "p");
      const width = propertiesOf(page).getByRole("textbox", { name: "W", exact: true });
      await width.fill("333");
      release();
      await expect.poll(() => seen.cut).toBe(true);
      await page.waitForTimeout(2_500);
      await expect(width).toHaveValue("333");
      await expect(width).toBeFocused();
      expect(await frameHtml(page, id, "orders")).toBe(removed);
      expect(seen.puts).toBe(1);
      await width.press("Enter");
      await expect.poll(() => frameHtml(page, id, "orders")).toMatch(/<p [^>]*width: ?333px/);
      expect(await conflictSeen(page)).toBe(false);
    });

    test("a locked artboard keeps its content when Undo is pressed and undoes after unlocking", async ({ page }) => {
      const id = await open(page, "Undo locked");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      const current = await sceneOf(page, id);
      const lockedScene = {
        ...current.scene,
        frames: current.scene.frames.map((frame) => (frame.id === "orders" ? { ...frame, locked: true } : frame)),
      } as SceneShape;
      await saveSceneRevision(page, id, lockedScene);
      await expect
        .poll(() =>
          page.locator(".canvas-frame[data-frame-id='orders']").evaluate((node) => node.outerHTML.includes("ock")),
        )
        .toBe(true);
      await page.waitForTimeout(3_000);
      await undo(page);
      await page.waitForTimeout(500);
      expect(await frameHtml(page, id, "orders")).toBe(removed);
    });

    test("locking from the bar after a delete is undone first, then the delete", async ({ page }) => {
      const id = await open(page, "Undo lock and delete");
      const before = await frameHtml(page, id, "orders");
      await remove(page, "h1");
      const removed = await changed(page, id, before);
      const lock = barToolbar(page, "Actions for Orders").getByRole("button", { name: "Lock artboard", exact: true });
      await lock.click();
      await expect(lock).toHaveAttribute("aria-pressed", "true");
      const isLocked = async () =>
        (await sceneOf(page, id)).scene.frames.some(
          (entry) => entry.id === "orders" && (entry as { locked?: boolean }).locked === true,
        );
      await expect.poll(isLocked, { timeout: 10_000 }).toBe(true);
      await undo(page);
      await expect.poll(isLocked, { timeout: 10_000 }).toBe(false);
      expect(await frameHtml(page, id, "orders")).toBe(removed);
      await undo(page);
      await isHtml(page, id, before);
    });

    test("the bar uses the readable name of the element", async ({ page }) => {
      const id = await openReady(page, "Late name", propertiesScene());
      await selectFrame(page, "Orders");
      await waitForPick(page, "orders");
      const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
      await expect(toolbar).toHaveAccessibleName("Actions for Heading “Orders title”");
      expect(id).not.toBe("");
    });
  });

  test("after Delete and after Select parent, a click selects the element under the pointer", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions click after", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    const artboard = page.frameLocator("iframe[title='Artboard Orders']");
    await expect(artboard.locator("h1")).toHaveCount(0);
    await expect(barToolbar(page, "Actions for Orders")).toBeVisible();
    const clickOn = async (selector: string) => {
      const box = await artboard.locator(selector).first().boundingBox();
      if (box === null) throw new Error(`${selector} has no box`);
      await page.mouse.click(box.x + 20, box.y + box.height / 2);
    };
    await clickOn("p");
    await expect(barToolbar(page, INTERIOR_NAMES["p"] ?? "")).toBeVisible();
    await clickOn("button");
    await expect(barToolbar(page, INTERIOR_NAMES["button"] ?? "")).toBeVisible();
  });

  test("a vector part offers no Insert and the whole graphic does", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = emptyScene();
    scene.frames.push({
      ...frameOf(scene, "frame-1", "Truck board"),
      html: '<!doctype html><html><body style="margin:0;padding:80px"><svg width="200" height="120" viewBox="0 0 200 120" role="img" aria-label="Truck"><rect x="0" y="0" width="120" height="120" fill="#1f6f4a"></rect></svg></body></html>',
    });
    const id = await newCanvas(page, "Vector actions", scene);
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const shape = await page.frameLocator("iframe[title='Artboard Truck board']").locator("rect").boundingBox();
    if (shape === null) throw new Error("the shape has no box");
    await selectFrame(page, "Truck board");
    await page.mouse.click(shape.x + shape.width / 2, shape.y + shape.height / 2);
    const part = page.getByRole("toolbar", { name: "Actions for Vector part" });
    await expect(part).toBeVisible();
    for (const name of ["Duplicate", "Select parent", "Delete", "Properties"])
      await expect(part.getByRole("button", { name, exact: true })).toBeVisible();
    await expect(part.getByRole("button", { name: "Insert", exact: true })).toHaveCount(0);
    await part.getByRole("button", { name: "Select parent", exact: true }).click();
    const graphic = page.getByRole("toolbar", { name: "Actions for Image “Truck”" });
    await expect(graphic.getByRole("button", { name: "Insert", exact: true })).toBeVisible();
  });

  test("a click made before Delete finishes keeps its own selection", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions click race", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    const text = await page.frameLocator("iframe[title='Artboard Orders']").locator("p").first().boundingBox();
    if (text === null) throw new Error("the text has no box");
    await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
    await page.mouse.click(text.x + 20, text.y + text.height / 2);
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("h1")).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(barToolbar(page, INTERIOR_NAMES["button"] ?? "")).toBeVisible();
  });

  test("Select parent moves the bar and properties to the parent element", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = emptyScene();
    scene.frames.push(frameOf(scene, "nested", "Nested", { html: NESTED_HTML }));
    await openReady(page, "Actions parent", scene, 1);
    await selectFrame(page, "Nested");
    await waitForPick(page, "nested");
    await page.frameLocator("iframe[title='Artboard Nested']").locator("#copy").click();
    const toolbar = barToolbar(page, INTERIOR_NAMES["p"] ?? "");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Select parent", exact: true }).click();
    const parentToolbar = barToolbar(page, INTERIOR_NAMES["div"] ?? "");
    await expect(parentToolbar).toBeVisible();
    await parentToolbar.getByRole("button", { name: "Properties", exact: true }).click();
    await expect(propertiesOf(page).getByRole("heading", { level: 2 })).toHaveText(
      /Nested|Column|Block|Container|Group|Box/,
    );
    await page.frameLocator("iframe[title='Artboard Nested']").locator("#copy").click();
    await expect(barToolbar(page, INTERIOR_NAMES["p"] ?? "")).toBeVisible();
  });

  test("the artboard bar locks, copies its link, downloads PNG and moves between pages", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = propertiesScene();
    const id = await newCanvas(page, "Actions artboard", scene);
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
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    const toolbar = barToolbar(page, "Actions for Orders");
    await expect(toolbar).toBeVisible();
    for (const name of ["Lock artboard", "Move to page", "Copy link to this artboard", "Download PNG", "Properties"]) {
      await expect(toolbar.getByRole("button", { name, exact: true })).toBeVisible();
    }
    const lock = toolbar.getByRole("button", { name: "Lock artboard", exact: true });
    await lock.click();
    await expect(lock).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => (await sceneOf(page, id)).scene.frames.find((frame) => frame.id === "orders")?.locked)
      .toBe(true);
    await lock.click();
    await expect(lock).toHaveAttribute("aria-pressed", "false");
    await toolbar.getByRole("button", { name: "Copy link to this artboard", exact: true }).click();
    await expect(selectionBar(page).getByRole("status").filter({ hasText: "Link copied" })).toBeVisible();
    const copied = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied ?? "");
    expect(copied).toContain("/canvas/");
    expect(copied).toContain("frame=orders");
    expect(copied).toContain("page=page-1");
    const download = toolbar.getByRole("button", { name: "Download PNG", exact: true });
    await expect(download).not.toHaveAttribute("aria-disabled", "true");
    await download.click();
    const downloadMenu = page.getByRole("menu", { name: "Download PNG" });
    await expect(downloadMenu.getByRole("menuitem", { name: "1x", exact: true })).toBeVisible();
    await expect(downloadMenu.getByRole("menuitem", { name: "2x", exact: true })).toBeVisible();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      downloadMenu.getByRole("menuitem", { name: "1x", exact: true }).click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.png$/);
    await toolbar.getByRole("button", { name: "Move to page", exact: true }).click();
    const moveMenu = page.getByRole("menu", { name: "Move to page" });
    await expect(moveMenu.getByRole("menuitemradio", { name: "Page 1", exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await moveMenu.getByRole("menuitemradio", { name: "Second page", exact: true }).click();
    await expect
      .poll(async () => (await sceneOf(page, id)).scene.frames.find((frame) => frame.id === "orders")?.page)
      .toBe("page-2");
  });

  test("Properties in the bar toggles the panel without moving the surface", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions properties", propertiesScene());
    await selectFrame(page, "Orders");
    const bar = selectionBar(page);
    const toolbar = barToolbar(page, "Actions for Orders");
    await expect(toolbar).toBeVisible();
    const transform = await page.locator(".canvas-surface").evaluate((node) => (node as HTMLElement).style.transform);
    const properties = toolbar.getByRole("button", { name: "Properties", exact: true });
    await expect(properties).toHaveAttribute("aria-pressed", "false");
    await properties.click();
    await expect(propertiesOf(page)).toBeVisible();
    await expect(propertiesOf(page).getByRole("heading", { level: 2 })).toHaveText("Orders");
    await expect(properties).toHaveAttribute("aria-pressed", "true");
    await expect(propertiesToggle(page)).toHaveAttribute("aria-pressed", "true");
    expect(await page.locator(".canvas-surface").evaluate((node) => (node as HTMLElement).style.transform)).toBe(
      transform,
    );
    await withinStage(page, bar);
    await properties.click();
    await expect(propertiesOf(page)).toHaveCount(0);
    await expect(properties).toHaveAttribute("aria-pressed", "false");
    expect(await page.locator(".canvas-surface").evaluate((node) => (node as HTMLElement).style.transform)).toBe(
      transform,
    );
  });

  test("notes, shapes and several items show their own bars", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = propertiesScene();
    scene.nodes.push({ id: "shape-1", type: "rect", x: 320, y: 520, w: 120, h: 80, fill: "#d4d4d4", page: "page-1" });
    await openReady(page, "Actions items", scene);
    const note = page.locator("[data-node-id='note-1']");
    const shape = page.locator("[data-node-id='shape-1']");
    await note.click();
    const noteToolbar = barToolbar(page, "Actions for Note “A review note”");
    await expect(noteToolbar).toBeVisible();
    for (const name of ["Bring to front", "Send to back", "Delete", "Properties"]) {
      await expect(noteToolbar.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await shape.click();
    const shapeToolbar = barToolbar(page, /^Actions for (Rectangle|Shape)/);
    await expect(shapeToolbar).toBeVisible();
    for (const name of ["Bring to front", "Send to back", "Delete", "Properties"]) {
      await expect(shapeToolbar.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await note.click({ modifiers: ["Shift"] });
    const several = barToolbar(page, /^Actions for 2 /);
    await expect(several).toBeVisible();
    await expect(several).toContainText("2");
    await expect(several.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
  });

  test("a reader sees only copy link, download and Properties on an artboard", async ({ page, browser }) => {
    test.slow();
    const scene = propertiesScene();
    const id = await newCanvas(page, "Actions reader", scene);
    await saveSceneRevision(page, id, scene);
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
    const reader = await context.newPage();
    try {
      await reader.goto(`${ORIGIN}/canvas/${id}`);
      await expect(reader.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      await selectFrame(reader, "Orders");
      const toolbar = barToolbar(reader, "Actions for Orders");
      await expect(toolbar).toBeVisible();
      const names = await toolbar
        .getByRole("button")
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("aria-label")).filter((name) => name !== null),
        );
      expect(names.sort()).toEqual(["Copy link to this artboard", "Download PNG", "Properties"]);
    } finally {
      await context.close().catch(() => {});
    }
  });

  test("an owner on an earlier version sees lock and move blocked with the reason", async ({ page }) => {
    test.slow();
    const scene = propertiesScene();
    const id = await newCanvas(page, "Actions old version", scene);
    const first = await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "orders" ? { ...frame, x: 12 } : frame)),
    });
    await saveSceneRevision(page, id, {
      ...scene,
      frames: scene.frames.map((frame) => (frame.id === "orders" ? { ...frame, x: 24 } : frame)),
    });
    const revisions = await revisionsOf(page, id);
    const olderNumber = revisions.find((revision) => revision.id === first.revisionId)?.revisionNumber;
    if (olderNumber === undefined) throw new Error("the saved revision is listed");
    await page.goto(`/canvas/${id}?revision=${first.revisionId}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await selectFrame(page, "Orders");
    const toolbar = barToolbar(page, "Actions for Orders");
    await expect(toolbar).toBeVisible();
    for (const name of ["Lock artboard", "Move to page"])
      await expect(toolbar.getByRole("button", { name, exact: true })).toHaveCount(0);
    await expect(toolbar.getByRole("button", { name: "Copy link to this artboard", exact: true })).toBeVisible();
  });

  test("the bar stays inside the stage near every edge and at every zoom with Properties open or closed", async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions placement", propertiesScene());
    await selectFrame(page, "Orders");
    const bar = selectionBar(page);
    const toolbar = barToolbar(page, "Actions for Orders");
    await expect(toolbar).toBeVisible();
    const chooseZoom = async (label: string) => {
      await page.getByRole("button", { name: /Zoom level/ }).click();
      await page
        .getByRole("menu", { name: "Zoom level" })
        .getByRole("menuitem", { name: new RegExp(`^${label}`) })
        .click();
    };
    for (const zoom of ["25%", "100%", "200%"]) {
      await chooseZoom(zoom);
      await expect(bar).toBeVisible();
      await withinStage(page, bar);
      const properties = toolbar.getByRole("button", { name: "Properties", exact: true });
      await properties.click();
      await expect(propertiesOf(page)).toBeVisible();
      await expect(bar).toBeVisible();
      await withinStage(page, bar);
      await properties.click();
      await expect(propertiesOf(page)).toHaveCount(0);
      await expect(bar).toBeVisible();
      await withinStage(page, bar);
    }
    await chooseZoom("100%");
    const stage = page.locator(".canvas-stage");
    const panTo = async (edge: "left" | "right" | "top" | "bottom") => {
      const stageBox = await stage.boundingBox();
      const frameBox = await page.locator(".canvas-frame[data-frame-id='orders']").boundingBox();
      if (stageBox === null || frameBox === null) throw new Error("the stage or frame has no box");
      let dx = 0;
      let dy = 0;
      if (edge === "left") dx = stageBox.x + 24 - frameBox.x;
      if (edge === "right") dx = stageBox.x + stageBox.width - 24 - (frameBox.x + frameBox.width);
      if (edge === "top") dy = stageBox.y + 24 - frameBox.y;
      if (edge === "bottom") dy = stageBox.y + stageBox.height - 24 - (frameBox.y + frameBox.height);
      await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
      await page.mouse.wheel(-dx, -dy);
      await page.waitForTimeout(250);
    };
    for (const edge of ["left", "right", "top", "bottom"] as const) {
      await panTo(edge);
      await expect(bar).toBeVisible();
      await withinStage(page, bar);
    }
    const properties = toolbar.getByRole("button", { name: "Properties", exact: true });
    await properties.click();
    await expect(propertiesOf(page)).toBeVisible();
    await panTo("right");
    await expect(bar).toBeVisible();
    await withinStage(page, bar);
    await properties.click();
  });

  test("the bar hides when the selection is off screen or being dragged and comes back", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions hide", propertiesScene());
    await selectFrame(page, "Orders");
    const bar = selectionBar(page);
    await expect(bar).toBeVisible();
    const stage = await page.locator(".canvas-stage").boundingBox();
    if (stage === null) throw new Error("the stage has no box");
    await page.mouse.move(stage.x + 30, stage.y + stage.height / 2);
    await page.mouse.wheel(0, 2500);
    await expect(bar).toBeHidden({ timeout: 5_000 });
    await page.mouse.wheel(0, -2500);
    await expect(bar).toBeVisible();
    const frame = page.locator(".canvas-frame[data-frame-id='orders']");
    const box = await frame.boundingBox();
    if (box === null) throw new Error("the frame has no box");
    const x = box.x + box.width / 2;
    const y = box.y + 8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 40, { steps: 6 });
    await expect(bar).toBeHidden({ timeout: 5_000 });
    await page.mouse.up();
    await expect(bar).toBeVisible();
  });

  test("focus stays on the bar or stage after Escape, Duplicate, Insert and Delete", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openReady(page, "Actions focus", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    const duplicate = toolbar.getByRole("button", { name: "Duplicate", exact: true });
    await duplicate.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(2);
    expect(await activeInBarOrStage(page)).toBe(true);
    expect(await duplicate.evaluate((node) => node === document.activeElement)).toBe(true);
    const insertTrigger = toolbar.getByRole("button", { name: "Insert", exact: true });
    await insertTrigger.click();
    const insertMenu = page.getByRole("menu", { name: "Insert" });
    await expect(insertMenu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(insertMenu).toHaveCount(0);
    await expect(insertTrigger).toBeFocused();
    await expect(toolbar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".canvas-stage")).toBeFocused();
    await expect(toolbar).toBeVisible();
    const before = await frameHtml(page, id, "orders");
    const insert = barToolbar(page, /^Actions for /).getByRole("button", { name: "Insert", exact: true });
    await insert.focus();
    await page.keyboard.press("Enter");
    const openInsert = page.getByRole("menu", { name: "Insert" });
    await expect(openInsert).toBeVisible();
    await openInsert.getByRole("menuitem", { name: "Text", exact: true }).click();
    await expect.poll(async () => await frameHtml(page, id, "orders")).not.toBe(before);
    await expect.poll(() => activeInBarOrStage(page)).toBe(true);
    const remove = barToolbar(page, /^Actions for /).getByRole("button", { name: "Delete", exact: true });
    await remove.focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => await frameHtml(page, id, "orders")).toContain("Orders");
    await expect(page.locator(".canvas-stage")).toBeFocused();
    expect(await activeInBarOrStage(page)).toBe(true);
  });

  test("Enter, Escape, Enter starts text editing again after focus returns to the stage", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await openReady(page, "Actions text focus", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    await page.locator(".canvas-stage").focus();
    await page.keyboard.press("Enter");
    const textToolbar = barToolbar(page, "Text editing");
    await expect(textToolbar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(textToolbar).toHaveCount(0);
    await expect(page.locator(".canvas-stage")).toBeFocused();
    await expect(toolbar).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(barToolbar(page, "Text editing")).toBeVisible();
  });

  test("Enter starts text editing and Enter on a focused bar button runs only that button", async ({ page }) => {
    test.slow();
    await page.setViewportSize({ width: 1440, height: 900 });
    const id = await openReady(page, "Actions enter", propertiesScene());
    const toolbar = await pickElement(page, "orders", "Orders", 60, 45, "h1");
    await page.locator(".canvas-stage").focus();
    await page.keyboard.press("Enter");
    const textToolbar = barToolbar(page, "Text editing");
    await expect(textToolbar).toBeVisible();
    await expect(textToolbar.getByRole("button", { name: "Done", exact: true })).toBeVisible();
    const colourButton = textToolbar.getByRole("button", { name: "Text colour", exact: true });
    await colourButton.click();
    await expect(page.getByRole("dialog", { name: "Text colour" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Text colour" })).toHaveCount(0);
    await expect(colourButton).toBeFocused();
    const linkButton = textToolbar.getByRole("button", { name: /^(Add link|Edit link)$/ });
    await linkButton.click();
    await expect(page.getByRole("dialog", { name: "Link" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Link URL" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Link" })).toHaveCount(0);
    await expect(linkButton).toBeFocused();
    await textToolbar.getByRole("button", { name: "Done", exact: true }).click();
    await expect(textToolbar).toHaveCount(0);
    await expect(page.locator(".canvas-stage")).toBeFocused();
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Duplicate", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await frameHtml(page, id, "orders")).split("<h1").length - 1).toBe(2);
    await expect(barToolbar(page, "Text editing")).toHaveCount(0);
  });

  test.describe("on touch", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("bars show everything at 44 px and the text toolbar fits with Done visible and More complete", async ({
      page,
    }) => {
      test.slow();
      const id = await newCanvas(page, "Actions touch", propertiesScene());
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      const tapSelect = async (name: string) => page.getByRole("button", { name: `Select ${name}`, exact: true }).tap();
      const sizes = async (toolbar: ReturnType<Page["getByRole"]>) =>
        toolbar.locator("button").evaluateAll((buttons) =>
          buttons.map((button) => {
            const box = button.getBoundingClientRect();
            return {
              name: button.getAttribute("aria-label") ?? button.textContent ?? "",
              width: box.width,
              height: box.height,
            };
          }),
        );
      const rowsFit = async (menu: ReturnType<Page["getByRole"]>) => {
        await expect(menu).toBeVisible();
        const rows = await menu
          .locator("[role^='menuitem']")
          .evaluateAll((items) =>
            items.map((item) => ({ name: item.textContent ?? "", height: (item as HTMLElement).offsetHeight })),
          );
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) expect(row.height, row.name).toBeGreaterThanOrEqual(44);
      };
      const openedRowsFit = async (toolbar: ReturnType<Page["getByRole"]>, name: string) => {
        const trigger = toolbar.getByRole("button", { name, exact: true });
        const menu = page.getByRole("menu", { name });
        await trigger.tap();
        await rowsFit(menu);
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(trigger).toBeFocused();
      };
      await tapSelect("Orders");
      await waitForPick(page, "orders");
      const artboardToolbar = barToolbar(page, "Actions for Orders");
      await expect(artboardToolbar).toBeVisible();
      await expect(artboardToolbar.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
      for (const box of await sizes(artboardToolbar)) {
        expect(box.width, box.name).toBeGreaterThanOrEqual(43.9);
        expect(box.height, box.name).toBeGreaterThanOrEqual(43.9);
      }
      await withinStage(page, selectionBar(page));
      for (const name of ["Move to page", "Download PNG"]) await openedRowsFit(artboardToolbar, name);
      const at = await elementSpot(page, "orders", 60, 45);
      await page.touchscreen.tap(at.x, at.y);
      const elementToolbar = barToolbar(page, INTERIOR_NAMES["h1"] ?? "");
      await expect(elementToolbar).toBeVisible();
      await expect(elementToolbar.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
      for (const box of await sizes(elementToolbar)) {
        expect(box.width, box.name).toBeGreaterThanOrEqual(43.9);
        expect(box.height, box.name).toBeGreaterThanOrEqual(43.9);
      }
      await withinStage(page, selectionBar(page));
      await openedRowsFit(elementToolbar, "Insert");
      await page.locator(".canvas-stage").focus();
      await page.keyboard.press("Enter");
      const textToolbar = barToolbar(page, "Text editing");
      await expect(page.locator("[data-text-bar='editing']")).toBeVisible();
      const done = textToolbar.getByRole("button", { name: "Done", exact: true });
      await expect(done).toBeVisible();
      expect((await done.textContent())?.trim() ?? "").toBe("");
      for (const box of await sizes(textToolbar)) {
        expect(box.width, box.name).toBeGreaterThanOrEqual(43.9);
        expect(box.height, box.name).toBeGreaterThanOrEqual(43.9);
      }
      await withinStage(page, textToolbar);
      const more = textToolbar.getByRole("button", { name: "More", exact: true });
      await expect(more).toBeVisible();
      const visible = await textToolbar
        .locator("button")
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute("aria-label") ?? "").filter((name) => name !== ""),
        );
      expect(visible).toEqual(["Text style", "Bold", "Italic", "Text colour", "More", "Done"]);
      await openedRowsFit(textToolbar, "Text style");
      await more.tap();
      const moreMenu = page.getByRole("menu", { name: "More" });
      await rowsFit(moreMenu);
      const leadingIcons = await moreMenu
        .locator(":scope > [role^='menuitem']")
        .evaluateAll((items) => items.map((item) => item.firstElementChild?.tagName.toLowerCase() === "svg"));
      expect(new Set(leadingIcons).size).toBe(1);
      await expect(moreMenu.getByRole("menuitemcheckbox", { name: "Underline", exact: true })).toBeVisible();
      await expect(moreMenu.getByRole("menuitemcheckbox", { name: "Strikethrough", exact: true })).toBeVisible();
      const linkItem = moreMenu.getByRole("menuitem", { name: "Add link", exact: true });
      await expect(linkItem).toBeVisible();
      await linkItem.tap();
      await expect(page.getByRole("dialog", { name: "Link" })).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Link URL" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Link" })).toHaveCount(0);
      await expect(more).toBeFocused();
      await more.tap();
      await expect(moreMenu).toBeVisible();
      const alignment = moreMenu.getByRole("menuitem", { name: "Alignment", exact: true });
      await expect(alignment).toBeVisible();
      await alignment.hover();
      const alignmentMenu = page.getByRole("menu", { name: "Alignment" });
      await rowsFit(alignmentMenu);
      for (const name of ["Align left", "Align centre", "Align right", "Justify"]) {
        await expect(alignmentMenu.getByRole("menuitemradio", { name, exact: true })).toBeVisible();
      }
      await page.keyboard.press("Escape");
      const lists = moreMenu.getByRole("menuitem", { name: "Lists", exact: true });
      await expect(lists).toBeVisible();
      await lists.hover();
      const listsMenu = page.getByRole("menu", { name: "Lists" });
      await rowsFit(listsMenu);
      for (const name of ["Bulleted list", "Numbered list"]) {
        await expect(listsMenu.getByRole("menuitemradio", { name, exact: true })).toBeVisible();
      }
    });
  });
});

test.describe("canvas with touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the sheet follows a second tapped artboard over a canvas that never resizes", async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
    const id = await newCanvas(page, "Properties touch", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    const panel = propertiesOf(page);
    const toggle = propertiesToggle(page);
    const place = await canvasPlace(page);
    const tap = async (frame: string) => {
      const name = frame === "orders" ? "Orders" : "Checkout";
      await page.getByRole("button", { name: `Select ${name}`, exact: true }).tap();
      await expect(page.locator(`[data-frame-id='${frame}']`)).toHaveAttribute("data-artboard-selected", "true");
    };
    await tap("orders");
    await expect(panel).toHaveCount(0);
    await toggle.tap();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders");
    expect(await canvasPlace(page)).toEqual(place);
    await expect.poll(async () => Math.abs(((await panel.boundingBox())?.y ?? 0) - 844 * 0.45)).toBeLessThan(2);
    const sheet = await panel.boundingBox();
    const corner = await page.getByRole("toolbar", { name: "Properties" }).boundingBox();
    const button = await toggle.boundingBox();
    const close = await panel.getByRole("button", { name: "Close" }).boundingBox();
    if (sheet === null || corner === null || button === null || close === null) throw new Error("the sheet has no box");
    expect([390 - corner.x - corner.width, corner.y - 52].map(Math.round)).toEqual([12, 12]);
    expect(corner.y + corner.height).toBeLessThanOrEqual(sheet.y);
    for (const target of [button, close]) {
      expect(target.width).toBeGreaterThanOrEqual(44);
      expect(target.height).toBeGreaterThanOrEqual(44);
    }
    const small = () =>
      panel.evaluate((node) =>
        [...node.querySelectorAll("button, input, select, textarea")]
          .map((entry) => {
            const { width, height } = entry.getBoundingClientRect();
            return { name: entry.getAttribute("aria-label") ?? entry.textContent, width, height };
          })
          .filter((entry) => entry.width < 43.9 || entry.height < 43.9),
      );
    expect(await small()).toEqual([]);
    await tap("checkout");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout");
    await panel.getByRole("button", { name: "Close" }).tap();
    const inside = await elementSpot(page, "checkout", 100, 150);
    await page.touchscreen.tap(inside.x, inside.y);
    await toggle.tap();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout button");
    await expect(panel.getByRole("textbox", { name: "W", exact: true })).toBeVisible();
    expect(await small()).toEqual([]);
    const fill = panel.getByRole("button", { name: "Add fill" });
    if ((await fill.count()) > 0) await fill.tap();
    const fillButton = panel.getByRole("button", { name: "Fill", exact: true });
    await fillButton.scrollIntoViewIfNeeded();
    await fillButton.tap();
    const swatches = page.getByRole("group", { name: "Swatches" }).getByRole("button");
    await expect(swatches.first()).toBeVisible();
    await expect
      .poll(async () => Math.round((await swatches.first().boundingBox())?.width ?? 0))
      .toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Escape");
    await expect(swatches).toHaveCount(0);
    expect(await small()).toEqual([]);
    await tap("checkout");
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout");
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Checkout");
    await page.setViewportSize({ width: 390, height: 844 });
    await panel.getByRole("button", { name: "Close" }).tap();
    await expect(panel).toHaveCount(0);
    await tap("orders");
    await expect(panel).toHaveCount(0);
  });

  test("a tapped element edits its width in the bottom sheet", async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
    const id = await newCanvas(page, "Properties touch edit", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await page.getByRole("button", { name: "Select Orders", exact: true }).tap();
    const at = await elementSpot(page, "orders", 60, 100);
    await page.touchscreen.tap(at.x, at.y);
    const panel = propertiesOf(page);
    await expect(panel).toHaveCount(0);
    await propertiesToggle(page).tap();
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders text");
    await expect.poll(async () => Math.abs(((await panel.boundingBox())?.y ?? 0) - 844 * 0.45)).toBeLessThan(2);
    const width = panel.getByRole("textbox", { name: "W", exact: true });
    await expect(width).toHaveValue("300");
    await width.tap();
    await width.fill("280");
    await width.press("Enter");
    await expect(width).toHaveValue("280");
    await expect.poll(() => frameHtmlOf(page, id, "orders")).toMatch(/<p[^>]*width: ?280px/);
    await expect(page.frameLocator("iframe[title='Artboard Orders']").locator("p")).toHaveCSS("width", "280px");
    await panel.getByRole("button", { name: "Close" }).tap();
    await expect(panel).toHaveCount(0);
  });

  test("a narrow canvas gives the layer tree 44px targets, tap selection and a wrapped selected name", async ({
    page,
  }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
    const id = await newCanvas(page, "Layers touch", layersScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    await page.getByRole("button", { name: "Pages and layers", exact: true }).tap();
    const tree = elementLayersTree(page);
    await expect(tree).toBeVisible();
    await expect(tree.getByRole("treeitem").first()).toHaveAttribute("aria-label", "Orders");
    const section = tree.getByRole("treeitem", { name: "Column Recent purchases this week", exact: true });
    await section.locator(".canvas-interior-toggle").tap();
    await expect(section).toHaveAttribute("aria-expanded", "true");
    const longRow = tree.getByRole("treeitem", {
      name: "Text A very long heading name that should wrap instead of being cut on touch",
      exact: true,
    });
    await expect(longRow).toBeVisible();
    const metrics = await tree.evaluate((node) => ({
      items: Array.from(node.querySelectorAll('[role="treeitem"]')).map((entry) => {
        const rect = entry.getBoundingClientRect();
        return [rect.width, rect.height];
      }),
      rows: Array.from(node.querySelectorAll('[role="treeitem"] .canvas-interior-row')).map((entry) => {
        const rect = entry.getBoundingClientRect();
        return [rect.width, rect.height];
      }),
      toggles: Array.from(
        node.querySelectorAll('[role="treeitem"] .canvas-interior-toggle:not(.canvas-interior-toggle-empty)'),
      ).map((entry) => {
        const rect = entry.getBoundingClientRect();
        return [rect.width, rect.height];
      }),
    }));
    expect(metrics.items.length).toBeGreaterThan(0);
    expect(metrics.rows.length).toBeGreaterThan(0);
    expect(metrics.toggles.length).toBeGreaterThan(0);
    for (const [width, height] of metrics.items) {
      expect.soft(width).toBeGreaterThan(0);
      expect.soft(height).toBeCloseTo(44, 1);
    }
    for (const [width, height] of metrics.rows) {
      expect.soft(width).toBeGreaterThan(0);
      expect.soft(height).toBeCloseTo(44, 1);
    }
    for (const [width, height] of metrics.toggles) {
      expect.soft(width).toBeCloseTo(44, 1);
      expect.soft(height).toBeCloseTo(44, 1);
    }
    const ordersRow = tree.getByRole("treeitem", { name: "Orders", exact: true });
    await tree.evaluate((node) => {
      (node as HTMLElement).scrollTop = 0;
    });
    await ordersRow.tap();
    await expect(ordersRow).toHaveAttribute("aria-selected", "true");
    expect(await tree.evaluate((node) => (node as HTMLElement).scrollTop)).toBe(0);
    await tree.evaluate((node) => {
      const entry = node as HTMLElement;
      entry.scrollTop = entry.scrollHeight;
    });
    expect(await tree.evaluate((node) => (node as HTMLElement).scrollTop)).toBeGreaterThan(0);
    await longRow.tap();
    await expect(longRow).toHaveAttribute("aria-selected", "true");
    await expect
      .poll(async () =>
        tree.evaluate((node) => {
          const selected = node.querySelector('[role="treeitem"][aria-selected="true"]');
          if (!(selected instanceof HTMLElement)) return false;
          const rowRect = selected.getBoundingClientRect();
          const treeRect = node.getBoundingClientRect();
          return rowRect.top >= treeRect.top - 0.5 && rowRect.bottom <= treeRect.bottom + 0.5;
        }),
      )
      .toBe(true);
    const longId = await longRow.getAttribute("data-node-id");
    await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-element", longId ?? "");
    await expect(propertiesOf(page)).toHaveCount(0);
    const name = await longRow.locator(".canvas-interior-name").evaluate((node) => {
      const entry = node as HTMLElement;
      const style = getComputedStyle(entry);
      const rect = entry.getBoundingClientRect();
      return {
        whiteSpace: style.whiteSpace,
        overflow: style.overflow,
        textOverflow: style.textOverflow,
        scrollWidth: entry.scrollWidth,
        clientWidth: entry.clientWidth,
        height: rect.height,
        text: entry.textContent,
      };
    });
    expect(name.whiteSpace).toBe("normal");
    expect(name.overflow).toBe("visible");
    expect(name.textOverflow).toBe("clip");
    expect(name.height).toBeGreaterThan(20);
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth + 1);
    expect(name.text).toBe("A very long heading name that should wrap instead of being cut on touch");
  });
});

type PanelControlSize = { readonly name: string; readonly height: number };

const panelControlSizes = (panel: Locator): Promise<readonly PanelControlSize[]> =>
  panel.evaluate((node) =>
    [...node.querySelectorAll("button, input, select, textarea")].flatMap((entry) => {
      const rect = entry.getBoundingClientRect();
      const style = getComputedStyle(entry);
      if (rect.width === 0 || rect.height === 0 || style.visibility === "hidden") return [];
      return [
        {
          name: entry.getAttribute("aria-label") ?? entry.textContent?.trim() ?? entry.tagName,
          height: rect.height,
        },
      ];
    }),
  );

const expectPanelAtLeast = (controls: readonly PanelControlSize[], height: number): void => {
  expect(controls.length).toBeGreaterThan(0);
  for (const control of controls) {
    expect(control.height, control.name).toBeGreaterThanOrEqual(height);
  }
};

test.describe("Properties sheet boundary on touch", () => {
  test.use({ viewport: { width: 680, height: 900 }, hasTouch: true });

  for (const width of [680, 681, 682]) {
    const sheet = width <= 681;
    test(`Properties ${sheet ? "uses the bottom sheet" : "stays a side panel"} at ${width}px`, async ({ page }) => {
      if ((await readSession(page)) === null) await writeSession(page, await signIn());
      await page.setViewportSize({ width, height: 900 });
      const id = await newCanvas(page, `Properties boundary ${width}`, propertiesScene());
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
      await page.getByRole("button", { name: "Select Orders", exact: true }).tap();
      const spot = await elementSpot(page, "orders", 60, 45);
      await page.touchscreen.tap(spot.x, spot.y);
      await expect(page.getByRole("button", { name: "Element actions for h1", exact: true })).toBeVisible();
      if ((await propertiesOf(page).count()) === 0) await propertiesToggle(page).tap();
      const panel = propertiesOf(page);
      await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Orders title");
      if (sheet) {
        await expect.poll(async () => Math.abs(((await panel.boundingBox())?.y ?? 0) - 900 * 0.45)).toBeLessThan(2);
      } else {
        await expect.poll(async () => Math.round((await panel.boundingBox())?.y ?? 0)).toBe(124);
      }
      const box = await panel.boundingBox();
      if (box === null) throw new Error("the Properties panel has no box");
      if (sheet) {
        expect(Math.round(box.x)).toBe(0);
        expect(Math.round(box.width)).toBe(width);
        expect(Math.abs(box.y - 900 * 0.45)).toBeLessThan(2.5);
        expect(Math.abs(box.y + box.height - 900)).toBeLessThan(2.5);
      } else {
        expect(Math.round(box.x)).toBe(width - 16 - 320);
        expect(Math.round(box.y)).toBe(124);
        expect(Math.round(box.width)).toBe(320);
      }
      const controls = await panelControlSizes(panel);
      if (sheet) {
        expectPanelAtLeast(controls, 43.9);
      } else {
        expect(controls.length).toBeGreaterThan(0);
        expect(Math.min(...controls.map((control) => control.height))).toBeLessThan(44);
        const close = await panel.getByRole("button", { name: "Close", exact: true }).boundingBox();
        if (close === null) throw new Error("the Close button has no box");
        expect(Math.round(close.height)).toBe(36);
      }
      const scroller = panel.locator(":scope > div.overflow-y-auto");
      const surface = page.locator(".canvas-surface");
      const transform = await surface.getAttribute("style");
      expect(await scroller.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
      const scrollerBox = await scroller.boundingBox();
      if (scrollerBox === null) throw new Error("the Properties body has no box");
      await page.mouse.move(scrollerBox.x + scrollerBox.width / 2, scrollerBox.y + scrollerBox.height / 2);
      await page.mouse.wheel(0, 400);
      await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
      await page.waitForTimeout(200);
      expect(await surface.getAttribute("style")).toBe(transform);
    });
  }

  test("a rectangle uses the Properties bottom sheet at 681px", async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
    await page.setViewportSize({ width: 681, height: 900 });
    const id = await newCanvas(page, "Properties rectangle 681", elementPropertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
    const at = await elementSpot(page, "native", 320, 320);
    await page.touchscreen.tap(at.x, at.y);
    await page.locator("[data-node-id='card']").tap();
    if ((await propertiesOf(page).count()) === 0) await propertiesToggle(page).tap();
    const panel = propertiesOf(page);
    await expect(panel.getByRole("heading", { level: 2 })).toHaveText("Rectangle");
    await expect(panel.getByRole("textbox", { name: "Radius", exact: true })).toBeVisible();
    await expect.poll(async () => Math.abs(((await panel.boundingBox())?.y ?? 0) - 900 * 0.45)).toBeLessThan(2);
    const box = await panel.boundingBox();
    if (box === null) throw new Error("the Properties panel has no box");
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(681);
    expect(Math.abs(box.y - 900 * 0.45)).toBeLessThan(2.5);
    expect(Math.abs(box.y + box.height - 900)).toBeLessThan(2.5);
    expectPanelAtLeast(await panelControlSizes(panel), 43.9);
  });

  test("Comments keeps its narrow panel layout at 681px as before", async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
    await page.setViewportSize({ width: 681, height: 900 });
    const id = await newCanvas(page, "Comments boundary 681", propertiesScene());
    await page.goto(`/canvas/${id}`);
    await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(2);
    await page.getByRole("button", { name: "Comments", exact: true }).tap();
    const panel = page.locator("aside[aria-label='Comments']");
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    if (box === null) throw new Error("the Comments panel has no box");
    expect(Math.round(box.x)).toBe(681 - 320);
    expect(Math.round(box.y)).toBe(52);
    expect(Math.round(box.width)).toBe(320);
    expect(Math.abs(box.y + box.height - 900)).toBeLessThan(2.5);
    const close = await panel.getByRole("button", { name: "Close", exact: true }).boundingBox();
    if (close === null) throw new Error("the Comments Close button has no box");
    expect(Math.round(close.height)).toBe(36);
  });
});

type LayerTreeMetric = { readonly width: number; readonly height: number };
type LayerTreeRowMetric = LayerTreeMetric & { readonly selected: boolean };
type SelectedNameMetrics = {
  readonly whiteSpace: string;
  readonly overflow: string;
  readonly textOverflow: string;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly height: number;
  readonly text: string | null;
};

const layerTreeMetrics = (
  tree: Locator,
): Promise<{
  readonly items: readonly LayerTreeMetric[];
  readonly rows: readonly LayerTreeRowMetric[];
  readonly toggles: readonly LayerTreeMetric[];
}> =>
  tree.evaluate((node) => {
    const sizeOf = (entry: Element): LayerTreeMetric => {
      const rect = entry.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    return {
      items: Array.from(node.querySelectorAll('[role="treeitem"]')).map(sizeOf),
      rows: Array.from(node.querySelectorAll('[role="treeitem"] .canvas-interior-row')).map((entry) => ({
        ...sizeOf(entry),
        selected: entry.closest('[role="treeitem"]')?.getAttribute("aria-selected") === "true",
      })),
      toggles: Array.from(
        node.querySelectorAll('[role="treeitem"] .canvas-interior-toggle:not(.canvas-interior-toggle-empty)'),
      ).map(sizeOf),
    };
  });

const selectedNameOf = (row: Locator): Promise<SelectedNameMetrics> =>
  row.locator(".canvas-interior-name").evaluate((node) => {
    const entry = node as HTMLElement;
    const style = getComputedStyle(entry);
    const rect = entry.getBoundingClientRect();
    return {
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow,
      scrollWidth: entry.scrollWidth,
      clientWidth: entry.clientWidth,
      height: rect.height,
      text: entry.textContent,
    };
  });

const selectedRowInsideTree = (tree: Locator): Promise<boolean> =>
  tree.evaluate((node) => {
    const selected = node.querySelector('[role="treeitem"][aria-selected="true"]');
    if (!(selected instanceof HTMLElement)) return false;
    const rowRect = selected.getBoundingClientRect();
    const treeRect = node.getBoundingClientRect();
    return (
      rowRect.top >= treeRect.top - 0.5 &&
      rowRect.bottom <= treeRect.bottom + 0.5 &&
      rowRect.left >= treeRect.left - 0.5 &&
      rowRect.right <= treeRect.right + 0.5
    );
  });

const assertSelectedName = (name: SelectedNameMetrics, narrow: boolean, coarse: boolean, expected: string): void => {
  expect(name.text).toBe(expected);
  if (narrow || coarse) {
    expect(name.whiteSpace).toBe("normal");
    expect(name.overflow).toBe("visible");
    expect(name.textOverflow).toBe("clip");
    expect(name.height).toBeGreaterThan(20);
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth + 1);
  } else {
    expect(name.whiteSpace).toBe("nowrap");
    expect(name.overflow).toBe("hidden");
    expect(name.textOverflow).toBe("ellipsis");
    expect(name.height).toBeLessThanOrEqual(20);
    expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
  }
};

const activate = async (target: Locator, coarse: boolean): Promise<void> => {
  if (coarse) await target.tap();
  else await target.click();
};

const stageWidthOf = (page: Page): Promise<number> =>
  page.locator(".canvas-stage").evaluate((node) => node.getBoundingClientRect().width);

const commentsPanel = (page: Page) => page.locator("aside[aria-label='Comments']");

const commentsPanelWidthOf = async (page: Page): Promise<number> => {
  await expect(commentsPanel(page)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stage = document.querySelector(".canvas-stage");
        return stage === null ? 0 : window.innerWidth - stage.getBoundingClientRect().width;
      }),
    )
    .toBeGreaterThan(0);
  return page.evaluate(() => {
    const stage = document.querySelector(".canvas-stage");
    if (stage === null) throw new Error("the canvas stage is missing");
    return window.innerWidth - stage.getBoundingClientRect().width;
  });
};

const prepareCommentsWindow = async (page: Page, coarse: boolean, canvasWidth: number): Promise<number> => {
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  const panelWidth = await commentsPanelWidthOf(page);
  await activate(panel.getByRole("button", { name: "Close", exact: true }), coarse);
  await expect(panel).toHaveCount(0);
  const windowWidth = panelWidth + canvasWidth;
  await page.setViewportSize({ width: windowWidth, height: 900 });
  await expect.poll(() => stageWidthOf(page)).toBe(windowWidth);
  expect(await page.evaluate(() => window.innerWidth)).toBe(windowWidth);
  return windowWidth;
};

const assertLayerTreeLayout = async (page: Page, tree: Locator, width: number, coarse: boolean): Promise<void> => {
  const narrow = width <= 681;
  const stage = page.locator(".canvas-stage");
  await expect(stage).toHaveCount(1);
  expect(await stage.evaluate((node) => node.getBoundingClientRect().width)).toBe(width);
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(coarse);
  const section = tree.getByRole("treeitem", { name: "Column Recent purchases this week", exact: true });
  const sectionToggle = section.locator(".canvas-interior-toggle");
  if (coarse) await sectionToggle.tap();
  else await sectionToggle.click();
  await expect(section).toHaveAttribute("aria-expanded", "true");
  const longRow = tree.getByRole("treeitem", { name: `Text ${LONG_LAYER_NAME}`, exact: true });
  await expect(longRow).toBeVisible();
  await expect(longRow).toHaveAttribute("aria-selected", "false");
  const metrics = await layerTreeMetrics(tree);
  expect(metrics.items.length).toBeGreaterThan(0);
  expect(metrics.rows.length).toBeGreaterThan(0);
  expect(metrics.toggles.length).toBeGreaterThan(0);
  for (const item of metrics.items) {
    expect.soft(item.width).toBeGreaterThan(0);
    expect.soft(item.height).toBeCloseTo(narrow ? 44 : 26, 1);
  }
  for (const row of metrics.rows) {
    expect.soft(row.width).toBeGreaterThan(0);
    expect.soft(row.height).toBeCloseTo(narrow ? 44 : 26, 1);
  }
  for (const toggle of metrics.toggles) {
    expect.soft(toggle.width).toBeCloseTo(narrow ? 44 : 16, 1);
    expect.soft(toggle.height).toBeCloseTo(narrow ? 44 : 26, 1);
  }
  if (coarse) await longRow.tap();
  else await longRow.click();
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  const longId = await longRow.getAttribute("data-node-id");
  if (longId === null) throw new Error("the long layer row has no node id");
  await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-element", longId);
  await expect(propertiesOf(page)).toHaveCount(0);
  await expect.poll(() => selectedRowInsideTree(tree)).toBe(true);
  assertSelectedName(await selectedNameOf(longRow), narrow, coarse, LONG_LAYER_NAME);
  const branch = tree.getByRole("treeitem", { name: "Row Juniper desk lamp", exact: true });
  const branchToggle = branch.locator(".canvas-interior-toggle");
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  if (coarse) await branchToggle.tap();
  else await branchToggle.click();
  await expect(branch).toHaveAttribute("aria-expanded", "true");
  await expect(tree.getByRole("treeitem", { name: "Text Juniper desk lamp", exact: true })).toBeVisible();
  await expect(branch).toHaveAttribute("aria-selected", "false");
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-element", longId);
  await expect(propertiesOf(page)).toHaveCount(0);
  if (coarse) await branchToggle.tap();
  else await branchToggle.click();
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  await expect(tree.getByRole("treeitem", { name: "Text Juniper desk lamp", exact: true })).toHaveCount(0);
  await expect(branch).toHaveAttribute("aria-selected", "false");
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-element", longId);
  await expect(propertiesOf(page)).toHaveCount(0);
};

const runLayerTreeTableCase = async (
  page: Page,
  width: number,
  coarse: boolean,
  commentsOpen: boolean,
): Promise<void> => {
  const id = await newCanvas(
    page,
    `Layers ${width} ${coarse ? "coarse" : "fine"}${commentsOpen ? " comments" : ""}`,
    layersScene(),
  );
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  await expect(page.locator("[data-artifact-frame]")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  if (commentsOpen) {
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    const panel = commentsPanel(page);
    await expect(panel).toBeVisible();
    const panelWidth = await commentsPanelWidthOf(page);
    await page.setViewportSize({ width: panelWidth + width, height: 900 });
    await expect(panel).toBeVisible();
    await expect.poll(() => stageWidthOf(page)).toBe(width);
  }
  await assertLayerTreeLayout(page, tree, width, coarse);
};

type OpenCloseState = {
  readonly page: Page;
  readonly tree: Locator;
  readonly windowWidth: number;
  readonly canvasWidth: number;
  readonly coarse: boolean;
  readonly selectedId: string;
  readonly expandedIds: readonly string[];
  readonly count: string;
  readonly longName?: string;
  readonly revealedShort?: boolean;
};

const assertOpenCloseState = async ({
  page,
  tree,
  windowWidth,
  canvasWidth,
  coarse,
  selectedId,
  expandedIds,
  count,
  longName,
  revealedShort = false,
}: OpenCloseState): Promise<void> => {
  const narrow = canvasWidth <= 681;
  const rowHeight = narrow ? 44 : 26;
  const toggleWidth = narrow ? 44 : 16;
  expect(await page.evaluate(() => window.innerWidth)).toBe(windowWidth);
  await expect.poll(() => stageWidthOf(page)).toBe(canvasWidth);
  await expect
    .poll(async () => {
      const metrics = await layerTreeMetrics(tree);
      return metrics.rows[0]?.height ?? 0;
    })
    .toBeCloseTo(rowHeight, 1);
  const metrics = await layerTreeMetrics(tree);
  expect(metrics.rows.length).toBeGreaterThan(0);
  expect(metrics.toggles.length).toBeGreaterThan(0);
  const selected = tree.locator('[role="treeitem"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  await expect(selected).toHaveAttribute("data-node-id", selectedId);
  for (const row of metrics.rows) {
    expect.soft(row.width).toBeGreaterThan(0);
    if (row.selected) {
      if (narrow) expect.soft(row.height).toBeGreaterThanOrEqual(43.5);
      else if (coarse && longName !== undefined) expect.soft(row.height).toBeGreaterThanOrEqual(25.5);
      else expect.soft(row.height).toBeCloseTo(26, 1);
    } else {
      expect.soft(row.height).toBeCloseTo(narrow ? 44 : 26, 1);
    }
  }
  for (const toggle of metrics.toggles) {
    expect.soft(toggle.width).toBeCloseTo(toggleWidth, 1);
    expect.soft(toggle.height).toBeCloseTo(rowHeight, 1);
  }
  if (longName !== undefined) assertSelectedName(await selectedNameOf(selected), narrow, coarse, longName);
  await expect.poll(() => selectedRowInsideTree(tree)).toBe(true);
  if (revealedShort) {
    await expect.poll(async () => await tree.evaluate((node) => (node as HTMLElement).scrollTop)).toBeGreaterThan(0);
  }
  await expect(page.locator(".canvas-interior-outline")).toHaveAttribute("data-interior-element", selectedId);
  await expect(propertiesOf(page)).toHaveCount(0);
  const nowExpanded = await tree.evaluate((node) =>
    Array.from(node.querySelectorAll('[role="treeitem"][aria-expanded="true"]')).map(
      (entry) => entry.getAttribute("data-node-id") ?? "",
    ),
  );
  expect(nowExpanded).toEqual(expandedIds);
  await expect(layerCount(page)).toHaveText(count);
};

const expandedIdsOf = (tree: Locator): Promise<string[]> =>
  tree.evaluate((node) =>
    Array.from(node.querySelectorAll('[role="treeitem"][aria-expanded="true"]')).map(
      (entry) => entry.getAttribute("data-node-id") ?? "",
    ),
  );

const runOpenCloseCase = async (page: Page, coarse: boolean, targetCanvasWidth: number): Promise<void> => {
  const id = await newCanvas(
    page,
    `Layers open close ${targetCanvasWidth} ${coarse ? "coarse" : "fine"}`,
    layersScene(),
  );
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  const windowWidth = await prepareCommentsWindow(page, coarse, targetCanvasWidth);
  const section = tree.getByRole("treeitem", { name: "Column Recent purchases this week", exact: true });
  await activate(section.locator(".canvas-interior-toggle"), coarse);
  await expect(section).toHaveAttribute("aria-expanded", "true");
  const branch = tree.getByRole("treeitem", { name: "Row Juniper desk lamp", exact: true });
  await activate(branch.locator(".canvas-interior-toggle"), coarse);
  await expect(branch).toHaveAttribute("aria-expanded", "true");
  const longRow = tree.getByRole("treeitem", { name: `Text ${LONG_LAYER_NAME}`, exact: true });
  await expect(longRow).toBeVisible();
  await activate(longRow, coarse);
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  const selectedId = await longRow.getAttribute("data-node-id");
  if (selectedId === null) throw new Error("the long layer row has no node id");
  const count = (await layerCount(page).textContent()) ?? "";
  expect(count).toMatch(/^\d+\/\d+$/);
  const expandedIds = await expandedIdsOf(tree);
  expect(expandedIds.length).toBeGreaterThanOrEqual(2);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
    longName: LONG_LAYER_NAME,
  });
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: targetCanvasWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
    longName: LONG_LAYER_NAME,
  });
  await activate(panel.getByRole("button", { name: "Close", exact: true }), coarse);
  await expect(panel).toHaveCount(0);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
    longName: LONG_LAYER_NAME,
  });
};

const runScrollRevealCase = async (page: Page, coarse: boolean): Promise<void> => {
  const id = await newCanvas(
    page,
    `Layers scroll reveal ${coarse ? "coarse" : "fine"}`,
    layersSceneOf(SCROLL_LAYERS_HTML),
  );
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  const windowWidth = await prepareCommentsWindow(page, coarse, 681);
  const shortRow = tree.getByRole("treeitem", { name: "Text Short 10", exact: true });
  await expect(shortRow).toBeVisible();
  await activate(shortRow, coarse);
  await expect(shortRow).toHaveAttribute("aria-selected", "true");
  const selectedId = await shortRow.getAttribute("data-node-id");
  if (selectedId === null) throw new Error("the short layer row has no node id");
  const count = (await layerCount(page).textContent()) ?? "";
  expect(count).toMatch(/^\d+\/\d+$/);
  const expandedIds = await expandedIdsOf(tree);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
  });
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: 681,
    coarse,
    selectedId,
    expandedIds,
    count,
    revealedShort: true,
  });
  await activate(panel.getByRole("button", { name: "Close", exact: true }), coarse);
  await expect(panel).toHaveCount(0);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
  });
};

const treeLayoutStable = (tree: Locator, expectedRowHeight = 44): Promise<boolean> =>
  tree.evaluate(async (node, expected) => {
    const measure = () => {
      const row = node.querySelector('[role="treeitem"] .canvas-interior-row');
      return {
        height: node.scrollHeight,
        rowHeight: row?.getBoundingClientRect().height ?? 0,
      };
    };
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const first = measure();
    await frame();
    const second = measure();
    await frame();
    const third = measure();
    return (
      first.height === second.height &&
      second.height === third.height &&
      third.rowHeight >= expected - 0.5 &&
      third.rowHeight <= expected + 0.5
    );
  }, expectedRowHeight);

const runReducedMotionRevealCase = async (page: Page): Promise<void> => {
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
  const id = await newCanvas(page, "Layers reduced motion reveal", layersScene());
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-panel", "true");
  const panelWidth = await expect
    .poll(async () =>
      page.evaluate(() => {
        const stage = document.querySelector(".canvas-stage");
        return stage === null ? 0 : window.innerWidth - stage.getBoundingClientRect().width;
      }),
    )
    .toBeGreaterThan(0)
    .then(async () =>
      page.evaluate(() => {
        const stage = document.querySelector(".canvas-stage");
        if (stage === null) throw new Error("the canvas stage is missing");
        return window.innerWidth - stage.getBoundingClientRect().width;
      }),
    );
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toHaveCount(0);
  const windowWidth = panelWidth + 681;
  await page.setViewportSize({ width: windowWidth, height: 900 });
  await expect.poll(() => stageWidthOf(page)).toBe(windowWidth);
  expect(await page.evaluate(() => window.innerWidth)).toBe(windowWidth);
  await expandOrdersRows(tree);
  const expandedIds = await expandedIdsOf(tree);
  expect(expandedIds).toHaveLength(5);
  const longRow = tree.getByRole("treeitem", { name: `Text ${LONG_LAYER_NAME}`, exact: true });
  await longRow.click();
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => selectedRowInsideTree(tree)).toBe(true);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  const commentsOpen = commentsPanel(page);
  await expect(commentsOpen).toBeVisible();
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-panel", "true");
  await expect.poll(() => stageWidthOf(page)).toBe(681);
  await expect.poll(() => treeLayoutStable(tree)).toBe(true);
  expect(await selectedRowInsideTree(tree)).toBe(true);
  await expect(longRow).toHaveAttribute("aria-selected", "true");
};

const assertLayerMediaQueries = async (page: Page, coarse: boolean, reduced: boolean): Promise<void> => {
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(coarse);
  expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(coarse);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(reduced);
};

const openLayersTree = async (page: Page, title: string, scene: SceneShape = layersScene()): Promise<Locator> => {
  const id = await newCanvas(page, title, scene);
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  return openOrdersLayers(page);
};

const selectLongRow = async (
  page: Page,
  tree: Locator,
  coarse: boolean,
): Promise<{ readonly selectedId: string; readonly count: string; readonly expandedIds: readonly string[] }> => {
  await expandOrdersRows(tree);
  const expandedIds = await expandedIdsOf(tree);
  expect(expandedIds).toHaveLength(5);
  const longRow = tree.getByRole("treeitem", { name: `Text ${LONG_LAYER_NAME}`, exact: true });
  await activate(longRow, coarse);
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  const selectedId = await longRow.getAttribute("data-node-id");
  if (selectedId === null) throw new Error("the long layer row has no node id");
  const count = (await layerCount(page).textContent()) ?? "";
  expect(count).toMatch(/^\d+\/\d+$/);
  return { selectedId, count, expandedIds };
};

const assertTreeStep = async (tree: Locator, expectedRowHeight: number): Promise<void> => {
  await expect.poll(() => treeLayoutStable(tree, expectedRowHeight)).toBe(true);
};

const runCommentsMotionCase = async (
  page: Page,
  canvasWidth: number,
  coarse: boolean,
  reduced: boolean,
): Promise<void> => {
  const tree = await openLayersTree(
    page,
    `Layers motion ${canvasWidth} ${coarse ? "coarse" : "fine"} ${reduced ? "reduced" : "normal"}`,
  );
  const windowWidth = await prepareCommentsWindow(page, coarse, canvasWidth);
  await assertLayerMediaQueries(page, coarse, reduced);
  const { selectedId, count, expandedIds } = await selectLongRow(page, tree, coarse);
  const state = { page, tree, windowWidth, coarse, selectedId, expandedIds, count, longName: LONG_LAYER_NAME };
  await assertTreeStep(tree, 26);
  await assertOpenCloseState({ ...state, canvasWidth: windowWidth });
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-panel", "true");
  await expect.poll(() => stageWidthOf(page)).toBe(canvasWidth);
  await assertTreeStep(tree, canvasWidth <= 681 ? 44 : 26);
  await assertOpenCloseState({ ...state, canvasWidth });
  await activate(panel.getByRole("button", { name: "Close", exact: true }), coarse);
  await expect(panel).toHaveCount(0);
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-panel", "false");
  await expect.poll(() => stageWidthOf(page)).toBe(windowWidth);
  await assertTreeStep(tree, 26);
  await assertOpenCloseState({ ...state, canvasWidth: windowWidth });
};

const startScrollRecorder = (tree: Locator): Promise<void> =>
  tree.evaluate((node) => {
    const host = window as unknown as { __layerScrollRecorder?: { samples: number[]; frame: number; active: boolean } };
    const entry = { samples: [(node as HTMLElement).scrollTop], frame: 0, active: true };
    const tick = () => {
      if (!entry.active) return;
      entry.samples.push((node as HTMLElement).scrollTop);
      entry.frame = requestAnimationFrame(tick);
    };
    entry.frame = requestAnimationFrame(tick);
    host.__layerScrollRecorder = entry;
  });

const stopScrollRecorder = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const host = window as unknown as { __layerScrollRecorder?: { samples: number[]; frame: number; active: boolean } };
    const entry = host.__layerScrollRecorder;
    if (entry === undefined) throw new Error("the scroll recorder is missing");
    entry.active = false;
    cancelAnimationFrame(entry.frame);
    delete host.__layerScrollRecorder;
    return entry.samples;
  });

const runScrollJumpCase = async (page: Page, coarse: boolean, reduced: boolean): Promise<void> => {
  const tree = await openLayersTree(page, `Layers motion scroll ${reduced ? "reduced" : "normal"}`);
  const windowWidth = await prepareCommentsWindow(page, coarse, 681);
  await assertLayerMediaQueries(page, coarse, reduced);
  const { selectedId, count, expandedIds } = await selectLongRow(page, tree, coarse);
  await assertTreeStep(tree, 26);
  const before = await tree.evaluate((node) => (node as HTMLElement).scrollTop);
  if (reduced) await startScrollRecorder(tree);
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await expect(page.locator("[data-artifact-frame]")).toHaveAttribute("data-panel", "true");
  await expect.poll(() => stageWidthOf(page)).toBe(681);
  await assertTreeStep(tree, 44);
  if (reduced) {
    await tree.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const samples = await stopScrollRecorder(page);
    const jumps = samples.filter((value, index) => index === 0 || value !== samples[index - 1]);
    expect(jumps).toHaveLength(2);
    expect(jumps[0]).toBe(before);
    expect(jumps[1]).toBeGreaterThan(before);
    const final = await tree.evaluate((node) => (node as HTMLElement).scrollTop);
    expect(jumps[1]).toBe(final);
    expect(await selectedRowInsideTree(tree)).toBe(true);
  } else {
    await expect.poll(() => selectedRowInsideTree(tree)).toBe(true);
    await expect.poll(() => tree.evaluate((node) => (node as HTMLElement).scrollTop)).toBeGreaterThan(before);
  }
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: 681,
    coarse,
    selectedId,
    expandedIds,
    count,
    longName: LONG_LAYER_NAME,
  });
};

const runReducedMotionResizeCase = async (page: Page): Promise<void> => {
  const tree = await openLayersTree(page, "Layers reduced motion resize");
  await page.setViewportSize({ width: 682, height: 900 });
  await expect.poll(() => stageWidthOf(page)).toBe(682);
  await assertLayerMediaQueries(page, false, true);
  await expect(commentsPanel(page)).toHaveCount(0);
  const { selectedId, count, expandedIds } = await selectLongRow(page, tree, false);
  for (const width of [682, 681, 680, 681, 682]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => stageWidthOf(page)).toBe(width);
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
    await assertTreeStep(tree, width <= 681 ? 44 : 26);
    await assertOpenCloseState({
      page,
      tree,
      windowWidth: width,
      canvasWidth: width,
      coarse: false,
      selectedId,
      expandedIds,
      count,
      longName: LONG_LAYER_NAME,
    });
  }
};

const runReducedMotionScrollRevealCase = async (page: Page, coarse: boolean): Promise<void> => {
  await assertLayerMediaQueries(page, coarse, true);
  await runScrollRevealCase(page, coarse);
};

const runReducedMotionWrapperCase = async (page: Page, coarse: boolean): Promise<void> => {
  await assertLayerMediaQueries(page, coarse, true);
  await runWrapperOpenCloseCase(page, coarse);
};

const runReducedMotionFocusCase = async (page: Page): Promise<void> => {
  await assertLayerMediaQueries(page, false, true);
  await runFocusOpenCloseCase(page);
};

const runReducedMotionButtonFocusCase = async (page: Page): Promise<void> => {
  const tree = await openLayersTree(page, "Layers reduced motion button focus");
  const windowWidth = await prepareCommentsWindow(page, false, 681);
  await assertLayerMediaQueries(page, false, true);
  const { selectedId, count, expandedIds } = await selectLongRow(page, tree, false);
  const commentsButton = page.getByRole("button", { name: "Comments", exact: true });
  await commentsButton.click();
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await expect(commentsButton).toBeFocused();
  await expect.poll(() => stageWidthOf(page)).toBe(681);
  await assertTreeStep(tree, 44);
  await expect(commentsButton).toBeFocused();
  await expect.poll(() => selectedRowInsideTree(tree)).toBe(true);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: 681,
    coarse: false,
    selectedId,
    expandedIds,
    count,
    longName: LONG_LAYER_NAME,
  });
  await expect(commentsButton).toBeFocused();
};

const runWrapperOpenCloseCase = async (page: Page, coarse: boolean): Promise<void> => {
  const id = await newCanvas(
    page,
    `Layers wrapper open close ${coarse ? "coarse" : "fine"}`,
    layersSceneOf(PARENT_WRAPPER_HTML, 640, 420),
  );
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  const windowWidth = await prepareCommentsWindow(page, coarse, 681);
  await expect(layerCount(page)).toHaveText("3/3");
  const wrapped = tree.getByRole("treeitem", { name: "Text Wrapped text", exact: true });
  await activate(wrapped, coarse);
  await expect(wrapped).toHaveAttribute("aria-selected", "true");
  await activate(page.getByRole("button", { name: "Select parent", exact: true }), coarse);
  const wrapper = tree.getByRole("treeitem", { name: "Column", exact: true });
  await expect(wrapper).toBeVisible();
  await expect(wrapper).toHaveAttribute("aria-selected", "true");
  const selectedId = await wrapper.getAttribute("data-node-id");
  if (selectedId === null) throw new Error("the wrapper row has no node id");
  const count = (await layerCount(page).textContent()) ?? "";
  expect(count).toBe("3/3");
  const expandedIds = await expandedIdsOf(tree);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
  });
  await activate(page.getByRole("button", { name: "Comments", exact: true }), coarse);
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: 681,
    coarse,
    selectedId,
    expandedIds,
    count,
  });
  await activate(panel.getByRole("button", { name: "Close", exact: true }), coarse);
  await expect(panel).toHaveCount(0);
  await assertOpenCloseState({
    page,
    tree,
    windowWidth,
    canvasWidth: windowWidth,
    coarse,
    selectedId,
    expandedIds,
    count,
  });
  await expect(layerCount(page)).toHaveText("3/3");
  await expect(wrapper).toHaveAttribute("aria-selected", "true");
};

const tabStopsOf = (tree: Locator): Promise<string[]> =>
  tree
    .locator('[role="treeitem"][tabindex="0"]')
    .evaluateAll((items) => items.map((entry) => entry.getAttribute("data-node-id") ?? ""));

const runFocusOpenCloseCase = async (page: Page): Promise<void> => {
  const id = await newCanvas(page, "Layers focus open close", layersScene());
  await page.goto(`/canvas/${id}`);
  await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
  const tree = await openOrdersLayers(page);
  const windowWidth = await prepareCommentsWindow(page, false, 681);
  const section = tree.getByRole("treeitem", { name: "Column Recent purchases this week", exact: true });
  await section.locator(".canvas-interior-toggle").click();
  await expect(section).toHaveAttribute("aria-expanded", "true");
  const longRow = tree.getByRole("treeitem", { name: `Text ${LONG_LAYER_NAME}`, exact: true });
  await longRow.click();
  await expect(longRow).toHaveAttribute("aria-selected", "true");
  await longRow.focus();
  await page.keyboard.press("ArrowUp");
  const focused = await page.evaluate(() => ({
    role: document.activeElement?.getAttribute("role") ?? "",
    id: document.activeElement?.getAttribute("data-node-id") ?? "",
  }));
  expect(focused.role).toBe("treeitem");
  expect(focused.id).not.toBe("");
  const selectedId = await longRow.getAttribute("data-node-id");
  expect(focused.id).not.toBe(selectedId);
  expect(await tabStopsOf(tree)).toEqual([focused.id]);
  await page.getByRole("button", { name: "Comments", exact: true }).evaluate((node) => (node as HTMLElement).click());
  const panel = commentsPanel(page);
  await expect(panel).toBeVisible();
  await expect.poll(() => stageWidthOf(page)).toBe(681);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-node-id") ?? "")).toBe(focused.id);
  expect(await tabStopsOf(tree)).toEqual([focused.id]);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect.poll(() => stageWidthOf(page)).toBe(windowWidth);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("data-node-id") ?? "")).toBe(focused.id);
  expect(await tabStopsOf(tree)).toEqual([focused.id]);
};

test.describe("layer tree layout across the 681px boundary", () => {
  test.beforeEach(async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
  });

  for (const width of [680, 681, 682]) {
    for (const coarse of [false, true]) {
      test.describe(`${width}px with a ${coarse ? "coarse" : "fine"} pointer`, () => {
        test.use({ viewport: { width, height: 900 }, hasTouch: coarse });

        test("gives the layer tree its targets and wraps or cuts the selected long name", async ({ page }) => {
          await runLayerTreeTableCase(page, width, coarse, false);
        });
      });

      test.describe(`${width}px with a ${coarse ? "coarse" : "fine"} pointer and Comments open`, () => {
        test.use({ viewport: { width: 1280, height: 900 }, hasTouch: coarse });

        test("gives the layer tree its targets and wraps or cuts the selected long name", async ({ page }) => {
          await runLayerTreeTableCase(page, width, coarse, true);
        });
      });
    }
  }

  for (const coarse of [false, true]) {
    test.describe(`Comments open and close on a 681px canvas with a ${coarse ? "coarse" : "fine"} pointer`, () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: coarse });

      test("flips the layout and keeps the selection, outline, open branches and count", async ({ page }) => {
        await runOpenCloseCase(page, coarse, 681);
      });

      test("reveals a short selected row that would leave a scrolled tall tree", async ({ page }) => {
        await runScrollRevealCase(page, coarse);
      });
    });

    test.describe(`Comments open and close on a 682px canvas with a ${coarse ? "coarse" : "fine"} pointer`, () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: coarse });

      test("keeps the rows wide", async ({ page }) => {
        await runOpenCloseCase(page, coarse, 682);
      });
    });

    test.describe(`Comments open and close with a selected collapsed wrapper at 681px and a ${coarse ? "coarse" : "fine"} pointer`, () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: coarse });

      test("keeps the header at 3/3 and the wrapper selected", async ({ page }) => {
        await runWrapperOpenCloseCase(page, coarse);
      });
    });
  }

  test.describe("Comments open and close with keyboard focus on a 681px canvas", () => {
    test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

    test("keeps focus on the row and keeps one tree tab stop", async ({ page }) => {
      await runFocusOpenCloseCase(page);
    });
  });

  test.describe("Comments open on a 681px canvas with reduced motion", () => {
    test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, reducedMotion: "reduce" });

    test("keeps the last selected long row inside the tree after the layout flips", async ({ page }) => {
      await runReducedMotionRevealCase(page);
    });
  });

  test.describe("681px with a fine pointer", () => {
    test.use({ viewport: { width: 681, height: 900 }, hasTouch: false });

    test("a selected collapsed wrapper keeps the header at N/N", async ({ page }) => {
      const id = await newCanvas(page, "Layers wrapper count narrow", layersSceneOf(PARENT_WRAPPER_HTML, 640, 420));
      await page.goto(`/canvas/${id}`);
      await expect(page.locator("[data-artboard-preview='ready']")).toHaveCount(1);
      const frame = page.locator("[data-artifact-frame]");
      await expect(frame).toHaveCount(1);
      expect(await frame.evaluate((node) => node.getBoundingClientRect().width)).toBe(681);
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(false);
      const tree = await openOrdersLayers(page);
      await expect(layerCount(page)).toHaveText("3/3");
      const wrapped = tree.getByRole("treeitem", { name: "Text Wrapped text", exact: true });
      await wrapped.click();
      await expect(wrapped).toHaveAttribute("aria-selected", "true");
      await page.getByRole("button", { name: "Select parent", exact: true }).click();
      const wrapper = tree.getByRole("treeitem", { name: "Column", exact: true });
      await expect(wrapper).toBeVisible();
      await expect(wrapper).toHaveAttribute("aria-selected", "true");
      await expect(layerCount(page)).toHaveText("3/3");
      await tree.getByRole("treeitem", { name: "Text Other text", exact: true }).click();
      await expect(tree.getByRole("treeitem", { name: "Column", exact: true })).toHaveCount(0);
      await expect(layerCount(page)).toHaveText("3/3");
    });
  });

  test.describe("layer tree motion across the 681px boundary", () => {
    for (const reduced of [false, true]) {
      for (const coarse of [false, true]) {
        for (const width of [680, 681, 682]) {
          test.describe(`Comments open and close at ${width}px with a ${coarse ? "coarse" : "fine"} pointer and ${reduced ? "reduced" : "normal"} motion`, () => {
            test.use({
              viewport: { width: 1280, height: 900 },
              hasTouch: coarse,
              reducedMotion: reduced ? "reduce" : "no-preference",
            });

            test("resizes the rows and keeps the last selected long row inside the tree", async ({ page }) => {
              await runCommentsMotionCase(page, width, coarse, reduced);
            });
          });
        }
      }
    }

    for (const reduced of [false, true]) {
      test.describe(`Comments open scroll with ${reduced ? "reduced" : "normal"} motion at 681px`, () => {
        test.use({
          viewport: { width: 1280, height: 900 },
          hasTouch: false,
          reducedMotion: reduced ? "reduce" : "no-preference",
        });

        test("reaches the end with the selected long row inside the tree", async ({ page }) => {
          await runScrollJumpCase(page, false, reduced);
        });
      });
    }

    test.describe("no panel resize with reduced motion", () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, reducedMotion: "reduce" });

      test("keeps the selected row visible across 682, 681, 680, 681 and 682 px", async ({ page }) => {
        await runReducedMotionResizeCase(page);
      });
    });

    test.describe("reduced motion reveal of a short row and a collapsed wrapper", () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, reducedMotion: "reduce" });

      test("reveals a short selected row that would leave a scrolled tall tree", async ({ page }) => {
        await runReducedMotionScrollRevealCase(page, false);
      });

      test("keeps the header at 3/3 and the wrapper selected", async ({ page }) => {
        await runReducedMotionWrapperCase(page, false);
      });
    });

    test.describe("reduced motion focus on a 681px canvas", () => {
      test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false, reducedMotion: "reduce" });

      test("keeps the focus on the Comments button when the mouse opens the panel", async ({ page }) => {
        await runReducedMotionButtonFocusCase(page);
      });

      test("keeps the focus on the row when the panel closes", async ({ page }) => {
        await runReducedMotionFocusCase(page);
      });
    });
  });
});
