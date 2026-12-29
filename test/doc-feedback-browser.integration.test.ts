import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { chromium, type Page } from "playwright-core";

import { publicResource } from "../apps/api/src/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  callMcp,
  draftState,
  earnToken,
  heading,
  nodeIdOf,
  okState,
  openEditor,
  paragraph,
  rawState,
  seedArtifact,
  startHarness,
  waitSaved,
} from "./helpers/doc-collab-browser.ts";

const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const NO_BROWSER = existsSync(chromium.executablePath())
  ? false
  : "Playwright Chromium not installed; browser e2e covers this";
const SKIP_BROWSER = SKIP || NO_BROWSER;
const MOD = process.platform === "darwin" ? "Meta" : "Control";

type FeedbackElement = {
  id: string;
  textContent: string | null;
  innerText: string | null;
  tagName: string;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  getBoundingClientRect: () => {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
  scrollLeft: number;
  scrollWidth: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  style: { getPropertyValue: (name: string) => string };
  querySelector: <T = FeedbackElement>(selector: string) => T | null;
  querySelectorAll: <T = FeedbackElement>(selector: string) => ArrayLike<T>;
  focus: (options?: { preventScroll?: boolean }) => void;
  dispatchEvent: (event: unknown) => boolean;
  contains: (node: unknown) => boolean;
  closest: (selector: string) => FeedbackElement | null;
};

declare const document: {
  querySelector: <T = FeedbackElement>(selector: string) => T | null;
  querySelectorAll: <T = FeedbackElement>(selector: string) => ArrayLike<T>;
  activeElement: FeedbackElement | null;
  body: FeedbackElement;
  documentElement: { dataset: { theme?: string } };
  visibilityState: string;
  addEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
};
declare const window: {
  history: { pushState: (data: unknown, title: string, url: string) => void };
  dispatchEvent: (event: Event) => boolean;
  getSelection: () => {
    toString: () => string;
    anchorNode: FeedbackElement | null;
    focusNode: FeedbackElement | null;
  } | null;
  innerHeight: number;
  innerWidth: number;
  location: { search: string };
  visualViewport: {
    width: number;
    height: number;
    offsetTop: number;
    offsetLeft: number;
    scale: number;
    addEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
    removeEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
    dispatchEvent: (event: unknown) => boolean;
  } | null;
  addEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void, capture?: boolean) => void;
  requestAnimationFrame: (callback: () => void) => number;
  setTimeout: (handler: () => void, ms: number) => number;
  clearTimeout: (handle: number) => void;
};
declare function getComputedStyle(element: unknown): {
  position: string;
  borderColor: string;
  borderRadius: string;
  maxWidth: string;
  backgroundColor: string;
  animationName: string;
  paddingBottom: string;
  bottom: string;
  getPropertyValue: (name: string) => string;
};
declare class Event {
  constructor(type: string);
}
declare class MutationObserver {
  constructor(callback: () => void);
  observe(target: unknown, options: Record<string, unknown>): void;
  disconnect(): void;
}
declare class DataTransfer {
  readonly items: { add(file: File): void };
  setData(type: string, value: string): void;
}
declare class File {
  constructor(parts: unknown[], name: string, options?: { type?: string });
}
declare class ClipboardEvent {
  constructor(type: string, init?: { clipboardData?: unknown; bubbles?: boolean; cancelable?: boolean });
}

const bodyTopOf = (page: Page): Promise<number> =>
  page.evaluate(() => document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1);

const activeOf = (page: Page): Promise<{ isEditor: boolean; label: string; toastId: string | null }> =>
  page.evaluate(() => {
    const active = document.activeElement;
    return {
      isEditor: active === document.querySelector(".doc-editor-content"),
      label: active?.getAttribute("aria-label") ?? active?.textContent?.trim() ?? "",
      toastId: active?.closest("[data-toast-id]")?.getAttribute("data-toast-id") ?? null,
    };
  });

const editorSelectionOf = (page: Page): Promise<{ from: number; to: number; text: string }> =>
  page.evaluate(() => {
    const content = document.querySelector<{
      editor?: {
        state: { selection: { from: number; to: number }; doc: { textBetween: (from: number, to: number) => string } };
      };
    }>(".doc-editor-content");
    const selection = content?.editor?.state.selection;
    return {
      from: selection?.from ?? -1,
      to: selection?.to ?? -1,
      text:
        selection === undefined || content?.editor === undefined
          ? (window.getSelection()?.toString() ?? "")
          : content.editor.state.doc.textBetween(selection.from, selection.to),
    };
  });

const waitCollapsedSelection = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => {
      const content = document.querySelector<{
        editor?: { state: { selection: { from: number; to: number } } };
      }>(".doc-editor-content");
      const selection = content?.editor?.state.selection;
      return selection !== undefined && selection.from === selection.to;
    },
    null,
    { timeout: 3_000 },
  );
};

const waitRangeSelection = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => {
      const content = document.querySelector<{
        editor?: { state: { selection: { from: number; to: number } } };
      }>(".doc-editor-content");
      const selection = content?.editor?.state.selection;
      return selection !== undefined && selection.from < selection.to;
    },
    null,
    { timeout: 3_000 },
  );
};

const placeCaretAtParagraphEnd = async (page: Page, paragraphLocator: ReturnType<Page["locator"]>): Promise<void> => {
  const box = await paragraphLocator.boundingBox();
  assert.ok(box !== null, "paragraph has a box");
  await paragraphLocator.click({ position: { x: 120, y: box.height / 2 } });
  await waitCollapsedSelection(page);
  await page.waitForTimeout(80);
};

const waitHint = async (page: Page, message: string): Promise<void> => {
  await page.waitForFunction(
    (text) => {
      const hint = document.querySelector(".doc-hint");
      return hint !== null && (hint.textContent ?? "").includes(text);
    },
    message,
    { timeout: 5_000 },
  );
};

const clickToolbar = async (page: Page, label: string): Promise<void> => {
  await page.locator(`.doc-toolbar button[aria-label="${label}"]`).first().click();
};

const dispatchImagePaste = async (page: Page, names: readonly string[], mime = "image/png"): Promise<void> => {
  await page.evaluate(
    ({ fileNames, type }) => {
      const transfer = new DataTransfer();
      for (const name of fileNames) {
        transfer.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, { type }));
      }
      const target = document.querySelector(".doc-editor-content");
      if (target === null) throw new Error("missing editor");
      target.focus();
      target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { fileNames: [...names], type: mime },
  );
};

const installAnnouncerProbe = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const host = globalThis as unknown as {
      __feedbackAnnouncer?: string[];
      __feedbackObserver?: MutationObserver;
    };
    if (document.querySelector('[data-testid="doc-announcer"]') === null) throw new Error("missing announcer");
    host.__feedbackAnnouncer = [];
    const events = host.__feedbackAnnouncer;
    let last: string | null = null;
    const record = (): void => {
      const current = document.querySelector('[data-testid="doc-announcer"]')?.textContent ?? "";
      if (current === last) return;
      last = current;
      events.push(current);
    };
    host.__feedbackObserver?.disconnect();
    const observer = new MutationObserver(record);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    host.__feedbackObserver = observer;
    record();
  });
};

const announcerEvents = (page: Page): Promise<string[]> =>
  page.evaluate(() => (globalThis as unknown as { __feedbackAnnouncer?: string[] }).__feedbackAnnouncer ?? []);

const waitEditorReady = async (page: Page): Promise<void> => {
  await page.waitForSelector(".doc-editor-content", { timeout: 20_000 });
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
      document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
    null,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(150);
};

const triggerTitleError = async (page: Page): Promise<void> => {
  await page.getByLabel("Document title").fill("");
  await page.keyboard.press("Enter");
  await page.locator('[data-toast-tone="error"]').first().waitFor({ state: "visible", timeout: 5_000 });
  await page.waitForTimeout(120);
};

const dismissAllToasts = async (page: Page): Promise<void> => {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const buttons = page.locator('button[aria-label="Dismiss notification"]');
    if ((await buttons.count()) === 0) break;
    await buttons.first().click();
    await page.waitForTimeout(80);
  }
};

const seedDoc = async (
  harness: Awaited<ReturnType<typeof startHarness>>,
  name: string,
  title: string,
): Promise<{ artifactId: string; cookie: string; paragraphIds: string[] }> => {
  const account = await seedTrustedAccount(harness.database, { name });
  const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
  const titleId = nodeIdOf(901);
  const firstId = nodeIdOf(902);
  const secondId = nodeIdOf(903);
  const state = okState(
    rawState([
      heading(titleId, title, 1),
      paragraph(firstId, "The first paragraph seeds a feedback check."),
      paragraph(secondId, "Links, images and tables stay where the author left them."),
    ]),
  );
  const artifactId = await seedArtifact(harness.database.pool, {
    ownerId: account.userId,
    editorId: account.userId,
    state,
    title,
  });
  return { artifactId, cookie, paragraphIds: [firstId, secondId] };
};

test(
  "Docs missing-step hints keep geometry, focus and selection and repeat their announcement",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Hints Owner", "Feedback hints");
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        await placeCaretAtParagraphEnd(page, first);
        const baselineTop = await bodyTopOf(page);
        const baselineSelection = await editorSelectionOf(page);
        const baselineActive = await activeOf(page);
        assert.equal(baselineActive.isEditor, true, "the caret starts in the text");
        await installAnnouncerProbe(page);

        await clickToolbar(page, "Link");
        await page.waitForTimeout(80);
        const topAfterLink = await bodyTopOf(page);
        const noticeText = await page
          .locator(".doc-notice")
          .allTextContents()
          .then((parts) => parts.join(" "));
        assert.equal(
          topAfterLink,
          baselineTop,
          `clicking Link with no selection keeps the document top fixed (was ${baselineTop}, became ${topAfterLink}, notice ${JSON.stringify(noticeText)})`,
        );
        assert.equal(await page.locator(".doc-notice").count(), 0, "no notice bar is rendered");
        await waitHint(page, "Select some text before adding a link.");

        const linkButton = page.locator('.doc-toolbar button[aria-label="Link"]').first();
        const hintInfo = await page.evaluate(() => {
          const hint = document.querySelector(".doc-hint");
          const control = document.querySelector('.doc-toolbar button[aria-label="Link"]');
          return {
            role: hint?.getAttribute("role") ?? null,
            hintId: hint?.id ?? "",
            describedBy: control?.getAttribute("aria-describedby") ?? "",
            pressed: control?.getAttribute("aria-pressed"),
            hintTop: hint?.getBoundingClientRect().top ?? -1,
            controlTop: control?.getBoundingClientRect().top ?? -1,
            hintBottom: hint?.getBoundingClientRect().bottom ?? -1,
          };
        });
        assert.equal(hintInfo.role, "presentation", "the hint is an accessible description, not a dialog");
        assert.ok(hintInfo.hintId.length > 0, "the hint has an id");
        assert.equal(hintInfo.describedBy, hintInfo.hintId, "the Link control is described by the hint");
        assert.equal(hintInfo.pressed, null, "the control is not aria-pressed while the hint is open");
        assert.ok(
          hintInfo.hintBottom <= hintInfo.controlTop,
          `the hint sits above the control (hint bottom ${hintInfo.hintBottom}, control top ${hintInfo.controlTop})`,
        );
        assert.equal(await bodyTopOf(page), baselineTop, "the hint does not shift the document");
        const afterHintActive = await activeOf(page);
        assert.equal(afterHintActive.isEditor, true, "clicking Link with no selection keeps focus in the text");
        assert.deepEqual(await editorSelectionOf(page), baselineSelection, "selection and caret stay put");
        assert.equal(await linkButton.getAttribute("aria-pressed"), null);
        const firstAnnouncements = await announcerEvents(page);
        assert.ok(
          firstAnnouncements.some((entry) => entry.includes("Select some text before adding a link.")),
          `the hint is announced politely: ${JSON.stringify(firstAnnouncements)}`,
        );

        const beforeRepeat = await announcerEvents(page);
        await clickToolbar(page, "Link");
        await page.waitForTimeout(120);
        assert.equal(await page.locator(".doc-hint").count(), 1, "a second press keeps one hint open");
        const repeatAnnouncements = (await announcerEvents(page)).slice(beforeRepeat.length);
        assert.ok(
          repeatAnnouncements.some((entry) => entry.includes("Select some text before adding a link.")),
          `a second press announces the hint again: ${JSON.stringify(repeatAnnouncements)}`,
        );

        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".doc-hint").count(), 0, "Escape closes the hint");
        assert.equal((await activeOf(page)).isEditor, true, "Escape keeps focus in the text");
        assert.deepEqual(await editorSelectionOf(page), baselineSelection, "Escape keeps the caret");
        assert.equal(await bodyTopOf(page), baselineTop);

        await clickToolbar(page, "Link");
        await waitHint(page, "Select some text before adding a link.");
        const second = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[1]}"]`);
        await placeCaretAtParagraphEnd(page, second);
        assert.equal(await page.locator(".doc-hint").count(), 0, "a press outside closes the hint");
        assert.equal(await bodyTopOf(page), baselineTop, "the outside press keeps the document top fixed");
        await placeCaretAtParagraphEnd(page, first);

        await clickToolbar(page, "Link");
        await waitHint(page, "Select some text before adding a link.");
        await page.getByRole("button", { name: "Dismiss hint" }).click();
        assert.equal(await page.locator(".doc-hint").count(), 0, "the close button dismisses the hint");
        assert.equal((await activeOf(page)).isEditor, true, "dismissing with the pointer keeps focus in the text");
        assert.deepEqual(await editorSelectionOf(page), baselineSelection);

        await clickToolbar(page, "Link");
        await waitHint(page, "Select some text before adding a link.");
        await page.keyboard.type("x");
        await page.waitForFunction(() => document.querySelector(".doc-hint") === null, null, { timeout: 3_000 });
        assert.equal(await bodyTopOf(page), baselineTop, "typing closes the hint without moving the document");
        await page.keyboard.press("Backspace");
        await waitSaved(page);

        await placeCaretAtParagraphEnd(page, first);
        await clickToolbar(page, "Link");
        await waitHint(page, "Select some text before adding a link.");
        await page.keyboard.press("Shift+ArrowLeft");
        await waitRangeSelection(page);
        await page.waitForFunction(() => document.querySelector(".doc-hint") === null, null, { timeout: 3_000 });
        assert.equal(
          await page.getByRole("dialog", { name: "Link editor" }).count(),
          0,
          "selecting text closes the hint and never opens the link editor",
        );
        await page.keyboard.press(`${MOD}+k`);
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "hidden", timeout: 5_000 });
        await page.waitForTimeout(120);

        await placeCaretAtParagraphEnd(page, first);
        const beforeModK = await editorSelectionOf(page);
        const topBeforeModK = await bodyTopOf(page);
        assert.equal((await activeOf(page)).isEditor, true, "the editor has focus before Mod-K");
        assert.equal(
          beforeModK.from,
          beforeModK.to,
          `the caret is collapsed before Mod-K: ${JSON.stringify(beforeModK)}`,
        );
        await page.keyboard.press(`${MOD}+k`);
        await waitHint(page, "Select some text before adding a link.");
        assert.equal(await bodyTopOf(page), topBeforeModK, "Mod-K without selection keeps the document top fixed");
        assert.equal((await activeOf(page)).isEditor, true, "Mod-K keeps focus in the text");
        assert.deepEqual(await editorSelectionOf(page), beforeModK, "Mod-K keeps carets and selection");
        assert.equal(await page.getByRole("dialog", { name: "Link editor" }).count(), 0);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator(".doc-hint").count(), 0);

        await clickToolbar(page, "Lists and indentation");
        await page.getByRole("menuitem", { name: "Indent" }).click();
        await waitHint(page, "Place the cursor in a list item to indent it.");
        const listsHint = await page.evaluate(() => {
          const hint = document.querySelector(".doc-hint");
          const control = document.querySelector('.doc-toolbar button[aria-label="Lists and indentation"]');
          return {
            description: control?.getAttribute("aria-describedby") ?? "",
            hintId: hint?.id ?? "",
            top: hint?.getBoundingClientRect().top ?? -1,
            controlTop: control?.getBoundingClientRect().top ?? -1,
          };
        });
        assert.equal(listsHint.description, listsHint.hintId, "the indent hint is attached to Lists and indentation");
        assert.ok(listsHint.top < listsHint.controlTop, "the indent hint sits above its control");
        assert.equal(await bodyTopOf(page), topBeforeModK, "indent hint keeps the doc top fixed");
        await page.keyboard.press("Escape");

        await page.getByRole("button", { name: "New comment" }).click();
        await page
          .locator("#doc-comments-panel")
          .getByRole("textbox", { name: "New comment" })
          .waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await page.locator(".doc-hint").count(), 0, "a paragraph caret still targets its block");
        assert.equal(await page.locator('[data-toast-tone="error"]').count(), 0);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Hide comments" }).click();

        await page.getByRole("button", { name: "Mode: Editing" }).click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page.getByRole("button", { name: "Mode: Suggesting" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(150);
        await placeCaretAtParagraphEnd(page, first);
        const topBeforeSuggestedModK = await bodyTopOf(page);
        await page.keyboard.press(`${MOD}+k`);
        await waitHint(page, "Suggesting mode: write in the document to propose a change");
        assert.equal(await page.getByRole("dialog", { name: "Link editor" }).count(), 0);
        assert.equal(await bodyTopOf(page), topBeforeSuggestedModK);
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Mode: Suggesting" }).click();
        await page.getByRole("menuitemradio", { name: /Editing/ }).click();
        await page.getByRole("button", { name: "Mode: Editing" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(150);

        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.press("Shift+Home");
        await waitRangeSelection(page);
        const closedLinkTop = await bodyTopOf(page);
        await page.keyboard.press(`${MOD}+k`);
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await bodyTopOf(page), closedLinkTop, "opening the link editor keeps the document still");
        await page.locator("#doc-link-url").fill("not a url");
        await page.getByRole("button", { name: "Apply link" }).click();
        const linkError = page.locator("#doc-link-error");
        await linkError.waitFor({ state: "visible", timeout: 3_000 });
        assert.equal(await linkError.getAttribute("role"), "alert");
        assert.equal(
          (await linkError.textContent())?.includes("Enter a valid link or a section such as #getting-started."),
          true,
        );
        assert.equal(await page.locator("#doc-link-url").getAttribute("aria-invalid"), "true");
        assert.match((await page.locator("#doc-link-url").getAttribute("aria-describedby")) ?? "", /doc-link-error/);
        assert.equal(await bodyTopOf(page), closedLinkTop, "the URL error keeps the document still");
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await bodyTopOf(page), closedLinkTop, "closing the link editor keeps the baseline geometry");
        assert.equal(
          await bodyTopOf(page),
          baselineTop,
          "closing the link editor restores the original baseline geometry",
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs task toasts distinguish severity, update in place, persist, stack and support F8 and Escape safely",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Toasts Owner", "Feedback toasts");
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        const baselineTop = await bodyTopOf(page);
        await placeCaretAtParagraphEnd(page, first);
        await page.evaluate(() => {
          const host = globalThis as unknown as { __feedbackF8?: boolean[] };
          host.__feedbackF8 = [];
          window.addEventListener("keydown", (event) => {
            const keyEvent = event as unknown as { key: string; defaultPrevented: boolean };
            if (keyEvent.key === "F8") host.__feedbackF8?.push(keyEvent.defaultPrevented);
          });
        });

        await page.keyboard.press("F8");
        const withoutNotifications = await page.evaluate(
          () => (globalThis as unknown as { __feedbackF8?: boolean[] }).__feedbackF8 ?? [],
        );
        assert.deepEqual(withoutNotifications, [false], "F8 is not intercepted without notifications");
        assert.equal((await activeOf(page)).isEditor, true);

        await page.keyboard.type("!");
        await waitSaved(page);
        let publishCalls = 0;
        const publishGate: { release: (() => void) | null } = { release: null };
        await page.route("**/api/artifacts/*/document/publish", async (route) => {
          publishCalls += 1;
          if (publishCalls === 1) {
            await new Promise<void>((resolve) => {
              publishGate.release = resolve;
            });
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "boom" }),
            });
            return;
          }
          await route.continue();
        });
        const publishButton = page.locator('.doc-shell-header button[aria-label="Publish"]').first();
        await publishButton.click();
        while (publishGate.release === null) await page.waitForTimeout(20);
        const activeDuringPublish = await activeOf(page);
        publishGate.release();
        const publishError = page.locator('[data-toast-tone="error"]', {
          hasText: "The document could not be published.",
        });
        await publishError.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await bodyTopOf(page), baselineTop, "errors never move the document top");
        const publishAlert = await page.evaluate(() => {
          const card = document.querySelector('[data-toast-tone="error"]');
          const alert = document.querySelector('[data-toast-live="alert"]');
          return {
            alertRole: alert?.getAttribute("role") ?? null,
            alertLive: alert?.getAttribute("aria-live") ?? null,
            alertAtomic: alert?.getAttribute("aria-atomic") ?? null,
            cardText: card?.textContent ?? "",
            cardId: card?.getAttribute("data-toast-id") ?? "",
            cardKey: card?.getAttribute("data-toast-key") ?? "",
            border: card === null ? "" : getComputedStyle(card).borderColor,
            radius: card === null ? "" : getComputedStyle(card).borderRadius,
            maxWidth: card === null ? "" : getComputedStyle(card).maxWidth,
            keyboardShortcut: card?.getAttribute("aria-keyshortcuts") ?? "",
          };
        });
        assert.equal(publishAlert.alertRole, "alert");
        assert.equal(publishAlert.alertLive, "assertive");
        assert.equal(publishAlert.alertAtomic, "false");
        assert.equal(publishAlert.cardText.includes("Try again."), false, "the retry action replaces the sentence");
        assert.ok(publishAlert.cardId.length > 0);
        assert.equal(publishAlert.keyboardShortcut, "F8");
        assert.equal(publishAlert.radius, "10px");
        assert.ok(publishAlert.maxWidth.includes("420px"), `card max width is 420px: ${publishAlert.maxWidth}`);
        const activeAfterError = await activeOf(page);
        assert.deepEqual(activeAfterError, activeDuringPublish, "an arriving error never moves focus");

        await page.waitForTimeout(6_300);
        assert.equal(await publishError.count(), 1, "an error stays visible until dismissed or resolved");

        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.press("F8");
        const focusedOnError = await activeOf(page);
        assert.equal(focusedOnError.toastId, publishAlert.cardId, "F8 focuses the newest actionable card");
        const withNotification = await page.evaluate(
          () => (globalThis as unknown as { __feedbackF8?: boolean[] }).__feedbackF8 ?? [],
        );
        assert.deepEqual(withNotification, [false, true], "F8 handles the key only when a card is available");
        assert.equal((await activeOf(page)).label, "Try again", "F8 focuses the card action");
        await page.keyboard.press("Tab");
        assert.equal((await activeOf(page)).label, "Dismiss notification", "Tab reaches the dismiss control");
        await page.keyboard.press("Escape");
        assert.equal(await publishError.count(), 0, "Escape on the focused card closes it");
        await page.waitForFunction(
          () => document.activeElement === document.querySelector(".doc-editor-content"),
          null,
          {
            timeout: 3_000,
          },
        );
        assert.equal((await activeOf(page)).isEditor, true, "Escape returns focus to the editor");
        assert.equal(await bodyTopOf(page), baselineTop);

        await publishButton.click();
        const successToast = page.locator('[data-toast-tone="success"]', { hasText: /Published version \d+\./ });
        await successToast.waitFor({ state: "visible", timeout: 8_000 });
        assert.equal(await publishError.count(), 0, "a later success resolves the same task's error");
        const successInfo = await page.evaluate(() => {
          const region = document.querySelector('[data-toast-live="status"]');
          const card = document.querySelector('[data-toast-tone="success"]');
          return {
            role: region?.getAttribute("role") ?? null,
            live: region?.getAttribute("aria-live") ?? null,
            atomic: region?.getAttribute("aria-atomic") ?? null,
            bg: card === null ? "" : getComputedStyle(card).backgroundColor,
          };
        });
        assert.equal(successInfo.role, "status");
        assert.equal(successInfo.live, "polite");
        assert.equal(successInfo.atomic, "false");
        assert.ok(successInfo.bg.length > 0);
        await successToast.hover();
        await page.waitForTimeout(4_300);
        assert.equal(await successToast.count(), 1, "hover pauses the success timer");
        await page.mouse.move(10, 10);
        await page.waitForFunction(() => document.querySelector('[data-toast-tone="success"]') === null, null, {
          timeout: 5_000,
        });
        await page.unroute("**/api/artifacts/*/document/publish");

        const uploadGates: { one: (() => void) | null; two: (() => void) | null } = { one: null, two: null };
        let uploadCalls = 0;
        const assetSha = "b".repeat(64);
        await page.route("**/api/artifacts/*/assets", async (route) => {
          uploadCalls += 1;
          if (uploadCalls === 1) {
            await new Promise<void>((resolve) => {
              uploadGates.one = resolve;
            });
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "too_large" }),
            });
            return;
          }
          await new Promise<void>((resolve) => {
            uploadGates.two = resolve;
          });
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ id: assetSha, sha256: assetSha, contentType: "image/png", sizeBytes: 8 }),
          });
        });
        await dispatchImagePaste(page, ["first.png", "second.png"]);
        await page.waitForFunction(
          () =>
            document.querySelector('[data-toast-tone="progress"]')?.textContent?.includes("Uploading image…") === true,
          null,
          { timeout: 5_000 },
        );
        const progressCard = page.locator('[data-toast-tone="progress"]').first();
        const firstProgressId = await progressCard.getAttribute("data-toast-id");
        assert.equal(
          await progressCard.getAttribute("aria-keyshortcuts"),
          null,
          "progress cards do not advertise the F8 shortcut",
        );
        assert.equal(await progressCard.getAttribute("title"), null, "progress cards do not advertise F8 in a tooltip");
        if (uploadGates.one !== null) uploadGates.one();
        const uploadError = page.locator('[data-toast-tone="error"]', {
          hasText: "That image could not be used. Try PNG, JPEG, WebP or GIF.",
        });
        await uploadError.waitFor({ state: "visible", timeout: 5_000 });
        const uploadErrorId = await uploadError.getAttribute("data-toast-id");
        assert.equal(uploadErrorId, firstProgressId, "progress settles into its error in place");
        await page.waitForFunction(() => document.querySelectorAll('[data-toast-tone="progress"]').length === 1, null, {
          timeout: 5_000,
        });
        const secondProgressId = await page
          .locator('[data-toast-tone="progress"]')
          .last()
          .getAttribute("data-toast-id");
        assert.notEqual(secondProgressId, firstProgressId, "each upload has its own key");
        assert.equal(await uploadError.count(), 1, "the first failure stays while the next upload starts");
        if (uploadGates.two !== null) uploadGates.two();
        const uploadSuccess = page.locator('[data-toast-tone="success"]', { hasText: "Image inserted." });
        await uploadSuccess.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await uploadSuccess.getAttribute("data-toast-id"), secondProgressId);
        assert.equal(await uploadSuccess.getAttribute("aria-keyshortcuts"), null, "success cards do not advertise F8");
        assert.equal(await uploadSuccess.getAttribute("title"), null, "success cards do not advertise F8 in a tooltip");
        assert.equal(await uploadError.count(), 1, "a later success never erases another task's failure");
        await page.unroute("**/api/artifacts/*/assets");

        const errorVisible = page.locator('[data-toast-tone="error"]').first();
        await page.keyboard.press("Control+f");
        await page.getByRole("dialog", { name: "Find and replace" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "Find and replace" }).waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await errorVisible.count(), 1, "Escape with an error visible still closes find");

        const second = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[1]}"]`);
        await placeCaretAtParagraphEnd(page, second);
        await page.keyboard.press("Shift+Home");
        await waitRangeSelection(page);
        await page.keyboard.press(`${MOD}+k`);
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "Link editor" }).waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await errorVisible.count(), 1, "Escape with an error visible still closes the link editor");

        await placeCaretAtParagraphEnd(page, first);
        await first.hover();
        await page.getByRole("button", { name: /Block actions:/ }).click();
        await page.getByRole("menuitem", { name: "Select block" }).click();
        await page.locator(".doc-selection-bar").waitFor({ state: "visible", timeout: 5_000 });
        await page.keyboard.press("Escape");
        await page.locator(".doc-selection-bar").waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await errorVisible.count(), 1, "Escape with an error visible still clears block selection");

        const titleInput = page.getByLabel("Document title");
        await titleInput.fill("");
        await page.keyboard.press("Enter");
        const titleError = page.locator('[data-toast-tone="error"]', { hasText: "Enter a title to save." });
        await titleError.waitFor({ state: "visible", timeout: 5_000 });
        await titleInput.fill("Feedback toasts");
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          () =>
            document.querySelector('[data-toast-tone="error"]')?.textContent?.includes("Enter a title to save.") !==
            true,
          null,
          { timeout: 5_000 },
        );

        await page.waitForFunction(() => document.querySelectorAll('[data-toast-tone="success"]').length === 0, null, {
          timeout: 6_000,
        });
        await page.setViewportSize({ width: 390, height: 780 });
        await page.waitForTimeout(120);
        const mobileBaselineTop = await bodyTopOf(page);
        await page.route("**/api/artifacts/*/assets", async (route) => {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "too_large" }),
          });
        });
        await dispatchImagePaste(page, ["third.png", "fourth.png", "fifth.png"]);
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-toast-tone="error"]').length === 2 &&
            document.querySelector("[data-toast-more]")?.textContent?.trim() === "+2 more",
          null,
          { timeout: 8_000 },
        );
        await page.unroute("**/api/artifacts/*/assets");
        const mobileGeometry = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          const card = document.querySelector("[data-toast-tone]");
          const errorCard = document.querySelector('[data-toast-tone="error"]');
          const close = errorCard?.querySelector("button[aria-label='Dismiss notification']");
          const dock = document.querySelector(".doc-tabs-dock");
          return {
            bottom: region?.getBoundingClientRect().bottom ?? -1,
            viewportHeight: window.innerHeight,
            cardWidth: card?.getBoundingClientRect().width ?? -1,
            viewportWidth: window.innerWidth,
            closeWidth: close?.getBoundingClientRect().width ?? -1,
            closeHeight: close?.getBoundingClientRect().height ?? -1,
            dockTop: dock?.getBoundingClientRect().top ?? -1,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            visibleErrors: document.querySelectorAll('[data-toast-tone="error"]').length,
            more: document.querySelector("[data-toast-more]")?.textContent ?? null,
          };
        });
        assert.equal(mobileGeometry.viewportWidth, 390);
        assert.equal(mobileGeometry.viewportHeight, 780);
        assert.equal(mobileGeometry.visibleErrors, 2, "two cards show on mobile");
        assert.equal(mobileGeometry.more?.trim(), "+2 more");
        assert.ok(
          mobileGeometry.cardWidth <= mobileGeometry.viewportWidth - 32,
          `mobile card fits with 16px margins (${mobileGeometry.cardWidth})`,
        );
        assert.ok(mobileGeometry.closeWidth >= 44 && mobileGeometry.closeHeight >= 44, "mobile close target is 44px");
        assert.ok(
          mobileGeometry.bottom <= mobileGeometry.dockTop - 8,
          `toast stays clear of the dock (toast bottom ${mobileGeometry.bottom}, dock top ${mobileGeometry.dockTop})`,
        );
        assert.equal(mobileGeometry.bodyTop, mobileBaselineTop, "mobile keeps the document top fixed");

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-toast-tone="error"]').length === 3 &&
            document.querySelector("[data-toast-more]")?.textContent?.trim() === "+1 more",
          null,
          { timeout: 5_000 },
        );
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "dark";
        });
        await page.waitForTimeout(100);
        const desktopGeometry = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          const dock = document.querySelector(".doc-tabs-dock");
          const errorCards = Array.from(document.querySelectorAll('[data-toast-tone="error"]'));
          const card = document.querySelector('[data-toast-tone="error"]');
          return {
            bottom: region?.getBoundingClientRect().bottom ?? -1,
            dockTop: dock?.getBoundingClientRect().top ?? -1,
            errorCount: errorCards.length,
            more: document.querySelector("[data-toast-more]")?.textContent ?? null,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            cardBackground: card === null ? "" : getComputedStyle(card).backgroundColor,
            cardBorder: card === null ? "" : getComputedStyle(card).borderColor,
          };
        });
        assert.equal(desktopGeometry.errorCount, 3, "at most three cards show on desktop");
        assert.equal(desktopGeometry.more?.trim(), "+1 more");
        assert.ok(desktopGeometry.bottom <= desktopGeometry.dockTop - 8, "desktop toast stays clear of the dock");
        assert.equal(desktopGeometry.bodyTop, baselineTop);

        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.press("F8");
        const f8WithMultiple = await activeOf(page);
        assert.ok(f8WithMultiple.toastId !== null, "F8 focuses an error card when available");
        await page.keyboard.press("Escape");
        await page.waitForFunction(
          () => document.activeElement === document.querySelector(".doc-editor-content"),
          null,
          {
            timeout: 3_000,
          },
        );
        assert.equal((await activeOf(page)).isEditor, true);
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-toast-tone="error"]').length === 3 &&
            document.querySelector("[data-toast-more]") === null,
          null,
          { timeout: 5_000 },
        );
        await page.getByRole("button", { name: "Dismiss notification" }).first().click();
        await page.waitForFunction(() => document.querySelectorAll('[data-toast-tone="error"]').length === 2, null, {
          timeout: 5_000,
        });

        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
        await page.waitForTimeout(100);
        const lightTheme = await page.evaluate(() => {
          const card = document.querySelector('[data-toast-tone="error"]');
          return {
            theme: document.documentElement.dataset.theme,
            bodyBackground: getComputedStyle(document.body).backgroundColor,
            cardBackground: card === null ? "" : getComputedStyle(card).backgroundColor,
            cardBorder: card === null ? "" : getComputedStyle(card).borderColor,
          };
        });
        assert.equal(lightTheme.theme, "light");
        assert.notEqual(lightTheme.cardBackground, desktopGeometry.cardBackground);
        assert.notEqual(lightTheme.cardBorder, desktopGeometry.cardBorder);
        assert.ok(lightTheme.bodyBackground.length > 0);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs suggestion status stays in the header and mobile Link hints reveal the toolbar control",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Status Owner", "Feedback status");
      const desktop = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        const { page } = desktop;
        await installAnnouncerProbe(page);
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        await page.getByRole("button", { name: "Mode: Editing" }).click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page.getByRole("button", { name: "Mode: Suggesting" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(150);
        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.type("?");
        const status = page.locator('[data-testid="doc-suggestion-status"]');
        await status.waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForFunction(
          () => document.querySelector('[data-testid="doc-suggestion-status"]')?.textContent === "Suggestion pending",
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page
            .locator("[data-toast-tone]")
            .filter({ hasText: /Suggestion pending|Suggestion sent/ })
            .count(),
          0,
          "suggestion activity is not duplicated as a notification card",
        );
        await page.waitForFunction(
          () => document.querySelector('[data-testid="doc-suggestion-status"]')?.textContent === "Suggestion sent",
          null,
          { timeout: 10_000 },
        );
        await page.waitForFunction(
          () => document.querySelector('[data-testid="doc-announcer"]')?.textContent === "Suggestion sent",
          null,
          { timeout: 3_000 },
        );
        const announcements = await announcerEvents(page);
        assert.equal(
          announcements.filter((entry) => entry === "Suggestion sent").length,
          1,
          `suggestion completion is announced once: ${JSON.stringify(announcements)}`,
        );
        assert.equal(
          announcements.some((entry) => entry.includes("Suggestion pending") || entry.includes("Sending suggestion")),
          false,
          "pending and sending updates are not announced",
        );
        assert.equal(
          await page.locator("[data-toast-tone]").filter({ hasText: "Suggestion sent" }).count(),
          0,
          "completion stays in the header status, not a card",
        );
      } finally {
        await desktop.context.close();
      }

      const mobile = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
        viewport: { width: 390, height: 780 },
        touch: true,
      });
      try {
        const { page } = mobile;
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        await placeCaretAtParagraphEnd(page, first);
        const baselineTop = await bodyTopOf(page);
        const before = await page.evaluate(() => {
          const strip = document.querySelector(".doc-toolbar-scroll");
          const control = document.querySelector("[data-doc-link-control]");
          if (strip === null || control === null) throw new Error("missing toolbar controls");
          strip.scrollLeft = 0;
          const controlRect = control.getBoundingClientRect();
          const stripRect = strip.getBoundingClientRect();
          return {
            scrollLeft: strip.scrollLeft,
            stripLeft: stripRect.left,
            stripRight: stripRect.right,
            controlLeft: controlRect.left,
            controlRight: controlRect.right,
          };
        });
        assert.ok(
          before.controlRight > before.stripRight || before.controlLeft < before.stripLeft,
          `the Link control starts offscreen (${JSON.stringify(before)})`,
        );
        await page.keyboard.press(`${MOD}+k`);
        await waitHint(page, "Select some text before adding a link.");
        await page.waitForFunction(
          () => {
            const strip = document.querySelector(".doc-toolbar-scroll");
            const control = document.querySelector("[data-doc-link-control]");
            if (strip === null || control === null) return false;
            const controlRect = control.getBoundingClientRect();
            const stripRect = strip.getBoundingClientRect();
            return controlRect.left >= stripRect.left - 1 && controlRect.right <= stripRect.right + 1;
          },
          null,
          { timeout: 2_000 },
        );
        const after = await page.evaluate(() => {
          const strip = document.querySelector(".doc-toolbar-scroll");
          const control = document.querySelector("[data-doc-link-control]");
          const hint = document.querySelector(".doc-hint");
          const close = hint?.querySelector("button[aria-label='Dismiss hint']");
          if (strip === null || control === null || hint === null) throw new Error("missing hint controls");
          const controlRect = control.getBoundingClientRect();
          const stripRect = strip.getBoundingClientRect();
          return {
            scrollLeft: strip.scrollLeft,
            stripLeft: stripRect.left,
            stripRight: stripRect.right,
            controlLeft: controlRect.left,
            controlRight: controlRect.right,
            hintHeight: hint.getBoundingClientRect().height,
            hintWidth: hint.getBoundingClientRect().width,
            hintLeft: hint.getBoundingClientRect().left,
            hintRight: hint.getBoundingClientRect().right,
            closeWidth: close?.getBoundingClientRect().width ?? -1,
            closeHeight: close?.getBoundingClientRect().height ?? -1,
            activeIsEditor: document.activeElement === document.querySelector(".doc-editor-content"),
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            viewportWidth: window.innerWidth,
          };
        });
        assert.ok(
          after.controlLeft >= after.stripLeft - 1 && after.controlRight <= after.stripRight + 1,
          `the hint reveals the Link control without focusing it (before ${JSON.stringify(before)}, after ${JSON.stringify(after)})`,
        );
        assert.notEqual(after.scrollLeft, before.scrollLeft);
        assert.equal(after.activeIsEditor, true, "revealing the control keeps focus in the text");
        assert.ok(after.hintHeight >= 44, `mobile hint is 44px high (${after.hintHeight})`);
        assert.ok(after.hintWidth <= after.viewportWidth - 16, "mobile hint fits the viewport");
        assert.ok(
          after.hintLeft >= 7.5 && after.hintRight <= after.viewportWidth - 7.5,
          `mobile hint stays inside the viewport with side margins (${JSON.stringify(after)})`,
        );
        assert.ok(after.closeWidth >= 44 && after.closeHeight >= 44, "mobile hint close target is 44px");
        assert.equal(after.bodyTop, baselineTop, "mobile hint keeps the document top fixed");
        await page.getByRole("button", { name: "Dismiss hint" }).click();
        assert.equal(await page.locator(".doc-hint").count(), 0);
      } finally {
        await mobile.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs mobile last line clearance stays fixed when notifications arrive",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "Feedback Clearance Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const paragraphIds = Array.from({ length: 14 }, (_, index) => nodeIdOf(1200 + index));
      const state = okState(
        rawState(
          paragraphIds.map((nodeId, index) =>
            paragraph(
              nodeId,
              `Clearance paragraph ${index + 1}. ${"Enough words to wrap across several lines on a narrow phone. ".repeat(3)}`,
            ),
          ),
        ),
      );
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: account.userId,
        editorId: account.userId,
        state,
        title: "Feedback clearance",
      });
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie,
        viewport: { width: 390, height: 780 },
        touch: true,
      });
      try {
        const stagePadding = await page.evaluate(
          () => getComputedStyle(document.querySelector(".doc-stage")).paddingBottom,
        );
        assert.equal(stagePadding, "96px", "mobile reserves permanent bottom clearance for the last line");

        const scrollToEnd = async (): Promise<void> => {
          await page.evaluate(() => {
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller === null) throw new Error("missing scroller");
            scroller.scrollTop = scroller.scrollHeight;
          });
          await page.waitForTimeout(120);
        };
        const readClearance = (): Promise<{
          scrollerHeight: number;
          scrollTop: number;
          bodyTop: number;
          scrollerBottom: number;
          lastBottom: number;
          card: { top: number; bottom: number } | null;
          dockTop: number;
        }> =>
          page.evaluate(() => {
            const scroller = document.querySelector(".doc-editor-scroller");
            const last = document.querySelector(".doc-editor-content > *:last-child");
            const card = document.querySelector('[data-toast-tone="error"]');
            const dock = document.querySelector(".doc-tabs-dock");
            if (scroller === null || last === null || dock === null) throw new Error("missing clearance nodes");
            const scrollerRect = scroller.getBoundingClientRect();
            const lastRect = last.getBoundingClientRect();
            const cardRect = card?.getBoundingClientRect();
            return {
              scrollerHeight: scroller.clientHeight,
              scrollTop: scroller.scrollTop,
              bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
              scrollerBottom: scrollerRect.bottom,
              lastBottom: lastRect.bottom,
              card: cardRect === undefined ? null : { top: cardRect.top, bottom: cardRect.bottom },
              dockTop: dock.getBoundingClientRect().top,
            };
          });

        await scrollToEnd();
        const before = await readClearance();
        assert.ok(before.scrollTop > 0, "the fixture scrolls");
        assert.ok(
          before.scrollerBottom - before.lastBottom >= 95,
          `the last line has 96px of permanent scroll clearance (${before.scrollerBottom - before.lastBottom})`,
        );

        await triggerTitleError(page);
        const withToast = await readClearance();
        assert.equal(withToast.scrollerHeight, before.scrollerHeight, "a card never resizes the scroller on arrival");
        assert.equal(withToast.scrollTop, before.scrollTop, "a card never changes the scroll position on arrival");
        assert.equal(withToast.bodyTop, before.bodyTop, "a card keeps the document top fixed");
        assert.equal(withToast.lastBottom, before.lastBottom, "the last line keeps its position when the card arrives");
        assert.ok(withToast.card !== null, "the error card is visible");
        assert.ok(
          withToast.lastBottom <= withToast.card!.top - 8,
          `the last line scrolls clear of the card (line bottom ${withToast.lastBottom}, card top ${withToast.card!.top})`,
        );
        assert.ok(
          withToast.card!.bottom <= withToast.dockTop - 8,
          `the card stays clear of the dock (card bottom ${withToast.card!.bottom}, dock top ${withToast.dockTop})`,
        );

        await dismissAllToasts(page);
        const after = await readClearance();
        assert.equal(after.scrollerHeight, before.scrollerHeight, "dismissing a card keeps the scroller height");
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs notifications follow a reduced visual viewport and clean up after leaving the editor",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Viewport Owner", "Feedback viewport");
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
        viewport: { width: 390, height: 780 },
        touch: true,
      });
      const cdp = await context.newCDPSession(page);
      try {
        await triggerTitleError(page);
        const baseline = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          const scroller = document.querySelector(".doc-editor-scroller");
          const vv = window.visualViewport;
          if (region === null || scroller === null || vv === null) throw new Error("missing viewport nodes");
          return {
            layoutWidth: window.innerWidth,
            layoutHeight: window.innerHeight,
            visualHeight: vv.height,
            visualOffsetTop: vv.offsetTop,
            visualScale: vv.scale,
            inset: document.body.style.getPropertyValue("--toast-keyboard-inset"),
            regionBottom: region.getBoundingClientRect().bottom,
            cardBottom: document.querySelector('[data-toast-tone="error"]')?.getBoundingClientRect().bottom ?? -1,
            scrollerHeight: scroller.clientHeight,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
          };
        });
        assert.deepEqual([baseline.layoutWidth, baseline.layoutHeight], [390, 780]);
        assert.equal(baseline.visualHeight, 780);
        assert.equal(baseline.inset, "0px");
        assert.ok(Math.abs(baseline.regionBottom - (780 - 72)) <= 1, `baseline toast sits above the bottom area`);

        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "390px",
          null,
          { timeout: 3_000 },
        );
        const reduced = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          const scroller = document.querySelector(".doc-editor-scroller");
          const vv = window.visualViewport;
          if (region === null || scroller === null || vv === null) throw new Error("missing viewport nodes");
          return {
            layoutWidth: window.innerWidth,
            layoutHeight: window.innerHeight,
            visualHeight: vv.height,
            visualOffsetTop: vv.offsetTop,
            visualScale: vv.scale,
            inset: document.body.style.getPropertyValue("--toast-keyboard-inset"),
            regionBottom: region.getBoundingClientRect().bottom,
            cardBottom: document.querySelector('[data-toast-tone="error"]')?.getBoundingClientRect().bottom ?? -1,
            scrollerHeight: scroller.clientHeight,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
          };
        });
        assert.deepEqual([reduced.layoutWidth, reduced.layoutHeight], [390, 780], "layout viewport stays put");
        assert.equal(reduced.visualScale, 2, "visual viewport is reduced independently");
        assert.ok(
          reduced.visualHeight < 400 && reduced.visualHeight > 380,
          `reduced visual height ${reduced.visualHeight}`,
        );
        assert.equal(reduced.inset, "390px");
        assert.ok(
          Math.abs(reduced.regionBottom - (780 - (72 + 390))) <= 1,
          `toast lifts by the hidden visual height (region bottom ${reduced.regionBottom})`,
        );
        assert.ok(
          Math.abs(reduced.cardBottom - reduced.regionBottom) <= 1,
          "the card sits on the lifted region bottom",
        );
        assert.equal(
          reduced.scrollerHeight,
          baseline.scrollerHeight,
          "keyboard compensation never resizes the scroller",
        );
        assert.equal(reduced.bodyTop, baseline.bodyTop, "keyboard compensation never moves the document top");

        await page.evaluate(() => {
          const vv = window.visualViewport;
          if (vv === null) throw new Error("missing visualViewport");
          Object.defineProperty(vv, "offsetTop", { configurable: true, get: () => 40 });
          vv.dispatchEvent(new Event("scroll"));
        });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "350px",
          null,
          { timeout: 3_000 },
        );
        const scrolled = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          return region?.getBoundingClientRect().bottom ?? -1;
        });
        assert.ok(
          Math.abs(scrolled - (780 - (72 + 350))) <= 1,
          `visual viewport scroll updates the offset (region bottom ${scrolled})`,
        );
        await page.evaluate(() => {
          const vv = window.visualViewport;
          if (vv === null) throw new Error("missing visualViewport");
          delete (vv as unknown as { offsetTop?: number }).offsetTop;
          vv.dispatchEvent(new Event("scroll"));
        });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "390px",
          null,
          { timeout: 3_000 },
        );

        await page.setViewportSize({ width: 360, height: 720 });
        await page.waitForFunction(
          () =>
            window.innerHeight === 720 && document.body.style.getPropertyValue("--toast-keyboard-inset") === "360px",
          null,
          { timeout: 3_000 },
        );
        const resized = await page.evaluate(() => {
          const region = document.querySelector("[data-toast-region]");
          return {
            innerHeight: window.innerHeight,
            visualHeight: window.visualViewport?.height ?? -1,
            regionBottom: region?.getBoundingClientRect().bottom ?? -1,
          };
        });
        assert.equal(resized.innerHeight, 720);
        assert.equal(resized.visualHeight, 360);
        assert.ok(
          Math.abs(resized.regionBottom - (720 - (72 + 360))) <= 1,
          `window resize updates the inset (region bottom ${resized.regionBottom})`,
        );

        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "0px",
          null,
          { timeout: 3_000 },
        );
        await page.setViewportSize({ width: 390, height: 780 });
        await page.waitForFunction(
          () => window.innerHeight === 780 && document.body.style.getPropertyValue("--toast-keyboard-inset") === "0px",
          null,
          { timeout: 3_000 },
        );

        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "390px",
          null,
          { timeout: 3_000 },
        );
        await page.evaluate(() => {
          (globalThis as unknown as { __feedbackMarker?: string }).__feedbackMarker = "in-app-navigation";
        });
        await page.evaluate(() => {
          window.history.pushState({}, "", "/library");
          window.dispatchEvent(new Event("popstate"));
        });
        await page.getByRole("heading", { name: "Library" }).waitFor({ state: "visible", timeout: 10_000 });
        const afterLeave = await page.evaluate(() => ({
          marker: (globalThis as unknown as { __feedbackMarker?: string }).__feedbackMarker ?? null,
          inset: document.body.style.getPropertyValue("--toast-keyboard-inset"),
          cards: document.querySelectorAll("[data-toast-tone]").length,
        }));
        assert.equal(
          afterLeave.marker,
          "in-app-navigation",
          "leaving the editor is an in-app navigation, not a reload",
        );
        assert.equal(afterLeave.inset, "", "leaving the editor cleans up the keyboard inset");
        assert.equal(afterLeave.cards, 0, "leaving the editor clears document notifications");
        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 });
        await page.waitForTimeout(150);
        assert.equal(
          await page.evaluate(() => document.body.style.getPropertyValue("--toast-keyboard-inset")),
          "",
          "the visual viewport listeners are removed after leaving the editor",
        );
        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });

        await page.goBack();
        await page.waitForURL(new RegExp(`/edit/${seeded.artifactId}`), { timeout: 10_000 });
        await waitEditorReady(page);
        assert.equal(
          await page.evaluate(() => (globalThis as unknown as { __feedbackMarker?: string }).__feedbackMarker ?? null),
          "in-app-navigation",
          "returning to the editor stays in the same app page",
        );
        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "0px",
          null,
          { timeout: 3_000 },
        );
        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "390px",
          null,
          { timeout: 3_000 },
        );
        await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
        await page.waitForFunction(
          () => document.body.style.getPropertyValue("--toast-keyboard-inset") === "0px",
          null,
          { timeout: 3_000 },
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs live agent indicator keeps stacked notifications clear while preserving the last line",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "Feedback Agent Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const mcpToken = await earnToken({
        baseUrl: harness.apiUrl,
        origin: harness.uiUrl,
        cookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: harness.uiUrl }),
      });
      const outline = [{ label: "Start" }, { label: "Middle" }, { label: "End" }];
      const started = await callMcp(harness.apiUrl, mcpToken, "artifact_generation_start", {
        title: "Feedback agent mobile",
        kind: "doc",
        outline,
        idempotencyKey: `feedback-agent-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, outline.length);
      const initialSeq = (await draftState(harness.database, artifactId)).seq;
      const delivered = await callMcp(harness.apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: initialSeq,
        idempotencyKey: `feedback-agent-deliver-${randomUUID()}`,
        ops: reservations.slice(0, 2).map((reservation, index) => ({
          op: "replace_markdown",
          node: { nodeId: reservation.id },
          markdown: `Agent content ${index + 1}. ${"Long agent paragraph text for mobile scroll clearance. ".repeat(4)}\n`,
        })),
        generation: { sessionId },
      });
      assert.equal(delivered.error, undefined, JSON.stringify(delivered));
      const intent = await callMcp(harness.apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `feedback-agent-intent-${randomUUID()}`,
        mutation: {
          kind: "intent",
          intent: { label: "Feedback work", reservationId: reservations[reservations.length - 1]!.id },
        },
      });
      assert.equal(intent.error, undefined, JSON.stringify(intent));

      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie,
        viewport: { width: 390, height: 780 },
        touch: true,
      });
      try {
        await page.locator('[data-testid="doc-presence-mcp"]').waitFor({ state: "visible", timeout: 15_000 });
        await page.waitForFunction(
          () => {
            const pill = document.querySelector(".doc-agent-pill");
            return (
              pill !== null &&
              pill.hasAttribute("hidden") === false &&
              (pill.textContent ?? "").includes("Agent is writing")
            );
          },
          null,
          { timeout: 15_000 },
        );
        const stagePadding = await page.evaluate(
          () => getComputedStyle(document.querySelector(".doc-stage")).paddingBottom,
        );
        assert.equal(stagePadding, "96px");
        const toastBottomToken = await page.evaluate(() =>
          getComputedStyle(document.body).getPropertyValue("--toast-bottom").trim(),
        );
        assert.equal(toastBottomToken, "126px", "the mobile agent pill lifts the notification offset");

        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller === null) throw new Error("missing scroller");
          scroller.scrollTop = scroller.scrollHeight;
        });
        await page.waitForTimeout(120);
        const before = await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          const last = document.querySelector(".doc-editor-content > *:last-child");
          const pill = document.querySelector(".doc-agent-pill");
          if (scroller === null || last === null || pill === null) throw new Error("missing agent nodes");
          return {
            scrollerHeight: scroller.clientHeight,
            scrollerBottom: scroller.getBoundingClientRect().bottom,
            lastBottom: last.getBoundingClientRect().bottom,
            pillTop: pill.getBoundingClientRect().top,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
          };
        });
        assert.ok(
          before.scrollerBottom - before.lastBottom >= 95,
          `agent layout keeps the 96px last-line clearance (${before.scrollerBottom - before.lastBottom})`,
        );

        await triggerTitleError(page);
        const single = await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          const card = document.querySelector('[data-toast-tone="error"]');
          const pill = document.querySelector(".doc-agent-pill");
          if (scroller === null || card === null || pill === null) throw new Error("missing single-card nodes");
          return {
            scrollerHeight: scroller.clientHeight,
            card: { top: card.getBoundingClientRect().top, bottom: card.getBoundingClientRect().bottom },
            pillTop: pill.getBoundingClientRect().top,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            lastBottom:
              document.querySelector(".doc-editor-content > *:last-child")?.getBoundingClientRect().bottom ?? -1,
          };
        });
        assert.equal(single.scrollerHeight, before.scrollerHeight, "the live agent layout is not resized on arrival");
        assert.equal(single.bodyTop, before.bodyTop);
        assert.equal(single.lastBottom, before.lastBottom);
        assert.ok(single.card.bottom <= single.pillTop - 8, "the card sits above the live agent pill");
        assert.ok(single.lastBottom <= single.card.top - 8, "the last line stays clear of the card with the pill live");

        await dispatchImagePaste(page, ["one.svg", "two.svg"], "image/svg+xml");
        await page.waitForFunction(
          () =>
            document.querySelectorAll('[data-toast-tone="error"]').length === 2 &&
            document.querySelector("[data-toast-more]")?.textContent?.trim() === "+1 more",
          null,
          { timeout: 5_000 },
        );
        const stacked = await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          const pill = document.querySelector(".doc-agent-pill");
          const cards = Array.from(document.querySelectorAll('[data-toast-tone="error"]'));
          const more = document.querySelector("[data-toast-more]");
          if (scroller === null || pill === null) throw new Error("missing stacked nodes");
          const bottom = Math.max(
            ...cards.map((card) => card.getBoundingClientRect().bottom),
            more?.getBoundingClientRect().bottom ?? 0,
          );
          return {
            scrollerHeight: scroller.clientHeight,
            cardCount: cards.length,
            more: more?.textContent?.trim() ?? null,
            bottom,
            pillTop: pill.getBoundingClientRect().top,
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
          };
        });
        assert.equal(stacked.cardCount, 2);
        assert.equal(stacked.more, "+1 more");
        assert.equal(stacked.scrollerHeight, before.scrollerHeight, "stacked cards never resize the live agent layout");
        assert.equal(stacked.bodyTop, before.bodyTop);
        assert.ok(stacked.bottom <= stacked.pillTop - 8, "stacked cards and overflow stay above the live agent pill");
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs feedback preserves floating image panel placement and exposes F8 discovery and prior-focus return",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "Feedback Panel Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const imageId = nodeIdOf(3201);
      const paragraphId = nodeIdOf(3202);
      const state = okState(
        rawState([
          heading(nodeIdOf(3200), "Image panel isolation", 1),
          paragraph(paragraphId, "Paragraph after the image."),
          {
            type: "image",
            attrs: {
              nodeId: imageId,
              kind: "asset",
              sha256: "f".repeat(64),
              alt: "Unavailable image",
              caption: null,
              width: null,
              alignment: "center",
            },
          },
        ]),
      );
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: account.userId,
        editorId: account.userId,
        state,
        title: "Feedback image panel",
      });
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie,
        viewport: { width: 1440, height: 900 },
      });
      try {
        const baselineTop = await bodyTopOf(page);
        await page.locator("figure.doc-image-node").click();
        await page.getByRole("toolbar", { name: "Image settings" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(120);
        const withPanel = await page.evaluate(() => {
          const panel = document.querySelector(".doc-image-bar");
          if (panel === null) throw new Error("missing image panel");
          return {
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            panelTop: panel.getBoundingClientRect().top,
            panelBottom: panel.getBoundingClientRect().bottom,
            panelHeight: panel.getBoundingClientRect().height,
          };
        });
        assert.equal(withPanel.bodyTop, baselineTop, "the floating image bar does not shift the document");

        await page.getByLabel("Document title").fill("");
        await page.keyboard.press("Enter");
        await page.locator('[data-toast-tone="error"]').waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForTimeout(120);
        const withToast = await page.evaluate(() => {
          const panel = document.querySelector(".doc-image-bar");
          const card = document.querySelector('[data-toast-tone="error"]');
          const dock = document.querySelector(".doc-tabs-dock");
          if (panel === null || card === null || dock === null) throw new Error("missing panel toast nodes");
          return {
            bodyTop: document.querySelector(".doc-editor-body")?.getBoundingClientRect().top ?? -1,
            panelTop: panel.getBoundingClientRect().top,
            panelBottom: panel.getBoundingClientRect().bottom,
            panelVisible: panel.getBoundingClientRect().height > 0,
            card: { top: card.getBoundingClientRect().top, bottom: card.getBoundingClientRect().bottom },
            dockTop: dock.getBoundingClientRect().top,
          };
        });
        assert.equal(withToast.panelVisible, true, "the image panel stays open while the toast arrives");
        assert.equal(withToast.panelTop, withPanel.panelTop);
        assert.equal(withToast.panelBottom, withPanel.panelBottom);
        assert.equal(
          withToast.bodyTop,
          withPanel.bodyTop,
          "the toast adds no layout shift while the image panel stays open",
        );
        assert.ok(
          withToast.card.bottom <= withToast.dockTop - 8,
          "the toast stays clear of the dock with the panel open",
        );

        const cardInfo = await page.evaluate(() => {
          const card = document.querySelector('[data-toast-tone="error"]');
          return {
            id: card?.getAttribute("data-toast-id") ?? "",
            shortcut: card?.getAttribute("aria-keyshortcuts") ?? "",
            title: card?.getAttribute("title") ?? "",
          };
        });
        assert.equal(cardInfo.shortcut, "F8", "the card exposes the F8 shortcut through aria-keyshortcuts");
        assert.ok(cardInfo.title.includes("F8"), `the card exposes an F8 tooltip hint (${cardInfo.title})`);

        await page.keyboard.press("Control+f");
        const findInput = page.getByLabel("Search text");
        await findInput.waitFor({ state: "visible", timeout: 5_000 });
        await findInput.focus();
        await page.keyboard.press("F8");
        await page.waitForFunction(
          (id) => document.activeElement?.closest("[data-toast-id]")?.getAttribute("data-toast-id") === id,
          cardInfo.id,
          { timeout: 3_000 },
        );
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search text", null, {
          timeout: 3_000,
        });
        assert.equal(await page.locator('[data-toast-tone="error"]').count(), 0, "Escape on the card closes it");
        assert.equal(
          await page.getByRole("dialog", { name: "Find and replace" }).isVisible(),
          true,
          "Escape from the card returns focus to the prior find input",
        );
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: "Find and replace" }).waitFor({ state: "hidden", timeout: 3_000 });

        await page.getByRole("button", { name: "Menu: Feedback image panel" }).click();
        await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
        const shortcuts = page.getByRole("dialog", { name: "Shortcuts" });
        await shortcuts.waitFor({ state: "visible", timeout: 5_000 });
        const shortcutsText = await shortcuts.innerText();
        assert.ok(shortcutsText.includes("Focus notifications"), "Keyboard shortcuts lists Focus notifications");
        assert.ok(shortcutsText.includes("F8"), "Keyboard shortcuts lists F8");
        await page.keyboard.press("Escape");
        await shortcuts.waitFor({ state: "hidden", timeout: 3_000 });

        await triggerTitleError(page);
        await page.getByRole("button", { name: "Dismiss notification" }).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-toast-tone="error"]').length === 0, null, {
          timeout: 3_000,
        });
        assert.equal(await bodyTopOf(page), withPanel.bodyTop, "the image panel stays in place after the toast closes");

        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const imageLink = page.getByRole("textbox", { name: "Image link", exact: true });
        await imageLink.fill("javascript:alert(1)");
        await page.getByRole("button", { name: "Apply image details" }).click();
        await page
          .locator('[data-toast-tone="error"]', { hasText: "The action could not be applied." })
          .waitFor({ state: "visible", timeout: 5_000 });
        await imageLink.fill("https://example.test/feedback");
        await page.getByRole("button", { name: "Apply image details" }).click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('[data-toast-tone="error"]')
              ?.textContent?.includes("The action could not be applied.") !== true,
          null,
          { timeout: 5_000 },
        );
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs stale publish and upload completions are dropped after a tab switch",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Tab Session Owner", "Feedback tab session");
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.type("!");
        await waitSaved(page);

        const publishBodies: string[] = [];
        const publishGate: { release: (() => void) | null } = { release: null };
        await page.route("**/api/artifacts/*/document/publish", async (route) => {
          publishBodies.push(route.request().postData() ?? "");
          if (publishBodies.length === 1) {
            await new Promise<void>((resolve) => {
              publishGate.release = resolve;
            });
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "boom" }),
            });
            return;
          }
          await route.continue();
        });
        await page.locator('.doc-shell-header button[aria-label="Publish"]').first().click();
        while (publishGate.release === null) await page.waitForTimeout(20);
        await page.getByRole("button", { name: "Tabs", exact: true }).click();
        await page.getByRole("button", { name: "Add tab" }).click();
        await page.waitForURL(/tab=untitled-tab/, { timeout: 10_000 });
        await waitEditorReady(page);
        await page.waitForTimeout(150);
        if (publishGate.release !== null) publishGate.release();
        await page.waitForTimeout(500);
        assert.equal(publishBodies.length, 1, "the old publish request is not retried after the tab switch");
        assert.equal(
          await page.locator('[data-toast-tone="error"]').count(),
          0,
          "a stale publish error never appears in the untitled tab",
        );
        assert.equal(await page.locator('[data-toast-tone="progress"]').count(), 0);

        await page.getByRole("button", { name: "Tabs", exact: true }).click();
        await page.getByRole("button", { name: "Open tab: Main" }).click();
        await page.waitForFunction(() => !window.location.search.includes("tab=untitled-tab"), null, {
          timeout: 10_000,
        });
        await waitEditorReady(page);
        const uploadGate: { release: (() => void) | null } = { release: null };
        let uploadRequests = 0;
        await page.route("**/api/artifacts/*/assets", async (route) => {
          uploadRequests += 1;
          await new Promise<void>((resolve) => {
            uploadGate.release = resolve;
          });
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "too_large" }),
          });
        });
        await dispatchImagePaste(page, ["stale.png"]);
        await page.locator('[data-toast-tone="progress"]').first().waitFor({ state: "visible", timeout: 5_000 });
        while (uploadGate.release === null) await page.waitForTimeout(20);
        await page.getByRole("button", { name: "Tabs", exact: true }).click();
        await page.getByRole("button", { name: /Open tab: Untitled/ }).click();
        await page.waitForURL(/tab=untitled-tab/, { timeout: 10_000 });
        await waitEditorReady(page);
        await page.waitForTimeout(150);
        if (uploadGate.release !== null) uploadGate.release();
        await page.waitForTimeout(500);
        assert.equal(uploadRequests, 1, "the old upload completes once and is not retried");
        assert.equal(
          await page.locator('[data-toast-tone="error"]').count(),
          0,
          "a stale upload failure never appears in the untitled tab",
        );
        assert.equal(await page.locator('[data-toast-tone="progress"]').count(), 0);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Share plain confirmation preserves a pending keyed Docs error",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Share Owner", "Feedback share");
      const invitee = await seedTrustedAccount(harness.database, { name: "Feedback Invitee" });
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
        await placeCaretAtParagraphEnd(page, first);
        await page.keyboard.type("!");
        await waitSaved(page);
        let publishCalls = 0;
        await page.route("**/api/artifacts/*/document/publish", async (route) => {
          publishCalls += 1;
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "boom" }),
          });
        });
        await page.locator('.doc-shell-header button[aria-label="Publish"]').first().click();
        const publishError = page.locator('[data-toast-tone="error"]', {
          hasText: "The document could not be published.",
        });
        await publishError.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(publishCalls, 1);

        await page.locator('.doc-shell-header button[aria-label="Share"]').click();
        const shareDialog = page.getByRole("dialog", { name: "Share" });
        await shareDialog.waitFor({ state: "visible", timeout: 5_000 });
        await shareDialog.getByLabel("Email").fill(invitee.email);
        await shareDialog.getByRole("button", { name: "Invite" }).click();
        const plainSuccess = page.locator('[data-toast-tone="success"]', {
          hasText: `${invitee.email} now has access`,
        });
        await plainSuccess.waitFor({ state: "visible", timeout: 8_000 });
        assert.equal(await plainSuccess.getAttribute("data-toast-key"), null, "the share toast is a plain toast");
        assert.equal(await publishError.count(), 1, "the plain share toast preserves the keyed publish error");
        assert.equal(
          (await publishError.textContent())?.includes("Try again"),
          true,
          "the preserved publish error keeps its retry action",
        );
        assert.equal(await page.locator('[data-toast-tone="error"]').count(), 1);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test("Same-task success dismisses PDF and protection errors", { skip: SKIP_BROWSER, timeout: 240_000 }, async () => {
  const harness = await startHarness();
  const browser = await chromium.launch();
  try {
    const seeded = await seedDoc(harness, "Feedback Same Task Owner", "Feedback same task");
    const { context, page } = await openEditor({
      browser,
      origin: harness.uiUrl,
      artifactId: seeded.artifactId,
      cookie: seeded.cookie,
    });
    try {
      const first = page.locator(`.doc-editor-content [data-node-id="${seeded.paragraphIds[0]}"]`);
      let pdfCalls = 0;
      await page.route(
        (url) => url.pathname.endsWith("/export") && url.searchParams.get("format") === "pdf",
        async (route) => {
          pdfCalls += 1;
          if (pdfCalls === 1) {
            await route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "pdf_failed" }),
            });
            return;
          }
          await route.fulfill({ status: 200, contentType: "application/pdf", body: "%PDF-1.4\n" });
        },
      );
      const choosePdf = async (): Promise<void> => {
        await page.locator('.doc-shell-header button[aria-label^="Menu:"]').click();
        await page.getByRole("menuitem", { name: "Export" }).click();
        await page.getByRole("menuitem", { name: "PDF" }).click();
      };
      await choosePdf();
      const pdfError = page.locator('[data-toast-tone="error"]', {
        hasText: "The PDF could not be created.",
      });
      await pdfError.waitFor({ state: "visible", timeout: 5_000 });
      await choosePdf();
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-toast-tone="error"]')
            ?.textContent?.includes("The PDF could not be created.") !== true,
        null,
        { timeout: 5_000 },
      );
      assert.equal(pdfCalls, 2);

      let protectionCalls = 0;
      await page.route("**/api/artifacts/*/document/protection", async (route) => {
        protectionCalls += 1;
        if (protectionCalls === 1) {
          await route.fulfill({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ error: "boom" }),
          });
          return;
        }
        await route.continue();
      });
      const toggleProtection = async (): Promise<void> => {
        await first.hover();
        await page
          .getByRole("button", { name: /Block actions:/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Protect from MCP edits" }).click();
      };
      await toggleProtection();
      const protectionError = page.locator('[data-toast-tone="error"]', {
        hasText: "Protection could not be updated.",
      });
      await protectionError.waitFor({ state: "visible", timeout: 5_000 });
      await toggleProtection();
      await page.waitForFunction(
        () => !(document.body.textContent ?? "").includes("Protection could not be updated."),
        null,
        { timeout: 5_000 },
      );
      assert.equal(protectionCalls, 2);
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
    await harness.stop();
  }
});

test(
  "A successful reference navigation dismisses the missing-reference error",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const account = await seedTrustedAccount(harness.database, { name: "Feedback Reference Owner" });
      const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
      const titleId = nodeIdOf(4100);
      const targetId = nodeIdOf(4101);
      const bodyId = nodeIdOf(4102);
      const missingRefId = nodeIdOf(4103);
      const validRefId = nodeIdOf(4104);
      const missingTargetId = nodeIdOf(4999);
      const state = okState(
        rawState([
          heading(titleId, "Feedback references", 1),
          heading(targetId, "Valid target", 2),
          {
            type: "paragraph",
            attrs: { nodeId: bodyId },
            content: [
              { type: "text", text: "Open " },
              {
                type: "internalRef",
                attrs: { nodeId: missingRefId, targetNodeId: missingTargetId, label: "Missing ref" },
              },
              { type: "text", text: " then " },
              { type: "internalRef", attrs: { nodeId: validRefId, targetNodeId: targetId, label: "Valid ref" } },
            ],
          },
        ]),
      );
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: account.userId,
        editorId: account.userId,
        state,
        title: "Feedback references",
      });
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId,
        cookie,
      });
      try {
        await page.getByRole("link", { name: "Reference to Missing ref" }).click();
        const referenceError = page.locator('[data-toast-tone="error"]', {
          hasText: "That section no longer exists.",
        });
        await referenceError.waitFor({ state: "visible", timeout: 5_000 });
        await page.getByRole("link", { name: "Reference to Valid ref" }).click();
        await page.waitForFunction(
          () => !(document.body.textContent ?? "").includes("That section no longer exists."),
          null,
          { timeout: 5_000 },
        );
        assert.equal(await page.locator('[data-toast-tone="error"]').count(), 0);
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Remote sync updates do not close an open Docs hint while local typing still closes it",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const seeded = await seedDoc(harness, "Feedback Remote Hint Owner", "Feedback remote hint");
      const mcpToken = await earnToken({
        baseUrl: harness.apiUrl,
        origin: harness.uiUrl,
        cookie: seeded.cookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: harness.uiUrl }),
      });
      const { context, page } = await openEditor({
        browser,
        origin: harness.uiUrl,
        artifactId: seeded.artifactId,
        cookie: seeded.cookie,
      });
      try {
        await clickToolbar(page, "Link");
        await waitHint(page, "Select some text before adding a link.");
        const current = await draftState(harness.database, seeded.artifactId);
        const applied = await callMcp(harness.apiUrl, mcpToken, "document_apply", {
          artifactId: seeded.artifactId,
          baseSeq: current.seq,
          idempotencyKey: `feedback-remote-hint-${randomUUID()}`,
          ops: [
            {
              op: "replace_markdown",
              node: { nodeId: seeded.paragraphIds[0] },
              markdown: "Remote text changed while the hint stays open.\n",
            },
          ],
        });
        assert.equal(applied.error, undefined, JSON.stringify(applied));
        await page.waitForFunction(
          () =>
            (document.querySelector(".doc-editor-content")?.textContent ?? "").includes(
              "Remote text changed while the hint stays open.",
            ),
          null,
          { timeout: 10_000 },
        );
        assert.equal(await page.locator(".doc-hint").count(), 1, "a remote sync patch does not close the hint");
        await page.locator(".doc-editor-content").click();
        await page.keyboard.type("x");
        await page.waitForFunction(() => document.querySelector(".doc-hint") === null, null, { timeout: 3_000 });
      } finally {
        await context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
