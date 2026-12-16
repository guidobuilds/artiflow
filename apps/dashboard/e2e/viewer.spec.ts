import { artifactOf, expect, test } from "./helpers";

const DOC = `/edit/${artifactOf("Release notes")}`;
const MD_PAGE = `/view/${artifactOf("Status page")}`;
const HTML_PAGE = `/view/${artifactOf("Pricing page")}`;

test.describe.configure({ mode: "serial" });

test.describe("document editor and viewer", () => {
  test("the editor loads the seeded document, its thread count and the tab switcher", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Release notes", { timeout: 15_000 });
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.");
    await expect(page.locator(".artifact-status")).toContainText(/Saved|Live/, { timeout: 10_000 });
    await expect(page.getByRole("group", { name: "Comments" })).toContainText("1 open");
    await expect(page.locator(".editor-page-switcher")).toBeVisible();
  });

  test("the comment thread opens with the seeded body and quoted text", async ({ ownerPage: page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("artiflow:comments-visible", "shown");
    });
    await page.goto(DOC);
    await expect(page.locator(".markdown-editor")).toContainText("The first paragraph seeds an e2e comment.", {
      timeout: 15_000,
    });
    const rail = page.getByRole("button", { name: /Open thread by e2e owner/ });
    await expect(rail).toBeVisible({ timeout: 15_000 });
    await rail.click();
    const thread = page.getByRole("region", { name: /Comment thread/ });
    await expect(thread).toBeVisible({ timeout: 10_000 });
    await expect(thread).toContainText("Seed thread from the e2e pass");
    await expect(thread).toContainText("The first paragraph seeds an e2e comment.");
  });

  test("editing keeps working and the version menu names the published version", async ({ ownerPage: page }) => {
    await page.goto(DOC);
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Release notes", { timeout: 15_000 });
    await page.getByRole("button", { name: /Release notes/ }).click();
    await expect(page.getByRole("menu")).toContainText(/Version \d+|Unpublished/);
    await page.keyboard.press("Escape");
    const editor = page.locator(".markdown-editor");
    await editor.click();
    await page.keyboard.type(" typed after load");
    await expect(page.locator(".artifact-status")).toContainText(/Unsaved|Saving|Saved|Live/, { timeout: 10_000 });
  });

  test("opening a markdown artifact in the viewer hands the kind off to the editor", async ({ ownerPage: page }) => {
    await page.goto(MD_PAGE);
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Status page", { timeout: 15_000 });
    await expect(page).toHaveURL(/\/edit\//);
    await expect(page.locator(".markdown-editor")).toContainText("A markdown document the viewer e2e reads.", {
      timeout: 15_000,
    });
  });

  test("the html viewer degrades to a read-only sandboxed frame", async ({ ownerPage: page }) => {
    await page.goto(HTML_PAGE);
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Pricing page", { timeout: 15_000 });
    const frame = page.locator("iframe.html-view-frame");
    await expect(frame).toBeVisible({ timeout: 15_000 });
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(frame).toHaveAttribute("referrerPolicy", "no-referrer");
    const inner = page.frameLocator("iframe.html-view-frame");
    await expect(inner.getByRole("heading", { name: "Pricing page" })).toBeVisible();
    await expect(inner.getByText("A seeded HTML page the viewer e2e reads.")).toBeVisible();
    await expect(page.locator(".markdown-editor")).toHaveCount(0);
    await expect(page.locator(".artifact-topbar")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add comment" })).toBeVisible();
  });

  test("the page viewer enters Play with its action and P and exits with X and Esc", async ({ ownerPage: page }) => {
    await page.goto(HTML_PAGE);
    await expect(page.locator(".artifact-topbar-title-text")).toContainText("Pricing page", { timeout: 15_000 });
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
