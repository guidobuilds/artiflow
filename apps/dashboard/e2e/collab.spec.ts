import type { Page } from "@playwright/test";

import { expect, readSession, signIn, test, writeSession } from "./helpers";

const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";

type RoutedSocket = { close: (options?: { code?: number; reason?: string }) => Promise<void> };

const connectionStatus = (page: Page) => page.locator('[data-testid="doc-connection"]');
const saveStatus = (page: Page) => page.locator('[data-testid="doc-save"]');
const announcer = (page: Page) => page.locator('[data-testid="doc-announcer"]');

const textOfNode = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const record = node as { type?: unknown; text?: unknown; content?: unknown };
  if (record.type === "text") return typeof record.text === "string" ? record.text : "";
  return Array.isArray(record.content) ? record.content.map(textOfNode).join("") : "";
};

async function createScratchDoc(page: Page): Promise<string> {
  const created = await page.request.post("/api/artifacts/import", {
    headers: { origin: ORIGIN },
    data: {
      filename: "scratch-doc.md",
      title: "Scratch doc",
      text: "# Scratch doc\n\nA disposable paragraph the collab e2e types over.\n",
    },
  });
  if (created.status() !== 201) throw new Error(`the collab fixture could not be created: ${created.status()}`);
  const body = (await created.json()) as { artifactId?: unknown };
  if (typeof body.artifactId !== "string") throw new Error("the collab fixture answered no artifact id");
  return body.artifactId;
}

async function deleteDoc(page: Page, id: string): Promise<void> {
  await page.request.delete(`/api/artifacts/${id}`, { headers: { origin: ORIGIN }, data: {} });
}

async function documentText(page: Page, id: string): Promise<string> {
  const response = await page.request.get(`/api/artifacts/${id}/document`);
  if (!response.ok()) return "";
  const body = (await response.json()) as { doc?: unknown };
  return textOfNode(body.doc);
}

async function typeAtEnd(page: Page, text: string): Promise<void> {
  const editor = page.locator(".markdown-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
  await expect(editor).toContainText(text);
}

async function reconnect(page: Page): Promise<void> {
  const button = page.getByRole("button", { name: "Reconnect", exact: true });
  if (await button.isVisible()) {
    try {
      await button.click({ timeout: 2_000 });
    } catch (error) {
      if ((await connectionStatus(page).textContent())?.trim() !== "Connected") throw error;
    }
  }
  await expect(connectionStatus(page)).toHaveText("Connected", { timeout: 15_000 });
  await expect(saveStatus(page)).toHaveText("Saved", { timeout: 30_000 });
}

test.describe("collaboration fallback and reconnect", () => {
  test.beforeEach(async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
  });

  test("the editor keeps local changes when the collab socket is refused, and saves them once the socket returns", async ({
    page,
  }) => {
    const id = await createScratchDoc(page);
    try {
      let refused = true;
      await page.routeWebSocket(/\/api\/collab\//, (ws) => {
        if (refused) {
          void ws.close({ code: 1006, reason: "refused by the e2e pass" });
          return;
        }
        ws.connectToServer();
      });
      await page.goto(`/edit/${id}`);
      await expect(page.getByRole("button", { name: "Menu: Scratch doc" })).toBeVisible({ timeout: 15_000 });
      await expect(connectionStatus(page)).toHaveText("Offline", { timeout: 15_000 });
      await expect(announcer(page)).toHaveText("Connection lost. Changes are kept locally.");
      await expect(page.getByText("Live collaboration")).toHaveCount(0);
      await typeAtEnd(page, " offline typing stays local");
      await expect(saveStatus(page)).toHaveText("Unsaved changes", { timeout: 15_000 });
      await expect(connectionStatus(page)).toHaveText("Offline");
      await expect(page.locator(".markdown-editor")).toContainText(" offline typing stays local");
      refused = false;
      await reconnect(page);
      await expect.poll(() => documentText(page, id), { timeout: 30_000 }).toContain(" offline typing stays local");
    } finally {
      await deleteDoc(page, id);
    }
  });

  test("after the socket drops mid-session the editor stays usable and saves", async ({ page }) => {
    const id = await createScratchDoc(page);
    try {
      let drop = false;
      const sockets: RoutedSocket[] = [];
      await page.routeWebSocket(/\/api\/collab\//, (ws) => {
        if (drop) {
          void ws.close({ code: 1006, reason: "dropped by the e2e pass" });
          return;
        }
        ws.connectToServer();
        sockets.push(ws);
      });
      await page.goto(`/edit/${id}`);
      await expect(page.locator(".markdown-editor")).toContainText(
        "A disposable paragraph the collab e2e types over.",
        {
          timeout: 15_000,
        },
      );
      await expect(connectionStatus(page)).toHaveText("Connected", { timeout: 15_000 });
      await expect(saveStatus(page)).toHaveText("Saved", { timeout: 15_000 });
      const active = sockets[sockets.length - 1];
      if (active === undefined) throw new Error("the editor opened no collab socket to drop");
      drop = true;
      await active.close({ code: 1006, reason: "dropped by the e2e pass" });
      await expect(connectionStatus(page)).toHaveText("Offline", { timeout: 15_000 });
      await typeAtEnd(page, " typed after the drop");
      await expect(saveStatus(page)).toHaveText("Unsaved changes", { timeout: 15_000 });
      drop = false;
      await reconnect(page);
      await expect.poll(() => documentText(page, id), { timeout: 30_000 }).toContain(" typed after the drop");
    } finally {
      await deleteDoc(page, id);
    }
  });

  test("a live session edits and saves with no fallback notice", async ({ page }) => {
    const id = await createScratchDoc(page);
    try {
      await page.routeWebSocket(/\/api\/collab\//, (ws) => {
        ws.connectToServer();
      });
      await page.goto(`/edit/${id}`);
      await expect(page.locator(".markdown-editor")).toContainText(
        "A disposable paragraph the collab e2e types over.",
        {
          timeout: 15_000,
        },
      );
      await expect(connectionStatus(page)).toHaveText("Connected", { timeout: 15_000 });
      await expect(saveStatus(page)).toHaveText("Saved", { timeout: 15_000 });
      await expect(page.getByText("Live collaboration")).toHaveCount(0);
      await typeAtEnd(page, " and one live edit");
      await expect.poll(() => documentText(page, id), { timeout: 30_000 }).toContain(" and one live edit");
      await expect(saveStatus(page)).toHaveText("Saved", { timeout: 15_000 });
    } finally {
      await deleteDoc(page, id);
    }
  });
});
