import type { Page } from "@playwright/test";

import { artifactOf, expect, readSession, signIn, test, writeSession } from "./helpers";

const DOC_ID = artifactOf("Scratch doc");
const DOC = `/edit/${DOC_ID}`;
const UNAVAILABLE = "Live collaboration is unavailable right now. Your edits are still saved automatically.";
const STATUS_BUTTON = '[data-artifact-bar] button[aria-haspopup="dialog"]';

const statusButton = (page: Page) => page.locator(STATUS_BUTTON).first();

async function documentText(page: Page): Promise<string> {
  const response = await page.request.get(`/api/artifacts/${DOC_ID}/document`);
  if (!response.ok()) return "";
  const body = (await response.json()) as { text?: unknown };
  return typeof body.text === "string" ? body.text : "";
}

async function typed(page: Page, text: string): Promise<void> {
  const editor = page.locator(".markdown-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
  await expect(editor).toContainText(text);
  const status = statusButton(page);
  await expect
    .poll(async () => status.getAttribute("aria-label"), { timeout: 30_000 })
    .toMatch(/Saved and published|Someone changed the same part|Live editing is off/);
  const label = (await status.getAttribute("aria-label")) ?? "";
  if (label.includes("Someone changed the same part")) {
    page.once("dialog", (dialog) => void dialog.accept());
    await page.locator("#artifact-status-window").getByRole("button", { name: "Reload", exact: true }).click();
    await expect(status).toHaveAttribute("aria-label", /Saved and published/, { timeout: 30_000 });
  }
}

test.describe("collaboration fallback and reconnect", () => {
  test.beforeEach(async ({ page }) => {
    if ((await readSession(page)) === null) await writeSession(page, await signIn());
  });

  test("the editor keeps saving when the collab socket is refused, and shows the fallback notice", async ({ page }) => {
    await page.routeWebSocket(/\/api\/collab\//, (ws) => {
      void ws.close({ code: 1006, reason: "refused by the e2e pass" });
    });
    await page.goto(DOC);
    await expect(page.getByRole("button", { name: "Menu: Scratch doc" })).toBeVisible({ timeout: 15_000 });
    const status = statusButton(page);
    await expect(status).toHaveAttribute("aria-label", "Live editing is off", { timeout: 15_000 });
    await status.click();
    const notice = page.locator("#artifact-status-window");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(UNAVAILABLE);
    await notice.getByRole("button", { name: "Close", exact: true }).click();
    await typed(page, " offline typing still lands");
    await expect.poll(() => documentText(page), { timeout: 30_000 }).toContain(" offline typing still lands");
  });

  test("after the socket drops mid-session the editor stays usable and saves", async ({ page }) => {
    let closed = false;
    await page.routeWebSocket(/\/api\/collab\//, async (ws) => {
      const server = ws.connectToServer();
      if (closed) {
        void ws.close({ code: 1006, reason: "dropped by the e2e pass" });
        return;
      }
      void server;
    });
    await page.goto(DOC);
    await expect(page.locator(".markdown-editor")).toContainText("A disposable paragraph the collab e2e types over.", {
      timeout: 15_000,
    });
    closed = true;
    await typed(page, " typed after the drop");
  });

  test("a live session edits and saves with no fallback notice", async ({ page }) => {
    await page.routeWebSocket(/\/api\/collab\//, (ws) => {
      void ws.connectToServer();
    });
    await page.goto(DOC);
    await expect(page.locator(".markdown-editor")).toContainText("A disposable paragraph the collab e2e types over.", {
      timeout: 15_000,
    });
    const status = statusButton(page);
    await expect(status).toHaveAttribute("aria-label", /Saved and published|Saving/, { timeout: 15_000 });
    await expect(page.getByText("Live collaboration")).toHaveCount(0);
    await typed(page, " and one live edit");
  });
});
