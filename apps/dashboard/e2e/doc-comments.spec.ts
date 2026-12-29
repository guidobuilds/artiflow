import type { Page } from "@playwright/test";

import { expect, test } from "./helpers";

const TEXT = [
  "The launch moves to the second week of January.",
  "Support replies are led by the on-call team.",
  "Review the pricing copy before Friday.",
].join("\n\n");
const NORA = { id: "nora-ellis-0001", name: "Nora Ellis", image: null };
const LONG = { id: "long-name-0002", name: `Maximiliana ${"Featherstonehaugh ".repeat(5)}`.trim(), image: null };

type Thread = Record<string, unknown> & { id: string; author: { id: string; name: string } };
type Listing = { canComment: boolean; comments: Thread[] };

const panelOf = (page: Page) => page.locator("#doc-comments-panel");
const composerOf = (page: Page) => panelOf(page).getByRole("textbox", { name: "New comment" });
const paragraph = (page: Page, text: string) => page.locator(".ProseMirror p", { hasText: text }).first();
const headers = (page: Page) => ({ origin: new URL(page.url()).origin });

async function newDoc(page: Page, title: string): Promise<string> {
  await page.goto("/");
  const response = await page.request.post("/api/artifacts/import", {
    headers: headers(page),
    data: { filename: "comments.md", title, text: `# ${title}\n\n${TEXT}\n` },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { artifactId: string }).artifactId;
}

async function openDoc(page: Page, id: string, hash = ""): Promise<void> {
  await page.goto(`/edit/${id}${hash}`);
  await expect(paragraph(page, "second week")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="doc-save"]')).toHaveText("Saved", { timeout: 15_000 });
}

async function addThread(page: Page, id: string, word: string, body: string): Promise<string> {
  const node = paragraph(page, word);
  const text = await node.innerText();
  const start = text.indexOf(word);
  const response = await page.request.post(`/api/artifacts/${id}/comments`, {
    headers: headers(page),
    data: {
      anchor: {
        kind: "doc",
        tabId: "main",
        nodeId: await node.getAttribute("data-node-id"),
        targetKind: "text",
        start,
        end: start + word.length,
        quotedText: word,
      },
      body,
      tabId: "main",
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

async function rewriteComments(page: Page, id: string, change: (listing: Listing) => Listing): Promise<void> {
  await page.route(`**/api/artifacts/${id}/comments?*`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: change((await response.json()) as Listing) });
  });
}

async function addPeople(page: Page, id: string, people: object[]): Promise<void> {
  await page.route(`**/api/artifacts/${id}/comments/participants`, async (route) => {
    const response = await route.fetch();
    const { users } = (await response.json()) as { users: object[] };
    await route.fulfill({ response, json: { users: [...users, ...people] } });
  });
}

async function startComment(page: Page, text: string): Promise<void> {
  await paragraph(page, text).dblclick({ position: { x: 12, y: 8 } });
  await page.getByRole("button", { name: "New comment" }).first().click();
  await expect(composerOf(page)).toBeFocused();
}

test("a comment mentions a person by name, sends with the keyboard and keeps codes out of sight", async ({
  ownerPage: page,
}) => {
  const id = await newDoc(page, "Mention in a comment");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  await startComment(page, "on-call");
  await expect(panelOf(page)).toContainText("On this text");

  await page.keyboard.type("Ask @nor");
  await expect(page.getByRole("option", { name: "Nora Ellis" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(composerOf(page)).toHaveValue("Ask @Nora Ellis ");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(composerOf(page)).toHaveValue("Ask ");

  await panelOf(page).getByRole("combobox", { name: "Mention someone" }).click();
  await expect(page.getByRole("combobox", { name: "Find a person" })).toBeFocused();
  await page.keyboard.type("e2e owner");
  await page.keyboard.press("Enter");
  await expect(composerOf(page)).toBeFocused();
  await expect(composerOf(page)).toHaveValue("Ask @e2e owner ");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second line");
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/comments"));
  await page.keyboard.press("Control+Enter");
  const { body } = (await sent).postDataJSON() as { body: string };
  expect(body).toMatch(/^Ask @\[e2e owner\]\(mention:[^)]+\) \nSecond line$/);
  await expect(panelOf(page).getByRole("article")).toContainText("Ask @e2e owner");
  await expect(panelOf(page)).not.toContainText("mention:");
});

test("Escape closes one level at a time and closing gives the focus back to the document", async ({
  ownerPage: page,
}) => {
  const id = await newDoc(page, "Escape levels");
  await openDoc(page, id);
  await startComment(page, "on-call");
  await page.keyboard.type("Keep this @");
  await expect(page.locator("[data-people-menu]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-people-menu]")).toHaveCount(0);
  await expect(composerOf(page)).toHaveValue("Keep this @");

  await page.keyboard.press("Escape");
  await expect(panelOf(page).getByRole("alertdialog")).toContainText("Discard comment?");
  await expect(panelOf(page).getByRole("button", { name: "Keep writing" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panelOf(page).getByRole("alertdialog")).toHaveCount(0);
  await expect(composerOf(page)).toHaveValue("Keep this @");

  await panelOf(page).getByRole("button", { name: "Close" }).click();
  await panelOf(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(panelOf(page)).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toBeFocused();
});

test("a failed send, a lost permission and a failed assignment keep what the person had", async ({
  ownerPage: page,
}) => {
  const id = await newDoc(page, "Failed actions");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  await addThread(page, id, "second week", "First thread");
  await openDoc(page, id);
  await startComment(page, "on-call");
  await page.keyboard.type("Do not lose me");

  let answer: "offline" | "forbidden" = "offline";
  await page.route(`**/api/artifacts/${id}/comments`, (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return answer === "offline" ? route.abort() : route.fulfill({ status: 403, json: { error: "forbidden" } });
  });
  await panelOf(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panelOf(page)).toContainText("Not sent. Check your connection and try again.");
  await expect(composerOf(page)).toHaveValue("Do not lose me");
  answer = "forbidden";
  await panelOf(page).getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panelOf(page)).toContainText("Your access changed. You can no longer do this.");
  await expect(composerOf(page)).toHaveValue("Do not lose me");

  await page.route("**/assign", (route) => route.abort());
  const assign = panelOf(page).getByRole("combobox", { name: /^Assign thread by/ });
  await assign.click();
  await page.keyboard.type("nora");
  await page.keyboard.press("Enter");
  await expect(panelOf(page)).toContainText("Not assigned. Check your connection and try again.");
  await expect(assign).toContainText("Unassigned");
});

test("resolving moves on, Resolved brings the thread back and deleting asks first", async ({ ownerPage: page }) => {
  const id = await newDoc(page, "Resolve and delete");
  await openDoc(page, id);
  const later = await addThread(page, id, "Friday", "Later in the text");
  const first = await addThread(page, id, "second week", "First in the text");
  await openDoc(page, id, `#comment-${first}`);
  const card = (thread: string) => panelOf(page).locator(`[data-comment-card-id="${thread}"]`);
  await expect(card(first)).toHaveAttribute("data-active", "true");
  await expect(page).toHaveURL(new RegExp(`#c-${first}$`));
  await page.reload();
  await expect(card(first)).toHaveAttribute("data-active", "true", { timeout: 15_000 });
  await expect(panelOf(page).getByRole("article").first()).toContainText("First in the text");

  await card(first)
    .getByRole("button", { name: /^Resolve thread by/ })
    .click();
  await expect(card(first)).toHaveCount(0);
  await expect(card(later).locator(":focus")).toHaveCount(1);
  await panelOf(page).getByRole("button", { name: "Resolved 1" }).click();
  await expect(card(first)).toContainText("Resolved");
  await card(first)
    .getByRole("button", { name: /^Reopen thread by/ })
    .click();
  await expect(panelOf(page).getByRole("button", { name: /^Resolved/ })).toHaveCount(0);

  await card(later)
    .getByRole("button", { name: /^More actions for the comment/ })
    .click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(card(later)).toContainText("Delete this comment? This cannot be undone.");
  await card(later).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(card(later)).toHaveCount(0);
  await expect(card(first)).toBeVisible();
});

test("a thread by someone else is unread until opened, and a reader gets no controls", async ({ ownerPage: page }) => {
  const id = await newDoc(page, "Read state and readers");
  await openDoc(page, id);
  const thread = await addThread(page, id, "second week", "Written by someone else");
  let canComment = true;
  let gone = false;
  await rewriteComments(page, id, (listing) => ({
    canComment,
    comments: gone ? [] : listing.comments.map((entry) => ({ ...entry, author: NORA, authorId: NORA.id })),
  }));
  await openDoc(page, id);
  await page.getByRole("button", { name: "Show comments" }).click();
  await expect(panelOf(page).getByRole("heading", { name: "Comments", exact: true })).toBeFocused();
  await expect(panelOf(page).getByText("Unread", { exact: true })).toBeVisible();
  await panelOf(page).getByRole("button", { name: "Open thread by Nora Ellis" }).click();
  await expect(panelOf(page).getByText("Unread", { exact: true })).toHaveCount(0);
  await panelOf(page).getByRole("button", { name: "React to the comment by Nora Ellis" }).click();
  await page.getByRole("button", { name: "Celebrate" }).click();
  await expect(panelOf(page).getByRole("button", { name: "Celebrate, 1" })).toBeVisible();
  await expect(panelOf(page).getByText("Unread", { exact: true })).toHaveCount(0);

  gone = true;
  await panelOf(page).getByRole("button", { name: "Celebrate, 1" }).click();
  await expect(panelOf(page)).toContainText("This comment was deleted.");
  await expect(panelOf(page)).toContainText("No open comments");

  gone = false;
  canComment = false;
  await openDoc(page, id, `#c-${thread}`);
  await expect(panelOf(page)).toContainText("You can read comments here. Ask the owner for access to comment.");
  await expect(panelOf(page)).toContainText("Written by someone else");
  await expect(panelOf(page).getByRole("textbox")).toHaveCount(0);
  await expect(panelOf(page).getByRole("combobox")).toHaveCount(0);
  await expect(panelOf(page).getByRole("button", { name: /^(Resolve|React|More actions|Assign)/ })).toHaveCount(0);
});

test("the people menus explain loading, failure and being alone, and fit long names", async ({ ownerPage: page }) => {
  const id = await newDoc(page, "People states");
  let release = (): void => {};
  let mode: "wait" | "fail" | "alone" | "long" = "wait";
  await page.route(`**/api/artifacts/${id}/comments/participants`, async (route) => {
    if (mode === "fail") return route.abort();
    if (mode === "wait") await new Promise<void>((resolve) => (release = resolve));
    const response = await route.fetch();
    const { users } = (await response.json()) as { users: object[] };
    await route.fulfill({ response, json: { users: mode === "long" ? [...users, LONG] : users } });
  });
  await openDoc(page, id);
  await startComment(page, "on-call");
  const mention = panelOf(page).getByRole("combobox", { name: "Mention someone" });
  const status = page.getByRole("dialog").or(page.locator("[data-radix-popper-content-wrapper]"));
  await mention.click();
  await expect(status.getByText("Loading people")).toBeVisible();
  mode = "alone";
  release();
  await expect(status.getByText("Only you have access. Share this doc to mention others.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panelOf(page)).toBeVisible();

  mode = "long";
  await mention.click();
  const option = page.getByRole("option", { name: /Maximiliana/ });
  await expect(option).toBeVisible();
  const box = (await option.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press("Escape");

  mode = "fail";
  await page.reload();
  await expect(paragraph(page, "on-call")).toBeVisible({ timeout: 15_000 });
  await startComment(page, "on-call");
  await mention.click();
  await expect(status.getByText("Could not load people.")).toBeVisible();
  mode = "long";
  await status.getByRole("button", { name: "Try again" }).click();
  await expect(option).toBeVisible();
});

test("on a phone the panel is a sheet with 44 px targets that stays above the keyboard", async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "Phone comments");
  await openDoc(page, id);
  await startComment(page, "on-call");
  await page.keyboard.type("Written on a phone");
  const sizes = await panelOf(page)
    .locator("button:visible")
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect()).map((box) => [box.width, box.height]),
    );
  for (const [width, height] of sizes) {
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);
  }
  await panelOf(page).getByRole("combobox", { name: "Mention someone" }).click();
  await expect(page.getByRole("dialog", { name: "Mention someone" })).toBeVisible();
  expect((await page.getByRole("option").first().boundingBox())!.height).toBe(44);
  await page.keyboard.press("Escape");
  await expect(composerOf(page)).toHaveValue("Written on a phone");

  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => 500 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await composerOf(page).focus();
  await expect
    .poll(async () => {
      const box = await panelOf(page).getByRole("button", { name: "Comment", exact: true }).boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
    })
    .toBeLessThanOrEqual(500);
});
