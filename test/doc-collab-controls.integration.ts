import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";

import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserElement,
  type BrowserWindow,
  type Harness,
  draftState,
  heading,
  nodeIdOf,
  okState,
  openEditor,
  openLibrarySession,
  paragraph,
  rawState,
  seedArtifact,
  SKIP_BROWSER,
  startHarness,
  waitSaved,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

declare const window: BrowserWindow;

declare const navigator: { maxTouchPoints: number };

declare const Element: { new (): BrowserElement };

type MenuMetrics = {
  found: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  vw: number;
  vh: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  items: string[];
};

const readMenuMetrics = (page: Page, label: string): Promise<MenuMetrics> =>
  page.evaluate((name) => {
    const menu = document.querySelector(`[role="menu"][aria-label="${name}"]`);
    if (menu === null) {
      return {
        found: false,
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        vw: window.innerWidth,
        vh: window.innerHeight,
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
        items: [],
      };
    }
    const rect = menu.getBoundingClientRect();
    return {
      found: true,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      vw: window.innerWidth,
      vh: window.innerHeight,
      scrollTop: menu.scrollTop,
      scrollHeight: menu.scrollHeight,
      clientHeight: menu.clientHeight,
      items: Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => item.textContent?.trim() ?? ""),
    };
  }, label);

const assertMenuFitsViewport = async (page: Page, label: string, context: string): Promise<MenuMetrics> => {
  const metrics = await readMenuMetrics(page, label);
  assert.equal(metrics.found, true, `${context}: menu "${label}" is rendered`);
  assert.ok(metrics.top >= -0.5, `${context}: menu top ${metrics.top} is inside viewport`);
  assert.ok(metrics.bottom <= metrics.vh + 0.5, `${context}: menu bottom ${metrics.bottom} within ${metrics.vh}`);
  assert.ok(metrics.left >= -0.5, `${context}: menu left ${metrics.left} is inside viewport`);
  assert.ok(metrics.right <= metrics.vw + 0.5, `${context}: menu right ${metrics.right} within ${metrics.vw}`);
  return metrics;
};

const itemRectOf = (page: Page, label: string, itemName: string) =>
  page.evaluate(
    ({ menuLabel, itemLabel }) => {
      const menu = document.querySelector(`[role="menu"][aria-label="${menuLabel}"]`);
      if (menu === null) return null;
      const item = Array.from(menu.querySelectorAll('[role="menuitem"]')).find(
        (candidate) => candidate.textContent?.trim() === itemLabel,
      );
      if (item === undefined) return null;
      const menuRect = menu.getBoundingClientRect();
      const rect = item.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        menuLeft: menuRect.left,
        menuRight: menuRect.right,
      };
    },
    { menuLabel: label, itemLabel: itemName },
  );

const scrollMenuByTouch = async (
  cdp: Awaited<ReturnType<BrowserContext["newCDPSession"]>>,
  page: Page,
  label: string,
  yDistance: number,
): Promise<void> => {
  const menu = page.getByRole("menu", { name: label });
  const box = await menu.boundingBox();
  assert.ok(box, `menu "${label}" has a box for touch scrolling`);
  const viewport = page.viewportSize();
  const x = Math.round(box.x + box.width / 2);
  const minY = 16;
  const maxY = Math.round((viewport?.height ?? box.y + box.height) - 16);
  const startY = Math.round(Math.min(Math.max(box.y + box.height - 16, minY), maxY));
  const endY = Math.round(Math.min(Math.max(startY + yDistance, minY), maxY));
  const steps = 6;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: startY, id: 1 }],
  });
  for (let step = 1; step <= steps; step += 1) {
    const y = Math.round(startY + ((endY - startY) * step) / steps);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y, id: 1 }],
    });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => resolve());
        });
      }),
  );
};

const tapBlockEnd = async (locator: Locator): Promise<void> => {
  const box = await locator.boundingBox();
  if (box === null) await locator.tap();
  else await locator.tap({ position: { x: Math.max(8, box.width - 6), y: Math.min(box.height / 2, 20) } });
  await locator.page().waitForTimeout(120);
};

type LibraryMenuItemHit = { text: string; insideMenu: boolean; hitTag: string; hitClass: string };

type LibraryMenuReport = { overlappingTiles: number; items: LibraryMenuItemHit[] };

const libraryMenuHitReport = (page: Page): Promise<LibraryMenuReport | null> =>
  page.evaluate(() => {
    const menu = document.querySelector('[role="menu"]');
    if (menu === null) return null;
    const menuRect = menu.getBoundingClientRect();
    const overlappingTiles = Array.from(document.querySelectorAll(".file-tile")).filter((tile) => {
      const rect = tile.getBoundingClientRect();
      return (
        rect.right > menuRect.left &&
        rect.left < menuRect.right &&
        rect.bottom > menuRect.top &&
        rect.top < menuRect.bottom
      );
    }).length;
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) => {
      const rect = item.getBoundingClientRect();
      const hit: BrowserElement | null = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        text: (item.textContent ?? "").trim(),
        insideMenu: hit !== null && hit.closest('[role="menu"]') === menu,
        hitTag: hit?.tagName ?? "",
        hitClass: typeof hit?.className === "string" ? hit.className : "",
      };
    });
    return { overlappingTiles, items };
  });

const assertLibraryMenuReachable = (report: LibraryMenuReport | null, label: string): void => {
  assert.ok(report !== null, `${label}: menu is open`);
  assert.ok(report.overlappingTiles > 0, `${label}: fixture menu overlaps a neighboring preview tile`);
  for (const name of ["Open", "Share…", "Delete…"]) {
    const hit: LibraryMenuItemHit | undefined = report.items.find((item) => item.text === name);
    assert.ok(hit !== undefined, `${label}: ${name} is offered`);
    assert.equal(
      hit.insideMenu,
      true,
      `${label}: ${name} receives pointer events instead of the preview tile (${JSON.stringify(report)})`,
    );
  }
};

test(
  "C1b mobile controls keep the block menu inside the viewport with scroll and expose + without hover on touch",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Mobile Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const viewports = [
        { name: "320", width: 320, height: 568 },
        { name: "390x844", width: 390, height: 844 },
        { name: "landscape", width: 844, height: 390 },
      ];
      const labels = ["Primero", "Segundo", "Tercero", "Cuarto", "Quinto"];
      for (let index = 5; index < 15; index += 1) labels.push(`Bloque ${index + 1}`);

      for (const viewport of viewports) {
        const ids = labels.map((_, index) => nodeIdOf(100 + index));
        const state = okState(rawState(labels.map((label, index) => paragraph(ids[index]!, label))));
        const artifactId = await seedArtifact(database.pool, {
          ownerId: ownerAccount.userId,
          editorId: ownerAccount.userId,
          state,
          title: `C1b mobile ${viewport.name}`,
        });
        const { context, page } = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          viewport: { width: viewport.width, height: viewport.height },
          touch: true,
        });
        const cdp = await context.newCDPSession(page);
        try {
          const insertButton = page.getByRole("button", { name: "Insert block below" });
          await insertButton.waitFor({ state: "visible", timeout: 8_000 });
          const handle = page.getByRole("button", { name: /^Block actions:/ });
          await handle.waitFor({ state: "visible", timeout: 8_000 });

          const layout = await page.evaluate(() => {
            const first = document.querySelector(".doc-editor-content [data-node-id]");
            const buttons = Array.from(document.querySelectorAll(".doc-gutter-button"));
            const gutter = document.querySelector(".doc-gutter");
            const scrollerRect = document.querySelector(".doc-editor-scroller")?.getBoundingClientRect();
            const blockRects = Array.from(document.querySelectorAll(".doc-editor-content > *"))
              .map((node) => {
                const b = node.getBoundingClientRect();
                if (scrollerRect === undefined) return b;
                const top = Math.max(b.top, scrollerRect.top);
                const bottom = Math.min(b.bottom, scrollerRect.bottom);
                const left = Math.max(b.left, scrollerRect.left);
                const right = Math.min(b.right, scrollerRect.right);
                return bottom <= top || right <= left ? null : { top, bottom, left, right };
              })
              .filter((rect) => rect !== null);
            const overlapsText = buttons.some((button) => {
              const r = button.getBoundingClientRect();
              return blockRects.some(
                (b) => !(r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom),
              );
            });
            return {
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
              innerWidth: window.innerWidth,
              firstLeft: first?.getBoundingClientRect().left ?? 0,
              gutterRight: Math.max(...buttons.map((button) => button.getBoundingClientRect().right)),
              gutterPosition: gutter === null ? null : window.getComputedStyle(gutter).position,
              overlapsText,
            };
          });
          assert.ok(
            layout.scrollWidth <= viewport.width,
            `${viewport.name}: no horizontal page overflow (${layout.scrollWidth} <= ${viewport.width})`,
          );
          assert.equal(layout.overlapsText, false, `${viewport.name}: gutter buttons do not overlap block text`);
          if (layout.gutterPosition !== "fixed") {
            assert.ok(
              layout.gutterRight <= layout.firstLeft + 0.5,
              `${viewport.name}: side gutter buttons (right ${layout.gutterRight}) stay left of block text (left ${layout.firstLeft})`,
            );
          }

          await tapBlockEnd(page.locator(`.doc-editor-content [data-node-id="${ids[1]}"]`));
          await page.getByRole("button", { name: "Insert block below" }).tap();
          const insertMenu = page.getByRole("menu", { name: "Insert block below" });
          await insertMenu.waitFor({ state: "visible", timeout: 5_000 });
          await assertMenuFitsViewport(page, "Insert block below", `${viewport.name} insert menu`);
          await insertMenu.getByRole("menuitem", { name: "Heading 2" }).tap();
          await page.waitForFunction(() => document.querySelector(".doc-editor-content h2") !== null, null, {
            timeout: 5_000,
          });
          const focusedAfterInsert = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return document.activeElement === editor;
          });
          assert.equal(focusedAfterInsert, true, `${viewport.name}: focus lands in the editor after + insert`);
          await page.keyboard.type("Nuevo");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content h2")?.textContent === "Nuevo",
            null,
            { timeout: 5_000 },
          );
          const order = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) => `${node.getAttribute("data-node-id")}:${node.textContent ?? ""}`,
            ),
          );
          const segundoIndex = order.findIndex((entry) => entry.endsWith(":Segundo"));
          assert.ok(segundoIndex >= 0, `${viewport.name}: insert kept the source block`);
          assert.equal(
            order[segundoIndex + 1]?.endsWith(":Nuevo"),
            true,
            `${viewport.name}: + inserts the new block after the selected block`,
          );

          const firstBlock = page.locator(`.doc-editor-content [data-node-id="${ids[0]}"]`);
          await tapBlockEnd(firstBlock);
          const selectionBefore = await page.evaluate(() => {
            const selection = window.getSelection();
            return {
              text: selection?.anchorNode?.textContent ?? null,
              offset: selection?.anchorOffset ?? 0,
            };
          });
          await handle.focus();
          await page.keyboard.press("Enter");
          const blockMenu = page.getByRole("menu", { name: "Block actions" });
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          const firstMetrics = await assertMenuFitsViewport(page, "Block actions", `${viewport.name} first block`);
          assert.ok(firstMetrics.items.includes("Delete block"), `${viewport.name}: block menu offers Delete block`);
          assert.ok(firstMetrics.items.includes("Select block"), `${viewport.name}: block menu offers Select block`);
          const scrollerTopBefore = await page.evaluate(
            () => (document.querySelector(".doc-editor-scroller") as unknown as { scrollTop: number }).scrollTop,
          );
          for (let step = 0; step < 20; step += 1) {
            const activeText = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
            if (activeText === "Delete block") break;
            await page.keyboard.press("ArrowDown");
            await page.waitForFunction(
              (previous) => (document.activeElement?.textContent?.trim() ?? "") !== previous,
              activeText,
              { timeout: 1_000 },
            );
          }
          const endState = await page.evaluate(() => {
            const active = document.activeElement;
            const menu = document.querySelector('[role="menu"][aria-label="Block actions"]');
            const activeRect = active?.getBoundingClientRect();
            const menuRect = menu?.getBoundingClientRect();
            const scroller = document.querySelector(".doc-editor-scroller") as unknown as { scrollTop: number };
            return {
              activeText: active?.textContent?.trim() ?? "",
              activeTop: activeRect?.top ?? 0,
              activeBottom: activeRect?.bottom ?? 0,
              menuTop: menuRect?.top ?? 0,
              menuBottom: menuRect?.bottom ?? 0,
              scrollTop: menu?.scrollTop ?? 0,
              scrollHeight: menu?.scrollHeight ?? 0,
              clientHeight: menu?.clientHeight ?? 0,
              scrollerTop: scroller.scrollTop,
              vh: window.innerHeight,
            };
          });
          assert.equal(
            endState.activeText,
            "Delete block",
            `${viewport.name}: keyboard navigation focuses Delete block`,
          );
          assert.ok(
            endState.activeTop >= endState.menuTop - 0.5 && endState.activeBottom <= endState.menuBottom + 0.5,
            `${viewport.name}: Delete block is scrolled into the visible menu (${JSON.stringify(endState)})`,
          );
          assert.ok(
            endState.activeBottom <= viewport.height + 0.5 && endState.activeTop >= -0.5,
            `${viewport.name}: Delete block is inside the viewport (${JSON.stringify({ endState, firstMetrics })})`,
          );
          assert.ok(
            Math.abs(endState.scrollerTop - scrollerTopBefore) <= 0.5,
            `${viewport.name}: keyboard navigation inside the menu does not scroll the document (${endState.scrollerTop} vs ${scrollerTopBefore})`,
          );
          await page.keyboard.press("Escape");
          await page.waitForFunction(
            () => document.querySelector('[role="menu"][aria-label="Block actions"]') === null,
            null,
            { timeout: 5_000 },
          );
          const selectionAfter = await page.evaluate(() => {
            const selection = window.getSelection();
            return {
              text: selection?.anchorNode?.textContent ?? null,
              offset: selection?.anchorOffset ?? 0,
            };
          });
          assert.deepEqual(selectionAfter, selectionBefore, `${viewport.name}: Escape keeps the caret selection`);
          const focusAfterEscape = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return {
              inEditor: document.activeElement === editor,
              inBody: document.activeElement === document.body,
            };
          });
          assert.equal(focusAfterEscape.inBody, false, `${viewport.name}: Escape does not drop focus to body`);
          assert.equal(focusAfterEscape.inEditor, true, `${viewport.name}: Escape returns focus to the editor`);

          await firstBlock.tap();
          await handle.tap();
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          await blockMenu.getByRole("menuitem", { name: "Select block" }).tap();
          await page.waitForFunction(
            (nodeId) => document.querySelector(`[data-node-id="${nodeId}"]`)?.hasAttribute("data-selected-block"),
            ids[0],
            { timeout: 5_000 },
          );
          await page.keyboard.press("Escape");
          await page.waitForFunction(
            (nodeId) =>
              document.querySelector(`[data-node-id="${nodeId}"]`)?.hasAttribute("data-selected-block") === false,
            ids[0],
            { timeout: 5_000 },
          );

          const lastBlock = page.locator(`.doc-editor-content [data-node-id="${ids[14]}"]`);
          await tapBlockEnd(lastBlock);
          await handle.tap();
          await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
          const lastMetrics = await assertMenuFitsViewport(page, "Block actions", `${viewport.name} last block`);
          const needsScroll = lastMetrics.scrollHeight > lastMetrics.clientHeight + 1;
          const beforeScroll = (await readMenuMetrics(page, "Block actions")).scrollTop;
          let deleteRect = await itemRectOf(page, "Block actions", "Delete block");
          let attempts = 0;
          while (
            deleteRect !== null &&
            (deleteRect.top < deleteRect.menuTop - 0.5 ||
              deleteRect.bottom > deleteRect.menuBottom + 0.5 ||
              deleteRect.bottom > viewport.height + 0.5) &&
            attempts < 12
          ) {
            await scrollMenuByTouch(cdp, page, "Block actions", -160);
            deleteRect = await itemRectOf(page, "Block actions", "Delete block");
            attempts += 1;
          }
          const afterScroll = await readMenuMetrics(page, "Block actions");
          if (needsScroll) {
            assert.ok(
              afterScroll.scrollTop > beforeScroll ||
                (deleteRect !== null && deleteRect.bottom <= deleteRect.menuBottom + 0.5),
              `${viewport.name}: touch scrolling reveals the lower block actions`,
            );
          }
          assert.ok(deleteRect !== null, `${viewport.name}: Delete block item exists`);
          assert.ok(
            deleteRect!.top >= deleteRect!.menuTop - 0.5 &&
              deleteRect!.bottom <= deleteRect!.menuBottom + 0.5 &&
              deleteRect!.bottom <= viewport.height + 0.5 &&
              deleteRect!.top >= -0.5,
            `${viewport.name}: Delete block is reachable inside the scrolled menu`,
          );
          await page.touchscreen.tap(
            Math.round((deleteRect!.left + deleteRect!.right) / 2),
            Math.round((deleteRect!.top + deleteRect!.bottom) / 2),
          );
          await page.waitForFunction(
            (nodeId) => document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`) === null,
            ids[14],
            { timeout: 8_000 },
          );
          const afterDelete = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            return {
              count: document.querySelectorAll(".doc-editor-content > *").length,
              editorFocused: document.activeElement === editor,
            };
          });
          assert.equal(afterDelete.count, 15, `${viewport.name}: deleting the last block removed exactly one block`);
          assert.equal(afterDelete.editorFocused, true, `${viewport.name}: focus returns to the editor after delete`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "C1b touch + button stays visible on the active block and inserts directly without hover or mouse",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Plus Touch Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const viewports = [
        { name: "320x568", width: 320, height: 568 },
        { name: "390x844", width: 390, height: 844 },
        { name: "844x390", width: 844, height: 390 },
      ];
      const labels = ["Uno", "Dos", "Tres", "Cuatro"];
      for (const viewport of viewports) {
        const ids = labels.map((_, index) => nodeIdOf(900 + index));
        const state = okState(rawState(labels.map((label, index) => paragraph(ids[index]!, label))));
        const artifactId = await seedArtifact(database.pool, {
          ownerId: ownerAccount.userId,
          editorId: ownerAccount.userId,
          state,
          title: `C1b plus touch ${viewport.name}`,
        });
        const { context, page } = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: ownerCookie,
          viewport: { width: viewport.width, height: viewport.height },
          touch: true,
        });
        try {
          const tapBox = async (box: { x: number; y: number; width: number; height: number }): Promise<void> => {
            await page.touchscreen.tap(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
          };
          const tapBlock = async (nodeId: string): Promise<void> => {
            const block = page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`);
            const box = await block.boundingBox();
            assert.ok(box, `${viewport.name}: block ${nodeId} has a box`);
            await page.touchscreen.tap(
              Math.round(box.x + Math.min(12, box.width / 2)),
              Math.round(box.y + box.height / 2),
            );
            await page.waitForFunction(
              (id) => {
                const target = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
                const gutter = document.querySelector(".doc-gutter");
                const plus = document.querySelector(".doc-gutter-insert button");
                if (target === null || gutter === null || plus === null) return false;
                const plusRect = plus.getBoundingClientRect();
                const anchor = window.getSelection()?.anchorNode ?? null;
                const anchorElement = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
                const selectedId = anchorElement?.closest("[data-node-id]")?.getAttribute("data-node-id") ?? null;
                if (window.getComputedStyle(gutter).position === "fixed") {
                  return plusRect.width > 0 && selectedId === id;
                }
                const blockRect = target.getBoundingClientRect();
                return plusRect.width > 0 && selectedId === id && Math.abs(plusRect.top - blockRect.top) < 24;
              },
              nodeId,
              { timeout: 5_000 },
            );
          };
          const plusMetrics = () =>
            page.evaluate(() => {
              const plus = document.querySelector(".doc-gutter-insert button");
              const firstButton = document.querySelector(".doc-gutter-button");
              const block = document.querySelector(".doc-editor-content > *");
              if (plus === null || block === null) return null;
              const rect = plus.getBoundingClientRect();
              const blockRect = block.getBoundingClientRect();
              const style = window.getComputedStyle(plus);
              const buttons = Array.from(document.querySelectorAll(".doc-gutter-button"));
              const gutter = document.querySelector(".doc-gutter");
              const gutterRight = Math.max(...buttons.map((button) => button.getBoundingClientRect().right));
              const scrollerRect = document.querySelector(".doc-editor-scroller")?.getBoundingClientRect();
              const blockRects = Array.from(document.querySelectorAll(".doc-editor-content > *"))
                .map((node) => {
                  const b = node.getBoundingClientRect();
                  if (scrollerRect === undefined) return b;
                  const top = Math.max(b.top, scrollerRect.top);
                  const bottom = Math.min(b.bottom, scrollerRect.bottom);
                  const left = Math.max(b.left, scrollerRect.left);
                  const right = Math.min(b.right, scrollerRect.right);
                  return bottom <= top || right <= left ? null : { top, bottom, left, right };
                })
                .filter((rect) => rect !== null);
              const overlapsText = buttons.some((button) => {
                const r = button.getBoundingClientRect();
                return blockRects.some(
                  (b) => !(r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom),
                );
              });
              return {
                gutterPosition: gutter === null ? null : window.getComputedStyle(gutter).position,
                overlapsText,
                display: style.display,
                visibility: style.visibility,
                opacity: Number(style.opacity),
                pointerEvents: style.pointerEvents,
                ariaLabel: plus.getAttribute("aria-label"),
                top: rect.top,
                bottom: rect.bottom,
                left: rect.left,
                right: rect.right,
                width: rect.width,
                height: rect.height,
                blockLeft: blockRect.left,
                gutterRight,
                vw: window.innerWidth,
                vh: window.innerHeight,
                hoverNone: window.matchMedia("(hover: none)").matches,
                maxTouchPoints: navigator.maxTouchPoints,
                firstButtonLabel: firstButton?.getAttribute("aria-label") ?? null,
              };
            });
          type TouchAudit = {
            mousePointerMoves: number;
            mousePointerDowns: number;
            mousePointerOvers: number;
            touchPointerDowns: number;
          };
          const auditEvents = await page.evaluate(() => {
            const host = globalThis as unknown as { __plusTouchAudit?: TouchAudit };
            const audit: TouchAudit = {
              mousePointerMoves: 0,
              mousePointerDowns: 0,
              mousePointerOvers: 0,
              touchPointerDowns: 0,
            };
            host.__plusTouchAudit = audit;
            document.addEventListener("pointermove", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerMoves += 1;
            });
            document.addEventListener("pointerover", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerOvers += 1;
            });
            document.addEventListener("pointerdown", (event) => {
              if (event.pointerType === "mouse") audit.mousePointerDowns += 1;
              if (event.pointerType === "touch") audit.touchPointerDowns += 1;
            });
            return audit;
          });
          assert.ok(auditEvents, `${viewport.name}: audit installed`);

          const initial = await plusMetrics();
          assert.ok(initial, `${viewport.name}: initial + button exists`);
          assert.equal(initial!.hoverNone, true, `${viewport.name}: emulated context has no hover`);
          assert.ok(initial!.maxTouchPoints > 0, `${viewport.name}: emulated context reports touch points`);
          assert.equal(
            initial!.ariaLabel,
            "Insert block below",
            `${viewport.name}: initial + is the insert-block button`,
          );
          assert.notEqual(initial!.display, "none", `${viewport.name}: + is rendered without hover`);
          assert.equal(initial!.visibility, "visible", `${viewport.name}: + is visible without hover`);
          assert.ok(initial!.opacity > 0.9, `${viewport.name}: + opacity is visible without hover`);
          assert.notEqual(initial!.pointerEvents, "none", `${viewport.name}: + accepts touch without hover`);
          assert.ok(
            initial!.width >= 24 && initial!.height >= 24,
            `${viewport.name}: + touch target is at least 24px (${initial!.width}x${initial!.height})`,
          );
          assert.ok(
            initial!.top >= -0.5 &&
              initial!.bottom <= viewport.height + 0.5 &&
              initial!.left >= -0.5 &&
              initial!.right <= viewport.width + 0.5,
            `${viewport.name}: initial + is inside the viewport`,
          );
          assert.equal(initial!.overlapsText, false, `${viewport.name}: + and gutter do not overlap block text`);
          if (initial!.gutterPosition !== "fixed") {
            assert.ok(
              initial!.gutterRight <= initial!.blockLeft + 0.5,
              `${viewport.name}: side gutter stays left of the text (${initial!.gutterRight} <= ${initial!.blockLeft})`,
            );
          }

          await tapBlock(ids[0]!);
          const firstActive = await plusMetrics();
          assert.ok(firstActive, `${viewport.name}: + exists on the first active block`);
          assert.notEqual(firstActive!.display, "none", `${viewport.name}: + visible after tapping the first block`);
          const firstPlusBox = await page.getByRole("button", { name: "Insert block below" }).boundingBox();
          assert.ok(firstPlusBox, `${viewport.name}: first + has a touch box`);
          await tapBox(firstPlusBox!);
          const plusMenu = page.getByRole("menu", { name: "Insert block below" });
          await plusMenu.waitFor({ state: "visible", timeout: 5_000 });
          const headingItem = plusMenu.getByRole("menuitem", { name: "Heading 2" });
          await headingItem.scrollIntoViewIfNeeded();
          const headingItemBox = await headingItem.boundingBox();
          assert.ok(headingItemBox, `${viewport.name}: + menu item has a touch box`);
          await tapBox(headingItemBox!);
          await page.waitForFunction(() => document.querySelector(".doc-editor-content h2") !== null, null, {
            timeout: 5_000,
          });
          await page.keyboard.type("Nuevo primero");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content h2")?.textContent === "Nuevo primero",
            null,
            { timeout: 5_000 },
          );
          const afterFirstInsert = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) => `${node.getAttribute("data-node-id") ?? node.tagName}:${node.textContent ?? ""}`,
            ),
          );
          assert.equal(
            afterFirstInsert[afterFirstInsert.length > 1 ? 1 : 0]?.endsWith(":Nuevo primero"),
            true,
            `${viewport.name}: tapping + on the first active block inserts after it (${JSON.stringify(afterFirstInsert)})`,
          );

          await tapBlock(ids[1]!);
          const secondActive = await plusMetrics();
          assert.ok(secondActive, `${viewport.name}: + exists on the tapped active block`);
          assert.notEqual(secondActive!.display, "none", `${viewport.name}: + remains visible on active block`);
          assert.equal(secondActive!.visibility, "visible", `${viewport.name}: + visibility on active block`);
          assert.ok(
            secondActive!.width >= 24 && secondActive!.height >= 24,
            `${viewport.name}: + keeps its touch target`,
          );
          assert.equal(secondActive!.overlapsText, false, `${viewport.name}: + does not overlap the active block text`);
          if (secondActive!.gutterPosition !== "fixed") {
            assert.ok(
              secondActive!.gutterRight <= secondActive!.blockLeft + 0.5,
              `${viewport.name}: side gutter stays left of the active block text`,
            );
          }
          const secondPlusBox = await page.getByRole("button", { name: "Insert block below" }).boundingBox();
          assert.ok(secondPlusBox, `${viewport.name}: second + has a touch box`);
          await tapBox(secondPlusBox!);
          await plusMenu.waitFor({ state: "visible", timeout: 5_000 });
          const quoteItem = plusMenu.getByRole("menuitem", { name: "Quote" });
          await quoteItem.scrollIntoViewIfNeeded();
          const quoteItemBox = await quoteItem.boundingBox();
          assert.ok(quoteItemBox, `${viewport.name}: second + menu item has a touch box`);
          await tapBox(quoteItemBox!);
          await page.waitForFunction(() => document.querySelector(".doc-editor-content blockquote") !== null, null, {
            timeout: 5_000,
          });
          await page.keyboard.type("Cita tactil");
          await page.waitForFunction(
            () => document.querySelector(".doc-editor-content blockquote")?.textContent === "Cita tactil",
            null,
            { timeout: 5_000 },
          );
          const afterSecondInsert = await page.evaluate(() =>
            Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
              (node) =>
                `${node.getAttribute("data-node-id") ?? node.tagName}:${node.tagName}:${node.textContent ?? ""}`,
            ),
          );
          const segundoIndex = afterSecondInsert.findIndex((entry) => entry.startsWith(`${ids[1]}:`));
          assert.ok(segundoIndex >= 0, `${viewport.name}: source block remains after direct + insert`);
          assert.equal(
            afterSecondInsert[segundoIndex + 1]?.endsWith(":BLOCKQUOTE:Cita tactil"),
            true,
            `${viewport.name}: tapping + on the active block inserts and writes there (${JSON.stringify(afterSecondInsert)})`,
          );
          const focusedAfterInsert = await page.evaluate(() => {
            const editor = document.querySelector(".doc-editor-content");
            const selection = window.getSelection();
            return {
              editorFocused: document.activeElement === editor,
              selectionText: selection?.anchorNode?.textContent ?? null,
            };
          });
          assert.equal(
            focusedAfterInsert.editorFocused,
            true,
            `${viewport.name}: focus stays in the editor after + insert`,
          );
          assert.ok(
            (focusedAfterInsert.selectionText ?? "").includes("Cita tactil"),
            `${viewport.name}: caret stays in the inserted block`,
          );
          const finalPlus = await plusMetrics();
          assert.ok(finalPlus && finalPlus.display !== "none", `${viewport.name}: + is visible again after insert`);
          const audit = await page.evaluate(() => {
            const host = globalThis as unknown as { __plusTouchAudit?: TouchAudit };
            return host.__plusTouchAudit ?? null;
          });
          assert.ok(audit, `${viewport.name}: audit readable`);
          assert.equal(
            audit!.mousePointerMoves,
            0,
            `${viewport.name}: no mouse pointer movement was used (${JSON.stringify(audit)})`,
          );
          assert.equal(audit!.mousePointerDowns, 0, `${viewport.name}: no mouse pointer press was used`);
          assert.equal(audit!.mousePointerOvers, 0, `${viewport.name}: no mouse pointer hover was used`);
          assert.ok(
            audit!.touchPointerDowns >= 6,
            `${viewport.name}: interactions came from touch (${audit!.touchPointerDowns})`,
          );
          console.log(
            `[touch-plus] ${viewport.name} ${JSON.stringify({
              hoverNone: initial!.hoverNone,
              maxTouchPoints: initial!.maxTouchPoints,
              plus: { display: initial!.display, width: initial!.width, height: initial!.height },
              gutterRight: initial!.gutterRight,
              blockLeft: initial!.blockLeft,
              afterFirstInsert,
              afterSecondInsert,
              audit,
            })}`,
          );
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
const openSelectionRaceDocument = async (input: {
  browser: Browser;
  uiUrl: string;
  cookie: string;
  database: Harness["database"];
  ownerId: string;
  offset: number;
  title: string;
}) => {
  const labels = ["Cero", "Uno", "Dos", "Tres"];
  const ids = labels.map((_, index) => nodeIdOf(input.offset + index));
  const state = okState(
    rawState([
      paragraph(ids[0]!, labels[0]!),
      heading(ids[1]!, labels[1]!, 2),
      paragraph(ids[2]!, labels[2]!),
      paragraph(ids[3]!, labels[3]!),
    ]),
  );
  const artifactId = await seedArtifact(input.database.pool, {
    ownerId: input.ownerId,
    editorId: input.ownerId,
    state,
    title: input.title,
  });
  const opened = await openEditor({
    browser: input.browser,
    origin: input.uiUrl,
    artifactId,
    cookie: input.cookie,
    viewport: { width: 390, height: 844 },
    touch: true,
  });
  return { ...opened, ids };
};

const tapSelectionRaceBlock = async (page: Page, nodeId: string): Promise<void> => {
  const box = await page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`).boundingBox();
  assert.ok(box, `block ${nodeId} has a box`);
  await page.touchscreen.tap(Math.round(box.x + Math.min(12, box.width / 2)), Math.round(box.y + box.height / 2));
};

const waitSelectionRaceActive = async (page: Page, nodeId: string): Promise<void> => {
  await page.waitForFunction(
    (id) => {
      const handle = document.querySelector(".doc-gutter-handle");
      const anchor = window.getSelection()?.anchorNode ?? null;
      const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
      return (
        handle?.getAttribute("aria-label") === "Block actions: Heading 2" &&
        anchorEl?.closest("[data-node-id]")?.getAttribute("data-node-id") === id
      );
    },
    nodeId,
    { timeout: 5_000 },
  );
};

const makeStaleDomSelection = async (page: Page, nodeId: string): Promise<void> => {
  await page.evaluate((targetId) => {
    const editor = document.querySelector(".doc-editor-content");
    const target = document.querySelector(`.doc-editor-content [data-node-id="${targetId}"]`);
    if (editor === null || target === null) throw new Error("editor or target block missing");
    const active = document.activeElement as unknown as { blur?: () => void } | null;
    if (active !== null && active !== document.body) active.blur?.();
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const focused = document.activeElement as unknown as { blur?: () => void } | null;
    if (focused !== null && focused !== document.body) focused.blur?.();
  }, nodeId);
  const stale = await page.evaluate((targetId) => {
    const handle = document.querySelector(".doc-gutter-handle");
    const anchor = window.getSelection()?.anchorNode ?? null;
    const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
    return {
      gutterLabel: handle?.getAttribute("aria-label") ?? null,
      domBlockId: anchorEl?.closest("[data-node-id]")?.getAttribute("data-node-id") ?? null,
      targetId,
    };
  }, nodeId);
  assert.equal(stale.gutterLabel, "Block actions: Heading 2", "the previously active heading is still the target");
  assert.equal(stale.domBlockId, stale.targetId, "the DOM selection is already in the tapped block");
};

const readBlockOrder = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
      (node) => `${node.getAttribute("data-node-id") ?? node.tagName}:${node.tagName}`,
    ),
  );

test(
  "C1b plus targets the block with the current selection before the editor state catches up",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Plus Selection Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const { context, page, ids } = await openSelectionRaceDocument({
        browser,
        uiUrl,
        cookie: ownerCookie,
        database,
        ownerId: ownerAccount.userId,
        offset: 950,
        title: "C1b plus selection race",
      });
      try {
        await page.getByRole("button", { name: "Insert block below" }).waitFor({ state: "visible", timeout: 5_000 });
        await tapSelectionRaceBlock(page, ids[1]!);
        await waitSelectionRaceActive(page, ids[1]!);
        await makeStaleDomSelection(page, ids[2]!);
        await page.getByRole("button", { name: "Insert block below" }).tap();
        const menu = page.getByRole("menu", { name: "Insert block below" });
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        await menu.getByRole("menuitem", { name: "Quote" }).tap();
        await page.waitForFunction(() => document.querySelector(".doc-editor-content blockquote") !== null, null, {
          timeout: 5_000,
        });
        const order = await readBlockOrder(page);
        const dosIndex = order.findIndex((entry) => entry.startsWith(`${ids[2]}:`));
        assert.ok(dosIndex >= 0, "source block remains");
        assert.equal(
          order[dosIndex + 1]?.endsWith(":BLOCKQUOTE"),
          true,
          `+ inserts after the block with the current selection (${JSON.stringify(order)})`,
        );
        assert.ok(
          order.some((entry) => entry.startsWith(`${ids[1]}:H2`)),
          "the previously active heading stays",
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
  "C1b block actions delete targets the block with the current selection before the editor state catches up",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Delete Selection Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const { context, page, ids } = await openSelectionRaceDocument({
        browser,
        uiUrl,
        cookie: ownerCookie,
        database,
        ownerId: ownerAccount.userId,
        offset: 960,
        title: "C1b delete selection race",
      });
      try {
        await page.getByRole("button", { name: "Insert block below" }).waitFor({ state: "visible", timeout: 5_000 });
        await tapSelectionRaceBlock(page, ids[1]!);
        await waitSelectionRaceActive(page, ids[1]!);
        await makeStaleDomSelection(page, ids[2]!);
        await page.getByRole("button", { name: /^Block actions:/ }).tap();
        const blockMenu = page.getByRole("menu", { name: "Block actions" });
        await blockMenu.waitFor({ state: "visible", timeout: 5_000 });
        const deleteItem = blockMenu.getByRole("menuitem", { name: "Delete block" });
        await deleteItem.scrollIntoViewIfNeeded();
        const deleteBox = await deleteItem.boundingBox();
        assert.ok(deleteBox, "Delete block item has a touch box");
        await page.touchscreen.tap(
          Math.round(deleteBox.x + deleteBox.width / 2),
          Math.round(deleteBox.y + deleteBox.height / 2),
        );
        await page.waitForFunction(() => document.querySelectorAll(".doc-editor-content > *").length === 3, null, {
          timeout: 5_000,
        });
        const order = await readBlockOrder(page);
        assert.deepEqual(
          order,
          [`${ids[0]}:P`, `${ids[1]}:H2`, `${ids[3]}:P`],
          `Delete block removes the tapped block and keeps the previously active one (${JSON.stringify(order)})`,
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
  "C1b mouse hover keeps the plus insert on the hovered block while the cursor stays elsewhere",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Plus Hover Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const labels = ["Alfa", "Beta", "Gamma"];
      const ids = labels.map((_, index) => nodeIdOf(970 + index));
      const state = okState(
        rawState([paragraph(ids[0]!, labels[0]!), heading(ids[1]!, labels[1]!, 2), paragraph(ids[2]!, labels[2]!)]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: ownerAccount.userId,
        state,
        title: "C1b plus hover check",
      });
      const { context, page } = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: ownerCookie,
        viewport: { width: 1024, height: 768 },
      });
      try {
        await page.locator(`.doc-editor-content [data-node-id="${ids[1]}"]`).click();
        await page.waitForFunction(
          (id) => {
            const handle = document.querySelector(".doc-gutter-handle");
            const anchor = window.getSelection()?.anchorNode ?? null;
            const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
            return (
              handle?.getAttribute("aria-label") === "Block actions: Heading 2" &&
              anchorEl?.closest("[data-node-id]")?.getAttribute("data-node-id") === id
            );
          },
          ids[1],
          { timeout: 5_000 },
        );
        const hoveredBox = await page.locator(`.doc-editor-content [data-node-id="${ids[0]}"]`).boundingBox();
        assert.ok(hoveredBox, "hovered block has a box");
        await page.mouse.move(
          Math.round(hoveredBox.x + hoveredBox.width / 2),
          Math.round(hoveredBox.y + hoveredBox.height / 2),
        );
        await page.waitForFunction(
          (id) => {
            const handle = document.querySelector(".doc-gutter-handle");
            const anchor = window.getSelection()?.anchorNode ?? null;
            const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
            return (
              handle?.getAttribute("aria-label") === "Block actions: Text" &&
              anchorEl?.closest("[data-node-id]")?.getAttribute("data-node-id") === id
            );
          },
          ids[1],
          { timeout: 5_000 },
        );
        const plusButton = page.getByRole("button", { name: "Insert block below" });
        const plusBox = await plusButton.boundingBox();
        assert.ok(plusBox, "plus button has a box");
        await page.mouse.click(Math.round(plusBox.x + plusBox.width / 2), Math.round(plusBox.y + plusBox.height / 2));
        const menu = page.getByRole("menu", { name: "Insert block below" });
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        await menu.getByRole("menuitem", { name: "Quote" }).click();
        await page.waitForFunction(() => document.querySelector(".doc-editor-content blockquote") !== null, null, {
          timeout: 5_000,
        });
        const order = await readBlockOrder(page);
        const hoveredIndex = order.findIndex((entry) => entry.startsWith(`${ids[0]}:`));
        assert.ok(hoveredIndex >= 0, "hovered block remains");
        assert.equal(
          order[hoveredIndex + 1]?.endsWith(":BLOCKQUOTE"),
          true,
          `mouse hover still inserts after the hovered block while the cursor is in Beta (${JSON.stringify(order)})`,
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

const openNodeSelectionDocument = async (input: {
  browser: Browser;
  uiUrl: string;
  cookie: string;
  database: Harness["database"];
  ownerId: string;
  offset: number;
  title: string;
}) => {
  const ids = [0, 1, 2, 3, 4].map((index) => nodeIdOf(input.offset + index));
  const state = okState(
    rawState([
      paragraph(ids[0]!, "Antes"),
      heading(ids[1]!, "Titulo", 2),
      { type: "horizontalRule", attrs: { nodeId: ids[2]! } },
      {
        type: "image",
        attrs: {
          nodeId: ids[3]!,
          kind: "asset",
          sha256: "f".repeat(64),
          alt: "Imagen",
          caption: null,
          width: null,
          alignment: "center",
        },
      },
      paragraph(ids[4]!, "Despues"),
    ]),
  );
  const artifactId = await seedArtifact(input.database.pool, {
    ownerId: input.ownerId,
    editorId: input.ownerId,
    state,
    title: input.title,
  });
  const opened = await openEditor({
    browser: input.browser,
    origin: input.uiUrl,
    artifactId,
    cookie: input.cookie,
    viewport: { width: 390, height: 844 },
    touch: true,
  });
  return { ...opened, ids };
};

const tapNodeSelectionDivider = async (page: Page, nodeId: string): Promise<void> => {
  const divider = page.locator(`.doc-editor-content [data-node-id="${nodeId}"]`);
  const box = await divider.boundingBox();
  assert.ok(box, "divider has a box");
  await page.touchscreen.tap(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
  await page.waitForFunction(
    () => document.querySelector(".doc-gutter-handle")?.getAttribute("aria-label") === "Block actions: Divider",
    null,
    { timeout: 5_000 },
  );
  assert.equal(
    await page.locator(".doc-gutter-handle").getAttribute("aria-label"),
    "Block actions: Divider",
    "the gutter label names the selected divider",
  );
};

const readNodeIds = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll(".doc-editor-content > *")).map(
      (node) => node.getAttribute("data-node-id") ?? node.tagName,
    ),
  );

test(
  "C1b node-selected divider deletes only the divider from the block actions menu on touch",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Divider Delete Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const { context, page, ids } = await openNodeSelectionDocument({
        browser,
        uiUrl,
        cookie: ownerCookie,
        database,
        ownerId: ownerAccount.userId,
        offset: 980,
        title: "C1b divider delete touch",
      });
      try {
        await page.getByRole("button", { name: "Insert block below" }).waitFor({ state: "visible", timeout: 5_000 });
        await tapNodeSelectionDivider(page, ids[2]!);
        await page.getByRole("button", { name: "Block actions: Divider" }).tap();
        const menu = page.getByRole("menu", { name: "Block actions" });
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        const deleteItem = menu.getByRole("menuitem", { name: "Delete block" });
        await deleteItem.scrollIntoViewIfNeeded();
        const deleteBox = await deleteItem.boundingBox();
        assert.ok(deleteBox, "Delete block item has a touch box");
        await page.touchscreen.tap(
          Math.round(deleteBox.x + deleteBox.width / 2),
          Math.round(deleteBox.y + deleteBox.height / 2),
        );
        await page.waitForFunction(() => document.querySelectorAll(".doc-editor-content > *").length === 4, null, {
          timeout: 5_000,
        });
        const order = await readNodeIds(page);
        assert.deepEqual(
          order,
          [ids[0], ids[1], ids[3], ids[4]],
          `only the selected divider is deleted (${JSON.stringify(order)})`,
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
  "C1b node-selected divider inserts the quote after the divider on touch",
  { skip: SKIP_BROWSER, timeout: 120_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1b Divider Plus Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const { context, page, ids } = await openNodeSelectionDocument({
        browser,
        uiUrl,
        cookie: ownerCookie,
        database,
        ownerId: ownerAccount.userId,
        offset: 990,
        title: "C1b divider plus touch",
      });
      try {
        await page.getByRole("button", { name: "Insert block below" }).waitFor({ state: "visible", timeout: 5_000 });
        await tapNodeSelectionDivider(page, ids[2]!);
        await page.getByRole("button", { name: "Insert block below" }).tap();
        const menu = page.getByRole("menu", { name: "Insert block below" });
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        await menu.getByRole("menuitem", { name: "Quote" }).tap();
        await page.waitForFunction(() => document.querySelector(".doc-editor-content blockquote") !== null, null, {
          timeout: 5_000,
        });
        const order = await readBlockOrder(page);
        const dividerIndex = order.findIndex((entry) => entry.startsWith(`${ids[2]}:`));
        assert.ok(dividerIndex >= 0, "selected divider remains");
        assert.equal(
          order[dividerIndex + 1]?.endsWith(":BLOCKQUOTE"),
          true,
          `the quote goes right after the selected divider (${JSON.stringify(order)})`,
        );
        assert.deepEqual(
          order.map((entry) => entry.split(":")[0]),
          [ids[0], ids[1], ids[2], order[dividerIndex + 1]!.split(":")[0], ids[3], ids[4]],
          `the rest of the blocks keep their order (${JSON.stringify(order)})`,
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
  "C1d library card actions menu stays reachable over the preview tile with mouse, keyboard and touch",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>(`select current_database() as name`);
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      assert.notEqual(new URL(apiUrl).port, new URL(uiUrl).port, "API and UI use distinct ephemeral ports");
      console.log("[c1d] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "C1d Library Owner" });
      const ownerCookie = await signInTrustedAccount(harness.apiUrl, uiUrl, ownerAccount);
      const state = okState(
        rawState([
          heading(nodeIdOf(1201), "Doc biblioteca", 1, { titleLink: true }),
          paragraph(nodeIdOf(1202), "Cuerpo"),
        ]),
      );
      const fillers: string[] = [];
      for (const index of [1, 2, 3]) {
        fillers.push(
          await seedArtifact(database.pool, {
            ownerId: ownerAccount.userId,
            state,
            title: `Filler doc ${index}`,
          }),
        );
      }
      const targetTitle = "Doc biblioteca";
      const targetId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        state,
        title: targetTitle,
      });
      const base = Date.now() - 60_000;
      const stamps = new Map<string, string>([
        [targetId, new Date(base + 3000).toISOString()],
        [fillers[0]!, new Date(base + 2000).toISOString()],
        [fillers[1]!, new Date(base + 1000).toISOString()],
        [fillers[2]!, new Date(base).toISOString()],
      ]);
      for (const [artifactId, stamp] of stamps) {
        await database.pool.query(`update artifacts set "createdAt" = $2, "updatedAt" = $2 where id = $1`, [
          artifactId,
          stamp,
        ]);
      }

      const desktop = await openLibrarySession({
        browser,
        origin: uiUrl,
        cookie: ownerCookie,
        viewport: { width: 900, height: 700 },
        minimumRows: 4,
      });
      try {
        const page = desktop.page;
        const trigger = page.getByRole("button", { name: `More actions for ${targetTitle}` });
        await trigger.click();
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        assertLibraryMenuReachable(await libraryMenuHitReport(page), "mouse");
        await page.getByRole("menuitem", { name: "Share…" }).click({ timeout: 5_000 });
        const shareDialog = page.getByRole("dialog");
        await shareDialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await shareDialog.innerText(), /Share/);
        await page.keyboard.press("Escape");
        await shareDialog.waitFor({ state: "hidden", timeout: 5_000 });
        await page.waitForFunction(
          (title) => document.activeElement?.getAttribute("aria-label") === `More actions for ${title}`,
          targetTitle,
          { timeout: 5_000 },
        );

        await trigger.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        const keyboardReport = await libraryMenuHitReport(page);
        assertLibraryMenuReachable(keyboardReport, "keyboard");
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Open", null, {
          timeout: 5_000,
        });
        await page.keyboard.press("ArrowDown");
        await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "Share…", null, {
          timeout: 5_000,
        });
        await page.keyboard.press("Enter");
        const keyboardDialog = page.getByRole("dialog");
        await keyboardDialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await keyboardDialog.innerText(), /Share/);
        await page.keyboard.press("Escape");
        await keyboardDialog.waitFor({ state: "hidden", timeout: 5_000 });
      } finally {
        await desktop.context.close();
      }

      const touch = await openLibrarySession({
        browser,
        origin: uiUrl,
        cookie: ownerCookie,
        viewport: { width: 390, height: 844 },
        touch: true,
        minimumRows: 4,
      });
      try {
        const page = touch.page;
        const trigger = page.getByRole("button", { name: `More actions for ${targetTitle}` });
        await trigger.tap();
        await page.getByRole("menu").waitFor({ state: "visible", timeout: 5_000 });
        assertLibraryMenuReachable(await libraryMenuHitReport(page), "touch");
        await page.getByRole("menuitem", { name: "Share…" }).tap({ timeout: 5_000 });
        const dialog = page.getByRole("dialog");
        await dialog.waitFor({ state: "visible", timeout: 5_000 });
        assert.match(await dialog.innerText(), /Share/);
      } finally {
        await touch.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "editor UX keeps find above panels, outline aligned and last-active, heading references separate and keyboard reachable, Insert table/TOC and Suggesting proposals persisted",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "UX Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "UX Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);
      const content: unknown[] = [
        heading(nodeIdOf(1), "Informe trimestral", 1, { titleLink: true }),
        paragraph(nodeIdOf(2), "Párrafo inicial con contenido de búsqueda."),
      ];
      for (let index = 0; index < 8; index += 1) {
        content.push(heading(nodeIdOf(20 + index * 2), `Sección ${index + 1}`, index % 2 === 0 ? 2 : 3));
        content.push(
          paragraph(
            nodeIdOf(21 + index * 2),
            `Contenido de la sección ${index + 1}. ${"Texto extenso para desplazar la lectura. ".repeat(18)}`,
          ),
        );
      }
      content.push(heading(nodeIdOf(100), "Cierre", 2));
      content.push(paragraph(nodeIdOf(101), "Último párrafo visible."));
      const state = okState(rawState(content));
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "Informe trimestral",
      });

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const page = owner.page;
      try {
        assert.ok(await page.locator('nav[aria-label="Outline"]').isVisible(), "outline is open at desktop width");
        await page.setViewportSize({ width: 1024, height: 900 });
        await page.getByRole("button", { name: "Show outline" }).waitFor({ state: "visible", timeout: 5_000 });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.locator('nav[aria-label="Outline"]').waitFor({ state: "visible", timeout: 5_000 });

        await page.getByRole("button", { name: "Show comments" }).click();
        await page.waitForSelector("[data-doc-comments]");
        await page.locator(".doc-editor-content > p").first().click();
        await page.keyboard.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
        await page.waitForSelector(".doc-find");
        await page.locator('input[aria-label="Search text"]').fill("contenido");
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="doc-search-position"]')?.textContent ?? "").includes(" of "),
          null,
          { timeout: 5_000 },
        );
        const hitReport = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll(".doc-find button"));
          return {
            buttons: buttons.map((button) => {
              const rect = button.getBoundingClientRect();
              const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
              return {
                label: button.getAttribute("aria-label") || (button.textContent ?? "").trim(),
                hit: top === button || button.contains(top),
              };
            }),
          };
        });
        for (const label of ["Next match", "Replace all", "Close find"]) {
          const hit = hitReport.buttons.find((entry) => entry.label === label);
          assert.ok(hit, `find offers ${label}`);
          assert.equal(hit.hit, true, `find ${label} is above the comments panel`);
        }
        const beforeNext = await page.getByTestId("doc-search-position").innerText();
        await page.getByRole("button", { name: "Next match" }).click({ timeout: 3_000 });
        const afterNext = await page.getByTestId("doc-search-position").innerText();
        assert.notEqual(afterNext, beforeNext, "Next match advances while comments are open");
        await page.locator('input[aria-label="Replace with"]').fill("material");
        await page.getByRole("button", { name: "Replace all" }).click({ timeout: 3_000 });
        await page.waitForFunction(
          () => (document.querySelector(".doc-find-status")?.textContent ?? "").includes("replacements made"),
          null,
          { timeout: 5_000 },
        );
        assert.equal(
          await page
            .locator(".doc-editor-content")
            .innerText()
            .then((text) => text.includes("material de la sección")),
          true,
          "Replace all runs behind the comments rail",
        );
        await page.getByRole("button", { name: "Close find" }).click();
        await page.getByRole("button", { name: "Hide comments" }).click();

        await page.getByRole("button", { name: "Go to section: Sección 4" }).click();
        await page.waitForFunction(
          () => {
            const active = document.querySelector(".doc-outline-entry.is-active")?.textContent ?? "";
            const scroller = document.querySelector(".doc-editor-scroller");
            const headings = Array.from(
              document.querySelectorAll(".doc-editor-content h1,.doc-editor-content h2,.doc-editor-content h3"),
            );
            const target = headings.find((heading) => (heading.textContent ?? "").trim() === "Sección 4");
            if (scroller === null || target === undefined) return false;
            const offset = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
            return active.includes("Sección 4") && Math.abs(offset - 24) <= 4;
          },
          null,
          { timeout: 5_000 },
        );
        await page.getByRole("button", { name: "Go to section: Cierre" }).click();
        await page.waitForFunction(
          () => {
            const active = document.querySelector(".doc-outline-entry.is-active")?.textContent ?? "";
            const scroller = document.querySelector(".doc-editor-scroller");
            if (scroller === null) return false;
            return active.includes("Cierre") && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - 2;
          },
          null,
          { timeout: 5_000 },
        );

        await page.locator(".doc-editor-content h1").first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Reference to section", exact: true }).click();
        await page.waitForSelector(".doc-reference-dialog");
        await page.locator(".doc-reference-entry").filter({ hasText: "Sección 4" }).first().click();
        await page.waitForSelector(".doc-editor-content .doc-internal-ref");
        const reference = await page.evaluate(() => {
          const refs = Array.from(document.querySelectorAll(".doc-editor-content .doc-internal-ref"));
          const ref = refs[refs.length - 1];
          const h1 = document.querySelector(".doc-editor-content h1");
          return {
            role: ref?.getAttribute("role") ?? null,
            tabindex: ref?.getAttribute("tabindex") ?? null,
            ariaLabel: ref?.getAttribute("aria-label") ?? null,
            parentTag: ref?.parentElement?.tagName ?? null,
            inHeading: ref?.closest("h1,h2,h3,h4,h5,h6") !== null,
            target: ref?.getAttribute("data-ref-target") ?? null,
            h1Text: (h1?.textContent ?? "").trim(),
          };
        });
        assert.equal(reference.role, "link");
        assert.equal(reference.tabindex, "0");
        assert.equal(reference.ariaLabel, "Reference to Sección 4");
        assert.equal(reference.parentTag, "P");
        assert.equal(reference.inHeading, false);
        assert.equal(reference.target, nodeIdOf(26));
        assert.equal(reference.h1Text, "Informe trimestral");
        const lastRef = page.locator(".doc-editor-content .doc-internal-ref").last();
        await lastRef.focus();
        assert.equal(
          await page.evaluate(() => String(document.activeElement?.className ?? "").includes("doc-internal-ref")),
          true,
          "reference receives keyboard focus",
        );
        await page.keyboard.press("Enter");
        await page.waitForFunction(
          (targetId) => {
            const anchor = window.getSelection()?.anchorNode ?? null;
            const element = anchor === null ? null : anchor.nodeType === 3 ? anchor.parentElement : anchor;
            return element?.closest("[data-node-id]")?.getAttribute("data-node-id") === targetId;
          },
          nodeIdOf(26),
          { timeout: 5_000 },
        );

        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Table", exact: true }).click();
        await page.waitForSelector('[role="dialog"][aria-label="Insert table"]');
        await page.getByRole("button", { name: "2 rows, 2 columns" }).click();
        await page.getByRole("button", { name: "Insert table", exact: true }).click();
        await page.waitForFunction(() => document.querySelector(".doc-editor-content table") !== null, null, {
          timeout: 5_000,
        });
        const refsBeforeIndex = await page.evaluate(
          () => document.querySelectorAll(".doc-editor-content [data-ref-target]").length,
        );
        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.getByRole("button", { name: "Insert", exact: true }).click();
        await page.waitForSelector(".doc-insert-menu");
        await page.getByRole("menuitem", { name: "Table of contents", exact: true }).click();
        await page.waitForFunction(
          (before) => document.querySelectorAll(".doc-editor-content [data-ref-target]").length > before,
          refsBeforeIndex,
          { timeout: 5_000 },
        );
        const refsAfterIndex = await page.evaluate(
          () => document.querySelectorAll(".doc-editor-content [data-ref-target]").length,
        );
        await waitSaved(page, 20_000);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page, 20_000);
        assert.equal(
          await page.evaluate(
            (count) =>
              document.querySelector(".doc-editor-content table") !== null &&
              document.querySelectorAll(".doc-editor-content [data-ref-target]").length >= count,
            refsAfterIndex,
          ),
          true,
          "table and table of contents persist after reload",
        );

        await page.locator(".doc-mode-selector").click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page.waitForTimeout(350);
        await page.locator(".doc-editor-content > p", { hasText: "Párrafo inicial" }).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" ACEPTAR_UX");
        await page.waitForFunction(
          () =>
            (document.querySelector('[data-testid="doc-suggestion-status"]')?.textContent ?? "") === "Suggestion sent",
          null,
          { timeout: 6_000 },
        );
        assert.ok((await page.locator(".doc-suggestion-mark").count()) > 0, "typed suggestion renders its mark");
        await page.locator(".doc-editor-content > p", { hasText: "Último párrafo visible." }).first().click();
        await page.keyboard.press("End");
        await page.keyboard.type(" RECHAZAR_UX");
        await page.waitForTimeout(2500);
        const draftBeforeDecision = JSON.stringify((await draftState(database, artifactId)).state);
        assert.equal(draftBeforeDecision.includes("ACEPTAR_UX"), false, "suggestion does not mutate the draft");
        assert.equal(draftBeforeDecision.includes("RECHAZAR_UX"), false, "second suggestion does not mutate the draft");

        const editorSession = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
        try {
          const epage = editorSession.page;
          await epage.getByRole("button", { name: "Show suggestions" }).click();
          await epage.waitForSelector("[data-doc-suggestions]");
          await epage.waitForTimeout(700);
          const acceptCard = epage.locator("[data-doc-suggestions] article", { hasText: "ACEPTAR_UX" }).first();
          await acceptCard.getByRole("button", { name: "Accept", exact: true }).click();
          await epage.waitForTimeout(1400);
          const rejectCard = epage.locator("[data-doc-suggestions] article", { hasText: "RECHAZAR_UX" }).first();
          await rejectCard.getByRole("button", { name: "Reject", exact: true }).click();
          await epage.waitForTimeout(1400);
        } finally {
          await editorSession.context.close();
        }
        const deadline = Date.now() + 10_000;
        let decided = "";
        while (Date.now() < deadline) {
          decided = JSON.stringify((await draftState(database, artifactId)).state);
          if (decided.includes("ACEPTAR_UX") && !decided.includes("RECHAZAR_UX")) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        assert.equal(decided.includes("ACEPTAR_UX"), true, "accepted suggestion updates the draft");
        assert.equal(decided.includes("RECHAZAR_UX"), false, "rejected suggestion never reaches the draft");
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForSelector(".doc-editor-content", { timeout: 15_000 });
        await waitSaved(page, 20_000);
        const reloadedText = await page.locator(".doc-editor-content").innerText();
        assert.equal(reloadedText.includes("ACEPTAR_UX"), true, "reload shows the accepted text");
        assert.equal(reloadedText.includes("RECHAZAR_UX"), false, "reload excludes the rejected text");
      } finally {
        await owner.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs Insert menu closes on an outside press without blocking the caret, another toolbar control or disabled state",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Insert Dismiss Owner" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const secondId = nodeIdOf(2);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: owner.userId,
        state: okState(
          rawState([
            heading(nodeIdOf(3), "Insert dismissal", 1),
            paragraph(nodeIdOf(1), "First paragraph"),
            paragraph(secondId, "Second paragraph"),
          ]),
        ),
        title: "Insert dismissal",
      });
      const ownerSession = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      try {
        const page = ownerSession.page;
        const insert = page.getByRole("button", { name: "Insert", exact: true });
        const menu = page.getByRole("menu", { name: "Insert block" });
        const search = page.getByRole("textbox", { name: "Find a block" });
        await insert.click();
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "true");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Find a block", null, {
          timeout: 5_000,
        });
        await search.fill("Heading 2");
        assert.equal(await search.inputValue(), "Heading 2");
        assert.equal(await menu.isVisible(), true, "clicking and typing in the search keeps the menu open");
        assert.equal(await menu.getByRole("menuitem", { name: "Heading 2", exact: true }).isVisible(), true);
        assert.equal(await menu.getByRole("menuitem", { name: "Text", exact: true }).count(), 0);

        await page.locator(`.doc-editor-content [data-node-id="${secondId}"]`).click();
        await menu.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "false");
        const caret = await page.evaluate((id) => {
          const selection = window.getSelection();
          const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
          const container = range?.startContainer ?? null;
          const element = container === null ? null : container.nodeType === 3 ? container.parentElement : container;
          return {
            hasRange: range !== null,
            collapsed: range?.collapsed ?? false,
            inTarget: element !== null && element.closest(`[data-node-id="${id}"]`) !== null,
            activeInEditor: document.activeElement?.closest(".doc-editor-content") !== null,
            activeIsInsert: document.activeElement === document.querySelector('button[aria-label="Insert"]'),
          };
        }, secondId);
        assert.equal(caret.hasRange, true, "outside press leaves an active selection range");
        assert.equal(caret.collapsed, true, "outside press leaves a collapsed caret");
        assert.equal(caret.inTarget, true, "outside press places the caret in the clicked paragraph");
        assert.equal(caret.activeInEditor, true, "outside press leaves focus in the editor");
        assert.equal(caret.activeIsInsert, false, "outside press does not redirect focus to Insert");

        await insert.click();
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await search.inputValue(), "", "closing resets the search query");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Find a block", null, {
          timeout: 5_000,
        });

        await page.getByRole("button", { name: "Alignment", exact: true }).click();
        await menu.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "false");
        await page.getByRole("menu", { name: "Alignment" }).waitFor({ state: "visible", timeout: 5_000 });

        await page.locator(".doc-mode-selector").click();
        await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
        await page.waitForFunction(
          () => document.querySelector('button[aria-label="Insert"]')?.getAttribute("aria-disabled") === "true",
          null,
          { timeout: 5_000 },
        );
        await insert.click({ force: true });
        assert.equal(await menu.count(), 0, "disabled Insert keeps the menu closed");
      } finally {
        await ownerSession.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs Insert menu Escape returns focus to Insert, resets search and keeps toggle and insertion single",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Insert Focus Owner" });
      const cookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const firstId = nodeIdOf(1);
      const artifactId = await seedArtifact(database.pool, {
        ownerId: owner.userId,
        state: okState(
          rawState([
            heading(nodeIdOf(3), "Insert focus", 1),
            paragraph(firstId, "First paragraph"),
            paragraph(nodeIdOf(2), "Second paragraph"),
          ]),
        ),
        title: "Insert focus",
      });
      const session = await openEditor({ browser, origin: uiUrl, artifactId, cookie });
      try {
        const page = session.page;
        const insert = page.getByRole("button", { name: "Insert", exact: true });
        const menu = page.getByRole("menu", { name: "Insert block" });
        const search = page.getByRole("textbox", { name: "Find a block" });
        await page.locator(`.doc-editor-content [data-node-id="${firstId}"]`).click();

        await insert.click();
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "true");
        await insert.click();
        await menu.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "false");
        await page.waitForTimeout(150);
        assert.equal(await menu.count(), 0, "one trigger click closes the menu without reopening it");

        await insert.click();
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        await search.fill("Heading 2");
        assert.equal(await search.inputValue(), "Heading 2");
        assert.equal(await menu.getByRole("menuitem", { name: "Heading 2", exact: true }).isVisible(), true);

        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden", timeout: 5_000 });
        assert.equal(await insert.getAttribute("aria-expanded"), "false");
        await page.waitForFunction(
          () => document.activeElement === document.querySelector('button[aria-label="Insert"]'),
          null,
          {
            timeout: 5_000,
          },
        );

        await page.keyboard.press("Enter");
        await menu.waitFor({ state: "visible", timeout: 5_000 });
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Find a block", null, {
          timeout: 5_000,
        });
        assert.equal(await search.inputValue(), "", "reopening after Escape starts with an empty search");

        const beforeBlocks = await page.locator(".doc-editor-content > *").count();
        await menu.getByRole("menuitem", { name: "Heading 2", exact: true }).click();
        await menu.waitFor({ state: "hidden", timeout: 5_000 });
        await page.waitForFunction(
          (count) => document.querySelectorAll(".doc-editor-content > *").length === count + 1,
          beforeBlocks,
          { timeout: 5_000 },
        );
        assert.equal(
          await page.locator(".doc-editor-content h2").count(),
          1,
          "picking a block inserts exactly one block",
        );
        await page.waitForFunction(() => document.activeElement?.closest(".doc-editor-content") !== null, null, {
          timeout: 5_000,
        });
        await waitSaved(page);
        const draft = await draftState(database, artifactId);
        assert.equal(
          draft.state.doc.content.filter((node) => node.type === "heading" && node.attrs.level === 2).length,
          1,
          "the draft persists exactly one inserted heading",
        );
      } finally {
        await session.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "Docs Insert menu fits touch viewports and closes on the first outside tap with the caret in the tapped paragraph",
  { skip: SKIP_BROWSER, timeout: 180_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const owner = await seedTrustedAccount(database, { name: "Insert Touch Owner" });
      const cookie = await signInTrustedAccount(apiUrl, uiUrl, owner);
      const viewports = [
        { name: "390", width: 390, height: 844 },
        { name: "360", width: 360, height: 800 },
      ];
      for (const viewport of viewports) {
        const ids = Array.from({ length: 16 }, (_, index) => nodeIdOf(500 + index));
        const artifactId = await seedArtifact(database.pool, {
          ownerId: owner.userId,
          state: okState(
            rawState([
              heading(nodeIdOf(499), `Insert touch ${viewport.name}`, 1),
              ...ids.map((id, index) => paragraph(id, `Touch paragraph ${index + 1}`)),
            ]),
          ),
          title: `Insert touch ${viewport.name}`,
        });
        const { context, page } = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie,
          viewport: { width: viewport.width, height: viewport.height },
          touch: true,
        });
        try {
          const insert = page.getByRole("button", { name: "Insert", exact: true });
          const menu = page.getByRole("menu", { name: "Insert block" });
          const search = page.getByRole("textbox", { name: "Find a block" });
          const targetId = ids[ids.length - 1]!;
          const target = page.locator(`.doc-editor-content [data-node-id="${targetId}"]`);
          await insert.tap();
          await menu.waitFor({ state: "visible", timeout: 5_000 });
          await search.fill("Heading 2");
          assert.equal(await search.inputValue(), "Heading 2");
          await menu.getByRole("menuitem", { name: "Heading 2", exact: true }).waitFor({ state: "visible" });
          await assertMenuFitsViewport(page, "Insert block", `${viewport.name}px insert menu`);
          const outside = await page.evaluate((id) => {
            const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
            const menuNode = document.querySelector('[role="menu"][aria-label="Insert block"]');
            if (node === null || menuNode === null) return null;
            const rect = node.getBoundingClientRect();
            const menuRect = menuNode.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return {
              x,
              y,
              covered: y >= menuRect.top && y <= menuRect.bottom && x >= menuRect.left && x <= menuRect.right,
              insideViewport: y > 0 && y < window.innerHeight && x > 0 && x < window.innerWidth,
            };
          }, targetId);
          assert.ok(outside !== null, `${viewport.name}px target and menu are measurable`);
          assert.equal(outside.covered, false, `${viewport.name}px target paragraph is outside the menu`);
          assert.equal(outside.insideViewport, true, `${viewport.name}px target paragraph is visible`);
          await target.tap();
          await menu.waitFor({ state: "hidden", timeout: 5_000 });
          assert.equal(await menu.count(), 0, `${viewport.name}px first outside tap closes Insert`);
          assert.equal(await insert.getAttribute("aria-expanded"), "false");
          const caret = await page.evaluate((id) => {
            const selection = window.getSelection();
            const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
            const container = range?.startContainer ?? null;
            const element = container === null ? null : container.nodeType === 3 ? container.parentElement : container;
            return {
              hasRange: range !== null,
              collapsed: range?.collapsed ?? false,
              inTarget: element !== null && element.closest(`[data-node-id="${id}"]`) !== null,
              activeInEditor: document.activeElement?.closest(".doc-editor-content") !== null,
            };
          }, targetId);
          assert.equal(caret.hasRange, true, `${viewport.name}px outside tap leaves an active selection range`);
          assert.equal(caret.collapsed, true, `${viewport.name}px outside tap leaves a collapsed caret`);
          assert.equal(caret.inTarget, true, `${viewport.name}px outside tap places caret in the tapped paragraph`);
          assert.equal(caret.activeInEditor, true, `${viewport.name}px outside tap leaves focus in the editor`);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
