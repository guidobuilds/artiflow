import { artifactOf, expect, readSession, signIn, test, writeSession } from "./helpers";

const DOC = `/edit/${artifactOf("Scratch doc")}`;
const UNAVAILABLE = "Live collaboration is unavailable right now. Your edits are still saved automatically.";

async function typed(page: import("@playwright/test").Page, text: string): Promise<void> {
  const editor = page.locator(".markdown-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
  const status = page.locator(".artifact-status");
  await expect(status).toContainText(/Unsaved|Saving|Saved|Live|Conflict/, { timeout: 10_000 });
  await expect.poll(async () => status.textContent(), { timeout: 30_000 }).toMatch(/Saved|Live|Conflict/);
  await expect(editor).toContainText(text);
  const label = (await status.textContent()) ?? "";
  if (label.includes("Conflict")) {
    page.once("dialog", (dialog) => void dialog.accept());
    await page
      .getByRole("button", { name: /Reload from server/ })
      .first()
      .click();
    await expect(status).toContainText(/Saved|Live/, { timeout: 30_000 });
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
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Scratch doc", { timeout: 15_000 });
    const notice = page.getByRole("status").filter({ hasText: "Live collaboration" });
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(notice).toContainText(UNAVAILABLE);
    await typed(page, " offline typing still lands");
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
    await expect(page.locator(".artifact-status")).toContainText(/Live|Saved/, { timeout: 15_000 });
    await expect(page.getByRole("status").filter({ hasText: "Live collaboration" })).toHaveCount(0);
    await typed(page, " and one live edit");
  });
});
