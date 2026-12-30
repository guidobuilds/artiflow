import type { Page } from "@playwright/test";

import { artifactOf, expect, test } from "./helpers";

const DOC_ID = artifactOf("Release notes");
const DOC = `/edit/${DOC_ID}`;
const STATUS_PAGE = `/view/${artifactOf("Status page")}`;
const HTML_PAGE = `/view/${artifactOf("Pricing page")}`;

const connectionStatus = (page: Page) => page.locator('[data-testid="doc-connection"]');
const saveStatus = (page: Page) => page.locator('[data-testid="doc-save"]');
const commentsToggle = (page: Page) =>
  page.getByRole("group", { name: "Comments" }).getByRole("button", { name: "Show comments" });

const textOfNode = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const record = node as { type?: unknown; text?: unknown; content?: unknown };
  if (record.type === "text") return typeof record.text === "string" ? record.text : "";
  return Array.isArray(record.content) ? record.content.map(textOfNode).join("") : "";
};

async function documentText(page: Page): Promise<string> {
  const response = await page.request.get(`/api/artifacts/${DOC_ID}/document`);
  if (!response.ok()) return "";
  const body = (await response.json()) as { doc?: unknown };
  return textOfNode(body.doc);
}

test.describe.configure({ mode: "serial" });

test.describe("document editor and viewer", () => {
  test("the editor loads the seeded document, its thread count and the tabs dock", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.getByRole("button", { name: "Menu: Release notes" })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.");
    await expect(connectionStatus(page)).toHaveText("Connected", { timeout: 10_000 });
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 10_000 });
    await expect(commentsToggle(page)).toHaveText("1");
    const tabs = page.getByRole("button", { name: "Tabs", exact: true });
    await expect(tabs).toBeVisible();
    await tabs.click();
    await expect(page.getByRole("button", { name: /^Open tab: / }).first()).toBeVisible();
    await tabs.click();
  });

  test("the comment thread opens with the seeded body and quoted text", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
      timeout: 15_000,
    });
    await commentsToggle(page).click();
    const panel = page.locator("#doc-comments-panel");
    await expect(panel.getByRole("heading", { name: "Comments", exact: true })).toBeVisible({ timeout: 10_000 });
    const thread = panel
      .getByRole("article", { name: "Thread by e2e owner" })
      .filter({ hasText: "Seed thread from the e2e pass" });
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(thread).toContainText("The first paragraph seeds an e2e comment.");
    await thread.getByRole("button", { name: "Open thread by e2e owner" }).click();
    await expect(thread.getByRole("textbox", { name: "Reply to e2e owner" })).toBeVisible();
  });

  test("editing keeps working and the history panel opens from the header", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.getByRole("button", { name: "Menu: Release notes" })).toBeVisible({ timeout: 15_000 });
    const history = page.getByRole("button", { name: "History", exact: true });
    await expect(history).toBeVisible();
    await history.click();
    const panel = page.locator('aside[aria-label="Version history"]');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Version history" })).toBeVisible();
    await expect(panel.getByLabel("History type")).toBeVisible();
    await panel.getByRole("button", { name: "Close version history" }).click();
    await expect(panel).toHaveCount(0);
    const marker = ` typed after load ${Date.now()}`;
    const editor = page.locator(".markdown-editor");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(marker);
    await expect(editor).toContainText(marker);
    await expect.poll(() => documentText(page), { timeout: 30_000 }).toContain(marker);
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 15_000 });
  });

  test("opening a document in the viewer hands the kind off to the editor", async ({ ownerPage: page }) => {
    await page.goto(STATUS_PAGE);
    await expect(page.getByRole("button", { name: "Menu: Status page" })).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/edit\//);
    await expect(page.locator(".markdown-editor")).toContainText("A structured document the viewer e2e reads.", {
      timeout: 15_000,
    });
  });

  test("the html viewer degrades to a read-only sandboxed frame", async ({ ownerPage: page }) => {
    await page.goto(HTML_PAGE);
    await expect(page.getByRole("button", { name: "Menu: Pricing page" })).toBeVisible({ timeout: 15_000 });
    const frame = page.locator("iframe.html-view-frame");
    await expect(frame).toBeVisible({ timeout: 15_000 });
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).toHaveAttribute("referrerPolicy", "no-referrer");
    const inner = page.frameLocator("iframe.html-view-frame");
    await expect(inner.getByRole("heading", { name: "Pricing page" })).toBeVisible();
    await expect(inner.getByText("A seeded HTML page the viewer e2e reads.")).toBeVisible();
    await expect(page.locator(".markdown-editor")).toHaveCount(0);
    await expect(page.locator("[data-artifact-bar]")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add comment" })).toBeVisible();
  });

  test("the page viewer enters Play with its action and P and exits with X and Esc", async ({ ownerPage: page }) => {
    await page.goto(HTML_PAGE);
    await expect(page.getByRole("button", { name: "Menu: Pricing page" })).toBeVisible({ timeout: 15_000 });
    const exit = page.getByRole("button", { name: "Exit", exact: true });
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(exit).toBeVisible({ timeout: 7_000 });
    await expect(
      page.getByRole("toolbar", { name: "Page tools" }).getByRole("button", { name: "Full screen" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(exit).toBeHidden();
    await page.keyboard.press("p");
    await expect(exit).toBeVisible({ timeout: 7_000 });
    await exit.click();
    await expect(exit).toBeHidden();
  });
});
