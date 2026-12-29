import type { Browser, Locator, Page } from "@playwright/test";

import { artifactOf, expect, test } from "./helpers.ts";

const READER = { email: "e2e-reader@example.test", password: "E2e-reader-password-1" };
const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";
const PHONE = { width: 390, height: 844 };

async function call(page: Page, method: string, path: string, data: unknown = {}) {
  const response = await page.request.fetch(path, {
    method,
    headers: { origin: ORIGIN, "content-type": "application/json" },
    data: JSON.stringify(data),
  });
  if (!response.ok()) throw new Error(`${method} ${path} failed: ${response.status()} ${await response.text()}`);
  return response.json();
}

async function createDoc(page: Page, title: string, tabs: string[] = []): Promise<string> {
  const { artifactId } = await call(page, "POST", "/api/artifacts/import", {
    filename: "share.md",
    title,
    text: `# ${title}\n\nPublic paragraph.\n`,
  });
  for (const name of tabs)
    await call(page, "POST", `/api/artifacts/${artifactId}/tabs`, { tabId: name.toLowerCase(), name });
  return artifactId;
}

async function createLink(page: Page, artifactId: string, input: Record<string, unknown> = {}): Promise<string> {
  await call(page, "POST", `/api/artifacts/${artifactId}/links`, { tabs: ["main"], ...input });
  const response = await page.request.get(`/api/artifacts/${artifactId}/links`);
  const { links } = await response.json();
  return links[0].id;
}

const share = (page: Page): Locator => page.getByRole("dialog").first();

async function openShare(page: Page, artifactId: string): Promise<Locator> {
  await page.goto(`/edit/${artifactId}`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share(page).getByRole("heading", { name: /^Share “/ })).toBeVisible();
  return share(page);
}

async function readerPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await page.request.post("/api/auth/sign-in/email", { headers: { origin: ORIGIN }, data: READER });
  return page;
}

test.describe("share", () => {
  test("creates a link for the open tab, copies it and shows exactly what was promised", async ({
    ownerPage: page,
    browser,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const id = await createDoc(page, "Share create", ["Budget"]);
    const dialog = await openShare(page, id);
    await expect(dialog.getByText("Only you can open this")).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Email" })).toBeFocused();
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("Anyone with this link can view, without an account.")).toBeVisible();
    await expect(dialog.getByText("Live, including unpublished edits")).toBeVisible();
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByRole("heading", { name: "Link created and copied" })).toBeFocused();
    const address = await dialog.getByRole("textbox", { name: "Link address" }).inputValue();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address);

    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(address);
    await expect(visitor.getByText("Public paragraph.")).toBeVisible();
    await expect(visitor.getByText("Budget")).toHaveCount(0);
    await visitor.context().close();

    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog.getByText("Anyone with the link can view")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Copy / })).toBeVisible();
  });

  test("keeps the new address selected on screen when the clipboard refuses", async ({ ownerPage: page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: () => Promise.reject(new Error("refused")) },
      });
    });
    const id = await createDoc(page, "Share clipboard");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("Link created", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText("Copy it now.");
    const field = dialog.getByRole("textbox", { name: "Link address" });
    await expect(field).toBeFocused();
    expect(
      await field.evaluate((input: HTMLInputElement) => (input.selectionEnd ?? 0) - (input.selectionStart ?? 0)),
    ).toBeGreaterThan(20);
  });

  test("a lost answer to a create never creates a second link", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share lost create");
    const dialog = await openShare(page, id);
    let posts = 0;
    await page.route(`**/api/artifacts/${id}/links`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts += 1;
      await route.fetch();
      return route.abort();
    });
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("The link was created, but its address did not arrive.")).toBeVisible();
    await expect(dialog.getByText("Address hidden")).toHaveCount(1);
    expect(posts).toBe(1);
  });

  test("a create that fails keeps the settings and says that nothing was created", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share failed create");
    const dialog = await openShare(page, id);
    await page.route(`**/api/artifacts/${id}/links`, (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    );
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("textbox", { name: "Link name" }).fill("Board");
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByRole("alert")).toContainText("The link was not created.");
    await expect(dialog.getByRole("textbox", { name: "Link name" })).toHaveValue("Board");
  });

  test("access is not guessed while it loads or when it cannot be read", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share unreadable");
    let fail = true;
    await page.route(`**/api/artifacts/${id}/shares`, (route) => (fail ? route.abort() : route.continue()));
    const dialog = await openShare(page, id);
    await expect(dialog.getByRole("alert")).toContainText("We could not check who has access");
    await expect(dialog.getByText("Only you can open this")).toHaveCount(0);
    fail = false;
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByText("Only you can open this")).toBeVisible();
  });

  test("invites a person, changes the role and removes access after a confirmation", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share people");
    const dialog = await openShare(page, id);
    const email = dialog.getByRole("textbox", { name: "Email" });
    await email.fill("nobody");
    await email.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("Enter a complete email address.");
    await expect(email).toBeFocused();
    await email.fill("nobody@example.test");
    await email.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("No one with this email has an account here.");
    await email.fill(READER.email);
    await email.press("Enter");
    await expect(page.getByText(`${READER.email} now has access`)).toBeVisible();
    await expect(dialog.getByText("You and 1 person can open this")).toBeVisible();
    await expect(email).toHaveValue("");

    const role = dialog.getByRole("combobox", { name: `Role for ${READER.email}` });
    await role.click();
    await page.getByRole("option", { name: "Can edit" }).click();
    await expect(role).toHaveText("Can edit");
    await role.click();
    await expect(page.getByRole("listbox").getByRole("option", { name: "Can edit", exact: true })).toHaveAttribute(
      "aria-describedby",
      /\S/,
    );
    await expect(page.getByRole("option", { name: "Remove access", exact: true })).not.toHaveAttribute(
      "aria-describedby",
    );
    await page.getByRole("option", { name: "Remove access" }).click();
    await expect(dialog.getByRole("button", { name: "Keep access" })).toBeFocused();
    await dialog.getByRole("button", { name: "Remove access" }).click();
    await expect(dialog.getByText("Only you can open this")).toBeVisible();
  });

  for (const [surface, width] of [
    ["list", 1280],
    ["sheet", 390],
  ] as const) {
    test(`each role in the ${surface} is described by the explanation it shows`, async ({ ownerPage: page }) => {
      const id = await createDoc(page, `Share role descriptions ${surface}`);
      const dialog = await openShare(page, id);
      await page.setViewportSize({ width, height: 844 });
      const role = dialog.getByRole("combobox", { name: "Role for the invitation" });
      await role.click();
      for (const [name, description] of [
        ["Can view", "Open and read"],
        ["Can comment", "Also comment and suggest changes"],
        ["Can edit", "Also edit the content"],
      ] as const) {
        const option = page.getByRole("option", { name, exact: true });
        await expect(option).toHaveAccessibleDescription(description);
        const describedBy = await option.getAttribute("aria-describedby");
        expect(describedBy, `${name} points at its explanation`).toMatch(/^\S+$/);
        const explanation = option.locator(`[id="${describedBy}"]`);
        await expect(explanation).toHaveText(description);
        await expect(explanation).toBeVisible();
      }
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(role).toHaveText("Can comment");
      await expect(role).toBeFocused();
    });
  }

  test("a link that could not be turned off is still shown as on", async ({ ownerPage: page, browser }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const id = await createDoc(page, "Share turn off");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const address = await dialog.getByRole("textbox", { name: "Link address" }).inputValue();
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.getByRole("button", { name: /^Open / }).click();
    let fail = true;
    await page.route(`**/api/artifacts/${id}/links/*`, (route) =>
      fail && route.request().method() === "DELETE" ? route.abort() : route.continue(),
    );
    await dialog.getByRole("button", { name: "Turn off link" }).click();
    await expect(dialog.getByRole("button", { name: "Keep link" })).toBeFocused();
    await dialog.getByRole("button", { name: "Turn off link" }).click();
    await expect(dialog.getByRole("alert")).toContainText("The link is still on");
    const visitor = await (await browser.newContext()).newPage();
    expect((await visitor.goto(address))?.status()).toBe(200);
    fail = false;
    await dialog.getByRole("button", { name: "Turn off link" }).click();
    await expect(dialog.getByText("No public link", { exact: true })).toBeVisible();
    await visitor.goto(address);
    await expect(visitor.getByText("Public paragraph.")).toHaveCount(0);
    await visitor.context().close();
  });

  test("closing Share while a link is being turned off still reports the failure", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share closed early");
    await createLink(page, id, { name: "Board" });
    const dialog = await openShare(page, id);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/artifacts/${id}/links/*`, async (route) => {
      await held;
      await route.abort();
    });
    await dialog.getByRole("button", { name: "Open Board" }).click();
    await dialog.getByRole("button", { name: "Turn off link" }).click();
    await dialog.getByRole("button", { name: "Turn off link" }).click();
    await expect(dialog.getByRole("button", { name: "Turning off…" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    release();
    await expect(page.getByText("The link is still on.")).toBeVisible();
  });

  test("closing Share while a customized link is being created does not ask to discard it", async ({
    ownerPage: page,
  }) => {
    const id = await createDoc(page, "Share closed create");
    const dialog = await openShare(page, id);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**/api/artifacts/${id}/links`, async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("textbox", { name: "Link name" }).fill("Board");
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    release();
    await expect(page.getByText(/^Link created/)).toBeVisible();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Copy Board" })).toBeVisible();
  });

  test("a new tab on a pinned link keeps the old tab on its version", async ({ ownerPage: page, browser }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const id = await createDoc(page, "Share pinned tabs", ["Budget"]);
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("button", { name: "Pinned", exact: true }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const address = await dialog.getByRole("textbox", { name: "Link address" }).inputValue();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.locator(".markdown-editor").getByText("Public paragraph.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Written later.");
    await expect
      .poll(async () => JSON.stringify(await (await page.request.get(`/api/artifacts/${id}/document`)).json()))
      .toContain("Written later.");

    await page.getByRole("button", { name: "Share", exact: true }).click();
    await dialog.getByRole("button", { name: /^Open / }).click();
    await dialog.getByRole("combobox", { name: "Tabs shown" }).click();
    await page.getByRole("option", { name: "Budget" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await dialog.getByRole("button", { name: "Add and save" }).click();
    await expect(dialog.getByText("No changes")).toBeVisible();

    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(address);
    await expect(visitor.getByText("Public paragraph.")).toBeVisible();
    await expect(visitor.getByText("Written later.")).toHaveCount(0);
    expect((await visitor.goto(`${address}?tab=budget`))?.status()).toBe(200);

    await dialog.getByRole("combobox", { name: "Tabs shown" }).click();
    await page.getByRole("option", { name: "Budget" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByText("No changes")).toBeVisible();
    expect((await visitor.goto(`${address}?tab=budget`))?.status()).toBe(404);
    await visitor.goto(address);
    await expect(visitor.getByText("Written later.")).toHaveCount(0);
    await visitor.context().close();
  });

  test("a pinned link that goes live keeps its comments hidden", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share live again");
    const { revisions } = await (await page.request.get(`/api/artifacts/${id}/revisions`)).json();
    const link = await createLink(page, id, {
      name: "Board",
      showComments: true,
      pinnedRevisions: { main: revisions[0].id },
    });
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Open Board" }).click();
    await dialog.getByRole("button", { name: "Live", exact: true }).click();
    await expect(dialog.getByRole("switch", { name: "Show comments" })).not.toBeChecked();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByText("No changes")).toBeVisible();
    const { links } = await (await page.request.get(`/api/artifacts/${id}/links`)).json();
    expect(links.find((row: { id: string }) => row.id === link)).toMatchObject({
      showComments: false,
      pinnedRevisionId: null,
    });
  });

  test("renewing gives a new address and stops the old one", async ({ ownerPage: page, browser }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const id = await createDoc(page, "Share renew");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Create link" }).click();
    const field = dialog.getByRole("textbox", { name: "Link address" });
    const before = await field.inputValue();
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.getByRole("button", { name: /^Open / }).click();
    await dialog.getByRole("button", { name: "Renew address" }).click();
    await dialog.getByRole("button", { name: "Renew address" }).click();
    await expect(dialog.getByText("Address renewed and copied")).toBeVisible();
    const after = await field.inputValue();
    expect(after).not.toBe(before);
    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(before);
    await expect(visitor.getByText("Public paragraph.")).toHaveCount(0);
    await visitor.goto(after);
    await expect(visitor.getByText("Public paragraph.")).toBeVisible();
    await visitor.context().close();
  });

  test("changes wait for Save, and adding a tab is confirmed", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share save", ["Budget"]);
    await createLink(page, id, { name: "Board" });
    let patches = 0;
    page.on("request", (request) => {
      if (request.method() === "PATCH" && request.url().includes(`/${id}/links/`)) patches += 1;
    });
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Open Board" }).click();
    await expect(dialog.getByText("The address cannot be shown again here")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await dialog.getByRole("switch", { name: "Allow downloads" }).click();
    await expect(dialog.getByText("Unsaved changes")).toBeVisible();
    await dialog.getByRole("switch", { name: "Allow downloads" }).click();
    await expect(dialog.getByText("No changes")).toBeVisible();
    await dialog.getByRole("combobox", { name: "Tabs shown" }).click();
    await page.getByRole("option", { name: "Budget" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByText("Everyone who already has this link will also see Budget.")).toBeVisible();
    expect(patches).toBe(0);
    await dialog.getByRole("button", { name: "Add and save" }).click();
    await expect(dialog.getByText("No changes")).toBeVisible();
    expect(patches).toBe(1);
    await dialog.getByRole("button", { name: "Back" }).click();
    await expect(dialog.getByText("Live · 2 tabs")).toBeVisible();
  });

  test("Escape goes back one view and never throws away changes", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share escape");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("switch", { name: "Allow downloads" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "Customize" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("heading", { name: "Discard changes?" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Keep editing" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("heading", { name: "Create public link" })).toBeVisible();
    await page.mouse.click(300, 700);
    await expect(dialog.getByRole("heading", { name: "Discard changes?" })).toBeVisible();
    await dialog.getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(dialog.getByText("Only you can open this")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share", exact: true })).toBeFocused();
  });

  test("the preview shows unsaved settings and returns to the same place", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share preview", ["Budget"]);
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Preview as recipient" }).click();
    const preview = page.getByRole("dialog", { name: "Preview as recipient" });
    await expect(preview.getByText("1 tab, live with unpublished edits, downloads off")).toBeVisible();
    await expect(preview.frameLocator("iframe").getByText("Public paragraph.")).toBeVisible();
    await expect(preview.frameLocator("iframe").getByText("Budget")).toHaveCount(0);
    await preview.frameLocator("iframe").getByText("Public paragraph.").click();
    await expect(preview).toBeVisible();
    await expect(page.locator("[data-share-view=create]")).toHaveCount(1);
    await preview.getByRole("button", { name: "Back to link settings" }).click();
    await expect(page.getByRole("button", { name: "Preview as recipient" })).toBeFocused();
    const { links } = await (await page.request.get(`/api/artifacts/${id}/links`)).json();
    expect(links).toHaveLength(0);
  });

  test("Escape closes the preview, then the view, then Share in the library", async ({ ownerPage: page }) => {
    await createDoc(page, "Share library escape");
    await page.goto("/library");
    const actions = page.getByRole("button", { name: "More actions for Share library escape" });
    await actions.click();
    await page.getByRole("menuitem", { name: /^Share/ }).click();
    await expect(page.getByRole("dialog", { name: "Share “Share library escape”" })).toBeVisible();
    await page.getByRole("button", { name: "Create link" }).click();
    await page.getByRole("button", { name: "Preview as recipient" }).click();
    await expect(page.getByRole("dialog", { name: "Preview as recipient" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Create public link" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Share “Share library escape”" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(actions).toBeFocused();
  });

  test("a preview that cannot load offers another try", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share preview error");
    let fail = true;
    await page.route("**/delivery-preview?**", (route) => (fail ? route.abort() : route.continue()));
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Preview as recipient" }).click();
    const preview = page.getByRole("dialog", { name: "Preview as recipient" });
    await expect(preview.getByRole("alert")).toContainText("The preview could not be loaded.");
    fail = false;
    await preview.getByRole("button", { name: "Try again" }).click();
    await expect(preview.frameLocator("iframe").getByText("Public paragraph.")).toBeVisible();
  });

  test("a pinned link hides comments and stays on its version", async ({ ownerPage: page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const id = await createDoc(page, "Share pinned");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("switch", { name: "Show comments" }).click();
    await dialog.getByRole("button", { name: "Pinned", exact: true }).click();
    const comments = dialog.getByRole("switch", { name: "Show comments" });
    await expect(comments).toBeDisabled();
    await expect(comments).not.toBeChecked();
    await expect(dialog.getByText("Not available on a pinned link")).toBeVisible();
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByText("Link created and copied")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog.getByText(/^Pinned, version \d+ · 1 tab$/)).toBeVisible();
    await dialog.getByRole("button", { name: /^Open / }).click();
    await dialog.getByRole("textbox", { name: "Link name" }).fill("Board");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("heading", { name: "Board" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Pinned", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("only the owner sees Share", async ({ ownerPage: page, browser }) => {
    const id = await createDoc(page, "Share roles");
    await call(page, "POST", `/api/artifacts/${id}/shares`, { email: READER.email, role: "editor" });
    const editor = await readerPage(browser);
    await editor.goto(`/edit/${id}`);
    await expect(editor.getByText("Public paragraph.")).toBeVisible();
    await expect(editor.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
    expect((await editor.request.get(`/api/artifacts/${id}/shares`)).status()).toBe(404);
    expect((await editor.request.get(`/api/artifacts/${id}/delivery-preview?tabs=main`)).status()).toBe(404);
    await editor.context().close();
  });

  test("an owner who lost the artifact stops seeing its access lists", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share lost");
    await call(page, "POST", `/api/artifacts/${id}/shares`, { email: READER.email, role: "reader" });
    const dialog = await openShare(page, id);
    await expect(dialog.getByText(READER.email)).toBeVisible();
    await page.route(`**/api/artifacts/${id}/shares**`, (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found" }) }),
    );
    await dialog.getByRole("textbox", { name: "Email" }).fill("someone@example.test");
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("You can no longer manage sharing for this artifact.");
    await expect(dialog.getByText(READER.email)).toHaveCount(0);
  });

  test("on a phone Share is a sheet that fits, with large targets", async ({ ownerPage: page }) => {
    await page.setViewportSize(PHONE);
    const id = await createDoc(page, "Share phone");
    await createLink(page, id, { name: "Board" });
    await page.goto(`/edit/${id}`);
    await page.getByRole("button", { name: /^Menu:/ }).click();
    await page.getByRole("menuitem", { name: "Share" }).click();
    const dialog = page.getByRole("dialog", { name: /^Share “/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Open Board" })).toBeVisible();
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return [box?.x, box?.width, Math.round((box?.y ?? 0) + (box?.height ?? 0))];
      })
      .toEqual([0, PHONE.width, PHONE.height]);
    for (const name of ["Invite", "Create link", "Open Board", "Close"]) {
      const target = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      expect(target?.height, name).toBeGreaterThanOrEqual(44);
    }
    await dialog.getByRole("button", { name: "Open Board" }).click();
    const reach = await page.getByRole("switch", { name: "Allow downloads" }).evaluate((control) => {
      control.scrollIntoView({ block: "center" });
      const box = control.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const middle = box.top + box.height / 2;
      return [middle - 21, middle + 21].map((y) => control.contains(document.elementFromPoint(x, y)));
    });
    expect(reach).toEqual([true, true]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("resizing the window keeps the settings of a new link", async ({ ownerPage: page }) => {
    const id = await createDoc(page, "Share resize");
    const dialog = await openShare(page, id);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await dialog.getByRole("textbox", { name: "Link name" }).fill("Board");
    await page.setViewportSize(PHONE);
    await expect(dialog.getByRole("textbox", { name: "Link name" })).toHaveValue("Board");
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(dialog.getByRole("textbox", { name: "Link name" })).toHaveValue("Board");
  });

  test("a design keeps Share open while its preview or an artboard takes the focus", async ({ ownerPage: page }) => {
    await page.goto(`/canvas/${artifactOf("Canvas boards")}`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await page.getByRole("button", { name: "Create link" }).click();
    await page.getByRole("button", { name: "Preview as recipient" }).click();
    const preview = page.getByRole("dialog", { name: "Preview as recipient" });
    await preview.locator("iframe").click({ position: { x: 200, y: 200 } });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe("IFRAME");
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "Back to link settings" }).click();
    const create = page.getByRole("dialog", { name: "Create public link" });
    await expect(create).toBeVisible();
    await create.getByRole("button", { name: "Customize" }).click();
    await create.getByRole("textbox", { name: "Link name" }).fill("Board");
    const discard = page.getByRole("dialog", { name: "Discard changes?" });
    const artboard = page.locator(".canvas-frame[data-frame-id] iframe").first();
    for (const leave of [
      () => page.mouse.click(420, 620),
      () => artboard.evaluate((frame: HTMLIFrameElement) => frame.focus()),
    ]) {
      await leave();
      await expect(discard).toBeVisible();
      await discard.getByRole("button", { name: "Keep editing" }).click();
      await expect(create.getByRole("textbox", { name: "Link name" })).toHaveValue("Board");
    }
  });

  test("a design only offers the settings it has", async ({ ownerPage: page }) => {
    await page.goto(`/canvas/${artifactOf("Canvas boards")}`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Share “Canvas boards”" })).toBeVisible();
    const dialog = share(page);
    await dialog.getByRole("button", { name: "Create link" }).click();
    await dialog.getByRole("button", { name: "Customize" }).click();
    await expect(dialog.getByText("People always see the latest version.")).toBeVisible();
    for (const name of ["Allow downloads", "Show comments"])
      await expect(dialog.getByRole("switch", { name })).toHaveCount(0);
  });
});
