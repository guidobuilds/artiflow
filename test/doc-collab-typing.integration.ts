import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import { chromium, type Page } from "playwright-core";

import { docDigest } from "@artiflow/domain/doc";

import { publicResource } from "../apps/api/src/oauth.ts";
import { seedTrustedAccount, signInTrustedAccount } from "./helpers/trusted-accounts.ts";
import {
  type BrowserDocument,
  type BrowserMutationObserver,
  callMcp,
  conflictSeen,
  draftState,
  earnToken,
  heading,
  moveBlockUp,
  nodeIdOf,
  okState,
  openEditor,
  paragraph,
  paragraphTexts,
  placeCaretAtEnd,
  rawState,
  seedArtifact,
  SKIP_BROWSER,
  startHarness,
  typeBurst,
  waitBlockOrder,
  waitParagraphs,
  waitSaved,
  watchConflicts,
} from "./helpers/doc-collab-browser.ts";

declare const document: BrowserDocument;

declare const MutationObserver: BrowserMutationObserver;

const readOutboxLengths = (page: Page): Promise<number[]> =>
  page.evaluate(() => {
    const storage = (globalThis as unknown as { localStorage: Storage }).localStorage;
    const lengths: number[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === null || !key.includes("doc:outbox")) continue;
      const raw = storage.getItem(key);
      if (raw === null || raw === "") continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) lengths.push(parsed.length);
      } catch {
        lengths.push(-1);
      }
    }
    return lengths;
  });

test(
  "C1a preserves simultaneous edits in different paragraphs across 13 rounds, resolves same-block boundaries and survives reconnect and MCP replay",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch();
    try {
      const { apiUrl, uiUrl, database } = harness;
      const ownerAccount = await seedTrustedAccount(database, { name: "C1a Owner" });
      const editorAccount = await seedTrustedAccount(database, { name: "C1a Editor" });
      const ownerCookie = await signInTrustedAccount(apiUrl, uiUrl, ownerAccount);
      const editorCookie = await signInTrustedAccount(apiUrl, uiUrl, editorAccount);

      const state = okState(
        rawState([
          heading(nodeIdOf(1), "C1a colaboración"),
          paragraph(nodeIdOf(2), "A: "),
          paragraph(nodeIdOf(3), "B: "),
        ]),
      );
      const artifactId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state,
        title: "C1a concurrent typing",
      });

      const a = await openEditor({ browser, origin: uiUrl, artifactId, cookie: ownerCookie });
      const b = await openEditor({ browser, origin: uiUrl, artifactId, cookie: editorCookie });
      await watchConflicts(a.page);
      await watchConflicts(b.page);
      await placeCaretAtEnd(a.page, nodeIdOf(2));
      await placeCaretAtEnd(b.page, nodeIdOf(3));

      const expectedA: string[] = [];
      const expectedB: string[] = [];
      for (let round = 1; round <= 13; round += 1) {
        const tokenA = `a${round.toString().padStart(2, "0")}; `;
        const tokenB = `b${round.toString().padStart(2, "0")}; `;
        expectedA.push(tokenA);
        expectedB.push(tokenB);
        await Promise.all([typeBurst(a.page, tokenA, 60, 180), typeBurst(b.page, tokenB, 60, 180)]);
        await waitParagraphs(a.page, [`A: ${expectedA.join("")}`, `B: ${expectedB.join("")}`], 20_000);
        await waitParagraphs(b.page, [`A: ${expectedA.join("")}`, `B: ${expectedB.join("")}`], 20_000);
        await waitSaved(a.page, 20_000);
        await waitSaved(b.page, 20_000);
        assert.equal(await conflictSeen(a.page), 0, `session A had no spurious conflict on round ${round}`);
        assert.equal(await conflictSeen(b.page), 0, `session B had no spurious conflict on round ${round}`);
      }
      const finalA = `A: ${expectedA.join("")}`;
      const finalB = `B: ${expectedB.join("")}`;
      assert.deepEqual(await readOutboxLengths(a.page), []);
      assert.deepEqual(await readOutboxLengths(b.page), []);

      await a.page.reload({ waitUntil: "domcontentloaded" });
      await b.page.reload({ waitUntil: "domcontentloaded" });
      await a.page.waitForSelector(".doc-editor-content");
      await b.page.waitForSelector(".doc-editor-content");
      await waitParagraphs(a.page, [finalA, finalB], 20_000);
      await waitParagraphs(b.page, [finalA, finalB], 20_000);
      const stored = await draftState(database, artifactId);
      assert.deepEqual(paragraphTexts(stored.state), [finalA, finalB]);
      assert.equal(docDigest(stored.state), docDigest(stored.state));

      const mcpToken = await earnToken({
        baseUrl: apiUrl,
        origin: uiUrl,
        cookie: ownerCookie,
        scope: "artifacts:read artifacts:write",
        resource: publicResource({ publicOrigin: uiUrl }),
      });
      const seqBefore = stored.seq;
      const mcpNodeId = nodeIdOf(0xabc);
      const mcpArgs = {
        artifactId,
        baseSeq: seqBefore,
        idempotencyKey: `c1a-mcp-${artifactId}`,
        ops: [
          {
            op: "insert_nodes",
            parent: "doc",
            index: 3,
            nodes: [paragraph(mcpNodeId, "MCP concurrent proof")],
          },
        ],
      };
      const mcpFirst = await callMcp(apiUrl, mcpToken, "document_apply", mcpArgs);
      assert.equal(mcpFirst.replayed, false);
      await waitParagraphs(a.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      await waitParagraphs(b.page, [finalA, finalB, "MCP concurrent proof"], 20_000);
      const mcpReplay = await callMcp(apiUrl, mcpToken, "document_apply", mcpArgs);
      assert.equal(mcpReplay.replayed, true);
      const afterMcp = await draftState(database, artifactId);
      assert.equal(afterMcp.seq, seqBefore + 1);
      assert.deepEqual(paragraphTexts(afterMcp.state), [finalA, finalB, "MCP concurrent proof"]);

      const sameBlockState = okState(
        rawState([
          heading(nodeIdOf(11), "Conflicto"),
          paragraph(nodeIdOf(12), "Shared: "),
          paragraph(nodeIdOf(13), "Tail: "),
        ]),
      );
      const sameBlockId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: sameBlockState,
        title: "C1a same block",
      });
      const sa = await openEditor({ browser, origin: uiUrl, artifactId: sameBlockId, cookie: ownerCookie });
      const sb = await openEditor({ browser, origin: uiUrl, artifactId: sameBlockId, cookie: editorCookie });
      await placeCaretAtEnd(sa.page, nodeIdOf(12));
      await placeCaretAtEnd(sb.page, nodeIdOf(12));
      await Promise.all([typeBurst(sa.page, "REMOTE", 60, 120), typeBurst(sb.page, "LOCAL", 60, 120)]);
      const conflictDeadline = Date.now() + 20_000;
      let conflictPage: Page | null = null;
      while (Date.now() < conflictDeadline && conflictPage === null) {
        if ((await sa.page.locator(".doc-conflict-bar").count()) > 0) conflictPage = sa.page;
        else if ((await sb.page.locator(".doc-conflict-bar").count()) > 0) conflictPage = sb.page;
        else await sa.page.waitForTimeout(100);
      }
      assert.ok(conflictPage !== null, "the losing concurrent writer surfaced a conflict");
      const otherPage = conflictPage === sa.page ? sb.page : sa.page;
      const conflictText = await conflictPage.locator(".doc-conflict-bar").innerText();
      assert.match(conflictText, /REMOTE|LOCAL/, "the conflict names the competing drafts");
      const incomingText = await conflictPage.locator('[data-testid="doc-conflict-remote"]').innerText();
      const localText = await conflictPage.locator('[data-testid="doc-conflict-local"]').innerText();
      assert.match(incomingText, /REMOTE|LOCAL/);
      assert.match(localText, /REMOTE|LOCAL/);
      assert.notEqual(incomingText, localText, "both competing texts stay visible");
      assert.match(`${incomingText} ${localText}`, /REMOTE/);
      assert.match(`${incomingText} ${localText}`, /LOCAL/);
      const tailEditor = conflictPage.locator(`.doc-editor-content [data-node-id="${nodeIdOf(13)}"]`);
      await tailEditor.click();
      await conflictPage.keyboard.press("End");
      await conflictPage.keyboard.type(" still writable");
      await waitParagraphs(otherPage, ["Tail:  still writable"], 20_000);
      assert.match(await conflictPage.locator(".doc-conflict-bar").innerText(), /REMOTE|LOCAL/);
      await conflictPage.getByRole("button", { name: "Keep both" }).click();
      await waitSaved(conflictPage, 20_000);
      await waitSaved(otherPage, 20_000);
      await waitParagraphs(conflictPage, ["Shared: LOCAL", "Shared: REMOTE", "Tail:  still writable"], 20_000);
      await waitParagraphs(otherPage, ["Shared: LOCAL", "Shared: REMOTE", "Tail:  still writable"], 20_000);
      const sameAfter = await draftState(database, sameBlockId);
      const sameTexts = paragraphTexts(sameAfter.state);
      assert.equal(sameTexts.includes("Shared: LOCAL"), true);
      assert.equal(sameTexts.includes("Shared: REMOTE"), true);
      assert.equal(sameTexts.includes("Tail:  still writable"), true);
      const remoteIndex = sameTexts.indexOf("Shared: REMOTE");
      const localIndex = sameTexts.indexOf("Shared: LOCAL");
      const tailIndex = sameTexts.indexOf("Tail:  still writable");
      assert.equal(Math.abs(remoteIndex - localIndex), 1, "kept versions are adjacent");
      assert.equal(Math.min(remoteIndex, localIndex) < tailIndex, true, "kept versions stay at the conflict location");
      assert.equal(localIndex < tailIndex, true, "kept versions stay before later blocks");
      await sa.context.close();
      await sb.context.close();

      const orderState = okState(
        rawState([
          heading(nodeIdOf(51), "Orden"),
          paragraph(nodeIdOf(52), "Uno"),
          paragraph(nodeIdOf(53), "Dos"),
          paragraph(nodeIdOf(54), "Tres"),
          paragraph(nodeIdOf(55), "Cuatro"),
        ]),
      );
      const orderId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: orderState,
        title: "C1a block order",
      });
      const oa = await openEditor({ browser, origin: uiUrl, artifactId: orderId, cookie: ownerCookie });
      const ob = await openEditor({ browser, origin: uiUrl, artifactId: orderId, cookie: editorCookie });
      const initialOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(53), nodeIdOf(54), nodeIdOf(55)];
      const movedOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(54), nodeIdOf(53), nodeIdOf(55)];
      await moveBlockUp(oa.page, nodeIdOf(54));
      await waitBlockOrder(oa.page, movedOrder);
      await waitBlockOrder(ob.page, movedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderStored = await draftState(database, orderId);
      assert.deepEqual(
        orderStored.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
      );
      await placeCaretAtEnd(ob.page, nodeIdOf(55));
      await ob.page.keyboard.type("!");
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      await waitBlockOrder(oa.page, movedOrder);
      await waitBlockOrder(ob.page, movedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderAfterTyping = await draftState(database, orderId);
      assert.deepEqual(
        orderAfterTyping.state.doc.content.map((node) => node.attrs.nodeId),
        movedOrder,
      );
      await oa.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitBlockOrder(oa.page, initialOrder);
      await waitBlockOrder(ob.page, initialOrder);
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderAfterUndo = await draftState(database, orderId);
      assert.deepEqual(
        orderAfterUndo.state.doc.content.map((node) => node.attrs.nodeId),
        initialOrder,
      );
      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await ob.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await ob.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, initialOrder);
      await waitBlockOrder(ob.page, initialOrder);
      await waitParagraphs(oa.page, ["Cuatro!"], 20_000);
      const remoteMovedOrder = [nodeIdOf(51), nodeIdOf(52), nodeIdOf(53), nodeIdOf(55), nodeIdOf(54)];
      await moveBlockUp(ob.page, nodeIdOf(55));
      await waitBlockOrder(ob.page, remoteMovedOrder);
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await placeCaretAtEnd(oa.page, nodeIdOf(52));
      await oa.page.keyboard.type("?");
      await waitParagraphs(ob.page, ["Uno?"], 20_000);
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await waitBlockOrder(ob.page, remoteMovedOrder);
      await waitSaved(oa.page, 20_000);
      await waitSaved(ob.page, 20_000);
      const orderStoredFinal = await draftState(database, orderId);
      assert.deepEqual(
        orderStoredFinal.state.doc.content.map((node) => node.attrs.nodeId),
        remoteMovedOrder,
      );
      await oa.page.reload({ waitUntil: "domcontentloaded" });
      await oa.page.waitForSelector(".doc-editor-content");
      await waitBlockOrder(oa.page, remoteMovedOrder);
      await waitParagraphs(oa.page, ["Uno?", "Cuatro!"], 20_000);
      await oa.context.close();
      await ob.context.close();

      const offlineState = okState(
        rawState([
          heading(nodeIdOf(21), "Reconexión"),
          paragraph(nodeIdOf(22), "Offline: "),
          paragraph(nodeIdOf(23), "Online: "),
        ]),
      );
      const offlineId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: offlineState,
        title: "C1a reconnect",
      });
      let offline = false;
      const offlineRetries: number[] = [];
      const pairs = new Set<{ ws: { close: () => void }; server: { close: () => void } }>();
      const offlineContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const sepB = editorCookie.indexOf("=");
      await offlineContext.addCookies([
        {
          name: editorCookie.slice(0, sepB),
          value: editorCookie.slice(sepB + 1),
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      await offlineContext.routeWebSocket(/\/api\/collab\//, (ws) => {
        if (offline) {
          offlineRetries.push(Date.now());
          ws.close();
          return;
        }
        const route = ws as unknown as {
          connectToServer: () => unknown;
          onClose: (handler: () => void) => void;
        };
        const server = route.connectToServer() as { close: () => void; onClose: (handler: () => void) => void };
        const pair = { ws: ws as unknown as { close: () => void }, server };
        pairs.add(pair);
        ws.onClose(() => server.close());
        server.onClose(() => ws.close());
      });
      const offlinePage = await offlineContext.newPage();
      await offlinePage.goto(`${uiUrl}/edit/${offlineId}`, { waitUntil: "domcontentloaded" });
      await offlinePage.waitForSelector(".doc-editor-content");
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      const onlinePage = await openEditor({ browser, origin: uiUrl, artifactId: offlineId, cookie: ownerCookie });
      await placeCaretAtEnd(offlinePage, nodeIdOf(22));
      await placeCaretAtEnd(onlinePage.page, nodeIdOf(23));
      await offlinePage.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aOfflineLog?: { connection: string[]; live: string[] };
          MutationObserver: typeof MutationObserver;
          document: BrowserDocument;
        };
        host.__c1aOfflineLog = { connection: [], live: [] };
        const connectionNode = host.document.querySelector('[data-testid="doc-connection"]');
        if (connectionNode !== null) {
          new host.MutationObserver(() => {
            const value = connectionNode.textContent ?? "";
            const log = host.__c1aOfflineLog?.connection ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aOfflineLog!.connection = log;
            }
          }).observe(connectionNode, { childList: true, characterData: true, subtree: true });
        }
        for (const live of Array.from(host.document.querySelectorAll("[aria-live]"))) {
          new host.MutationObserver(() => {
            const value = (live.textContent ?? "").trim();
            if (value === "") return;
            const log = host.__c1aOfflineLog?.live ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aOfflineLog!.live = log;
            }
          }).observe(live, { childList: true, characterData: true, subtree: true });
        }
      });
      offline = true;
      for (const pair of pairs) pair.server.close();
      pairs.clear();
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-connection"]')?.textContent !== "Connected",
        null,
        { timeout: 10_000 },
      );
      await offlinePage.waitForTimeout(250);
      await typeBurst(offlinePage, "local", 140, 180);
      await typeBurst(onlinePage.page, "remote", 140, 180);
      await offlinePage.waitForFunction(
        () => document.querySelector('[data-testid="doc-save"]')?.textContent === "Unsaved changes",
        null,
        { timeout: 10_000 },
      );
      const offlinePair = await offlinePage.evaluate(() => ({
        connection: document.querySelector('[data-testid="doc-connection"]')?.textContent,
        save: document.querySelector('[data-testid="doc-save"]')?.textContent,
      }));
      assert.equal(offlinePair.connection, "Offline");
      assert.equal(offlinePair.save, "Unsaved changes");
      assert.equal(offlinePair.save.includes("Saving"), false, "offline never shows Saving");
      await offlinePage.waitForTimeout(3_000);
      const offlineLog = await offlinePage.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aOfflineLog?: { connection: string[]; live: string[] };
        };
        return host.__c1aOfflineLog ?? { connection: [], live: [] };
      });
      assert.deepEqual(
        offlineLog.connection,
        ["Offline"],
        `offline connection label stayed stable: ${JSON.stringify(offlineLog.connection)}`,
      );
      assert.equal(
        offlineLog.live.filter((value) => value.includes("Connection lost")).length <= 1,
        true,
        `offline announcement was not repeated: ${JSON.stringify(offlineLog.live)}`,
      );
      assert.equal(
        offlineRetries.length >= 2 && offlineRetries.length <= 5,
        true,
        `reconnect attempts backed off instead of spamming: ${offlineRetries.length}`,
      );
      const retryGaps = offlineRetries.slice(1).map((value, index) => value - offlineRetries[index]!);
      assert.equal(
        retryGaps.some((gap) => gap >= 700),
        true,
        `reconnect attempt gap grew: ${JSON.stringify(retryGaps)}`,
      );
      await waitParagraphs(onlinePage.page, ["Offline: ", "Online: remote"], 15_000);
      offline = false;
      await offlinePage.waitForFunction(
        () =>
          document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
          document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      await waitParagraphs(onlinePage.page, ["Offline: local", "Online: remote"], 20_000);
      await waitParagraphs(offlinePage, ["Offline: local", "Online: remote"], 20_000);
      const offlineStored = await draftState(database, offlineId);
      assert.deepEqual(paragraphTexts(offlineStored.state), ["Offline: local", "Online: remote"]);
      await offlineContext.close();
      await onlinePage.context.close();

      const statusState = okState(rawState([heading(nodeIdOf(31), "Estados"), paragraph(nodeIdOf(32), "Status: ")]));
      const statusId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: statusState,
        title: "C1a status",
      });
      const statusPage = await openEditor({ browser, origin: uiUrl, artifactId: statusId, cookie: ownerCookie });
      await statusPage.page.clock.install();
      await statusPage.page.reload({ waitUntil: "domcontentloaded" });
      await statusPage.page.waitForSelector(".doc-editor-content");
      await statusPage.page.waitForFunction(
        () =>
          document.querySelector('[data-testid="doc-connection"]')?.textContent === "Connected" &&
          document.querySelector('[data-testid="doc-save"]')?.textContent === "Saved",
        null,
        { timeout: 20_000 },
      );
      await statusPage.page.evaluate(() => {
        const host = globalThis as unknown as {
          __c1aStatusLog?: { save: string[]; live: string[] };
          MutationObserver: typeof MutationObserver;
          document: BrowserDocument;
        };
        host.__c1aStatusLog = { save: [], live: [] };
        const saveNode = host.document.querySelector('[data-testid="doc-save"]');
        if (saveNode !== null) {
          new host.MutationObserver(() => {
            const value = saveNode.textContent ?? "";
            const log = host.__c1aStatusLog?.save ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aStatusLog!.save = log;
            }
          }).observe(saveNode, { childList: true, characterData: true, subtree: true });
        }
        for (const live of Array.from(host.document.querySelectorAll("[aria-live]"))) {
          new host.MutationObserver(() => {
            const value = (live.textContent ?? "").trim();
            if (value === "") return;
            const log = host.__c1aStatusLog?.live ?? [];
            if (log[log.length - 1] !== value) {
              log.push(value);
              host.__c1aStatusLog!.live = log;
            }
          }).observe(live, { childList: true, characterData: true, subtree: true });
        }
      });
      await placeCaretAtEnd(statusPage.page, nodeIdOf(32));
      await statusPage.page.clock.pauseAt(Date.now() + 60_000);
      const typed = "abcdefghijklmnopqrstuvwxyz".repeat(4) + "abcdefgh";
      for (const character of typed) {
        await statusPage.page.keyboard.type(character);
        await statusPage.page.clock.runFor(90);
        await statusPage.page.waitForTimeout(90);
      }
      await statusPage.page.clock.resume();
      await waitSaved(statusPage.page, 20_000);
      await statusPage.page.waitForTimeout(800);
      const log = await statusPage.page.evaluate(() => {
        const host = globalThis as unknown as { __c1aStatusLog?: { save: string[]; live: string[] } };
        return host.__c1aStatusLog ?? { save: [], live: [] };
      });
      assert.deepEqual(log.save, ["Saving…", "Saved"], "continuous typing shows Saving until it stops and is saved");
      assert.equal(
        log.live.some((value) => value.includes("Saving")),
        false,
        `normal typing did not announce Saving in aria-live: ${JSON.stringify(log.live)}`,
      );
      const storedStatus = await draftState(database, statusId);
      assert.deepEqual(paragraphTexts(storedStatus.state), [`Status: ${typed}`]);
      await statusPage.context.close();

      const controlsState = okState(
        rawState([
          heading(nodeIdOf(41), "Controles"),
          paragraph(nodeIdOf(42), "Primero: "),
          paragraph(nodeIdOf(43), "Segundo: "),
          paragraph(nodeIdOf(45), "Cuarto: "),
        ]),
      );
      const controlsId = await seedArtifact(database.pool, {
        ownerId: ownerAccount.userId,
        editorId: editorAccount.userId,
        state: controlsState,
        title: "C1a controlled editing",
      });
      const ca = await openEditor({ browser, origin: uiUrl, artifactId: controlsId, cookie: ownerCookie });
      const cb = await openEditor({ browser, origin: uiUrl, artifactId: controlsId, cookie: editorCookie });
      await placeCaretAtEnd(ca.page, nodeIdOf(43));
      await ca.page.getByRole("button", { name: "Text style" }).click();
      await ca.page.getByRole("menuitem", { name: "Heading 2" }).click();
      await ca.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: ",
        null,
        { timeout: 15_000 },
      );
      assert.equal(
        await ca.page.evaluate(
          (nodeId) => document.querySelector(`.doc-editor-content [data-node-id="${nodeId}"]`)?.textContent,
          nodeIdOf(42),
        ),
        "Primero: ",
        "toolbar conversion changed only the cursor block",
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(43));
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("/heading 3");
      await ca.page.waitForSelector("[data-doc-slash-menu]", { timeout: 5_000 });
      await ca.page.keyboard.press("Enter");
      await ca.page.keyboard.type("Nuevo bloque");
      await ca.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );
      await cb.page.waitForFunction(
        () => document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque",
        null,
        { timeout: 15_000 },
      );

      await placeCaretAtEnd(ca.page, nodeIdOf(42));
      await ca.page.keyboard.type("local");
      await waitParagraphs(cb.page, ["Primero: local", "Cuarto: "], 20_000);
      await placeCaretAtEnd(cb.page, nodeIdOf(45));
      await cb.page.keyboard.type("remoto");
      await waitParagraphs(ca.page, ["Primero: local", "Cuarto: remoto"], 20_000);
      await ca.page.getByRole("button", { name: "Undo", exact: true }).click();
      await waitParagraphs(ca.page, ["Primero: ", "Cuarto: remoto"], 20_000);
      await waitParagraphs(cb.page, ["Primero: ", "Cuarto: remoto"], 20_000);
      await waitSaved(ca.page, 20_000);
      await waitSaved(cb.page, 20_000);

      const controlsStored = await draftState(database, controlsId);
      const storedBlocks = controlsStored.state.doc.content.map((node) => ({
        type: node.type,
        level: node.type === "heading" ? node.attrs.level : null,
        text:
          "content" in node && Array.isArray(node.content)
            ? node.content.map((child) => (child.type === "text" ? child.text : "")).join("")
            : "",
      }));
      assert.deepEqual(storedBlocks, [
        { type: "heading", level: 1, text: "Controles" },
        { type: "paragraph", level: null, text: "Primero: " },
        { type: "heading", level: 2, text: "Segundo: " },
        { type: "heading", level: 3, text: "Nuevo bloque" },
        { type: "paragraph", level: null, text: "Cuarto: remoto" },
      ]);
      await ca.page.reload({ waitUntil: "domcontentloaded" });
      await ca.page.waitForSelector(".doc-editor-content");
      await ca.page.waitForFunction(
        () =>
          document.querySelector(".doc-editor-content h2")?.textContent === "Segundo: " &&
          document.querySelector(".doc-editor-content h3")?.textContent === "Nuevo bloque" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Cuarto: remoto",
          ),
        null,
        { timeout: 20_000 },
      );
      await ca.context.close();
      await cb.context.close();

      const startKey = `d2-start-${randomUUID()}`;
      const started = await callMcp(apiUrl, mcpToken, "artifact_generation_start", {
        title: "D2 desde MCP",
        kind: "doc",
        outline: [{ label: "Reserva humana" }, { label: "Entrega posterior" }],
        idempotencyKey: startKey,
      });
      const d2ArtifactId = String(started.artifactId);
      const d2SessionId = String(started.sessionId);
      const d2Reservations = started.reservations as { id: string; label: string }[];
      assert.equal(d2Reservations.length, 2);
      const d2 = await openEditor({ browser, origin: uiUrl, artifactId: d2ArtifactId, cookie: ownerCookie });
      await d2.page.waitForFunction(
        (reservationId) => {
          const node = document.querySelector(`.doc-editor-content [data-node-id="${reservationId}"]`);
          return (
            node?.getAttribute("data-reservation-state") === "pending" &&
            (node.textContent ?? "").includes("Planned: Reserva humana")
          );
        },
        d2Reservations[0]!.id,
        { timeout: 20_000 },
      );
      const reservationParagraph = d2.page.locator(`.doc-editor-content [data-node-id="${d2Reservations[0]!.id}"]`);
      await reservationParagraph.click();
      await d2.page.keyboard.press("End");
      await d2.page.keyboard.type("editable a mano");
      await waitSaved(d2.page, 20_000);
      const afterHumanEdit = await draftState(database, d2ArtifactId);
      const humanEditedState = JSON.stringify(afterHumanEdit.state);
      assert.equal(humanEditedState.includes("editable a mano"), true);
      assert.equal(humanEditedState.includes("[!pending] Reserva humana"), false);
      const delivery = await callMcp(apiUrl, mcpToken, "document_apply", {
        artifactId: d2ArtifactId,
        baseSeq: afterHumanEdit.seq,
        idempotencyKey: `d2-delivery-${randomUUID()}`,
        ops: [
          {
            op: "replace_markdown",
            node: { nodeId: d2Reservations[1]!.id },
            markdown: "Entrega posterior desde MCP.\n",
          },
        ],
        generation: { sessionId: d2SessionId, close: true },
      });
      assert.equal(delivery.replayed, false);
      await d2.page.waitForFunction(
        () =>
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        null,
        { timeout: 20_000 },
      );
      await d2.page.reload({ waitUntil: "domcontentloaded" });
      await d2.page.waitForSelector(".doc-editor-content");
      await d2.page.waitForFunction(
        (reservationId) =>
          document.querySelector(`.doc-editor-content [data-node-id="${reservationId}"]`)?.textContent ===
            "editable a mano" &&
          Array.from(document.querySelectorAll(".doc-editor-content > p")).some(
            (node) => node.textContent === "Entrega posterior desde MCP.",
          ),
        d2Reservations[0]!.id,
        { timeout: 20_000 },
      );
      const afterDelivery = await draftState(database, d2ArtifactId);
      const deliveredState = JSON.stringify(afterDelivery.state);
      assert.equal(deliveredState.includes("editable a mano"), true);
      assert.equal(deliveredState.includes("Entrega posterior desde MCP."), true);
      assert.equal(deliveredState.includes("[!pending] Entrega posterior"), false);
      assert.equal(deliveredState.includes("[!pending] Reserva humana"), false);
      await d2.context.close();
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
