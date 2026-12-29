import type { Locator, Page } from "@playwright/test";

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

async function expectPeopleSheetOpensAtSearch(page: Page, control: Locator, name: string | RegExp): Promise<void> {
  await control.click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Find a person" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  for (const key of ["Enter", "Space", "ArrowDown"]) {
    await control.focus();
    await page.keyboard.press(key);
    await expect(dialog).toBeVisible();
    const field = dialog.getByRole("combobox", { name: "Find a person" });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
}

test("on a phone the people sheets focus Find a person in the new comment composer", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "Phone composer focus");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  await startComment(page, "on-call");
  await expectPeopleSheetOpensAtSearch(
    page,
    panelOf(page).getByRole("combobox", { name: "Mention someone" }),
    "Mention someone",
  );
  await expectPeopleSheetOpensAtSearch(
    page,
    panelOf(page).getByRole("combobox", { name: "Assign comment" }),
    "Assign comment",
  );
});

test("on a phone the people sheets focus Find a person in a saved thread", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "Phone thread focus");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  const thread = await addThread(page, id, "Friday", "Saved thread for focus");
  await openDoc(page, id, `#comment-${thread}`);
  const card = panelOf(page).locator(`[data-comment-card-id="${thread}"]`);
  await expect(card).toBeVisible();
  await expectPeopleSheetOpensAtSearch(
    page,
    card.getByRole("combobox", { name: "Mention someone" }),
    "Mention someone",
  );
  await expectPeopleSheetOpensAtSearch(
    page,
    card.getByRole("combobox", { name: /^Assign thread by/ }),
    /^Assign thread by/,
  );
});

test("on a phone the people sheet filters at once, keeps the draft and returns focus", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "Phone people sheet");
  await addPeople(page, id, [NORA, { id: "theo-brandt-0002", name: "Theo Brandt", image: null }]);
  await openDoc(page, id);
  await startComment(page, "on-call");
  await page.keyboard.type("Draft text");
  const panel = panelOf(page);
  const composer = composerOf(page);
  const mention = panel.getByRole("combobox", { name: "Mention someone" });
  const assign = panel.getByRole("combobox", { name: "Assign comment" });

  const assignDialog = page.getByRole("dialog", { name: "Assign comment" });
  const assignField = assignDialog.getByRole("combobox", { name: "Find a person" });
  await assign.click();
  await expect(assignDialog).toBeVisible();
  await expect(assignField).toBeFocused();
  const activeOption = assignDialog.locator('[role="option"][data-row-active="true"]');
  const activeText = async () => (await activeOption.textContent()) ?? "";
  expect(await activeText()).toBe("Unassigned");
  await page.keyboard.press("ArrowDown");
  expect(await activeText()).not.toBe("Unassigned");
  await page.keyboard.press("ArrowUp");
  expect(await activeText()).toBe("Unassigned");
  await page.keyboard.press("End");
  expect(await activeText()).not.toBe("Unassigned");
  await page.keyboard.press("Home");
  expect(await activeText()).toBe("Unassigned");
  await page.keyboard.type("theo");
  await expect(assignDialog.getByRole("option")).toHaveCount(1);
  await expect(assignDialog.getByRole("option", { name: "Theo Brandt" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(assignDialog).toHaveCount(0);
  await expect(assign).toContainText("Theo Brandt");
  await expect(assign).toBeFocused();
  await expect(composer).toHaveValue("Draft text");

  await assign.click();
  await expect(assignField).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(assignDialog).toHaveCount(0);
  await expect(assign).toBeFocused();
  await expect(assign).toContainText("Theo Brandt");
  await expect(composer).toHaveValue("Draft text");

  for (const how of ["Escape", "Close", "outside"] as const) {
    await assign.click();
    await expect(assignDialog).toBeVisible();
    await expect(assignField).toBeFocused();
    if (how === "Escape") await page.keyboard.press("Escape");
    else if (how === "Close") await assignDialog.getByRole("button", { name: "Close" }).click();
    else {
      await page.waitForTimeout(50);
      await page.mouse.click(8, 8);
    }
    await expect(assignDialog).toHaveCount(0);
    await expect(assign).toBeFocused();
    await expect(composer).toHaveValue("Draft text");
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
  }

  const mentionDialog = page.getByRole("dialog", { name: "Mention someone" });
  const mentionField = mentionDialog.getByRole("combobox", { name: "Find a person" });
  await mention.click();
  await expect(mentionDialog).toBeVisible();
  await expect(mentionField).toBeFocused();
  await page.keyboard.type("nora");
  await expect(mentionDialog.getByRole("option")).toHaveCount(1);
  await expect(mentionDialog.getByRole("option", { name: "Nora Ellis" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(mentionDialog).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Draft text @Nora Ellis ");

  for (const how of ["Escape", "Close", "outside"] as const) {
    await mention.click();
    await expect(mentionDialog).toBeVisible();
    await expect(mentionField).toBeFocused();
    if (how === "Escape") await page.keyboard.press("Escape");
    else if (how === "Close") await mentionDialog.getByRole("button", { name: "Close" }).click();
    else {
      await page.waitForTimeout(50);
      await page.mouse.click(8, 8);
    }
    await expect(mentionDialog).toHaveCount(0);
    await expect(mention).toBeFocused();
    await expect(composer).toHaveValue("Draft text @Nora Ellis ");
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    await expect(panel).toBeVisible();
  }
});

test("on a phone the people sheet stays above the simulated keyboard", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "Phone people keyboard");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  await startComment(page, "on-call");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => 500 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await panelOf(page).getByRole("combobox", { name: "Assign comment" }).click();
  const dialog = page.getByRole("dialog", { name: "Assign comment" });
  await expect(dialog).toBeVisible();
  const field = dialog.getByRole("combobox", { name: "Find a person" });
  await expect(field).toBeFocused();
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
    })
    .toBeLessThanOrEqual(500);
  const sheet = (await dialog.boundingBox())!;
  expect(sheet.y).toBeGreaterThanOrEqual(0);
  const fieldBox = (await field.boundingBox())!;
  expect(fieldBox.y).toBeGreaterThanOrEqual(sheet.y);
  expect(fieldBox.y + fieldBox.height).toBeLessThanOrEqual(500);
  const optionBox = (await dialog.getByRole("option").first().boundingBox())!;
  expect(optionBox.y).toBeGreaterThanOrEqual(0);
  expect(optionBox.y + optionBox.height).toBeLessThanOrEqual(500);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("on a phone a select without the prop still focuses its list in the sheet", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await newDoc(page, "Phone sort focus");
  await page.getByRole("combobox", { name: "Sort artifacts" }).click();
  const dialog = page.getByRole("dialog", { name: "Sort artifacts" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("listbox", { name: "Sort artifacts" })).toBeFocused();
});

test("on a phone a select without the prop adds no visualViewport listener and keeps its sheet style", async ({
  ownerPage: page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await newDoc(page, "Phone sort listener");
  await page.evaluate(() => {
    const target = window as unknown as { __visualViewportAdds: string[] };
    target.__visualViewportAdds = [];
    const viewport = window.visualViewport;
    if (viewport === null || viewport === undefined) return;
    const original = EventTarget.prototype.addEventListener;
    viewport.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "resize" || type === "scroll") target.__visualViewportAdds.push(type);
      original.call(viewport, type, listener, options);
    } as typeof viewport.addEventListener;
  });
  await page.getByRole("combobox", { name: "Sort artifacts" }).click();
  const dialog = page.getByRole("dialog", { name: "Sort artifacts" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("listbox", { name: "Sort artifacts" })).toBeFocused();
  const adds = () =>
    page.evaluate(() => (window as unknown as { __visualViewportAdds: string[] }).__visualViewportAdds);
  expect(await adds()).toEqual([]);
  const beforeStyle = await dialog.getAttribute("style");
  await page.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => 500 });
    viewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForTimeout(100);
  expect(await adds()).toEqual([]);
  expect(await dialog.getAttribute("style")).toBe(beforeStyle);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeGreaterThan(500);
});

test("typing an at sign in the composer and in the body keeps focus in the text", async ({ ownerPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = await newDoc(page, "At sign focus");
  await addPeople(page, id, [NORA]);
  await openDoc(page, id);
  await startComment(page, "on-call");
  const composer = composerOf(page);
  await page.keyboard.type("Ask @");
  await expect(page.locator("[data-people-menu]")).toBeVisible();
  await expect(composer).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-people-menu]")).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Ask @");

  await panelOf(page).getByRole("button", { name: "Close" }).click();
  await expect(panelOf(page).getByRole("alertdialog")).toContainText("Discard comment?");
  await panelOf(page).getByRole("button", { name: "Discard", exact: true }).click();
  await expect(panelOf(page)).toHaveCount(0);
  const para = paragraph(page, "on-call");
  await para.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" @");
  await expect(page.locator("[data-people-menu]")).toBeVisible();
  await expect(page.locator(".ProseMirror")).toBeFocused();
  await expect(para).toContainText("@");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-people-menu]")).toHaveCount(0);
  await expect(page.locator(".ProseMirror")).toBeFocused();
});
