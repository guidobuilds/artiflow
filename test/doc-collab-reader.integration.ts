import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { chromium, type Page } from "playwright-core";

import { publicResource } from "../apps/api/src/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserWindow,
  callMcp,
  draftState,
  earnToken,
  openEditor,
  SKIP_BROWSER,
  startHarness,
  waitSaved,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

declare const window: BrowserWindow;

const readerScrollOf = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".doc-editor-scroller");
    return {
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
    };
  });

const setReaderScroll = (page: Page, top: number) =>
  page.evaluate((value) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    if (scroller !== null) scroller.scrollTop = value;
    return scroller?.scrollTop ?? 0;
  }, top);

const selectReaderText = (page: Page, prefix: string, from: number, to: number) =>
  page.evaluate(
    ({ startsWith, start, end }) => {
      const block = Array.from(document.querySelectorAll(".doc-editor-content > *")).find((node) =>
        (node.textContent ?? "").startsWith(startsWith),
      );
      const textNode = block?.firstChild ?? null;
      if (textNode === null) throw new Error(`reader block ${startsWith} has no text node`);
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return { text: selection?.toString() ?? "", anchorOffset: selection?.anchorOffset ?? 0 };
    },
    { startsWith: prefix, start: from, end: to },
  );

const readReaderSelection = (page: Page) =>
  page.evaluate(() => {
    const selection = window.getSelection();
    return {
      text: selection?.toString() ?? "",
      anchorText: selection?.anchorNode?.textContent ?? "",
      anchorOffset: selection?.anchorOffset ?? 0,
      focusOffset: selection?.focusOffset ?? 0,
      collapsed: selection?.isCollapsed ?? true,
    };
  });

const firstVisibleReaderBlock = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector(".doc-editor-scroller");
    if (scroller === null) throw new Error("reader scroller is missing");
    const scrollerBox = scroller.getBoundingClientRect();
    const blocks = Array.from(document.querySelectorAll(".doc-editor-content > [data-node-id]"));
    const first = blocks.find((block) => {
      const rect = block.getBoundingClientRect();
      return rect.bottom > scrollerBox.top + 0.5 && rect.top < scrollerBox.bottom - 0.5;
    });
    if (first === undefined) return null;
    const rect = first.getBoundingClientRect();
    return {
      id: first.getAttribute("data-node-id") ?? "",
      text: (first.textContent ?? "").slice(0, 48),
      offset: rect.top - scrollerBox.top,
      scrollTop: scroller.scrollTop,
    };
  });

const readerBlockOffset = (page: Page, nodeId: string) =>
  page.evaluate((id) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    if (scroller === null || block === null) return null;
    return block.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, nodeId);

const scrollReaderBlockToTop = async (page: Page, nodeId: string): Promise<void> => {
  await page.evaluate((id) => {
    const scroller = document.querySelector(".doc-editor-scroller");
    const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
    if (scroller === null || block === null) throw new Error(`reader block ${id} is missing`);
    const scrollerTop = scroller.getBoundingClientRect().top;
    const blockTop = block.getBoundingClientRect().top;
    scroller.scrollTop += blockTop - scrollerTop;
  }, nodeId);
  await page.waitForTimeout(80);
};

const selectReaderBlockText = (page: Page, nodeId: string, from: number, to: number) =>
  page.evaluate(
    ({ id, start, end }) => {
      const block = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
      const textNode = block?.firstChild ?? null;
      if (textNode === null) throw new Error(`reader block ${id} has no text node`);
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return { text: selection?.toString() ?? "", anchorOffset: selection?.anchorOffset ?? 0 };
    },
    { id: nodeId, start: from, end: to },
  );

const setReaderPageHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (value ? "hidden" : "visible"),
    });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    const event = new (globalThis as unknown as { Event: new (type: string) => unknown }).Event("visibilitychange");
    window.dispatchEvent(event);
    return document.visibilityState;
  }, hidden);

const readerTextIncludes = (page: Page, text: string, timeout = 15_000) =>
  page.waitForFunction(
    (marker) => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes(marker),
    text,
    { timeout },
  );

const waitReaderBlockGone = (page: Page, nodeId: string, timeout = 15_000) =>
  page.waitForFunction((id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`) === null, nodeId, {
    timeout,
  });

test(
  "D2 authorized reader refreshes projected content without reload through human edits and MCP delivery, keeps scroll and selection, reconnects and stops on revocation",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "D2 Live Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "D2 Live Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const outline = [
        ...Array.from({ length: 18 }, (_, index) => ({ label: `Entrega ${index}` })),
        { label: "Reserva humana" },
        { label: "Entrega posterior" },
      ];
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "Lector vivo",
        kind: "doc",
        outline,
        idempotencyKey: `reader-live-start-${randomUUID()}`,
      });
      const artifactId = String(started.artifactId);
      const sessionId = String(started.sessionId);
      const reservations = started.reservations as { id: string; label: string }[];
      assert.equal(reservations.length, outline.length);
      const firstReservation = reservations[18]!.id;
      const secondReservation = reservations[19]!.id;
      const intent = await callMcp(apiUrl, mcpToken, "artifact_generation_update", {
        artifactId,
        idempotencyKey: `reader-live-intent-${randomUUID()}`,
        mutation: { kind: "intent", intent: { label: "NOTA-PRIVADA", reservationId: firstReservation } },
      });
      assert.equal(intent.error, undefined);
      await database.pool.query(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
        [artifactId, readerAccount.userId, ownerAccount.userId],
      );
      const initialDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `reader-live-initial-${randomUUID()}`,
        ops: reservations.slice(0, 18).map((entry, index) => ({
          op: "replace_markdown",
          node: { nodeId: entry.id },
          markdown: `Bloque ${index} ${"texto largo ".repeat(18)}\n`,
        })),
        generation: { sessionId },
      });
      assert.equal(initialDelivery.error, undefined, JSON.stringify(initialDelivery));
      assert.equal(initialDelivery.replayed, false);

      const reader = await openEditor({
        browser,
        origin: uiUrl,
        artifactId,
        cookie: readerCookie,
        readOnly: true,
        viewport: { width: 1000, height: 600 },
      });
      const readerLoads: number[] = [];
      reader.page.on("load", () => readerLoads.push(Date.now()));
      const readerDocumentRequests: number[] = [];
      reader.page.on("request", (request) => {
        if (request.method() === "GET" && request.url().includes(`/api/artifacts/${artifactId}/document`)) {
          readerDocumentRequests.push(Date.now());
        }
      });
      await reader.page.waitForFunction(
        () => {
          const text = document.querySelector(".doc-editor-content")?.textContent ?? "";
          return text.includes("Lector vivo") && text.includes("Bloque 0") && text.includes("Bloque 17");
        },
        null,
        { timeout: 20_000 },
      );
      const initialReaderText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(initialReaderText.includes("[!pending]"), false, "reader never sees pending markers");
      assert.equal(initialReaderText.includes("Reserva humana"), false, "reader never sees undelivered reservation");
      assert.equal(initialReaderText.includes("Entrega posterior"), false, "reader never sees pending reservation");
      assert.equal(initialReaderText.includes("NOTA-PRIVADA"), false, "reader never sees private agent notes");

      const beforeScroll = await readerScrollOf(reader.page);
      assert.ok(beforeScroll.scrollHeight > beforeScroll.clientHeight + 200, "reader content is scrollable");
      const scrollTop = await setReaderScroll(reader.page, 260);
      assert.ok(Math.abs(scrollTop - 260) <= 2, "reader scroll set before the update");
      await reader.page.waitForTimeout(100);
      const scrolled = await readerScrollOf(reader.page);
      assert.ok(Math.abs(scrolled.scrollTop - 260) <= 2, "reader scroll moved before the update");
      const selected = await selectReaderText(reader.page, "Bloque 8 ", 2, 9);
      assert.equal(selected.text.length, 7, "reader selected text before the update");
      const selectionBefore = await readReaderSelection(reader.page);
      const scrollBefore = await readerScrollOf(reader.page);

      const owner = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      await owner.page.waitForFunction(
        (id) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${id}"]`);
          const inner = node?.innerText ?? "";
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            /Agent is (writing|working): Reserva humana/.test(inner) &&
            inner.includes("[!pending]") === false
          );
        },
        firstReservation,
        { timeout: 20_000 },
      );
      const humanNode = owner.page.locator(`.doc-editor-content [data-node-id="${firstReservation}"]`);
      await humanNode.click();
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type("Notas humanas");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) => document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForFunction(
        () => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Notas humanas"),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "human write updated the reader without reloading");
      const afterHumanText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(afterHumanText.includes("[!pending]"), false);
      assert.equal(afterHumanText.includes("Entrega posterior"), false);
      assert.equal(afterHumanText.includes("NOTA-PRIVADA"), false);
      const scrollAfterHuman = await readerScrollOf(reader.page);
      assert.ok(
        Math.abs(scrollAfterHuman.scrollTop - scrollBefore.scrollTop) <= 2,
        `human write kept reader scroll ${scrollBefore.scrollTop} -> ${scrollAfterHuman.scrollTop}`,
      );
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "human write kept reader selection");

      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId,
        baseSeq: (await draftState(database, artifactId)).seq,
        idempotencyKey: `reader-live-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: secondReservation },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      await reader.page.waitForFunction(
        () =>
          (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Entrega posterior desde MCP."),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "MCP delivery updated the reader without reloading");
      const afterDeliveryText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(afterDeliveryText.includes("[!pending]"), false);
      assert.equal(afterDeliveryText.includes("NOTA-PRIVADA"), false);
      const scrollAfterDelivery = await readerScrollOf(reader.page);
      assert.ok(
        Math.abs(scrollAfterDelivery.scrollTop - scrollBefore.scrollTop) <= 2,
        `MCP delivery kept reader scroll ${scrollBefore.scrollTop} -> ${scrollAfterDelivery.scrollTop}`,
      );
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "MCP delivery kept reader selection");

      await reader.context.setOffline(true);
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type(" dos");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent === "Notas humanas dos",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForTimeout(1_600);
      const offlineText = await reader.page.locator(".doc-editor-content").innerText();
      assert.equal(offlineText.includes("Notas humanas dos"), false, "offline reader keeps the previous projection");
      assert.equal(offlineText.includes("Notas humanas"), true, "offline reader keeps readable content");
      await reader.context.setOffline(false);
      await reader.page.waitForFunction(
        () => (document.querySelector(".doc-editor-content")?.textContent ?? "").includes("Notas humanas dos"),
        null,
        { timeout: 15_000 },
      );
      assert.equal(readerLoads.length, 0, "reconnection refreshed the reader without reloading");
      assert.deepEqual(await readReaderSelection(reader.page), selectionBefore, "reconnection kept reader selection");

      await database.pool.query(`delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`, [
        artifactId,
        readerAccount.userId,
      ]);
      await reader.page.waitForFunction(
        () => {
          const heading = document.querySelector("main h1")?.textContent ?? "";
          return /no longer have access|doesn.t exist|don.t have access/i.test(heading);
        },
        null,
        { timeout: 20_000 },
      );
      const requestsAtRevoke = readerDocumentRequests.length;
      await owner.page.keyboard.press("End");
      await owner.page.keyboard.type(" tres");
      await waitSaved(owner.page, 20_000);
      await owner.page.waitForFunction(
        (id) =>
          document.querySelector(`.doc-editor-content [data-node-id="${id}"]`)?.textContent ===
          "Notas humanas dos tres",
        firstReservation,
        { timeout: 20_000 },
      );
      await reader.page.waitForTimeout(1_800);
      assert.equal(
        readerDocumentRequests.length,
        requestsAtRevoke,
        "revoked reader stops polling the protected document",
      );
      const accessHidden = await reader.page.evaluate(() => {
        const wrapper = document.querySelector("[data-access-view]");
        return wrapper === null || wrapper.hasAttribute("hidden");
      });
      assert.equal(accessHidden, true, "revoked reader content is hidden behind the access screen");
      assert.equal(
        (await reader.page.locator("body").innerText()).includes("Notas humanas dos tres"),
        false,
        "revoked reader receives no further content",
      );
      await reader.context.close();
      await owner.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "authenticated reader anchors the visible block across deliveries above, manual scroll, tab switch, deletions and revocation on desktop and mobile",
  { skip: SKIP_BROWSER, timeout: 300_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const databaseNameRow = await database.pool.query<{ name: string }>("select current_database() as name");
      const disposableName = databaseNameRow.rows[0]?.name ?? "";
      assert.match(disposableName, /^artiflow_c1a_browser_[0-9a-f]+$/, "browser harness owns a disposable database");
      assert.notEqual(new URL(apiUrl).port, "8787", "browser test does not use the shared API port");
      assert.notEqual(new URL(uiUrl).port, "5173", "browser test does not use the shared UI port");
      console.log("[reader-anchor] isolation", JSON.stringify({ database: disposableName, apiUrl, uiUrl }));
      const ownerAccount = await seedTrustedAccount(database, { name: "Reader Anchor Owner" });
      const readerAccount = await seedTrustedAccount(database, { name: "Reader Anchor Reader" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const readerCookie = await signInTrustedAccount(apiUrl, uiUrl, readerAccount);
      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const viewports = [
        { name: "desktop", width: 1440, height: 900, touch: false },
        { name: "mobile", width: 390, height: 844, touch: true },
      ] as const;
      for (const viewport of viewports) {
        const outline = Array.from({ length: 20 }, (_, index) => ({ label: `Slot ${index}` }));
        const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
          title: `Anclaje lector ${viewport.name}`,
          kind: "doc",
          outline,
          idempotencyKey: `reader-anchor-start-${viewport.name}-${randomUUID()}`,
        });
        assert.equal(started.error, undefined, JSON.stringify(started));
        const artifactId = String(started.artifactId);
        const sessionId = String(started.sessionId);
        const reservations = started.reservations as { id: string; label: string }[];
        assert.equal(reservations.length, outline.length);
        await database.pool.query(
          `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'reader')`,
          [artifactId, readerAccount.userId, ownerAccount.userId],
        );
        const paragraphText = (index: number, prefix = `Bloque ${index}`): string =>
          `${prefix} ${"texto largo ".repeat(45)}\n`;
        const initial = await callMcp(apiUrl, mcpToken, "document_apply", {
          artifactId,
          baseSeq: (await draftState(database, artifactId)).seq,
          idempotencyKey: `reader-anchor-initial-${viewport.name}-${randomUUID()}`,
          ops: [
            { op: "replace_markdown", node: { nodeId: reservations[0]!.id }, markdown: paragraphText(0) },
            ...reservations.slice(6).map((entry, offset) => ({
              op: "replace_markdown",
              node: { nodeId: entry.id },
              markdown: paragraphText(offset + 6),
            })),
          ],
          generation: { sessionId },
        });
        assert.equal(initial.error, undefined, JSON.stringify(initial));
        const reader = await openEditor({
          browser,
          origin: uiUrl,
          artifactId,
          cookie: readerCookie,
          readOnly: true,
          viewport: { width: viewport.width, height: viewport.height },
          touch: viewport.touch,
        });
        try {
          const readerLoads: number[] = [];
          reader.page.on("load", () => readerLoads.push(Date.now()));
          const documentRequests: number[] = [];
          reader.page.on("request", (request) => {
            if (request.method() === "GET" && request.url().includes(`/api/artifacts/${artifactId}/document`)) {
              documentRequests.push(Date.now());
            }
          });
          await reader.page.waitForFunction(
            () => {
              const text = document.querySelector(".doc-editor-content")?.textContent ?? "";
              return text.includes("Bloque 0") && text.includes("Bloque 11") && text.includes("Bloque 19");
            },
            null,
            { timeout: 20_000 },
          );
          const anchorId = reservations[11]!.id;
          await scrollReaderBlockToTop(reader.page, anchorId);
          const selected = await selectReaderBlockText(reader.page, anchorId, 2, 9);
          assert.equal(selected.text.length, 7);
          const selectionBefore = await readReaderSelection(reader.page);
          const anchorTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(anchorTop?.id, anchorId, `${viewport.name}: block 11 is the first visible block`);
          const offsetBefore = await readerBlockOffset(reader.page, anchorId);
          assert.ok(offsetBefore !== null);
          for (let step = 1; step <= 3; step += 1) {
            const marker = `Entrega superior ${viewport.name} ${step}`;
            const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
              artifactId,
              baseSeq: (await draftState(database, artifactId)).seq,
              idempotencyKey: `reader-anchor-top-${viewport.name}-${step}-${randomUUID()}`,
              ops: [
                {
                  op: "replace_markdown",
                  node: { nodeId: reservations[step]!.id },
                  markdown: paragraphText(step, marker),
                },
              ],
              generation: { sessionId },
            });
            assert.equal(delivery.error, undefined, JSON.stringify(delivery));
            await readerTextIncludes(reader.page, marker);
            await reader.page.waitForTimeout(140);
            const offsetAfter = await readerBlockOffset(reader.page, anchorId);
            assert.ok(offsetAfter !== null);
            const selectionAfter = await readReaderSelection(reader.page);
            console.log(
              "[reader-anchor]",
              viewport.name,
              JSON.stringify({
                step: `delivery-above-${step}`,
                anchorId,
                offsetBefore,
                offsetAfter,
                shift: Math.round((offsetAfter - offsetBefore) * 100) / 100,
                selectionKept: JSON.stringify(selectionAfter) === JSON.stringify(selectionBefore),
              }),
            );
            assert.ok(
              Math.abs(offsetAfter - offsetBefore) <= 1.5,
              `${viewport.name}: delivery ${step} above kept the visible block offset (${offsetBefore} -> ${offsetAfter})`,
            );
            assert.deepEqual(
              selectionAfter,
              selectionBefore,
              `${viewport.name}: delivery ${step} kept reader selection`,
            );
          }
          const manualAnchorId = reservations[12]!.id;
          await scrollReaderBlockToTop(reader.page, manualAnchorId);
          const manualTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(manualTop?.id, manualAnchorId, `${viewport.name}: manual scroll lands on block 12`);
          const manualOffsetBefore = await readerBlockOffset(reader.page, manualAnchorId);
          assert.ok(manualOffsetBefore !== null);
          const manualMarker = `Entrega manual ${viewport.name}`;
          const manualDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-manual-${viewport.name}-${randomUUID()}`,
            ops: [
              {
                op: "replace_markdown",
                node: { nodeId: reservations[4]!.id },
                markdown: paragraphText(4, manualMarker),
              },
            ],
            generation: { sessionId },
          });
          assert.equal(manualDelivery.error, undefined, JSON.stringify(manualDelivery));
          await readerTextIncludes(reader.page, manualMarker);
          await reader.page.waitForTimeout(140);
          const manualOffsetAfter = await readerBlockOffset(reader.page, manualAnchorId);
          assert.ok(manualOffsetAfter !== null);
          const manualSelection = await readReaderSelection(reader.page);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "manual-scroll-delivery-above",
              anchorId: manualAnchorId,
              offsetBefore: manualOffsetBefore,
              offsetAfter: manualOffsetAfter,
              shift: Math.round((manualOffsetAfter - manualOffsetBefore) * 100) / 100,
              selectionKept: JSON.stringify(manualSelection) === JSON.stringify(selectionBefore),
            }),
          );
          assert.ok(
            Math.abs(manualOffsetAfter - manualOffsetBefore) <= 1.5,
            `${viewport.name}: delivery above kept the manually scrolled block offset (${manualOffsetBefore} -> ${manualOffsetAfter})`,
          );
          assert.deepEqual(manualSelection, selectionBefore, `${viewport.name}: manual scroll kept reader selection`);
          const tabAnchorId = reservations[15]!.id;
          await scrollReaderBlockToTop(reader.page, tabAnchorId);
          const tabTop = await firstVisibleReaderBlock(reader.page);
          assert.equal(tabTop?.id, tabAnchorId, `${viewport.name}: block 15 is visible before the tab switch`);
          const tabOffsetBefore = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetBefore !== null);
          assert.equal(await setReaderPageHidden(reader.page, true), "hidden");
          await reader.page.waitForTimeout(250);
          const hiddenMarker = `Entrega en otra pestana ${viewport.name}`;
          const hiddenDelivery = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-hidden-${viewport.name}-${randomUUID()}`,
            ops: [
              {
                op: "replace_markdown",
                node: { nodeId: reservations[5]!.id },
                markdown: paragraphText(5, hiddenMarker),
              },
            ],
            generation: { sessionId, close: true },
          });
          assert.equal(hiddenDelivery.error, undefined, JSON.stringify(hiddenDelivery));
          await reader.page.waitForTimeout(1_450);
          assert.equal(
            (await reader.page.locator(".doc-editor-content").innerText()).includes(hiddenMarker),
            false,
            `${viewport.name}: hidden browser tab pauses reader polling`,
          );
          assert.equal(await setReaderPageHidden(reader.page, false), "visible");
          await readerTextIncludes(reader.page, hiddenMarker, 12_000);
          await reader.page.waitForTimeout(140);
          const tabOffsetAfter = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetAfter !== null);
          const tabSelection = await readReaderSelection(reader.page);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "tab-switch-delivery-above",
              anchorId: tabAnchorId,
              offsetBefore: tabOffsetBefore,
              offsetAfter: tabOffsetAfter,
              shift: Math.round((tabOffsetAfter - tabOffsetBefore) * 100) / 100,
              selectionKept: JSON.stringify(tabSelection) === JSON.stringify(selectionBefore),
            }),
          );
          assert.ok(
            Math.abs(tabOffsetAfter - tabOffsetBefore) <= 1.5,
            `${viewport.name}: delivery above kept the block offset after the tab switch (${tabOffsetBefore} -> ${tabOffsetAfter})`,
          );
          assert.deepEqual(tabSelection, selectionBefore, `${viewport.name}: tab switch kept reader selection`);
          const aboveDeleteId = reservations[14]!.id;
          const deleteAbove = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-delete-above-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "delete_node", node: { nodeId: aboveDeleteId } }],
          });
          assert.equal(deleteAbove.error, undefined, JSON.stringify(deleteAbove));
          await waitReaderBlockGone(reader.page, aboveDeleteId);
          await reader.page.waitForTimeout(140);
          const tabOffsetAfterDeleteAbove = await readerBlockOffset(reader.page, tabAnchorId);
          assert.ok(tabOffsetAfterDeleteAbove !== null);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "delete-above",
              anchorId: tabAnchorId,
              offsetBefore: tabOffsetBefore,
              offsetAfter: tabOffsetAfterDeleteAbove,
              shift: Math.round((tabOffsetAfterDeleteAbove - tabOffsetBefore) * 100) / 100,
            }),
          );
          assert.ok(
            Math.abs(tabOffsetAfterDeleteAbove - tabOffsetBefore) <= 1.5,
            `${viewport.name}: deleting a block above kept the visible block offset (${tabOffsetBefore} -> ${tabOffsetAfterDeleteAbove})`,
          );
          assert.deepEqual(
            await readReaderSelection(reader.page),
            selectionBefore,
            `${viewport.name}: deletion above kept reader selection`,
          );
          const nextAnchorId = reservations[16]!.id;
          const nextOffsetBefore = await readerBlockOffset(reader.page, nextAnchorId);
          assert.ok(nextOffsetBefore !== null);
          const deleteAnchor = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-delete-anchor-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "delete_node", node: { nodeId: tabAnchorId } }],
          });
          assert.equal(deleteAnchor.error, undefined, JSON.stringify(deleteAnchor));
          await waitReaderBlockGone(reader.page, tabAnchorId);
          await reader.page.waitForTimeout(140);
          const nextOffsetAfter = await readerBlockOffset(reader.page, nextAnchorId);
          assert.ok(nextOffsetAfter !== null);
          console.log(
            "[reader-anchor]",
            viewport.name,
            JSON.stringify({
              step: "delete-anchored-block",
              deletedAnchorId: tabAnchorId,
              nextAnchorId,
              offsetBefore: nextOffsetBefore,
              offsetAfter: nextOffsetAfter,
              shift: Math.round((nextOffsetAfter - nextOffsetBefore) * 100) / 100,
            }),
          );
          assert.ok(
            Math.abs(nextOffsetAfter - nextOffsetBefore) <= 1.5,
            `${viewport.name}: deleting the anchored block kept the next visible block offset (${nextOffsetBefore} -> ${nextOffsetAfter})`,
          );
          assert.deepEqual(
            await readReaderSelection(reader.page),
            selectionBefore,
            `${viewport.name}: anchor deletion kept reader selection`,
          );
          await database.pool.query(
            `delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
            [artifactId, readerAccount.userId],
          );
          await reader.page.waitForFunction(
            () => {
              const heading = document.querySelector("main h1")?.textContent ?? "";
              return /no longer have access|doesn.t exist|don.t have access/i.test(heading);
            },
            null,
            { timeout: 20_000 },
          );
          const requestsAtRevoke = documentRequests.length;
          const postRevokeText = `Texto posterior a revocacion ${viewport.name}`;
          const postRevoke = await callMcp(apiUrl, mcpToken, "document_apply", {
            artifactId,
            baseSeq: (await draftState(database, artifactId)).seq,
            idempotencyKey: `reader-anchor-revoke-${viewport.name}-${randomUUID()}`,
            ops: [{ op: "insert_markdown", parent: "doc", index: 0, markdown: `${postRevokeText}\n` }],
          });
          assert.equal(postRevoke.error, undefined, JSON.stringify(postRevoke));
          await reader.page.waitForTimeout(1_800);
          assert.equal(documentRequests.length, requestsAtRevoke, `${viewport.name}: revoked reader stops polling`);
          const bodyAfterRevoke = await reader.page.locator("body").innerText();
          assert.equal(
            bodyAfterRevoke.includes(postRevokeText),
            false,
            `${viewport.name}: revoked reader gets no new content`,
          );
          assert.equal(
            bodyAfterRevoke.includes("Bloque 0"),
            false,
            `${viewport.name}: revoked reader hides document content`,
          );
          const accessHidden = await reader.page.evaluate(() => {
            const wrapper = document.querySelector("[data-access-view]");
            return wrapper === null || wrapper.hasAttribute("hidden");
          });
          assert.equal(
            accessHidden,
            true,
            `${viewport.name}: revoked reader content is hidden behind the access screen`,
          );
          assert.equal(readerLoads.length, 0, `${viewport.name}: reader stayed on the same document without reloads`);
        } finally {
          await reader.context.close();
        }
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
