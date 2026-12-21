import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import net, { type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { serve } from "@hono/node-server";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { escapeIdentifier, Pool } from "pg";
import { chromium, type Browser, type Locator } from "playwright-core";

import { createApiApp } from "../apps/api/src/app.ts";
import { createAuthHolder } from "../apps/api/src/auth-holder.ts";
import { loadConfig, type AppConfig } from "../apps/api/src/config.ts";
import { createDatabase, type Database } from "../apps/api/src/adapters/postgres/db/client.ts";
import {
  commentNotificationDrafts,
  recordDocV2Notifications,
  shareNotificationDrafts,
} from "../apps/api/src/domain/notifications/notifications.ts";
import { memoryStore } from "./helpers/storage-fakes.ts";
import { seedTrustedAccount, signInTrustedAccount, type TrustedAccount } from "./helpers/trusted-accounts.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DRIZZLE = fileURLToPath(new URL("../drizzle", import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const READY = Boolean(DATABASE_URL && process.env.ARTIFLOW_AUTH_SECRET);
const SKIP = READY ? false : "DATABASE_URL or ARTIFLOW_AUTH_SECRET missing; run with --env-file=.env.local";
const NO_BROWSER = existsSync(chromium.executablePath()) ? false : "Playwright Chromium not installed";
const SKIP_BROWSER = SKIP || NO_BROWSER;

type Harness = { apiUrl: string; uiUrl: string; database: Database; stop: () => Promise<void> };

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address !== null && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

const waitForHttp = async (url: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await fetch(url, { signal: AbortSignal.timeout(2000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
};

const startHarness = async (): Promise<Harness> => {
  const apiPort = await freePort();
  const uiPort = await freePort();
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const uiUrl = `http://127.0.0.1:${uiPort}`;
  const baseConfig = loadConfig(process.env);
  const config: AppConfig = {
    ...baseConfig,
    apiHost: "127.0.0.1",
    apiPort,
    publicOrigin: uiUrl,
    internalOrigin: apiUrl,
    docV2NewDocs: true,
  };
  const workspace = memoryStore();
  let server: ReturnType<typeof serve> | null = null;
  let vite: ChildProcess | null = null;
  let admin: Pool | null = null;
  let databaseName = "";
  const sockets = new Set<Socket>();
  const rawUrl = new URL(DATABASE_URL);
  admin = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 });
  databaseName = `artiflow_d6_browser_${randomUUID().replaceAll("-", "")}`;
  await admin.query("SELECT 1");
  await admin.query("CREATE DATABASE " + escapeIdentifier(databaseName));
  const databaseUrl = new URL(rawUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  const database = createDatabase(databaseUrl.toString());
  try {
    await migrate(drizzle(database.pool), { migrationsFolder: DRIZZLE });
    const holder = createAuthHolder({ config, database });
    const app = createApiApp({ config, database, store: workspace.store, auth: holder });
    server = await new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const started = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: apiPort }, () => resolve(started));
      started.once("error", reject);
      started.on("connection", (socket: Socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
    });
    const viteBin = `${ROOT}node_modules/vite/bin/vite.js`;
    vite = spawn(
      process.execPath,
      [
        viteBin,
        "--config",
        "apps/dashboard/vite.config.ts",
        "--port",
        String(uiPort),
        "--strictPort",
        "--host",
        "127.0.0.1",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, ARTIFLOW_API_PROXY_TARGET: apiUrl },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    await waitForHttp(`${uiUrl}/`);
    return {
      apiUrl,
      uiUrl,
      database,
      stop: async () => {
        await new Promise<void>((resolve) => {
          if (vite === null || vite.exitCode !== null) return resolve();
          vite.once("exit", () => resolve());
          vite.kill("SIGTERM");
          setTimeout(() => {
            vite?.kill("SIGKILL");
            resolve();
          }, 3000);
        });
        await new Promise<void>((resolve) => {
          if (server === null) return resolve();
          server.close(() => resolve());
          for (const socket of sockets) socket.destroy();
          sockets.clear();
        });
        await database.close().catch(() => undefined);
        await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
        await admin?.end().catch(() => undefined);
      },
    };
  } catch (error) {
    vite?.kill("SIGKILL");
    await database.close().catch(() => undefined);
    await admin?.query("DROP DATABASE IF EXISTS " + escapeIdentifier(databaseName)).catch(() => undefined);
    await admin?.end().catch(() => undefined);
    throw error;
  }
};

const signIn = (harness: Harness, account: TrustedAccount): Promise<string> =>
  signInTrustedAccount(harness.apiUrl, harness.uiUrl, { email: account.email, password: account.password });

const seedArtifact = async (pool: Pool, ownerId: string, title = "D6 Browser Doc"): Promise<string> => {
  const artifactId = randomUUID();
  await pool.query(`insert into artifacts ("id", "ownerId", "title", "kind") values ($1, $2, $3, 'markdown')`, [
    artifactId,
    ownerId,
    title,
  ]);
  return artifactId;
};

const hitTestOf = (locator: Locator) =>
  locator.evaluate((element) => {
    type Rect = { left: number; top: number; width: number; height: number };
    type HitElement = { tagName: string; textContent: string | null };
    const dom = globalThis as unknown as {
      document: { elementFromPoint(x: number, y: number): HitElement | null };
      innerWidth: number;
      innerHeight: number;
    };
    const target = element as unknown as { getBoundingClientRect(): Rect; contains(node: unknown): boolean };
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const hit = dom.document.elementFromPoint(x, y);
    return {
      x,
      y,
      hit: hit === (element as unknown) || (hit !== null && target.contains(hit)),
      hitTag: hit?.tagName ?? null,
      hitText: (hit?.textContent ?? "").trim().slice(0, 60),
      inViewport: x >= 0 && y >= 0 && x <= dom.innerWidth && y <= dom.innerHeight,
    };
  });

const openShell = async (
  browser: Browser,
  origin: string,
  cookie: string,
  viewport: { width: number; height: number } = { width: 1280, height: 900 },
) => {
  const context = await browser.newContext({ viewport });
  const separator = cookie.indexOf("=");
  await context.addCookies([{ name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: origin }]);
  const page = await context.newPage();
  await page.goto(`${origin}/`, { waitUntil: "domcontentloaded" });
  return { context, page };
};

test(
  "D6 browser flow: notifications group by intervention, mark read survives reload and revoked access disappears",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "D6 Browser Owner" });
      const ana = await seedTrustedAccount(harness.database, { name: "D6 Browser Ana" });
      const ownerCookie = await signIn(harness, owner);
      const anaCookie = await signIn(harness, ana);
      const artifactId = await seedArtifact(harness.database.pool, owner.userId);
      const rootId = randomUUID();
      const shareRow = await harness.database.pool.query<{ id: string }>(
        `insert into "artifactShares" ("artifactId", "sharedWithUserId", "grantedByUserId", "role") values ($1, $2, $3, 'editor') returning "id"`,
        [artifactId, ana.userId, owner.userId],
      );
      const shareId = shareRow.rows[0]?.id ?? randomUUID();
      await recordDocV2Notifications(
        harness.database.db,
        commentNotificationDrafts({
          artifactId,
          actorId: ana.userId,
          surface: "web",
          rootCommentId: rootId,
          commentId: rootId,
          mentionIds: [owner.userId],
          assigneeId: owner.userId,
        }),
      );
      const ownerShell = await openShell(browser, harness.uiUrl, ownerCookie);
      const anaShell = await openShell(browser, harness.uiUrl, anaCookie);
      try {
        const ownerButton = ownerShell.page.getByRole("button", { name: "Notifications", exact: true });
        await ownerButton.waitFor({ state: "visible", timeout: 30_000 });
        await ownerShell.page.locator('[data-unread-count="2"]').waitFor({ state: "visible", timeout: 10_000 });
        await ownerButton.click();
        const ownerPanel = ownerShell.page.getByRole("dialog", { name: "Notifications" });
        await ownerPanel.waitFor({ state: "visible", timeout: 10_000 });
        const ownerGroup = ownerPanel.locator(`[data-notification-group$="${rootId}"]`);
        await ownerGroup.waitFor({ state: "visible", timeout: 10_000 });
        const groupText = await ownerGroup.innerText();
        assert.match(groupText, /D6 Browser Doc/);
        assert.match(groupText, /D6 Browser Ana \(Web\)/);
        assert.match(groupText, /mentioned you/);
        assert.match(groupText, /assigned you/);
        assert.match(groupText, /2 events · 2 unread/);
        assert.equal(await ownerGroup.getAttribute("data-unread"), "true");

        await ownerPanel.getByRole("button", { name: "Mark all as read", exact: true }).click();
        await ownerShell.page.locator('[data-unread-count="0"]').waitFor({ state: "visible", timeout: 10_000 });
        await ownerGroup.getByText("2 events · Read", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(await ownerGroup.getAttribute("data-unread"), "false");

        await ownerShell.page.reload({ waitUntil: "domcontentloaded" });
        await ownerShell.page.getByRole("button", { name: "Notifications", exact: true }).click();
        const reloadedPanel = ownerShell.page.getByRole("dialog", { name: "Notifications" });
        await reloadedPanel.waitFor({ state: "visible", timeout: 10_000 });
        const reloadedGroup = reloadedPanel.locator(`[data-notification-group$="${rootId}"]`);
        await reloadedGroup.waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(await reloadedGroup.getAttribute("data-unread"), "false");
        assert.match(await reloadedGroup.innerText(), /Read/);
        assert.equal(await ownerShell.page.locator('[data-unread-count="0"]').count(), 1);

        await recordDocV2Notifications(
          harness.database.db,
          shareNotificationDrafts({
            artifactId,
            shareId: shareId,
            actorId: owner.userId,
            recipientId: ana.userId,
          }),
        );
        const anaShell2 = await openShell(browser, harness.uiUrl, anaCookie);
        try {
          const anaButton = anaShell2.page.getByRole("button", { name: "Notifications", exact: true });
          await anaButton.waitFor({ state: "visible", timeout: 30_000 });
          await anaShell2.page.locator('[data-unread-count="1"]').waitFor({ state: "visible", timeout: 10_000 });
          await anaButton.click();
          const anaPanel = anaShell2.page.getByRole("dialog", { name: "Notifications" });
          await anaPanel.waitFor({ state: "visible", timeout: 10_000 });
          const anaGroup = anaPanel.locator("[data-notification-group]").first();
          await anaGroup.waitFor({ state: "visible", timeout: 10_000 });
          assert.match(await anaGroup.innerText(), /D6 Browser Owner \(Web\)/);
          assert.match(await anaGroup.innerText(), /shared a document with you/);

          await harness.database.pool.query(
            `delete from "artifactShares" where "artifactId" = $1 and "sharedWithUserId" = $2`,
            [artifactId, ana.userId],
          );
          await anaShell2.page.reload({ waitUntil: "domcontentloaded" });
          await anaShell2.page.getByRole("button", { name: "Notifications", exact: true }).click();
          const emptyPanel = anaShell2.page.getByRole("dialog", { name: "Notifications" });
          await emptyPanel.waitFor({ state: "visible", timeout: 10_000 });
          await emptyPanel.getByText("No notifications yet.", { exact: true }).waitFor({
            state: "visible",
            timeout: 10_000,
          });
          assert.equal(await anaShell2.page.locator('[data-unread-count="0"]').count(), 1);
        } finally {
          await anaShell2.context.close();
        }
      } finally {
        await ownerShell.context.close();
        await anaShell.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);

test(
  "D6 browser regression: notification actions receive pointer events over the library at 1440x757 and on mobile",
  { skip: SKIP_BROWSER, timeout: 240_000 },
  async () => {
    const harness = await startHarness();
    const browser = await chromium.launch({ args: ["--remote-debugging-port=0"] });
    try {
      const owner = await seedTrustedAccount(harness.database, { name: "D6 Stacking Owner" });
      const ana = await seedTrustedAccount(harness.database, { name: "D6 Stacking Ana" });
      const ownerCookie = await signIn(harness, owner);
      const artifactId = await seedArtifact(harness.database.pool, owner.userId, "D6 Stacking Doc");
      for (let index = 0; index < 16; index += 1) {
        await seedArtifact(harness.database.pool, owner.userId, `D6 Stacking filler ${index + 1}`);
      }
      const recordMention = async (rootId: string) =>
        recordDocV2Notifications(
          harness.database.db,
          commentNotificationDrafts({
            artifactId,
            actorId: ana.userId,
            surface: "web",
            rootCommentId: rootId,
            commentId: rootId,
            mentionIds: [owner.userId],
            assigneeId: owner.userId,
          }),
        );
      await recordMention(randomUUID());

      const desktop = await openShell(browser, harness.uiUrl, ownerCookie, { width: 1440, height: 757 });
      try {
        const notifications = desktop.page.getByRole("button", { name: "Notifications", exact: true });
        await notifications.waitFor({ state: "visible", timeout: 30_000 });
        await desktop.page.locator('[data-unread-count="2"]').waitFor({ state: "visible", timeout: 10_000 });
        await notifications.click();
        const panel = desktop.page.getByRole("dialog", { name: "Notifications" });
        await panel.waitFor({ state: "visible", timeout: 10_000 });
        await panel.locator("[data-notification-group]").first().waitFor({ state: "visible", timeout: 10_000 });
        const markAll = panel.getByRole("button", { name: "Mark all as read", exact: true });
        const close = panel.getByRole("button", { name: "Close notifications", exact: true });
        const markHit = await hitTestOf(markAll);
        assert.equal(markHit.inViewport, true, JSON.stringify(markHit));
        assert.equal(markHit.hit, true, `Mark all as read is covered at 1440x757: ${JSON.stringify(markHit)}`);
        const closeHit = await hitTestOf(close);
        assert.equal(closeHit.inViewport, true, JSON.stringify(closeHit));
        assert.equal(closeHit.hit, true, `Close is covered at 1440x757: ${JSON.stringify(closeHit)}`);

        await desktop.page.mouse.click(markHit.x, markHit.y);
        await desktop.page.locator('[data-unread-count="0"]').waitFor({ state: "visible", timeout: 10_000 });
        await panel.getByText("2 events · Read", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });

        const closeAgainHit = await hitTestOf(close);
        assert.equal(closeAgainHit.hit, true, JSON.stringify(closeAgainHit));
        await desktop.page.mouse.click(closeAgainHit.x, closeAgainHit.y);
        await panel.waitFor({ state: "hidden", timeout: 10_000 });

        await notifications.click();
        await panel.waitFor({ state: "visible", timeout: 10_000 });
        await desktop.page.keyboard.press("Escape");
        await panel.waitFor({ state: "hidden", timeout: 10_000 });
      } finally {
        await desktop.context.close();
      }

      await recordMention(randomUUID());
      const mobile = await openShell(browser, harness.uiUrl, ownerCookie, { width: 390, height: 844 });
      try {
        const notifications = mobile.page.getByRole("button", { name: "Notifications", exact: true });
        await notifications.waitFor({ state: "visible", timeout: 30_000 });
        await mobile.page.locator('[data-unread-count="2"]').waitFor({ state: "visible", timeout: 10_000 });
        await notifications.click();
        const panel = mobile.page.getByRole("dialog", { name: "Notifications" });
        await panel.waitFor({ state: "visible", timeout: 10_000 });
        await panel.locator("[data-notification-group]").first().waitFor({ state: "visible", timeout: 10_000 });
        const markAll = panel.getByRole("button", { name: "Mark all as read", exact: true });
        const close = panel.getByRole("button", { name: "Close notifications", exact: true });
        const markHit = await hitTestOf(markAll);
        assert.equal(markHit.inViewport, true, JSON.stringify(markHit));
        assert.equal(markHit.hit, true, `Mark all as read is covered on mobile: ${JSON.stringify(markHit)}`);
        const closeHit = await hitTestOf(close);
        assert.equal(closeHit.inViewport, true, JSON.stringify(closeHit));
        assert.equal(closeHit.hit, true, `Close is covered on mobile: ${JSON.stringify(closeHit)}`);
        await mobile.page.mouse.click(markHit.x, markHit.y);
        await mobile.page.locator('[data-unread-count="0"]').waitFor({ state: "visible", timeout: 10_000 });
        await panel
          .locator("[data-notification-group]")
          .first()
          .getByText("2 events · Read", { exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        const closeAgainHit = await hitTestOf(close);
        assert.equal(closeAgainHit.hit, true, JSON.stringify(closeAgainHit));
        await mobile.page.mouse.click(closeAgainHit.x, closeAgainHit.y);
        await panel.waitFor({ state: "hidden", timeout: 10_000 });
      } finally {
        await mobile.context.close();
      }
    } finally {
      await browser.close();
      await harness.stop();
    }
  },
);
