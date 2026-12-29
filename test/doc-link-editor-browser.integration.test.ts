import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";

import type { DocState } from "@artiflow/domain/doc";

import {
  draftState,
  heading,
  nodeIdOf,
  okState,
  openEditor,
  rawState,
  seedArtifact,
  startHarness,
  waitSaved,
  type Harness,
} from "./helpers/doc-collab-browser.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const INTEGRATION_DATABASE_URL = process.env.DATABASE_URL ?? "";
const INTEGRATION_READY = Boolean(INTEGRATION_DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP_BROWSER = INTEGRATION_READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing";

type LinkInfo = { href: string; title: string | null };

const linkMark = (href: string) => ({ type: "link", attrs: { href, title: null } });
const boldMark = { type: "bold" };
const textNode = (text: string, marks?: unknown[]) => ({
  type: "text",
  text,
  ...(marks === undefined ? {} : { marks }),
});
const paragraphNode = (nodeId: string, content: unknown[]) => ({
  type: "paragraph",
  attrs: { nodeId },
  content,
});
const stateOf = (content: unknown[]): DocState =>
  okState(rawState(content) as unknown as Parameters<typeof okState>[0]);

type EditorContext = {
  harness: Harness;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  account: Awaited<ReturnType<typeof seedTrustedAccount>>;
  cookie: string;
  artifactId: string;
};

const withEditor = async (
  options: {
    name: string;
    title: string;
    content?: unknown[];
    state?: DocState;
    viewport?: { width: number; height: number };
    touch?: boolean;
  },
  run: (input: EditorContext) => Promise<void>,
): Promise<void> => {
  const harness = await startHarness();
  const browser = await chromium.launch();
  try {
    const account = await seedTrustedAccount(harness.database, { name: options.name });
    const cookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, account);
    const state = options.state ?? stateOf(options.content ?? []);
    const artifactId = await seedArtifact(harness.database.pool, {
      ownerId: account.userId,
      editorId: account.userId,
      state,
      title: options.title,
    });
    const opened = await openEditor({
      browser,
      origin: harness.uiUrl,
      artifactId,
      cookie,
      ...(options.viewport === undefined ? {} : { viewport: options.viewport }),
      ...(options.touch === true ? { touch: true } : {}),
    });
    try {
      await run({ harness, browser, context: opened.context, page: opened.page, account, cookie, artifactId });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
    await harness.stop();
  }
};

const settleFrames = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

const panelLocator = (page: Page) => page.getByRole("dialog", { name: "Link editor", exact: true });

const waitPanelOpen = async (page: Page) => {
  const panel = panelLocator(page);
  await panel.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(
    () => {
      const element = document.querySelector('[role="dialog"][aria-label="Link editor"]') as HTMLElement | null;
      return element !== null && element.style.opacity === "1";
    },
    null,
    { timeout: 5000 },
  );
  await settleFrames(page);
  await page.waitForTimeout(120);
  return panel;
};

const waitPanelClosed = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => document.querySelector('[role="dialog"][aria-label="Link editor"]') === null, null, {
    timeout: 5000,
  });
};

const textRange = async (
  page: Page,
  nodeId: string,
  needle: string,
  occurrence = 0,
): Promise<{ from: number; to: number }> => {
  const range = await page.evaluate(
    ({ id, value, index }) => {
      const host = document.querySelector(".doc-editor-content") as unknown as {
        editor?: {
          state: {
            doc: {
              descendants: (
                callback: (
                  node: { attrs?: Record<string, unknown>; textContent: string; isTextblock?: boolean },
                  pos: number,
                ) => boolean,
              ) => void;
            };
          };
        };
      };
      const editor = host?.editor;
      if (editor === undefined) return null;
      let found: { from: number; to: number } | null = null;
      editor.state.doc.descendants((node, pos) => {
        if (found !== null) return false;
        if (node.attrs?.nodeId !== id || node.isTextblock !== true) return true;
        let start = -1;
        for (let attempt = 0; attempt <= index; attempt += 1) {
          start = node.textContent.indexOf(value, start + 1);
          if (start < 0) break;
        }
        if (start >= 0) found = { from: pos + 1 + start, to: pos + 1 + start + value.length };
        return false;
      });
      return found;
    },
    { id: nodeId, value: needle, index: occurrence },
  );
  assert.ok(range !== null, `text ${JSON.stringify(needle)} found in ${nodeId}`);
  return range;
};

const blockContentRange = async (page: Page, nodeId: string): Promise<{ from: number; to: number }> => {
  const range = await page.evaluate((id) => {
    const host = document.querySelector(".doc-editor-content") as unknown as {
      editor?: {
        state: {
          doc: {
            descendants: (
              callback: (node: { attrs?: Record<string, unknown>; nodeSize: number }, pos: number) => boolean,
            ) => void;
          };
        };
      };
    };
    const editor = host?.editor;
    if (editor === undefined) return null;
    let found: { from: number; to: number } | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (node.attrs?.nodeId === id) {
        found = { from: pos + 1, to: pos + node.nodeSize - 1 };
        return false;
      }
      return true;
    });
    return found;
  }, nodeId);
  assert.ok(range !== null, `block ${nodeId} found`);
  return range;
};

const setSelection = async (page: Page, from: number, to: number): Promise<void> => {
  await page.evaluate(
    ({ start, end }) => {
      const host = document.querySelector(".doc-editor-content") as unknown as {
        editor?: {
          commands: { setTextSelection: (range: { from: number; to: number }) => void };
          view: { focus: () => void };
        };
      };
      const editor = host?.editor;
      if (editor === undefined) throw new Error("missing editor");
      editor.commands.setTextSelection({ from: start, to: end });
      editor.view.focus();
    },
    { start: from, end: to },
  );
  await page.waitForTimeout(60);
};

const selectText = async (
  page: Page,
  nodeId: string,
  needle: string,
  occurrence = 0,
): Promise<{ from: number; to: number }> => {
  const range = await textRange(page, nodeId, needle, occurrence);
  await setSelection(page, range.from, range.to);
  return range;
};

const selectWholeBlock = async (page: Page, nodeId: string): Promise<{ from: number; to: number }> => {
  const range = await blockContentRange(page, nodeId);
  await setSelection(page, range.from, range.to);
  return range;
};

const clickToolbarLink = async (page: Page): Promise<void> => {
  await page.locator('.doc-toolbar button[aria-label="Link"]').first().click();
};

const selectionInfo = (page: Page): Promise<{ from: number; to: number; text: string; collapsed: boolean }> =>
  page.evaluate(() => {
    const host = document.querySelector(".doc-editor-content") as unknown as {
      editor?: {
        state: {
          selection: { from: number; to: number };
          doc: { textBetween: (from: number, to: number, blockSeparator?: string, leafText?: string) => string };
        };
      };
    };
    const editor = host?.editor;
    const selection = editor?.state.selection;
    return {
      from: selection?.from ?? -1,
      to: selection?.to ?? -1,
      text:
        editor === undefined || selection === undefined
          ? ""
          : editor.state.doc.textBetween(selection.from, selection.to, "\n", "\uFFFC"),
      collapsed: selection !== undefined && selection.from === selection.to,
    };
  });

const activeInfo = (page: Page): Promise<{ isEditor: boolean; id: string; label: string; panel: boolean }> =>
  page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return {
      isEditor: active === document.querySelector(".doc-editor-content"),
      id: active?.id ?? "",
      label: active?.getAttribute("aria-label") ?? active?.textContent?.trim().slice(0, 40) ?? "",
      panel: active?.closest("[data-doc-link-panel]") !== null,
    };
  });

const targetHighlightText = (page: Page): Promise<string> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll(".doc-link-target"))
      .map((node) => node.textContent ?? "")
      .join(""),
  );

const inputValue = (page: Page): Promise<string> => page.locator("#doc-link-url").inputValue();

const fillLink = async (page: Page, value: string): Promise<void> => {
  await page.locator("#doc-link-url").fill(value);
};

const clickApply = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Apply link", exact: true }).click();
};

const clickOpen = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Open link", exact: true }).click();
};

const clickRemove = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Remove link", exact: true }).click();
};

const clickCancel = async (page: Page): Promise<void> => {
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
};

const geometryOf = (
  page: Page,
  nodeId: string,
): Promise<{ bodyTop: number; paragraphTop: number; paragraphLeft: number; scrollTop: number }> =>
  page.evaluate((id) => {
    const body = document.querySelector(".doc-editor-body")?.getBoundingClientRect();
    const paragraphBox = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.getBoundingClientRect();
    const scroller = document.querySelector(".doc-editor-scroller");
    return {
      bodyTop: body?.top ?? -1,
      paragraphTop: paragraphBox?.top ?? -1,
      paragraphLeft: paragraphBox?.left ?? -1,
      scrollTop: scroller?.scrollTop ?? -1,
    };
  }, nodeId);

const boxOf = async (
  page: Page,
  selector: string,
): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> => {
  const box = await page.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) return null;
    const measured = element.getBoundingClientRect();
    return {
      left: measured.left,
      top: measured.top,
      right: measured.right,
      bottom: measured.bottom,
      width: measured.width,
      height: measured.height,
    };
  }, selector);
  assert.ok(box !== null, `box for ${selector}`);
  return box;
};

const visibleScrollerBox = async (
  page: Page,
): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number }> =>
  page.evaluate(() => {
    const scroller = document.querySelector(".doc-editor-scroller")?.getBoundingClientRect();
    const viewport = window.visualViewport;
    const view =
      viewport === null || viewport === undefined
        ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
        : {
            left: viewport.offsetLeft,
            top: viewport.offsetTop,
            right: viewport.offsetLeft + viewport.width,
            bottom: viewport.offsetTop + viewport.height,
          };
    const left = Math.max(scroller?.left ?? 0, view.left);
    const top = Math.max(scroller?.top ?? 0, view.top);
    const right = Math.max(left, Math.min(scroller?.right ?? 0, view.right));
    const bottom = Math.max(top, Math.min(scroller?.bottom ?? 0, view.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  });

const selectionLines = (
  page: Page,
): Promise<{
  first: { left: number; top: number; right: number; bottom: number };
  last: { left: number; top: number; right: number; bottom: number };
  rects: Array<{ left: number; top: number; right: number; bottom: number }>;
}> =>
  page.evaluate(() => {
    const host = document.querySelector(".doc-editor-content") as unknown as {
      editor?: {
        state: { selection: { from: number; to: number } };
        view: {
          domAtPos: (pos: number) => { node: Node; offset: number };
        };
      };
    };
    const editor = host?.editor;
    if (editor === undefined) throw new Error("missing editor");
    const selection = editor.state.selection;
    const start = editor.view.domAtPos(selection.from);
    const end = editor.view.domAtPos(selection.to);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }));
    const sorted = [...rects].sort((left, right) => left.top - right.top || left.left - right.left);
    const lines: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    for (const rect of sorted) {
      const line = lines.find((candidate) => rect.top < candidate.bottom && rect.bottom > candidate.top);
      if (line === undefined) lines.push({ ...rect });
      else {
        line.left = Math.min(line.left, rect.left);
        line.top = Math.min(line.top, rect.top);
        line.right = Math.max(line.right, rect.right);
        line.bottom = Math.max(line.bottom, rect.bottom);
      }
    }
    lines.sort((left, right) => left.top - right.top || left.left - right.left);
    if (lines.length === 0) throw new Error("no selection lines");
    return {
      first: lines[0] as (typeof lines)[number],
      last: lines[lines.length - 1] as (typeof lines)[number],
      rects,
    };
  });

const waitDraftState = async (
  database: Harness["database"],
  artifactId: string,
  predicate: (state: DocState) => void,
  timeout = 15_000,
): Promise<DocState> => {
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    const draft = await draftState(database, artifactId);
    try {
      predicate(draft.state);
      return draft.state;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`draft did not match: ${last instanceof Error ? last.message : String(last)}`);
};

const findBlockContent = (state: DocState, nodeId: string): unknown[] | null => {
  const stack: unknown[] = [...state.doc.content];
  while (stack.length > 0) {
    const entry = stack.pop();
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as { attrs?: { nodeId?: unknown }; content?: unknown[] };
    if (record.attrs?.nodeId === nodeId && Array.isArray(record.content)) return record.content;
    if (Array.isArray(record.content)) stack.push(...record.content);
  }
  return null;
};

const textOfContent = (content: unknown[]): string =>
  content
    .map((entry) => {
      if (typeof entry !== "object" || entry === null) return "";
      const record = entry as { type?: string; text?: string; attrs?: { label?: string } };
      if (record.type === "text") return record.text ?? "";
      if (record.type === "mention") return `@${record.attrs?.label ?? ""}`;
      return "";
    })
    .join("");

const linkHrefOfText = (content: unknown[], value: string): string | null => {
  for (const entry of content) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as {
      type?: string;
      text?: string;
      marks?: Array<{ type?: string; attrs?: { href?: string } }>;
    };
    if (record.type !== "text" || record.text !== value) continue;
    const mark = record.marks?.find((candidate) => candidate.type === "link");
    return mark?.attrs?.href ?? null;
  }
  return null;
};

const hasBold = (content: unknown[], value: string): boolean =>
  content.some((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const record = entry as {
      type?: string;
      text?: string;
      marks?: Array<{ type?: string }>;
    };
    return (
      record.type === "text" && record.text === value && (record.marks?.some((mark) => mark.type === "bold") ?? false)
    );
  });

const linkRunsOf = (content: unknown[]): Array<LinkInfo & { text: string }> => {
  const runs: Array<LinkInfo & { text: string }> = [];
  let current: (LinkInfo & { text: string }) | null = null;
  for (const entry of content) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as {
      type?: string;
      text?: string;
      marks?: Array<{ type?: string; attrs?: { href?: string; title?: string | null } }>;
    };
    if (record.type !== "text") {
      current = null;
      continue;
    }
    const mark = record.marks?.find((candidate) => candidate.type === "link");
    if (mark === undefined) {
      current = null;
      continue;
    }
    const href = mark.attrs?.href ?? "";
    const title = mark.attrs?.title ?? null;
    if (current !== null && current.href === href && current.title === title) current.text += record.text ?? "";
    else {
      current = { href, title, text: record.text ?? "" };
      runs.push(current);
    }
  }
  return runs;
};

const paragraphBlock = (nodeId: string, value: string) => paragraphNode(nodeId, [textNode(value)]);

const geometryCloseTo = (
  actual: { bodyTop: number; paragraphTop: number; paragraphLeft: number; scrollTop: number },
  baseline: { bodyTop: number; paragraphTop: number; paragraphLeft: number; scrollTop: number },
  label: string,
): void => {
  assert.ok(
    Math.abs(actual.bodyTop - baseline.bodyTop) < 0.05,
    `${label}: bodyTop ${actual.bodyTop} vs ${baseline.bodyTop}`,
  );
  assert.ok(
    Math.abs(actual.paragraphTop - baseline.paragraphTop) < 0.05,
    `${label}: paragraphTop ${actual.paragraphTop} vs ${baseline.paragraphTop}`,
  );
  assert.ok(
    Math.abs(actual.paragraphLeft - baseline.paragraphLeft) < 0.05,
    `${label}: paragraphLeft ${actual.paragraphLeft} vs ${baseline.paragraphLeft}`,
  );
  assert.ok(
    Math.abs(actual.scrollTop - baseline.scrollTop) < 0.01,
    `${label}: scrollTop ${actual.scrollTop} vs ${baseline.scrollTop}`,
  );
};

const scrollParagraphIntoView = async (page: Page, nodeId: string, offsetFromTop: number): Promise<void> => {
  await page.evaluate(
    ({ id, offset }) => {
      const scroller = document.querySelector(".doc-editor-scroller");
      const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      if (scroller === null || block === null) return;
      const scrollerBox = scroller.getBoundingClientRect();
      const blockBox = block.getBoundingClientRect();
      scroller.scrollTop += blockBox.top - scrollerBox.top - offset;
    },
    { id: nodeId, offset: offsetFromTop },
  );
  await settleFrames(page);
  await page.waitForTimeout(100);
};

test(
  "link editor keeps document geometry before open, open, with an error and after closing",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [];
    for (let index = 0; index < 22; index += 1) {
      const id = nodeIdOf(100 + index);
      content.push(
        paragraphNode(id, [
          textNode(`Paragraph ${index} with `),
          textNode("linked", [linkMark(`https://example.com/linked-${index}`)]),
          textNode(" and plain words here."),
        ]),
      );
    }
    await withEditor({ name: "Link Geometry Owner", title: "Link geometry", content }, async ({ page }) => {
      const operations = ["apply", "remove", "cancel", "escape"] as const;
      const runOperation = async (operation: (typeof operations)[number], paragraphId: string): Promise<void> => {
        if (operation === "remove") await selectText(page, paragraphId, "linked");
        else await selectText(page, paragraphId, "plain");
        const baseline = await geometryOf(page, paragraphId);
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        geometryCloseTo(await geometryOf(page, paragraphId), baseline, `${operation} open`);
        await fillLink(page, "not a url");
        await clickApply(page);
        await page.locator("#doc-link-error").waitFor({ state: "visible", timeout: 3000 });
        await settleFrames(page);
        await page.waitForTimeout(80);
        geometryCloseTo(await geometryOf(page, paragraphId), baseline, `${operation} error`);
        if (operation === "apply") {
          await fillLink(page, "example.com/geometry");
          await clickApply(page);
          await waitPanelClosed(page);
          await waitSaved(page);
        } else if (operation === "remove") {
          await clickRemove(page);
          await waitPanelClosed(page);
          await waitSaved(page);
        } else if (operation === "cancel") {
          await clickCancel(page);
          await waitPanelClosed(page);
        } else {
          await page.keyboard.press("Escape");
          await waitPanelClosed(page);
        }
        await settleFrames(page);
        await page.waitForTimeout(80);
        geometryCloseTo(await geometryOf(page, paragraphId), baseline, `${operation} closed`);
      };
      await runOperation("apply", nodeIdOf(100));
      await runOperation("remove", nodeIdOf(101));
      await runOperation("cancel", nodeIdOf(102));
      await runOperation("escape", nodeIdOf(103));

      await scrollParagraphIntoView(page, nodeIdOf(108), 180);
      await runOperation("apply", nodeIdOf(108));
      await runOperation("remove", nodeIdOf(109));
      await runOperation("cancel", nodeIdOf(110));
      await runOperation("escape", nodeIdOf(111));
    });
  },
);

test(
  "link editor placement follows line boxes, stays inside the viewport and keeps the typed value",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const longText =
      "Long sentence with enough words to wrap across several lines in the document column so multiline placement can be checked with real line boxes and not a single bounding rectangle ";
    const content: unknown[] = [
      paragraphBlock(nodeIdOf(1), "Alpha beta gamma delta"),
      {
        type: "paragraph",
        attrs: { nodeId: nodeIdOf(2), alignment: "right" },
        content: [textNode("Right aligned")],
      },
      paragraphNode(nodeIdOf(3), [textNode(longText.repeat(3))]),
      ...Array.from({ length: 28 }, (_, index) =>
        paragraphBlock(nodeIdOf(10 + index), `Filler paragraph ${index} with words.`),
      ),
    ];
    await withEditor(
      {
        name: "Link Placement Owner",
        title: "Link placement",
        content,
        viewport: { width: 1280, height: 720 },
      },
      async ({ page }) => {
        const panel = await (async () => {
          await selectText(page, nodeIdOf(1), "Alpha");
          await clickToolbarLink(page);
          return waitPanelOpen(page);
        })();
        const visible = await visibleScrollerBox(page);
        const lines = await selectionLines(page);
        const panelBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(
          Math.abs(panelBox.top - (lines.last.bottom + 8)) <= 1.5,
          `below gap: ${panelBox.top} vs ${lines.last.bottom + 8}`,
        );
        const expectedLeft = Math.max(visible.left + 8, Math.min(lines.last.left, visible.right - 8 - panelBox.width));
        assert.ok(
          Math.abs(panelBox.left - expectedLeft) <= 1.5,
          `below alignment: ${panelBox.left} vs ${expectedLeft}`,
        );
        const layout = await page.evaluate(() => {
          const dialog = document.querySelector('[role="dialog"][aria-label="Link editor"]') as HTMLElement;
          const inner = document.querySelector("[data-doc-link-panel]") as HTMLElement;
          const label = document.querySelector(".doc-link-panel-label") as HTMLElement;
          const input = document.querySelector("#doc-link-url") as HTMLElement;
          const apply = document.querySelector('button[aria-label="Apply link"]') as HTMLElement;
          const cancel = document.querySelector('button[aria-label="Cancel"]') as HTMLElement;
          const dialogStyle = getComputedStyle(dialog);
          const labelStyle = getComputedStyle(label);
          const inputBox = input.getBoundingClientRect();
          const applyBox = apply.getBoundingClientRect();
          const cancelBox = cancel.getBoundingClientRect();
          const innerBox = inner.getBoundingClientRect();
          return {
            padding: dialogStyle.paddingTop,
            labelSize: labelStyle.fontSize,
            labelWeight: labelStyle.fontWeight,
            labelText: label.textContent,
            inputTop: inputBox.top,
            inputHeight: inputBox.height,
            applyTop: applyBox.top,
            applyHeight: applyBox.height,
            gap: applyBox.left - inputBox.right,
            cancelRight: innerBox.right - cancelBox.right,
            cancelTop: cancelBox.top - innerBox.top,
            inputWidth: inputBox.width,
            applyWidth: applyBox.width,
          };
        });
        assert.equal(layout.padding, "10px");
        assert.equal(layout.labelText, "Link URL");
        assert.equal(layout.labelSize, "12px");
        assert.equal(layout.labelWeight, "500");
        assert.equal(Math.round(layout.inputHeight), 32);
        assert.equal(Math.round(layout.applyHeight), 32);
        assert.ok(Math.abs(layout.inputTop - layout.applyTop) <= 0.5, "field and Apply share one line");
        assert.ok(Math.abs(layout.gap - 8) <= 0.5, "field and Apply gap is 8px");
        assert.ok(layout.inputWidth > layout.applyWidth, "field takes the remaining width");
        assert.ok(layout.cancelRight <= 1 && layout.cancelTop <= 1, "Cancel sits in the top corner");
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);

        const rightAligned = await textRange(page, nodeIdOf(2), "aligned");
        await setSelection(page, rightAligned.to - 1, rightAligned.to);
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const rightVisible = await visibleScrollerBox(page);
        const rightBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(rightBox.right <= rightVisible.right - 7.5, `panel stays inside right edge: ${rightBox.right}`);
        assert.ok(
          Math.abs(rightBox.left - (rightVisible.right - 8 - rightBox.width)) <= 1.5,
          "panel clamps 8px inside the right edge",
        );
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);

        await selectWholeBlock(page, nodeIdOf(3));
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const multiVisible = await visibleScrollerBox(page);
        const multiLines = await selectionLines(page);
        const multiBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(multiLines.last.bottom > multiLines.first.bottom, "selection spans several lines");
        assert.ok(
          Math.abs(
            multiBox.top -
              Math.max(
                multiVisible.top + 8,
                Math.min(multiLines.last.bottom + 8, multiVisible.bottom - 8 - multiBox.height),
              ),
          ) <= 1.5,
          "panel uses the last line box",
        );
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);

        await selectText(page, nodeIdOf(1), "beta");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://example.com/keep");
        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 5000;
        });
        await settleFrames(page);
        await page.waitForTimeout(180);
        const afterScrollVisible = await visibleScrollerBox(page);
        const afterScrollPanel = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(afterScrollPanel.left >= afterScrollVisible.left + 7.5);
        assert.ok(afterScrollPanel.right <= afterScrollVisible.right - 7.5);
        assert.ok(afterScrollPanel.top >= afterScrollVisible.top + 7.5);
        assert.ok(afterScrollPanel.bottom <= afterScrollVisible.bottom - 7.5);
        assert.equal(await inputValue(page), "https://example.com/keep");
        await clickCancel(page);
        await waitPanelClosed(page);

        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 0;
        });
        await settleFrames(page);
        await selectText(page, nodeIdOf(30), "Filler");
        const beforeBottomLines = await selectionLines(page);
        const beforeBottomVisible = await visibleScrollerBox(page);
        await page.evaluate(
          ({ delta }) => {
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller !== null) scroller.scrollTop += delta;
          },
          { delta: beforeBottomLines.last.bottom - (beforeBottomVisible.bottom - 20) },
        );
        await settleFrames(page);
        await page.waitForTimeout(120);
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const nearBottomLines = await selectionLines(page);
        const nearBottomVisible = await visibleScrollerBox(page);
        const aboveBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(
          aboveBox.bottom <= nearBottomLines.first.top - 7.5 &&
            Math.abs(aboveBox.bottom - (nearBottomLines.first.top - 8)) <= 1.5,
          `panel sits above the first line near the bottom: ${JSON.stringify({ aboveBox, top: nearBottomLines.first.top })}`,
        );
        assert.ok(aboveBox.top >= nearBottomVisible.top + 7.5);
        await fillLink(page, "not a url");
        await clickApply(page);
        await page.locator("#doc-link-error").waitFor({ state: "visible", timeout: 3000 });
        await settleFrames(page);
        await page.waitForTimeout(160);
        const errorBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(errorBox.height > aboveBox.height + 5, "the error grows the panel and the layout follows it");
        assert.ok(errorBox.top >= nearBottomVisible.top + 7.5);
        assert.ok(errorBox.bottom <= nearBottomVisible.bottom - 7.5);
        assert.ok(
          errorBox.bottom <= nearBottomLines.first.top - 7.5 &&
            Math.abs(errorBox.bottom - (nearBottomLines.first.top - 8)) <= 1.5,
          "the taller panel stays above the near-bottom line",
        );
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);

        await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller !== null) scroller.scrollTop = 0;
        });
        await settleFrames(page);
        await scrollParagraphIntoView(page, nodeIdOf(10), 20);
        const firstRange = await textRange(page, nodeIdOf(10), "Filler");
        const lastRange = await textRange(page, nodeIdOf(36), "Filler");
        await setSelection(page, firstRange.from, lastRange.to);
        await page.waitForTimeout(80);
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const pinnedVisible = await visibleScrollerBox(page);
        const pinnedBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(pinnedBox.top >= pinnedVisible.top + 7.5);
        assert.ok(pinnedBox.bottom <= pinnedVisible.bottom - 7.5);
        assert.ok(
          Math.abs(pinnedBox.bottom - (pinnedVisible.bottom - 8)) <= 1.5,
          `full-height selection pins inside the bottom: ${JSON.stringify({ pinnedBox, pinnedVisible })}`,
        );
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);
        void panel;
      },
    );
  },
);

test(
  "creating a link from the toolbar and Mod-K highlights the target, normalizes the href and returns focus",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Create Owner",
        title: "Link create",
        content: [paragraphBlock(nodeIdOf(1), "Alpha beta"), paragraphBlock(nodeIdOf(2), "Gamma delta")],
      },
      async ({ harness, page, artifactId }) => {
        await selectText(page, nodeIdOf(1), "Alpha");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal(await inputValue(page), "");
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        assert.equal(await targetHighlightText(page), "Alpha");
        assert.equal(await page.getByRole("button", { name: "Open link", exact: true }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Remove link", exact: true }).count(), 0);
        await fillLink(page, "example.com/a");
        assert.equal(await targetHighlightText(page), "Alpha");
        await page.keyboard.press("Enter");
        await waitPanelClosed(page);
        let selection = await selectionInfo(page);
        assert.equal(selection.text, "Alpha");
        assert.equal((await activeInfo(page)).isEditor, true);
        let saved = await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1));
          assert.ok(content !== null);
          assert.equal(linkHrefOfText(content, "Alpha"), "https://example.com/a");
        });
        assert.equal(textOfContent(findBlockContent(saved, nodeIdOf(1)) ?? []), "Alpha beta");

        await selectText(page, nodeIdOf(2), "Gamma");
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        assert.equal(await inputValue(page), "");
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        assert.equal(await targetHighlightText(page), "Gamma");
        await fillLink(page, "https://gamma.example/path");
        await page.keyboard.press("Enter");
        await waitPanelClosed(page);
        selection = await selectionInfo(page);
        assert.equal(selection.text, "Gamma");
        assert.equal((await activeInfo(page)).isEditor, true);
        saved = await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(2));
          assert.ok(content !== null);
          assert.equal(linkHrefOfText(content, "Gamma"), "https://gamma.example/path");
        });
        assert.equal(textOfContent(findBlockContent(saved, nodeIdOf(2)) ?? []), "Gamma delta");
      },
    );
  },
);

test(
  "editing links highlights the whole link across bold text and preserves neighbours",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const linkContent = (prefix: string, tail: string, href: string, middle: string) => [
      textNode(prefix),
      textNode("multi ", [linkMark(href)]),
      textNode(middle, [linkMark(href), boldMark]),
      textNode(" words", [linkMark(href)]),
      textNode(tail),
    ];
    await withEditor(
      {
        name: "Link Edit Owner",
        title: "Link edit",
        content: [
          paragraphNode(nodeIdOf(1), linkContent("Before ", " after", "https://old.example/one", "bold")),
          paragraphNode(nodeIdOf(2), linkContent("Outer ", " tail", "https://old.example/two", "two")),
          paragraphNode(nodeIdOf(3), linkContent("Start ", " end", "https://old.example/three", "middle")),
        ],
      },
      async ({ harness, page, artifactId }) => {
        const initialDraft = await draftState(harness.database, artifactId);
        const multiPos = await textRange(page, nodeIdOf(1), "multi");
        await setSelection(page, multiPos.from + 2, multiPos.from + 2);
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal(await targetHighlightText(page), "multi bold words");
        assert.equal(await inputValue(page), "https://old.example/one");
        const selected = await page.evaluate(() => {
          const input = document.querySelector<HTMLInputElement>("#doc-link-url");
          return { start: input?.selectionStart ?? -1, end: input?.selectionEnd ?? -1 };
        });
        assert.equal(selected.start, 0);
        assert.equal(selected.end, "https://old.example/one".length);
        const editLayout = await page.evaluate(() => {
          const secondary = document.querySelector(".doc-link-panel-secondary") as HTMLElement;
          const open = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Open link"),
          ) as HTMLElement;
          const remove = Array.from(document.querySelectorAll("button")).find((button) =>
            button.textContent?.includes("Remove link"),
          ) as HTMLElement;
          const style = getComputedStyle(secondary);
          const probe = document.createElement("span");
          probe.style.color = "var(--danger-text)";
          document.body.append(probe);
          const dangerColor = getComputedStyle(probe).color;
          probe.remove();
          return {
            borderTopWidth: style.borderTopWidth,
            marginTop: style.marginTop,
            paddingTop: style.paddingTop,
            gap: style.gap,
            openBorder: getComputedStyle(open).borderTopWidth,
            removeBorder: getComputedStyle(remove).borderTopWidth,
            removeColor: getComputedStyle(remove).color,
            dangerColor,
          };
        });
        assert.equal(editLayout.borderTopWidth, "1px");
        assert.equal(editLayout.marginTop, "10px");
        assert.equal(editLayout.paddingTop, "6px");
        assert.equal(editLayout.gap, "4px");
        assert.equal(editLayout.openBorder, "0px");
        assert.equal(editLayout.removeBorder, "0px");
        assert.equal(editLayout.removeColor, editLayout.dangerColor);
        await clickCancel(page);
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "multi bold words");
        assert.equal((await activeInfo(page)).isEditor, true);
        await page.waitForTimeout(250);
        const afterCancel = await draftState(harness.database, artifactId);
        assert.equal(afterCancel.seq, initialDraft.seq);
        assert.deepEqual(afterCancel.state, initialDraft.state);

        await selectText(page, nodeIdOf(1), "bold");
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        assert.equal(await targetHighlightText(page), "multi bold words");
        assert.equal(await inputValue(page), "https://old.example/one");
        await fillLink(page, "https://new.example/one");
        await page.keyboard.press("Enter");
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "multi bold words");
        assert.equal((await activeInfo(page)).isEditor, true);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(content), "Before multi bold words after");
          assert.deepEqual(linkRunsOf(content), [
            { href: "https://new.example/one", title: null, text: "multi bold words" },
          ]);
          assert.equal(hasBold(content, "bold"), true);
          assert.equal(linkHrefOfText(content, "Before "), null);
          assert.equal(linkHrefOfText(content, " after"), null);
        });

        const twoPos = await textRange(page, nodeIdOf(2), "two");
        await setSelection(page, twoPos.from + 1, twoPos.from + 1);
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        assert.equal(await targetHighlightText(page), "multi two words");
        assert.equal(await inputValue(page), "https://old.example/two");
        await clickRemove(page);
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "multi two words");
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(2)) ?? [];
          assert.equal(textOfContent(content), "Outer multi two words tail");
          assert.equal(linkRunsOf(content).length, 0);
          assert.equal(hasBold(content, "two"), true);
        });

        await selectText(page, nodeIdOf(3), "middle");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal(await targetHighlightText(page), "multi middle words");
        assert.equal(await inputValue(page), "https://old.example/three");
        await fillLink(page, "https://new.example/three");
        await page.keyboard.press("Enter");
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(3)) ?? [];
          assert.deepEqual(linkRunsOf(content), [
            { href: "https://new.example/three", title: null, text: "multi middle words" },
          ]);
          assert.equal(hasBold(content, "middle"), true);
          assert.equal(textOfContent(content), "Start multi middle words end");
        });
      },
    );
  },
);

test(
  "a selection across two links shows Multiple links, cancels cleanly and applies as one undoable link",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Multiple Owner",
        title: "Link multiple",
        content: [
          paragraphNode(nodeIdOf(1), [
            textNode("alpha", [linkMark("https://a.example")]),
            textNode(" middle "),
            textNode("beta", [linkMark("https://b.example")]),
          ]),
        ],
      },
      async ({ harness, page, artifactId }) => {
        await selectWholeBlock(page, nodeIdOf(1));
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal(await page.getByText("Multiple links", { exact: true }).count(), 1);
        assert.equal(await inputValue(page), "");
        assert.match(
          (await page.locator("#doc-link-url").getAttribute("aria-describedby")) ?? "",
          /doc-link-multiple-links/,
        );
        assert.equal(await targetHighlightText(page), "alpha middle beta");
        await clickCancel(page);
        await waitPanelClosed(page);
        await page.waitForTimeout(200);
        let draft = await draftState(harness.database, artifactId);
        let content = findBlockContent(draft.state, nodeIdOf(1)) ?? [];
        assert.deepEqual(linkRunsOf(content), [
          { href: "https://a.example", title: null, text: "alpha" },
          { href: "https://b.example", title: null, text: "beta" },
        ]);
        assert.equal(textOfContent(content), "alpha middle beta");

        await selectWholeBlock(page, nodeIdOf(1));
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://combined.example/all");
        await clickApply(page);
        await waitPanelClosed(page);
        const combinedState = await waitDraftState(harness.database, artifactId, (state) => {
          const current = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.deepEqual(linkRunsOf(current), [
            { href: "https://combined.example/all", title: null, text: "alpha middle beta" },
          ]);
        });
        draft = await draftState(harness.database, artifactId);
        content = findBlockContent(combinedState, nodeIdOf(1)) ?? [];
        assert.equal(textOfContent(content), "alpha middle beta");
        await page.keyboard.press(`${MOD}+z`);
        await waitDraftState(harness.database, artifactId, (state) => {
          const current = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.deepEqual(linkRunsOf(current), [
            { href: "https://a.example", title: null, text: "alpha" },
            { href: "https://b.example", title: null, text: "beta" },
          ]);
          assert.equal(textOfContent(current), "alpha middle beta");
        });
      },
    );
  },
);

test(
  "Apply and Remove undo in one step, typing before opening survives and cancel adds no undo step or change",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Undo Owner",
        title: "Link undo",
        content: [
          paragraphBlock(nodeIdOf(1), "typed target here"),
          paragraphNode(nodeIdOf(2), [textNode("linked", [linkMark("https://old.example/remove")]), textNode(" text")]),
          paragraphBlock(nodeIdOf(3), "cancel target"),
        ],
      },
      async ({ harness, page, artifactId }) => {
        const p1End = await blockContentRange(page, nodeIdOf(1));
        await setSelection(page, p1End.to, p1End.to);
        await page.keyboard.type("X");
        await waitSaved(page);
        await selectText(page, nodeIdOf(1), "target");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://undo.example/apply");
        await page.keyboard.press("Enter");
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(linkHrefOfText(content, "target"), "https://undo.example/apply");
          assert.equal(textOfContent(content), "typed target hereX");
        });
        await page.keyboard.press(`${MOD}+z`);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(linkRunsOf(content).length, 0);
          assert.equal(textOfContent(content), "typed target hereX");
        });

        await selectText(page, nodeIdOf(2), "linked");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await clickRemove(page);
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(2)) ?? [];
          assert.equal(linkRunsOf(content).length, 0);
          assert.equal(textOfContent(content), "linked text");
        });
        await page.keyboard.press(`${MOD}+z`);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(2)) ?? [];
          assert.equal(linkHrefOfText(content, "linked"), "https://old.example/remove");
        });

        const p3End = await blockContentRange(page, nodeIdOf(3));
        await setSelection(page, p3End.to, p3End.to);
        await page.keyboard.type("Y");
        await waitSaved(page);
        await page.waitForTimeout(120);
        const beforeCancel = await draftState(harness.database, artifactId);
        await selectText(page, nodeIdOf(3), "target");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://cancel.example/unused");
        await clickCancel(page);
        await waitPanelClosed(page);
        await waitSaved(page);
        await page.waitForTimeout(350);
        const afterCancel = await draftState(harness.database, artifactId);
        assert.equal(afterCancel.seq, beforeCancel.seq);
        assert.deepEqual(afterCancel.state, beforeCancel.state);
        await page.keyboard.press(`${MOD}+z`);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(3)) ?? [];
          assert.equal(textOfContent(content), "cancel target");
          assert.equal(linkRunsOf(content).length, 0);
        });
      },
    );
  },
);

const popupAfter = async (page: Page, action: () => Promise<void>): Promise<Page> => {
  const popupPromise = page.waitForEvent("popup", { timeout: 5000 }).catch(() => null);
  await action();
  const popup = await popupPromise;
  assert.ok(popup, "the link opened a new tab");
  await popup.waitForLoadState("domcontentloaded").catch(() => undefined);
  return popup;
};

test(
  "link validation rejects invalid values without changes, clears on typing and opens valid sections",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [
      paragraphBlock(nodeIdOf(1), "Validate this"),
      paragraphNode(nodeIdOf(2), [textNode("Docs relative", [linkMark("/docs/page")])]),
      ...Array.from({ length: 24 }, (_, index) => paragraphBlock(nodeIdOf(10 + index), `Filler ${index} paragraph.`)),
      heading(nodeIdOf(90), "Getting Started", 2),
      paragraphBlock(nodeIdOf(91), "After the heading."),
    ];
    await withEditor(
      { name: "Link Validation Owner", title: "Link validation", content },
      async ({ harness, page, artifactId }) => {
        const before = await draftState(harness.database, artifactId);
        const headingId = nodeIdOf(90);
        await selectText(page, nodeIdOf(1), "Validate");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const invalidCases: Array<[string, string]> = [
          ["foo", "Enter a valid link or a section such as #getting-started."],
          ["/documentos", "Enter a valid link or a section such as #getting-started."],
          ["./archivo", "Enter a valid link or a section such as #getting-started."],
          ["../archivo", "Enter a valid link or a section such as #getting-started."],
          ["?q=1", "Enter a valid link or a section such as #getting-started."],
          ["#", "Enter a valid link or a section such as #getting-started."],
          ["#missing", "Section not found in this document."],
          ["javascript:alert(1)", "Enter a valid link or a section such as #getting-started."],
          ["", "Enter a valid link or a section such as #getting-started."],
        ];
        for (const [raw, message] of invalidCases) {
          await fillLink(page, raw);
          await clickApply(page);
          await page.waitForFunction(
            (expected) => (document.querySelector("#doc-link-error")?.textContent ?? "").includes(expected),
            message,
            { timeout: 3000 },
          );
          assert.equal(await inputValue(page), raw);
          assert.equal((await activeInfo(page)).id, "doc-link-url");
          assert.equal(await page.locator("#doc-link-url").getAttribute("aria-invalid"), "true");
          assert.match((await page.locator("#doc-link-url").getAttribute("aria-describedby")) ?? "", /doc-link-error/);
          const errorStyle = await page.evaluate(() => {
            const error = document.querySelector("#doc-link-error") as HTMLElement;
            const icon = error.querySelector("svg") as SVGElement | null;
            const input = document.querySelector("#doc-link-url") as HTMLElement;
            const style = getComputedStyle(error);
            const probe = document.createElement("span");
            probe.style.color = "var(--danger-text)";
            document.body.append(probe);
            const danger = getComputedStyle(probe).color;
            probe.remove();
            const borderProbe = document.createElement("span");
            borderProbe.style.color = "var(--danger)";
            document.body.append(borderProbe);
            const inputDanger = getComputedStyle(borderProbe).color;
            borderProbe.remove();
            return {
              border: style.borderTopWidth,
              background: style.backgroundColor,
              fontSize: style.fontSize,
              color: style.color,
              danger,
              iconWidth: icon?.getBoundingClientRect().width ?? -1,
              inputBorder: getComputedStyle(input).borderTopColor,
              inputDanger,
            };
          });
          assert.equal(errorStyle.border, "0px");
          assert.equal(errorStyle.background, "rgba(0, 0, 0, 0)");
          assert.equal(errorStyle.fontSize, "13px");
          assert.equal(errorStyle.color, errorStyle.danger);
          assert.ok(Math.abs(errorStyle.iconWidth - 16) <= 0.5);
          assert.equal(errorStyle.inputBorder, errorStyle.inputDanger);
        }
        await page.waitForTimeout(250);
        const afterInvalid = await draftState(harness.database, artifactId);
        assert.equal(afterInvalid.seq, before.seq);
        assert.deepEqual(afterInvalid.state, before.state);

        await fillLink(page, "abc");
        assert.equal(await page.locator("#doc-link-error").count(), 0);
        assert.equal(await page.locator("#doc-link-url").getAttribute("aria-invalid"), null);
        await fillLink(page, "#getting-started");
        await clickApply(page);
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const current = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(linkHrefOfText(current, "Validate"), "#getting-started");
        });

        await selectText(page, nodeIdOf(1), "Validate");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "#missing");
        await clickOpen(page);
        await page.waitForFunction(
          () =>
            (document.querySelector("#doc-link-error")?.textContent ?? "").includes(
              "Section not found in this document.",
            ),
          null,
          { timeout: 3000 },
        );
        assert.equal(await inputValue(page), "#missing");
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        await fillLink(page, "#getting-started");
        const scrollBeforeOpen = await page.evaluate(
          () => document.querySelector(".doc-editor-scroller")?.scrollTop ?? -1,
        );
        await clickOpen(page);
        await waitPanelClosed(page);
        await page.waitForFunction(
          (id) => {
            const headingNode = document.querySelector(`.doc-editor-content h2[data-node-id="${id}"]`);
            const scroller = document.querySelector(".doc-editor-scroller");
            if (headingNode === null || scroller === null) return false;
            const headingBox = headingNode.getBoundingClientRect();
            const scrollerBox = scroller.getBoundingClientRect();
            return headingBox.top >= scrollerBox.top && headingBox.bottom <= scrollerBox.bottom;
          },
          headingId,
          { timeout: 4000 },
        );
        const scrollAfterOpen = await page.evaluate(
          () => document.querySelector(".doc-editor-scroller")?.scrollTop ?? -1,
        );
        assert.ok(scrollAfterOpen > scrollBeforeOpen, "a valid section link scrolls to the heading");
        assert.equal((await activeInfo(page)).isEditor, true);

        await selectText(page, nodeIdOf(2), "Docs relative");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const popup = await popupAfter(page, () => clickOpen(page));
        assert.match(popup.url(), /\/docs\/page$/);
        await popup.close();
        await waitPanelClosed(page);
        assert.equal((await activeInfo(page)).isEditor, true);
      },
    );
  },
);

test(
  "closing follows Escape ownership, Link toggle, Mod-K, outside press and the required Tab order",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Closing Owner",
        title: "Link closing",
        content: [
          paragraphBlock(nodeIdOf(1), "First link target"),
          ...Array.from({ length: 6 }, (_, index) => paragraphBlock(nodeIdOf(10 + index), `Space ${index} paragraph.`)),
          paragraphBlock(nodeIdOf(2), "Second paragraph pressed here"),
          paragraphNode(nodeIdOf(3), [textNode("Edit target", [linkMark("https://edit.example/old")])]),
        ],
      },
      async ({ page }) => {
        await page.keyboard.press(`${MOD}+f`);
        const findDialog = page.getByRole("dialog", { name: "Find and replace", exact: true });
        await findDialog.waitFor({ state: "visible", timeout: 5000 });
        await selectText(page, nodeIdOf(1), "First");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);
        assert.equal(await findDialog.isVisible(), true, "Escape closes only the link panel");
        await page.keyboard.press("Escape");
        await findDialog.waitFor({ state: "hidden", timeout: 3000 });

        await selectText(page, nodeIdOf(1), "First");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await clickToolbarLink(page);
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "First");
        assert.equal((await activeInfo(page)).isEditor, true);

        await selectText(page, nodeIdOf(1), "First");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "First");
        assert.equal((await activeInfo(page)).isEditor, true);

        await selectText(page, nodeIdOf(1), "First");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const second = page.locator(`.doc-editor-content [data-node-id="${nodeIdOf(2)}"]`);
        const secondBox = await second.boundingBox();
        assert.ok(secondBox !== null);
        const secondRange = await blockContentRange(page, nodeIdOf(2));
        await page.mouse.click(secondBox.x + 40, secondBox.y + secondBox.height / 2);
        await waitPanelClosed(page);
        await page.waitForTimeout(180);
        const pressed = await selectionInfo(page);
        assert.equal(
          pressed.collapsed,
          true,
          `the outside press keeps its caret: ${JSON.stringify({ pressed, secondBox, secondRange })}`,
        );
        assert.equal((await activeInfo(page)).isEditor, true);
        assert.ok(
          pressed.from >= secondRange.from && pressed.to <= secondRange.to,
          `the pressed caret stays in the second paragraph: ${JSON.stringify({ pressed, secondRange })}`,
        );
        assert.ok(pressed.from > 1, "selection is not restored to the old target");

        await selectText(page, nodeIdOf(3), "Edit");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        const order: string[] = [];
        for (let index = 0; index < 4; index += 1) {
          await page.keyboard.press("Tab");
          const active = await page.evaluate(() => {
            const element = document.activeElement as HTMLElement | null;
            return element?.getAttribute("aria-label") ?? element?.textContent?.trim() ?? "";
          });
          order.push(active);
        }
        assert.deepEqual(order, ["Apply link", "Open link", "Remove link", "Cancel"]);
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);
      },
    );
  },
);

test(
  "composition Enter and Escape neither apply nor close the link editor",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Composition Owner",
        title: "Link composition",
        content: [paragraphBlock(nodeIdOf(1), "Compose target")],
      },
      async ({ harness, page, artifactId }) => {
        const before = await draftState(harness.database, artifactId);
        await page.keyboard.press(`${MOD}+f`);
        const findDialog = page.getByRole("dialog", { name: "Find and replace", exact: true });
        await findDialog.waitFor({ state: "visible", timeout: 5000 });
        await selectText(page, nodeIdOf(1), "target");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://compose.example");
        const dispatchComposing = async (key: string): Promise<void> => {
          await page.evaluate((value) => {
            const target = document.activeElement;
            if (target === null) throw new Error("no active element");
            const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true });
            Object.defineProperty(event, "isComposing", { value: true });
            Object.defineProperty(event, "keyCode", { value: 229 });
            target.dispatchEvent(event);
          }, key);
          await page.waitForTimeout(180);
        };
        await dispatchComposing("Enter");
        assert.equal(await panelLocator(page).count(), 1);
        assert.equal(await inputValue(page), "https://compose.example");
        await dispatchComposing("Escape");
        assert.equal(await panelLocator(page).count(), 1);
        assert.equal(await findDialog.isVisible(), true, "composing Escape does not close Find either");
        const after = await draftState(harness.database, artifactId);
        assert.equal(after.seq, before.seq);
        assert.deepEqual(after.state, before.state);
        await clickCancel(page);
        await waitPanelClosed(page);
        await page.keyboard.press("Escape");
        await findDialog.waitFor({ state: "hidden", timeout: 3000 });
      },
    );
  },
);

test(
  "another editor changes both sides of the target and later deletes it while the panel follows",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "Link Remote Owner" });
      const editor = await seedTrustedAccount(harness.database, { name: "Link Remote Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, editor);
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: owner.userId,
        editorId: editor.userId,
        state: stateOf([paragraphBlock(nodeIdOf(1), "Before target after")]),
        title: "Link remote edits",
      });
      const ownerView = await openEditor({ browser, origin: harness.uiUrl, artifactId, cookie: ownerCookie });
      const editorView = await openEditor({ browser, origin: harness.uiUrl, artifactId, cookie: editorCookie });
      try {
        const ownerPage = ownerView.page;
        const editorPage = editorView.page;
        await selectText(ownerPage, nodeIdOf(1), "target");
        await clickToolbarLink(ownerPage);
        await waitPanelOpen(ownerPage);
        await fillLink(ownerPage, "https://remote.example/ok");

        const replaceRange = await blockContentRange(editorPage, nodeIdOf(1));
        await setSelection(editorPage, replaceRange.from, replaceRange.to);
        await editorPage.keyboard.insertText("Left target Right");
        await waitSaved(editorPage);
        await ownerPage.waitForFunction(
          () => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Left target Right"),
          null,
          { timeout: 8000 },
        );
        await ownerPage.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".doc-link-target"))
              .map((node) => node.textContent ?? "")
              .join("") === "target",
          null,
          { timeout: 5000 },
        );
        await clickApply(ownerPage);
        await waitPanelClosed(ownerPage);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(content), "Left target Right");
          assert.deepEqual(linkRunsOf(content), [{ href: "https://remote.example/ok", title: null, text: "target" }]);
        });

        await selectText(ownerPage, nodeIdOf(1), "target");
        await clickToolbarLink(ownerPage);
        await waitPanelOpen(ownerPage);
        await selectText(editorPage, nodeIdOf(1), "target");
        await editorPage.keyboard.press("Backspace");
        await waitSaved(editorPage);
        await waitPanelClosed(ownerPage);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(content), "Left  Right");
          assert.equal(linkRunsOf(content).length, 0);
        });
      } finally {
        await ownerView.context.close();
        await editorView.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

const waitHintMessage = async (page: Page, message: string): Promise<void> => {
  await page.waitForFunction(
    (text) => (document.querySelector(".doc-hint")?.textContent ?? "").includes(text),
    message,
    { timeout: 5000 },
  );
};

const switchMode = async (page: Page, label: "Editing" | "Suggesting" | "Viewing"): Promise<void> => {
  await page
    .getByRole("button", { name: /Mode: / })
    .first()
    .click();
  await page.getByRole("menuitemradio", { name: new RegExp(label) }).click();
  await page.getByRole("button", { name: `Mode: ${label}`, exact: true }).waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(160);
};

test(
  "modes and non-text selections never open the link editor and mode changes close it",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Modes Owner",
        title: "Link modes",
        content: [
          paragraphBlock(nodeIdOf(1), "Plain text here"),
          {
            type: "image",
            attrs: {
              nodeId: nodeIdOf(10),
              kind: "asset",
              sha256: "f".repeat(64),
              alt: "Unavailable picture",
              caption: null,
              width: null,
              alignment: null,
            },
          },
          {
            type: "codeBlock",
            attrs: { nodeId: nodeIdOf(11), language: null },
            content: [{ type: "text", text: "const x = 1" }],
          },
        ],
      },
      async ({ harness, page, artifactId }) => {
        const p1 = await blockContentRange(page, nodeIdOf(1));
        await setSelection(page, p1.to, p1.to);
        await clickToolbarLink(page);
        await waitHintMessage(page, "Select some text before adding a link.");
        assert.equal(await panelLocator(page).count(), 0);
        await page.keyboard.press("Escape");

        await selectText(page, nodeIdOf(1), "Plain");
        await switchMode(page, "Suggesting");
        await selectText(page, nodeIdOf(1), "Plain");
        await page.keyboard.press(`${MOD}+k`);
        await waitHintMessage(page, "Suggesting mode: write in the document to propose a change");
        assert.equal(await panelLocator(page).count(), 0);
        await page.keyboard.press("Escape");

        await switchMode(page, "Viewing");
        assert.equal(await page.locator('.doc-toolbar button[aria-label="Link"]').count(), 0);
        await page.keyboard.press(`${MOD}+k`);
        await page.waitForTimeout(150);
        assert.equal(await panelLocator(page).count(), 0);

        await switchMode(page, "Editing");
        await selectText(page, nodeIdOf(1), "text");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        const beforeSwitch = await draftState(harness.database, artifactId);
        await switchMode(page, "Suggesting");
        await waitPanelClosed(page);
        assert.equal(await targetHighlightText(page), "");
        await page.waitForTimeout(250);
        const afterSwitch = await draftState(harness.database, artifactId);
        assert.equal(afterSwitch.seq, beforeSwitch.seq);
        assert.deepEqual(afterSwitch.state, beforeSwitch.state);

        await switchMode(page, "Editing");
        const collapsed = await blockContentRange(page, nodeIdOf(1));
        await setSelection(page, collapsed.from, collapsed.from);
        await clickToolbarLink(page);
        await waitHintMessage(page, "Select some text before adding a link.");
        assert.equal(await panelLocator(page).count(), 0);
        await page.keyboard.press("Escape");

        const image = page.locator(`figure.doc-image-node[data-node-id="${nodeIdOf(10)}"]`);
        await image.waitFor({ state: "visible", timeout: 5000 });
        await image.locator(".doc-image-frame").click();
        await page.waitForTimeout(120);
        await clickToolbarLink(page);
        await waitHintMessage(page, "Select some text before adding a link.");
        assert.equal(await panelLocator(page).count(), 0);
        await page.keyboard.press("Escape");

        await selectWholeBlock(page, nodeIdOf(11));
        await clickToolbarLink(page);
        await waitHintMessage(page, "Select some text before adding a link.");
        assert.equal(await panelLocator(page).count(), 0);
        await page.keyboard.press("Escape");
      },
    );
  },
);

test(
  "another editor replacing the whole target closes the panel without linking the replacement",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "Link Replace Owner" });
      const editor = await seedTrustedAccount(harness.database, { name: "Link Replace Editor" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, owner);
      const editorCookie = await signInTrustedAccount(harness.apiUrl, harness.uiUrl, editor);
      const artifactId = await seedArtifact(harness.database.pool, {
        ownerId: owner.userId,
        editorId: editor.userId,
        state: stateOf([paragraphBlock(nodeIdOf(1), "Before north pier after")]),
        title: "Link replaced target",
      });
      const ownerView = await openEditor({ browser, origin: harness.uiUrl, artifactId, cookie: ownerCookie });
      const editorView = await openEditor({ browser, origin: harness.uiUrl, artifactId, cookie: editorCookie });
      try {
        await selectText(ownerView.page, nodeIdOf(1), "north pier");
        await clickToolbarLink(ownerView.page);
        await waitPanelOpen(ownerView.page);
        await fillLink(ownerView.page, "https://replaced.example/never");
        await selectText(editorView.page, nodeIdOf(1), "north pier");
        await editorView.page.keyboard.insertText("SOUTH");
        await waitSaved(editorView.page);
        await waitPanelClosed(ownerView.page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(content), "Before SOUTH after");
          assert.equal(linkRunsOf(content).length, 0);
        });
        assert.equal(await targetHighlightText(ownerView.page), "");
      } finally {
        await ownerView.context.close();
        await editorView.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Escape closes the link editor before an unsent comment draft and keeps the draft text",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Draft Owner",
        title: "Link draft",
        content: [paragraphBlock(nodeIdOf(1), "Draft target text")],
      },
      async ({ page }) => {
        const blockRange = await blockContentRange(page, nodeIdOf(1));
        await setSelection(page, blockRange.to, blockRange.to);
        await page.getByRole("button", { name: "New comment", exact: true }).click();
        const draft = page.locator("#doc-comments-panel").getByRole("textbox", { name: "New comment" });
        await draft.waitFor({ state: "visible", timeout: 5000 });
        await draft.fill("unsent draft text");
        await selectText(page, nodeIdOf(1), "target");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.equal(await draft.inputValue(), "unsent draft text");
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);
        assert.equal(await draft.isVisible(), true, "the first Escape keeps the comment draft open");
        assert.equal(await draft.inputValue(), "unsent draft text");
        assert.equal((await selectionInfo(page)).text, "target");
        assert.equal((await activeInfo(page)).isEditor, true);
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "Keep writing", exact: true })
          .waitFor({ state: "visible", timeout: 3000 });
        await page.getByRole("button", { name: "Discard", exact: true }).waitFor({ state: "visible", timeout: 3000 });
        assert.equal(await draft.inputValue(), "unsent draft text");
      },
    );
  },
);

test(
  "a rejected link transaction closes the panel and clears the target highlight",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const state = stateOf([
      {
        type: "bulletList",
        attrs: { nodeId: nodeIdOf(1), index: { levels: [1], scope: "document" } },
        content: [
          {
            type: "listItem",
            attrs: { nodeId: nodeIdOf(2) },
            content: [paragraphNode(nodeIdOf(3), [textNode("Index target")])],
          },
        ],
      },
    ]);
    await withEditor(
      { name: "Link Index Owner", title: "Link index lock", state },
      async ({ harness, page, artifactId }) => {
        const before = await draftState(harness.database, artifactId);
        await selectText(page, nodeIdOf(3), "Index");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://index.example");
        await clickApply(page);
        await waitPanelClosed(page);
        await page.waitForTimeout(220);
        assert.equal(await targetHighlightText(page), "");
        const after = await draftState(harness.database, artifactId);
        assert.equal(after.seq, before.seq);
        assert.deepEqual(after.state, before.state);
      },
    );
  },
);

test(
  "touch link editor keeps 44px targets, 16px input text, panel width and keyboard bounds",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Touch Owner",
        title: "Link touch",
        content: [
          paragraphNode(nodeIdOf(1), [textNode("linked", [linkMark("https://touch.example/old")]), textNode(" words")]),
        ],
        viewport: { width: 390, height: 844 },
        touch: true,
      },
      async ({ page }) => {
        const link = await textRange(page, nodeIdOf(1), "linked");
        await setSelection(page, link.from + 2, link.from + 2);
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        const visible = await visibleScrollerBox(page);
        const panel = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        assert.ok(panel.left >= visible.left + 7.5, `panel left ${panel.left}`);
        assert.ok(panel.right <= visible.right - 7.5, `panel right ${panel.right}`);
        assert.ok(panel.width <= Math.min(360, visible.width - 16) + 0.5, `panel width ${panel.width}`);
        const touch = await page.evaluate(() => {
          const input = document.querySelector("#doc-link-url") as HTMLElement;
          const inner = document.querySelector("[data-doc-link-panel]") as HTMLElement;
          const box = (element: Element | null) => {
            const measured = element?.getBoundingClientRect();
            return measured === undefined
              ? { width: -1, height: -1 }
              : { width: measured.width, height: measured.height };
          };
          const buttons = ["Apply link", "Open link", "Remove link", "Cancel"].map((name) => ({
            name,
            ...box(
              document.querySelector(`button[aria-label="${name}"]`) ??
                Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes(name)) ??
                null,
            ),
          }));
          return {
            touchAttr: inner.getAttribute("data-touch"),
            inputHeight: box(input).height,
            inputFont: getComputedStyle(input).fontSize,
            buttons,
          };
        });
        assert.equal(touch.touchAttr, "true");
        assert.ok(touch.inputHeight >= 43.5);
        assert.equal(touch.inputFont, "16px");
        for (const button of touch.buttons) {
          assert.ok(button.height >= 43.5, `${button.name} height ${button.height}`);
          assert.ok(button.width > 0, `${button.name} visible`);
        }
        await page.evaluate(() => {
          const fakeViewport = {
            offsetLeft: 0,
            offsetTop: 0,
            width: 390,
            height: 480,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeViewport });
          window.dispatchEvent(new Event("resize"));
        });
        await settleFrames(page);
        await page.waitForTimeout(250);
        const shrunk = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        const shrunkVisible = await visibleScrollerBox(page);
        assert.ok(shrunk.bottom <= 480 - 7.5, `panel bottom ${shrunk.bottom} above keyboard`);
        assert.ok(shrunk.bottom <= shrunkVisible.bottom - 7.5);
        assert.ok(shrunk.left >= shrunkVisible.left + 7.5);
        assert.ok(shrunk.right <= shrunkVisible.right - 7.5);
        const cancel = await page.getByRole("button", { name: "Cancel", exact: true }).boundingBox();
        assert.ok(cancel !== null && cancel.height >= 43.5 && cancel.y >= 0 && cancel.y + cancel.height <= 480);
        const scrollerTop = await page.evaluate(
          () => document.querySelector(".doc-editor-scroller")?.getBoundingClientRect().top ?? 0,
        );
        const shortHeight = Math.max(20, Math.min(80, Math.floor(scrollerTop - 10)));
        await page.evaluate((height) => {
          const fakeViewport = {
            offsetLeft: 0,
            offsetTop: 0,
            width: 390,
            height,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeViewport });
          window.dispatchEvent(new Event("resize"));
        }, shortHeight);
        await settleFrames(page);
        await page.waitForTimeout(250);
        const shortBox = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        const shortVisible = await page.evaluate(() => {
          const dialog = document.querySelector('[role="dialog"][aria-label="Link editor"]') as HTMLElement | null;
          const input = document.querySelector("#doc-link-url") as HTMLElement | null;
          return {
            opacity: dialog?.style.opacity ?? "",
            pointerEvents: dialog?.style.pointerEvents ?? "",
            inputVisible: input !== null && input.getBoundingClientRect().height > 0,
          };
        });
        assert.equal(shortVisible.opacity, "1", "the panel becomes visible when the scroller intersection is empty");
        assert.equal(shortVisible.pointerEvents, "", "the panel accepts interaction in a short viewport");
        assert.equal(shortVisible.inputVisible, true);
        assert.ok(Math.abs(shortBox.top - 8) <= 1.5, `top-left inset wins in a short viewport: ${shortBox.top}`);
        assert.ok(shortBox.left >= 8 - 0.5 && shortBox.left <= 390 - 8 - shortBox.width + 0.5);
      },
    );
  },
);

test(
  "a selection containing a mention keeps the mention and typing @ still opens the people menu",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Mention Owner",
        title: "Link mention",
        content: [
          paragraphNode(nodeIdOf(1), [
            textNode("Hello "),
            { type: "mention", attrs: { nodeId: nodeIdOf(50), label: "Nora", userId: null } },
            textNode(" world"),
          ]),
          paragraphBlock(nodeIdOf(2), "Ask "),
        ],
      },
      async ({ harness, page, artifactId }) => {
        await selectWholeBlock(page, nodeIdOf(1));
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        assert.ok((await targetHighlightText(page)).includes("Hello"));
        await fillLink(page, "https://mention.example");
        await clickApply(page);
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const content = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(content), "Hello @Nora world");
          const mention = content.find(
            (entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "mention",
          ) as { attrs?: { label?: string } } | undefined;
          assert.equal(mention?.attrs?.label, "Nora");
          assert.equal(linkHrefOfText(content, "Hello "), "https://mention.example");
          assert.equal(linkHrefOfText(content, " world"), "https://mention.example");
        });
        assert.equal(await page.locator(".doc-mention").textContent(), "@Nora");
        const p2End = await blockContentRange(page, nodeIdOf(2));
        await setSelection(page, p2End.to, p2End.to);
        await page.keyboard.type("@");
        await page.waitForSelector('[data-people-menu="list"]', { timeout: 5000 });
        assert.equal(await page.locator(".doc-mention").count(), 1);
      },
    );
  },
);

const hitTestControl = async (page: Page, locator: Locator, label: string): Promise<void> => {
  const box = await locator.boundingBox();
  assert.ok(box !== null && box.width > 0 && box.height > 0, `${label} has a visible box`);
  const hit = await locator.evaluate(
    (element, point) => {
      const top = document.elementFromPoint(point.x, point.y);
      return top === element || (top !== null && element.contains(top));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  assert.equal(hit, true, `${label} is the topmost element at its centre`);
};

const notificationClearance = async (
  page: Page,
): Promise<{
  panel: Awaited<ReturnType<typeof boxOf>>;
  notification: Awaited<ReturnType<typeof boxOf>>;
  gap: number;
}> => {
  const panel = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
  const notification = await boxOf(page, '[data-toast-tone="error"]');
  assert.ok(panel.width > 0 && panel.height > 0, "the link panel is visible");
  assert.ok(notification.width > 0 && notification.height > 0, "the notification is visible");
  const overlapX = Math.min(panel.right, notification.right) - Math.max(panel.left, notification.left);
  const overlapY = Math.min(panel.bottom, notification.bottom) - Math.max(panel.top, notification.top);
  const gapX = Math.max(notification.left - panel.right, panel.left - notification.right);
  const gapY = Math.max(notification.top - panel.bottom, panel.top - notification.bottom);
  const overlapping = overlapX > 0 && overlapY > 0;
  assert.equal(
    overlapping,
    false,
    `panel ${JSON.stringify(panel)} overlaps notification ${JSON.stringify(notification)}`,
  );
  const gap = Math.max(gapX, gapY);
  assert.ok(gap >= 7.5, `panel/notification gap is ${gap}: ${JSON.stringify({ panel, notification })}`);
  return { panel, notification, gap };
};

const beginHeldPublishFailure = async (
  page: Page,
  options: { succeedAfterFailure?: boolean } = {},
): Promise<{ release: () => void; button: Locator }> => {
  let release: (() => void) | null = null;
  await page.route("**/api/artifacts/*/document/publish", async (route) => {
    if (release === null) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "boom" }),
      });
      return;
    }
    if (options.succeedAfterFailure === true) {
      const url = new URL(route.request().url());
      const artifactId = url.pathname.split("/")[3] ?? "";
      const requestBody = route.request().postDataJSON() as { tabId?: string } | null;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          artifactId,
          tabId: requestBody?.tabId ?? "main",
          revisionId: "retry-revision",
          revisionNumber: 1,
          seqFrom: 0,
          seqTo: 0,
        }),
      });
      return;
    }
    await route.continue();
  });
  const button = page.locator('.doc-shell-header button[aria-label="Publish"]').first();
  if ((await button.count()) > 0) {
    await button.click();
  } else {
    await page
      .getByRole("button", { name: /^Menu: / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Publish", exact: true }).click();
  }
  while (release === null) await page.waitForTimeout(20);
  return { release: () => (release as () => void)(), button };
};

const publishErrorCard = (page: Page): Locator =>
  page.locator('[data-toast-tone="error"]', { hasText: "The document could not be published." }).first();

const waitPublishErrorCard = async (page: Page): Promise<Locator> => {
  const card = publishErrorCard(page);
  await card.waitFor({ state: "visible", timeout: 5000 });
  await settleFrames(page);
  await page.waitForTimeout(350);
  return card;
};

const insertWideImage = async (page: Page): Promise<void> => {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 150;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("missing 2d context");
    context.fillStyle = "#336699";
    context.fillRect(0, 0, 480, 150);
    context.fillStyle = "#ffffff";
    context.font = "32px sans-serif";
    context.fillText("480 x 150", 150, 88);
    return canvas.toDataURL("image/png");
  });
  const buffer = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  const empty = page.locator(`.doc-editor-content [data-node-id="${nodeIdOf(2)}"]`);
  await empty.waitFor({ state: "visible", timeout: 5000 });
  await empty.click();
  await page.getByRole("button", { name: "Image", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert image" });
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  await dialog.getByLabel("Image file").setInputFiles({ name: "wide.png", mimeType: "image/png", buffer });
  await dialog.getByLabel("Alt text").fill("Wide image");
  await dialog.getByRole("button", { name: "Insert image", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 8000 });
  await page.waitForFunction(
    () => document.querySelector("figure.doc-image-node")?.getAttribute("data-image-state") === "authorized",
    null,
    { timeout: 8000 },
  );
};

const exposedFigurePoint = async (page: Page): Promise<{ x: number; y: number }> => {
  const point = await page.evaluate(() => {
    const figure = document.querySelector("figure.doc-image-node");
    const frame = figure?.querySelector(".doc-image-frame");
    if (!(figure instanceof Element) || !(frame instanceof Element)) return null;
    const rect = frame.getBoundingClientRect();
    for (let yRatio = 0.9; yRatio >= 0.1; yRatio -= 0.1) {
      for (let xRatio = 0.95; xRatio >= 0.1; xRatio -= 0.05) {
        const x = rect.left + rect.width * xRatio;
        const y = rect.top + rect.height * yRatio;
        const hit = document.elementFromPoint(x, y);
        if (hit !== null && hit.closest("figure.doc-image-node") === figure) return { x, y };
      }
    }
    return null;
  });
  assert.ok(point !== null, "an exposed point on the image is visible");
  return point;
};

const touchDrag = async (page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (let step = 1; step <= 6; step += 1) {
      const ratio = step / 6;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [
          {
            x: from.x + (to.x - from.x) * ratio,
            y: from.y + (to.y - from.y) * ratio,
            id: 1,
          },
        ],
      });
      await page.waitForTimeout(16);
    }
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await client.detach();
  }
};

test(
  "late publish errors stay clear of the open link editor and keep its typed value",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [
      ...Array.from({ length: 14 }, (_, index) =>
        paragraphBlock(nodeIdOf(100 + index), `Leading filler paragraph ${index} with enough words to scroll.`),
      ),
      paragraphBlock(nodeIdOf(1), "Target phrase here"),
      ...Array.from({ length: 14 }, (_, index) =>
        paragraphBlock(nodeIdOf(200 + index), `Trailing filler paragraph ${index} with enough words to scroll.`),
      ),
    ];
    await withEditor(
      { name: "Link Toast Owner", title: "Link toast", content, viewport: { width: 1280, height: 800 } },
      async ({ harness, page, artifactId }) => {
        const held = await beginHeldPublishFailure(page);
        const scrollerTop = await page.evaluate(
          () => document.querySelector(".doc-editor-scroller")?.getBoundingClientRect().top ?? 0,
        );
        await scrollParagraphIntoView(page, nodeIdOf(1), 620 - scrollerTop);
        const baseline = await geometryOf(page, nodeIdOf(1));
        await selectText(page, nodeIdOf(1), "Target");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://typed.example/keep");
        await page.locator("#doc-link-url").focus();
        await page.keyboard.press("End");
        geometryCloseTo(await geometryOf(page, nodeIdOf(1)), baseline, "link editor open");
        assert.equal(await targetHighlightText(page), "Target");
        held.release();
        await waitPublishErrorCard(page);
        const clearance = await notificationClearance(page);
        assert.ok(clearance.gap >= 7.5);
        await hitTestControl(page, page.locator("#doc-link-url"), "URL field");
        await hitTestControl(page, page.getByRole("button", { name: "Apply link", exact: true }), "Apply link");
        await hitTestControl(page, page.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
        const card = publishErrorCard(page);
        await hitTestControl(page, card.locator('button[aria-label="Dismiss notification"]'), "Dismiss notification");
        await hitTestControl(page, card.locator("button[data-toast-action]"), "Try again");
        geometryCloseTo(await geometryOf(page, nodeIdOf(1)), baseline, "publish error");
        assert.equal(await inputValue(page), "https://typed.example/keep");
        assert.equal((await activeInfo(page)).id, "doc-link-url");
        const caret = await page.locator("#doc-link-url").evaluate((element) => {
          const input = element as HTMLInputElement;
          return { start: input.selectionStart, end: input.selectionEnd };
        });
        assert.equal(caret.start, "https://typed.example/keep".length);
        assert.equal(caret.end, caret.start);
        assert.equal(await targetHighlightText(page), "Target");

        await card.locator('button[aria-label="Dismiss notification"]').click();
        await page.waitForFunction(() => document.querySelectorAll("[data-toast-tone='error']").length === 0, null, {
          timeout: 3000,
        });
        await page.waitForFunction(() => document.activeElement?.id === "doc-link-url", null, { timeout: 3000 });
        assert.equal(await panelLocator(page).count(), 1, "dismissing the notification keeps the link editor open");
        assert.equal(await inputValue(page), "https://typed.example/keep");
        assert.equal(await targetHighlightText(page), "Target");
        geometryCloseTo(await geometryOf(page, nodeIdOf(1)), baseline, "notification dismissed");

        await fillLink(page, "https://typed.example/keep?more");
        await clickApply(page);
        await waitPanelClosed(page);
        await waitDraftState(harness.database, artifactId, (state) => {
          const block = findBlockContent(state, nodeIdOf(1)) ?? [];
          assert.equal(textOfContent(block), "Target phrase here");
          assert.deepEqual(linkRunsOf(block), [
            { href: "https://typed.example/keep?more", title: null, text: "Target" },
          ]);
        });
        geometryCloseTo(await geometryOf(page, nodeIdOf(1)), baseline, "link applied");
      },
    );
  },
);

test(
  "F8 focuses a publish notification above the link editor and Escape closes them one layer at a time",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Toast Keyboard Owner",
        title: "Link toast keyboard",
        content: [paragraphBlock(nodeIdOf(1), "Keyboard target here")],
        viewport: { width: 1280, height: 800 },
      },
      async ({ page }) => {
        const held = await beginHeldPublishFailure(page);
        await selectText(page, nodeIdOf(1), "Keyboard");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://keyboard.example/keep");
        held.release();
        await waitPublishErrorCard(page);
        await page.keyboard.press("F8");
        await page.waitForFunction(() => document.activeElement?.closest("[data-toast-id]") !== null, null, {
          timeout: 3000,
        });
        assert.equal(await panelLocator(page).count(), 1);
        assert.equal(await inputValue(page), "https://keyboard.example/keep");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelectorAll("[data-toast-tone='error']").length === 0, null, {
          timeout: 3000,
        });
        await page.waitForFunction(() => document.activeElement?.id === "doc-link-url", null, { timeout: 3000 });
        assert.equal(await panelLocator(page).count(), 1, "the first Escape closes only the notification");
        assert.equal(await inputValue(page), "https://keyboard.example/keep");
        assert.equal(await targetHighlightText(page), "Keyboard");
        await page.keyboard.press("Escape");
        await waitPanelClosed(page);
        assert.equal((await selectionInfo(page)).text, "Keyboard");
        assert.equal((await activeInfo(page)).isEditor, true);
      },
    );
  },
);

test(
  "touch link editor avoids a keyboard-shrunk publish notification and survives a successful retry",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [
      paragraphBlock(nodeIdOf(1), "Touch target here"),
      ...Array.from({ length: 18 }, (_, index) =>
        paragraphBlock(nodeIdOf(200 + index), `Touch filler paragraph ${index} with words.`),
      ),
    ];
    await withEditor(
      {
        name: "Link Toast Touch Owner",
        title: "Link toast touch",
        content,
        viewport: { width: 390, height: 844 },
        touch: true,
      },
      async ({ page }) => {
        const held = await beginHeldPublishFailure(page, { succeedAfterFailure: true });
        await page.evaluate(() => {
          const fakeViewport = {
            offsetLeft: 0,
            offsetTop: 0,
            width: 390,
            height: 470,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeViewport });
          document.body.style.setProperty("--toast-keyboard-inset", "374px");
          window.dispatchEvent(new Event("resize"));
        });
        await scrollParagraphIntoView(page, nodeIdOf(1), 140);
        await selectText(page, nodeIdOf(1), "Touch");
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        await page.locator("#doc-link-url").tap();
        await page.keyboard.type("https://touch-link.example/keep");
        held.release();
        await waitPublishErrorCard(page);
        const clearance = await notificationClearance(page);
        assert.ok(
          clearance.panel.bottom <= 470 - 7.5,
          `panel stays above the simulated keyboard: ${clearance.panel.bottom}`,
        );
        assert.ok(clearance.notification.bottom <= 470, `notification stays visible: ${clearance.notification.bottom}`);
        await hitTestControl(page, page.locator("#doc-link-url"), "URL field");
        await hitTestControl(page, page.getByRole("button", { name: "Apply link", exact: true }), "Apply link");
        await hitTestControl(page, page.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
        const card = publishErrorCard(page);
        const dismiss = card.locator('button[aria-label="Dismiss notification"]');
        const retry = card.locator("button[data-toast-action]");
        await hitTestControl(page, dismiss, "Dismiss notification");
        await hitTestControl(page, retry, "Try again");
        assert.equal(await inputValue(page), "https://touch-link.example/keep");
        assert.equal(await targetHighlightText(page), "Touch");
        await retry.tap();
        await page
          .locator('[data-toast-tone="success"]', { hasText: "Published version 1." })
          .waitFor({ state: "visible", timeout: 5000 });
        await page.waitForTimeout(250);
        assert.equal(await panelLocator(page).count(), 1, "tapping Try again keeps the link editor open");
        assert.equal(await inputValue(page), "https://touch-link.example/keep");
        assert.equal(await targetHighlightText(page), "Touch");
      },
    );
  },
);

test(
  "pressing an image beside linked text closes the link editor and keeps image details usable",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Image Owner",
        title: "Link image",
        content: [
          paragraphNode(nodeIdOf(1), [textNode("Linked phrase", [linkMark("https://image.example/old")])]),
          { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [] },
        ],
        viewport: { width: 1280, height: 800 },
      },
      async ({ harness, page, artifactId }) => {
        await insertWideImage(page);
        await waitSaved(page);
        const baseline = await draftState(harness.database, artifactId);
        const openOnPhrase = async (): Promise<void> => {
          await selectText(page, nodeIdOf(1), "phrase");
          await clickToolbarLink(page);
          await waitPanelOpen(page);
        };
        await openOnPhrase();
        const firstPoint = await exposedFigurePoint(page);
        await page.mouse.click(firstPoint.x, firstPoint.y);
        await waitPanelClosed(page);
        const figure = page.locator("figure.doc-image-node").first();
        assert.equal(
          await figure.evaluate(
            (element) =>
              element.classList.contains("ProseMirror-selectednode") || element.classList.contains("is-selected"),
          ),
          true,
          "the image stays selected",
        );
        const bar = page.getByRole("toolbar", { name: "Image settings", exact: true });
        await bar.waitFor({ state: "visible", timeout: 5000 });
        await page.getByRole("button", { name: "Image details", exact: true }).click();
        const details = page.getByRole("dialog", { name: "Image details", exact: true });
        await details.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await details.waitFor({ state: "hidden", timeout: 3000 });

        await openOnPhrase();
        const secondPoint = await exposedFigurePoint(page);
        await page.mouse.click(secondPoint.x, secondPoint.y);
        await waitPanelClosed(page);
        const detailsButton = page.getByRole("button", { name: "Image details", exact: true });
        await detailsButton.waitFor({ state: "visible", timeout: 5000 });
        await detailsButton.focus();
        await page.keyboard.press("Enter");
        await details.waitFor({ state: "visible", timeout: 5000 });
        const after = await draftState(harness.database, artifactId);
        assert.equal(after.seq, baseline.seq);
        assert.deepEqual(after.state, baseline.state);
      },
    );
  },
);

test(
  "touch taps an image to close the link editor and a touch scroll leaves it open",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    await withEditor(
      {
        name: "Link Image Touch Owner",
        title: "Link image touch",
        content: [
          ...Array.from({ length: 16 }, (_, index) =>
            paragraphBlock(nodeIdOf(100 + index), `Leading touch filler paragraph ${index} with words.`),
          ),
          paragraphNode(nodeIdOf(1), [textNode("Linked phrase", [linkMark("https://image-touch.example/old")])]),
          { type: "paragraph", attrs: { nodeId: nodeIdOf(2) }, content: [] },
        ],
        viewport: { width: 390, height: 844 },
        touch: true,
      },
      async ({ page }) => {
        await insertWideImage(page);
        const positionPhrase = async (): Promise<void> => {
          await page.evaluate((id) => {
            const scroller = document.querySelector(".doc-editor-scroller");
            const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
            if (scroller === null || block === null) return;
            const scrollerBox = scroller.getBoundingClientRect();
            const blockBox = block.getBoundingClientRect();
            scroller.scrollTop += blockBox.top - (scrollerBox.bottom - 170);
          }, nodeIdOf(1));
          await settleFrames(page);
          await page.waitForTimeout(120);
        };
        const openOnPhrase = async (): Promise<void> => {
          await positionPhrase();
          await selectText(page, nodeIdOf(1), "phrase");
          await page.keyboard.press(`${MOD}+k`);
          await waitPanelOpen(page);
        };
        await openOnPhrase();
        const point = await exposedFigurePoint(page);
        await page.touchscreen.tap(point.x, point.y);
        await waitPanelClosed(page);
        assert.equal(
          await page
            .locator("figure.doc-image-node")
            .first()
            .evaluate(
              (element) =>
                element.classList.contains("ProseMirror-selectednode") || element.classList.contains("is-selected"),
            ),
          true,
          "the tapped image stays selected",
        );
        await page.getByRole("toolbar", { name: "Image settings", exact: true }).waitFor({
          state: "visible",
          timeout: 5000,
        });

        await openOnPhrase();
        const dragPoint = await page.evaluate(() => {
          const scroller = document.querySelector(".doc-editor-scroller");
          if (scroller === null) return null;
          const box = scroller.getBoundingClientRect();
          const x = box.left + 8;
          const y = Math.max(box.top + 120, Math.min(box.bottom - 120, 360));
          const hit = document.elementFromPoint(x, y);
          if (hit === null || hit.closest("[data-doc-link-panel]") !== null) return null;
          return { x, y };
        });
        assert.ok(dragPoint !== null, "a scroller area outside the panel is available");
        const scrollBefore = await page.evaluate(() => document.querySelector(".doc-editor-scroller")?.scrollTop ?? -1);
        await touchDrag(page, dragPoint, { x: dragPoint.x, y: dragPoint.y - 120 });
        await settleFrames(page);
        await page.waitForTimeout(250);
        const scrollAfter = await page.evaluate(() => document.querySelector(".doc-editor-scroller")?.scrollTop ?? -1);
        assert.notEqual(scrollAfter, scrollBefore, "the touch gesture scrolls the document");
        assert.equal(await panelLocator(page).count(), 1, "a touch scroll does not close the link editor");
        await clickCancel(page);
        await waitPanelClosed(page);
      },
    );
  },
);

test(
  "dragging a URL selection from the link editor into the document keeps the panel open",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    await withEditor(
      {
        name: "Link Drag Owner",
        title: "Link drag",
        content: [
          paragraphBlock(nodeIdOf(1), "Drag target here"),
          ...Array.from({ length: 5 }, (_, index) =>
            paragraphBlock(nodeIdOf(10 + index), `Spacer ${index} paragraph.`),
          ),
          paragraphBlock(nodeIdOf(2), "Pressed outside paragraph"),
        ],
        viewport: { width: 1280, height: 800 },
      },
      async ({ page }) => {
        await selectText(page, nodeIdOf(1), "Drag");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://drag.example/keep");
        await page.locator("#doc-link-url").focus();
        await page.keyboard.press("End");
        const inputBox = await boxOf(page, "#doc-link-url");
        const outside = await boxOf(page, `.doc-editor-content [data-node-id="${nodeIdOf(2)}"]`);
        const outsidePoint = { x: outside.left + 60, y: outside.top + outside.height / 2 };
        await page.mouse.move(inputBox.left + 16, inputBox.top + inputBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(inputBox.left + inputBox.width / 2, inputBox.top + inputBox.height / 2, { steps: 2 });
        await page.mouse.move(outsidePoint.x, outsidePoint.y, { steps: 6 });
        await page.mouse.up();
        await page.waitForTimeout(180);
        assert.equal(await panelLocator(page).count(), 1, "the drag that started in the field keeps the panel open");
        assert.equal(await inputValue(page), "https://drag.example/keep");
        assert.equal((await activeInfo(page)).id, "doc-link-url", "focus stays in the URL field");
        await page.mouse.click(outsidePoint.x, outsidePoint.y);
        await waitPanelClosed(page);
      },
    );
  },
);

test(
  "right clicking a linked table cell closes the link editor and opens the table menu",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const cell = (kind: "tableHeader" | "tableCell", cellId: string, paragraphId: string, text: string) => ({
      type: kind,
      attrs: { nodeId: cellId },
      content: [paragraphBlock(paragraphId, text)],
    });
    const state = stateOf([
      {
        type: "table",
        attrs: {
          nodeId: nodeIdOf(10),
          columns: [
            { key: "a", label: "A", type: "text", formula: null },
            { key: "b", label: "B", type: "text", formula: null },
          ],
        },
        content: [
          {
            type: "tableRow",
            attrs: { nodeId: nodeIdOf(11) },
            content: [
              cell("tableHeader", nodeIdOf(12), nodeIdOf(13), "Header A"),
              cell("tableHeader", nodeIdOf(14), nodeIdOf(15), "Header B"),
            ],
          },
          {
            type: "tableRow",
            attrs: { nodeId: nodeIdOf(20) },
            content: [
              cell("tableCell", nodeIdOf(21), nodeIdOf(22), "Cell link"),
              cell("tableCell", nodeIdOf(23), nodeIdOf(24), "Cell B"),
            ],
          },
        ],
      },
      paragraphBlock(nodeIdOf(30), "After table"),
    ]);
    await withEditor(
      { name: "Link Table Owner", title: "Link table", state },
      async ({ harness, page, artifactId }) => {
        await selectText(page, nodeIdOf(22), "Cell");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await page.locator(`td[data-node-id="${nodeIdOf(21)}"]`).click({ button: "right" });
        const menu = page.getByRole("menu", { name: "Table actions" });
        await menu.waitFor({ state: "visible", timeout: 5000 });
        await waitPanelClosed(page);
        await page.getByRole("menuitem", { name: "Insert row below", exact: true }).click();
        await menu.waitFor({ state: "hidden", timeout: 5000 });
        await waitDraftState(harness.database, artifactId, (draft) => {
          const table = draft.doc.content.find(
            (entry) => typeof entry === "object" && entry !== null && (entry as { type?: string }).type === "table",
          ) as { content?: unknown[] } | undefined;
          assert.equal(table?.content?.length, 3);
        });
      },
    );
  },
);

test(
  "publish errors stay clear of the link editor while the Comments panel is open",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [
      ...Array.from({ length: 14 }, (_, index) =>
        paragraphBlock(nodeIdOf(100 + index), `Comments leading filler ${index} with words.`),
      ),
      paragraphBlock(nodeIdOf(1), "Comments target here"),
      ...Array.from({ length: 14 }, (_, index) =>
        paragraphBlock(nodeIdOf(200 + index), `Comments trailing filler ${index} with words.`),
      ),
    ];
    await withEditor(
      {
        name: "Link Comments Toast Owner",
        title: "Link comments toast",
        content,
        viewport: { width: 1280, height: 800 },
      },
      async ({ page }) => {
        await page.getByRole("button", { name: "Show comments", exact: true }).click();
        await page.locator("#doc-comments-panel").waitFor({ state: "visible", timeout: 5000 });
        const held = await beginHeldPublishFailure(page);
        const scrollerTop = await page.evaluate(
          () => document.querySelector(".doc-editor-scroller")?.getBoundingClientRect().top ?? 0,
        );
        await scrollParagraphIntoView(page, nodeIdOf(1), 620 - scrollerTop);
        await selectText(page, nodeIdOf(1), "Comments");
        await clickToolbarLink(page);
        await waitPanelOpen(page);
        await fillLink(page, "https://comments.example/keep");
        held.release();
        await waitPublishErrorCard(page);
        const clearance = await notificationClearance(page);
        assert.ok(clearance.gap >= 7.5);
        await hitTestControl(page, page.locator("#doc-link-url"), "URL field");
        await hitTestControl(page, page.getByRole("button", { name: "Apply link", exact: true }), "Apply link");
        await hitTestControl(page, page.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
        const card = publishErrorCard(page);
        await hitTestControl(page, card.locator('button[aria-label="Dismiss notification"]'), "Dismiss notification");
        await hitTestControl(page, card.locator("button[data-toast-action]"), "Try again");
        await card.locator('button[aria-label="Dismiss notification"]').click();
        await page.waitForFunction(() => document.querySelectorAll("[data-toast-tone='error']").length === 0, null, {
          timeout: 3000,
        });
        await page.waitForFunction(() => document.activeElement?.id === "doc-link-url", null, { timeout: 3000 });
        assert.equal(await panelLocator(page).count(), 1);
        assert.equal(await inputValue(page), "https://comments.example/keep");
        assert.equal(await targetHighlightText(page), "Comments");
      },
    );
  },
);

test(
  "touch edit validation error and publish notification keep every control reachable",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const content: unknown[] = [
      ...Array.from({ length: 12 }, (_, index) =>
        paragraphBlock(nodeIdOf(100 + index), `Touch edit filler ${index} with words.`),
      ),
      paragraphNode(nodeIdOf(1), [
        textNode("Existing", [linkMark("https://existing.example/old")]),
        textNode(" words"),
      ]),
      ...Array.from({ length: 8 }, (_, index) =>
        paragraphBlock(nodeIdOf(200 + index), `Touch edit trailing filler ${index}.`),
      ),
    ];
    await withEditor(
      {
        name: "Link Touch Edit Owner",
        title: "Link touch edit",
        content,
        viewport: { width: 390, height: 844 },
        touch: true,
      },
      async ({ page }) => {
        const held = await beginHeldPublishFailure(page);
        await page.evaluate(() => {
          const fakeViewport = {
            offsetLeft: 0,
            offsetTop: 0,
            width: 390,
            height: 470,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          };
          Object.defineProperty(window, "visualViewport", { configurable: true, value: fakeViewport });
          document.body.style.setProperty("--toast-keyboard-inset", "374px");
          window.dispatchEvent(new Event("resize"));
        });
        await scrollParagraphIntoView(page, nodeIdOf(1), 100);
        await selectText(page, nodeIdOf(1), "Existing");
        await page.keyboard.press(`${MOD}+k`);
        await waitPanelOpen(page);
        await fillLink(page, "#missing");
        await clickOpen(page);
        await page.waitForFunction(
          () => (document.querySelector("#doc-link-error")?.textContent ?? "").includes("Section not found"),
          null,
          { timeout: 3000 },
        );
        held.release();
        await waitPublishErrorCard(page);
        const panel = await boxOf(page, '[role="dialog"][aria-label="Link editor"]');
        const notification = await boxOf(page, '[data-toast-tone="error"]');
        const visible = await visibleScrollerBox(page);
        const clearance = await notificationClearance(page);
        assert.ok(clearance.gap >= 7.5, `touch edit clearance: ${JSON.stringify({ panel, notification, visible })}`);
        assert.ok(
          panel.bottom <= 470 - 7.5,
          `touch edit panel bottom ${panel.bottom} with ${JSON.stringify({ panel, notification, visible })}`,
        );
        await hitTestControl(page, page.locator("#doc-link-url"), "URL field");
        await hitTestControl(page, page.getByRole("button", { name: "Apply link", exact: true }), "Apply link");
        await hitTestControl(page, page.getByRole("button", { name: "Open link", exact: true }), "Open link");
        await hitTestControl(page, page.getByRole("button", { name: "Remove link", exact: true }), "Remove link");
        await hitTestControl(page, page.getByRole("button", { name: "Cancel", exact: true }), "Cancel");
        const card = publishErrorCard(page);
        await hitTestControl(page, card.locator('button[aria-label="Dismiss notification"]'), "Dismiss notification");
        await hitTestControl(page, card.locator("button[data-toast-action]"), "Try again");
        assert.equal(await inputValue(page), "#missing");
        assert.ok((await targetHighlightText(page)).includes("Existing"));
      },
    );
  },
);
