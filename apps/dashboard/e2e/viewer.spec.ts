import type { Page } from "@playwright/test";

import { artifactOf, expect, test } from "./helpers";

const DOC = `/edit/${artifactOf("Release notes")}`;
const MD_PAGE = `/view/${artifactOf("Status page")}`;
const HTML_PAGE = `/view/${artifactOf("Pricing page")}`;

const statusButton = (page: Page) => page.locator('[data-artifact-bar] button[aria-haspopup="dialog"]').first();

test.describe.configure({ mode: "serial" });

test.describe("document editor and viewer", () => {
  test("the editor loads the seeded document, its thread count and the tabs dock", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.getByRole("button", { name: "Menu: Release notes" })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.");
    await expect(statusButton(page)).toHaveAttribute("aria-label", /Saved and published/, { timeout: 10_000 });
    await expect(page.locator("[data-artifact-bar]").getByRole("button", { name: "Comments", exact: true })).toHaveText(
      "1",
    );
    await expect(page.getByRole("toolbar", { name: "Tabs" }).getByRole("button", { name: "Tabs" })).toBeVisible();
  });

  test("the comment thread opens with the seeded body and quoted text", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
      timeout: 15_000,
    });
    await page.locator("[data-artifact-bar]").getByRole("button", { name: "Comments", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Comments" });
    await expect(panel).toBeVisible({ timeout: 10_000 });
    const thread = panel.locator("article").filter({ hasText: "Seed thread from the e2e pass" });
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await thread.getByRole("button", { name: "You" }).click();
    await expect(thread).toContainText("Seed thread from the e2e pass");
    await expect(thread).toContainText("The first paragraph seeds an e2e comment.");
  });

  test("editing keeps working and the history control names the current version", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.getByRole("button", { name: "Menu: Release notes" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: /^Version history\. Current: v\d+$/ })).toBeVisible();
    const editor = page.locator(".markdown-editor");
    await editor.click();
    await page.keyboard.type(" typed after load");
    await expect(statusButton(page)).toHaveAttribute("aria-label", /Saving|Saved and published/, {
      timeout: 10_000,
    });
  });

  test("opening a markdown artifact in the viewer hands the kind off to the editor", async ({ ownerPage: page }) => {
    await page.goto(MD_PAGE);
    await expect(page.getByRole("button", { name: "Menu: Status page" })).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/edit\//);
    await expect(page.locator(".markdown-editor")).toContainText("A markdown document the viewer e2e reads.", {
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
