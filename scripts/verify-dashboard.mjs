#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

const ROOT = fs.realpathSync(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const VERIFY_DIR = path.join(ROOT, ".runtime", "verify");
const EVIDENCE_DIR = path.join(VERIFY_DIR, "evidence");
const DRIVER_FILE = path.join(VERIFY_DIR, "driver.json");
const PORTS_FILE = path.join(VERIFY_DIR, "ports.json");
const OAUTH_FILE = path.join(VERIFY_DIR, "oauth.json");
const DEV_LOG = path.join(VERIFY_DIR, "dev.log");
const PROFILE_DIR = path.join(VERIFY_DIR, "profile");
const ENV_FILE = path.join(ROOT, ".env.local");
const SEED_FILE = path.join(ROOT, ".runtime", "e2e-seed.json");
const CDP_PORT = Number(process.env.ARTIFLOW_VERIFY_CDP_PORT ?? 9333);
const SESSION_COOKIE = "artiflow.session_token";
const OWNER = { email: "e2e-owner@example.test", password: "E2e-owner-password-1" };
const DEFAULT_TIMEOUT = 10_000;
const PORT_CANDIDATES = [
  { ui: 5173, api: 8787 },
  { ui: 5273, api: 8887 },
  { ui: 5373, api: 8987 },
];

function parse(argv) {
  const flags = {};
  const rest = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) flags[key] = true;
      else {
        flags[key] = next;
        index += 1;
      }
    } else rest.push(arg);
  }
  return { flags, rest };
}

function parseEnvFile(text) {
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function ensureDirs() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function instances() {
  if (fs.existsSync(PORTS_FILE)) {
    const ports = readJson(PORTS_FILE);
    return {
      api: `http://127.0.0.1:${ports.api}`,
      ui: `http://127.0.0.1:${ports.ui}`,
      apiPort: ports.api,
      uiPort: ports.ui,
      pids: ports.pids ?? [],
    };
  }
  const apiPort = Number(new URL(process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787").port || 8787);
  const uiPort = Number(new URL(process.env.ARTIFLOW_VERIFY_ORIGIN ?? "http://127.0.0.1:5173").port || 5173);
  return {
    api: `http://127.0.0.1:${apiPort}`,
    ui: `http://127.0.0.1:${uiPort}`,
    apiPort,
    uiPort,
    pids: [],
  };
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function listenerCwd(port) {
  const pids = spawnSync("lsof", ["-nP", `-tiTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
  const pid = (pids.stdout ?? "").trim().split("\n")[0];
  if (pids.status !== 0 || pid === "") return null;
  const cwd = spawnSync("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { encoding: "utf8" });
  const line = (cwd.stdout ?? "").split("\n").find((entry) => entry.startsWith("n"));
  return line === undefined ? null : fs.realpathSync(line.slice(1));
}

async function fetchJson(url, timeout = 5000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

async function healthy(api, ui) {
  const health = await fetchJson(`${api}/api/health`).catch(() => null);
  if (health === null || health.status !== 200 || health.body?.status !== "ok") return false;
  const page = await fetchJson(ui).catch(() => null);
  return page !== null && page.status === 200;
}

async function doctor() {
  ensureDirs();
  const { api, ui, apiPort, uiPort, pids } = instances();
  const checks = [];
  const owned = pids.some(pidAlive);
  try {
    const health = await fetchJson(`${api}/api/health`);
    const ok = health.status === 200 && health.body?.status === "ok";
    checks.push({ name: "api", ok, detail: `${api}/api/health -> ${health.status} ${JSON.stringify(health.body)}` });
  } catch (error) {
    checks.push({ name: "api", ok: false, detail: `${api}/api/health unreachable: ${error.message}` });
  }
  try {
    const page = await fetchJson(ui);
    checks.push({ name: "ui", ok: page.status === 200, detail: `${ui} -> ${page.status}` });
  } catch (error) {
    checks.push({ name: "ui", ok: false, detail: `${ui} unreachable: ${error.message}` });
  }
  if (!owned) {
    for (const [label, port] of [
      ["api", apiPort],
      ["ui", uiPort],
    ]) {
      const cwd = listenerCwd(port);
      if (cwd === null) continue;
      const same = cwd === ROOT;
      checks.push({
        name: `owner-${label}`,
        ok: same,
        detail: same
          ? `port ${port} serves this checkout`
          : `port ${port} belongs to ${cwd}, not this checkout; run \`serve\` to pick free ports`,
      });
    }
  }
  const executable = chromium.executablePath();
  checks.push({
    name: "chromium",
    ok: fs.existsSync(executable),
    detail: fs.existsSync(executable) ? executable : "run `bunx playwright install chromium` in apps/dashboard",
  });
  checks.push({ name: "seed", ok: fs.existsSync(SEED_FILE), detail: SEED_FILE });
  if (fs.existsSync(DRIVER_FILE)) {
    const driver = readJson(DRIVER_FILE);
    checks.push({ name: "driver", ok: pidAlive(driver.pid), detail: `pid ${driver.pid}, port ${driver.port}` });
  } else {
    checks.push({ name: "driver", ok: false, detail: "no driver browser; run `up`" });
  }
  for (const check of checks) console.log(`${check.ok ? "ok  " : "fail"} ${check.name}: ${check.detail}`);
  const failed = checks.filter((check) => !check.ok && check.name !== "driver");
  if (failed.length > 0) process.exitCode = 1;
}

function spawnOwned(binary, args, env, label) {
  const log = fs.openSync(DEV_LOG, "a");
  const child = spawn(binary, args, { cwd: ROOT, env, detached: true, stdio: ["ignore", log, log] });
  child.unref();
  fs.closeSync(log);
  console.log(`${label} pid ${child.pid}`);
  return child.pid;
}

async function serve() {
  ensureDirs();
  if (!fs.existsSync(ENV_FILE)) throw new Error(`missing ${ENV_FILE}; run bun run setup:local first`);
  if (fs.existsSync(PORTS_FILE)) {
    const current = instances();
    if (current.pids.length > 0 && current.pids.every(pidAlive) && (await healthy(current.api, current.ui))) {
      console.log(`already serving ${current.ui} with api ${current.api}`);
      return;
    }
    fs.rmSync(PORTS_FILE, { force: true });
  }
  let chosen = null;
  for (const candidate of PORT_CANDIDATES) {
    if ((await portFree(candidate.ui)) && (await portFree(candidate.api))) {
      chosen = candidate;
      break;
    }
  }
  if (chosen === null) throw new Error("no free port pair for the dashboard and the API");
  const apiOrigin = `http://127.0.0.1:${chosen.api}`;
  const uiOrigin = `http://127.0.0.1:${chosen.ui}`;
  const fileEnv = parseEnvFile(fs.readFileSync(ENV_FILE, "utf8"));
  const apiEnv = {
    ...process.env,
    ...fileEnv,
    ARTIFLOW_API_HOST: "127.0.0.1",
    ARTIFLOW_API_PORT: String(chosen.api),
    ARTIFLOW_PUBLIC_ORIGIN: uiOrigin,
  };
  const apiPid = spawnOwned(process.execPath, ["--env-file", ENV_FILE, "apps/api/src/server.ts"], apiEnv, "api");
  const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  const uiPid = spawnOwned(
    process.execPath,
    [
      viteBin,
      "--config",
      "apps/dashboard/vite.config.ts",
      "--port",
      String(chosen.ui),
      "--strictPort",
      "--host",
      "127.0.0.1",
    ],
    { ...process.env, ...fileEnv, ARTIFLOW_API_PROXY_TARGET: apiOrigin },
    "ui",
  );
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await healthy(apiOrigin, uiOrigin)) {
      ready = true;
      break;
    }
    await sleep(500);
  }
  if (!ready) {
    process.kill(-apiPid, "SIGTERM");
    process.kill(-uiPid, "SIGTERM");
    throw new Error(`the instance did not become healthy; see ${DEV_LOG}`);
  }
  fs.writeFileSync(
    PORTS_FILE,
    `${JSON.stringify({ ui: chosen.ui, api: chosen.api, pids: [apiPid, uiPid] }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(VERIFY_DIR, "env.sh"),
    `export ARTIFLOW_API_ORIGIN=${apiOrigin}\nexport ARTIFLOW_PUBLIC_ORIGIN=${uiOrigin}\n`,
  );
  console.log(`serving ${uiOrigin} with api ${apiOrigin}; seed with: source .runtime/verify/env.sh`);
}

function stopGroup(pid, label) {
  if (!pidAlive(pid)) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    process.kill(pid, "SIGTERM");
  }
  console.log(`${label} stopped: pid ${pid}`);
}

async function down() {
  if (fs.existsSync(DRIVER_FILE)) {
    const driver = readJson(DRIVER_FILE);
    if (pidAlive(driver.pid)) process.kill(driver.pid, "SIGTERM");
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (!pidAlive(driver.pid)) break;
      await sleep(250);
    }
    if (pidAlive(driver.pid)) process.kill(driver.pid, "SIGKILL");
    fs.rmSync(DRIVER_FILE, { force: true });
    console.log(`driver stopped: pid ${driver.pid}`);
  }
  if (fs.existsSync(PORTS_FILE)) {
    const ports = readJson(PORTS_FILE);
    for (const pid of ports.pids ?? []) stopGroup(pid, "instance");
    fs.rmSync(PORTS_FILE, { force: true });
    fs.rmSync(path.join(VERIFY_DIR, "env.sh"), { force: true });
  }
}

async function cdpReady() {
  try {
    const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function up() {
  ensureDirs();
  if (fs.existsSync(DRIVER_FILE)) {
    const existing = readJson(DRIVER_FILE);
    if (pidAlive(existing.pid) && (await cdpReady())) {
      console.log(`driver already up: pid ${existing.pid}, port ${existing.port}`);
      return;
    }
    fs.rmSync(DRIVER_FILE, { force: true });
  }
  const executable = chromium.executablePath();
  if (!fs.existsSync(executable)) throw new Error(`chromium is not installed at ${executable}`);
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(
    executable,
    [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${PROFILE_DIR}`,
      "--headless=new",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--window-size=1440,900",
      "about:blank",
    ],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await cdpReady()) {
      fs.writeFileSync(DRIVER_FILE, `${JSON.stringify({ pid: child.pid, port: CDP_PORT }, null, 2)}\n`);
      console.log(`driver up: pid ${child.pid}, port ${CDP_PORT}, profile ${PROFILE_DIR}`);
      return;
    }
    await sleep(300);
  }
  throw new Error(`chromium did not open CDP on 127.0.0.1:${CDP_PORT}`);
}

async function connect() {
  if (!fs.existsSync(DRIVER_FILE)) throw new Error("no driver browser; run `up` first");
  const driver = readJson(DRIVER_FILE);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${driver.port}`);
  const context = browser.contexts()[0];
  if (context === undefined) throw new Error("the driver browser has no context");
  return { browser, context };
}

function pageOf(context) {
  const pages = context.pages();
  return pages[0] ?? context.newPage();
}

async function signInCookie(email, password) {
  const { api, ui } = instances();
  const response = await fetch(`${api}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ui },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`sign-in failed for ${email}: ${response.status}`);
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .find((value) => value.includes("session_token"));
  if (cookie === undefined) throw new Error("sign-in answered no session cookie");
  return cookie;
}

async function oauthClient(cookie, ui, api, resource) {
  const stored = fs.existsSync(OAUTH_FILE) ? readJson(OAUTH_FILE) : { ui, clients: {} };
  const clients = stored.ui === ui ? stored.clients : {};
  if (clients[resource] !== undefined) return clients[resource];
  const redirectUri = `${ui}/oauth/callback`;
  let client;
  if (resource === "api") {
    const response = await fetch(`${api}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ui },
      body: JSON.stringify({
        client_name: "Artiflow verification driver",
        redirect_uris: [redirectUri],
        application_type: "native",
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        resources: [`${ui}/api/v1`],
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`client registration answered ${response.status}`);
    const created = await response.json();
    client = { clientId: created.client_id, redirectUri, secret: null };
  } else {
    const response = await fetch(`${api}/api/auth/oauth2/create-client`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ui, cookie },
      body: JSON.stringify({
        redirect_uris: [redirectUri],
        client_name: "Artiflow verification driver",
        application_type: "native",
        token_endpoint_auth_method: "client_secret_basic",
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`create-client answered ${response.status}`);
    const created = await response.json();
    client = { clientId: created.client_id, clientSecret: created.client_secret, redirectUri };
  }
  fs.writeFileSync(OAUTH_FILE, `${JSON.stringify({ ui, clients: { ...clients, [resource]: client } }, null, 2)}\n`);
  return client;
}

async function accessToken(scope, resource = "api") {
  const { api, ui } = instances();
  const cookie = await signInCookie(OWNER.email, OWNER.password);
  const client = await oauthClient(cookie, ui, api, resource);
  const verifier = crypto.randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope,
    state: crypto.randomUUID(),
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: resource === "mcp" ? `${ui}/mcp` : `${ui}/api/v1`,
  });
  const authorize = await fetch(`${api}/api/auth/oauth2/authorize?${query}`, {
    headers: { cookie },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (!authorize.ok) throw new Error(`authorize answered ${authorize.status}`);
  let target = (await authorize.json()).url ?? "";
  if (target.startsWith("/consent?")) {
    const consent = await fetch(`${api}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ui, cookie },
      body: JSON.stringify({ accept: true, oauth_query: target.slice("/consent?".length) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!consent.ok) throw new Error(`consent answered ${consent.status}`);
    target = (await consent.json()).url ?? "";
  }
  const code = URL.parse(target)?.searchParams.get("code") ?? "";
  if (code === "") throw new Error(`authorization returned no code; target=${target || "(empty)"}`);
  const headers = { "content-type": "application/x-www-form-urlencoded" };
  if (typeof client.clientSecret === "string" && client.clientSecret.length > 0) {
    headers.authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString("base64")}`;
  }
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: client.redirectUri,
    code_verifier: verifier,
    resource: resource === "mcp" ? `${ui}/mcp` : `${ui}/api/v1`,
  });
  if (headers.authorization === undefined) form.set("client_id", client.clientId);
  const token = await fetch(`${api}/api/auth/oauth2/token`, {
    method: "POST",
    headers,
    body: form.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!token.ok) throw new Error(`token answered ${token.status}`);
  const issued = (await token.json()).access_token;
  if (typeof issued !== "string" || issued === "") throw new Error("token response carried no access token");
  return issued;
}

async function mcp(flags, rest) {
  const scope = typeof flags.scope === "string" ? flags.scope : "artifacts:read artifacts:write";
  const token = typeof flags.token === "string" ? flags.token : await accessToken(scope, "mcp");
  const { api } = instances();
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const client = new Client(
    { name: "artiflow-verify-driver", version: "0.1.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${api}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  try {
    if (rest[0] === "list") {
      const listed = await client.listTools();
      console.log(
        listed.tools
          .map((tool) => tool.name)
          .sort()
          .join("\n"),
      );
      return;
    }
    if (rest[0] === "skills") {
      const { SkillsClient } = await import("@modelcontextprotocol/client/ext/skills");
      const skills = new SkillsClient(client);
      const listed = (await skills.list()).skills;
      const wanted = rest[1];
      if (wanted === undefined) {
        console.log(listed.map((skill) => skill.uri).join("\n"));
        return;
      }
      const skill = listed.find((entry) => entry.frontmatter.name === wanted);
      if (skill === undefined) throw new Error(`the server lists no skill named ${wanted}`);
      console.log((await skills.read(skill)).text);
      return;
    }
    if (rest[0] === "call") {
      const name = rest[1];
      if (name === undefined) throw new Error("mcp call needs a tool name");
      const args = typeof flags.args === "string" ? JSON.parse(flags.args) : {};
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n");
      let rendered = text;
      try {
        rendered = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        rendered = text;
      }
      console.log(rendered);
      if (result.isError) process.exitCode = 1;
      return;
    }
    throw new Error("mcp needs `list`, `skills [name]` or `call <tool>`");
  } finally {
    await client.close();
  }
}

function observe(page) {
  const consoleErrors = [];
  const failed = [];
  const onConsole = (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  };
  const onFailed = (request) => {
    failed.push(`${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`.trim());
  };
  const onResponse = (response) => {
    if (response.status() >= 400) failed.push(`${response.status()} ${response.url()}`);
  };
  page.on("console", onConsole);
  page.on("requestfailed", onFailed);
  page.on("response", onResponse);
  return () => {
    page.off("console", onConsole);
    page.off("requestfailed", onFailed);
    page.off("response", onResponse);
    return { consoleErrors, failed };
  };
}

function locatorFor(page, flags, rest) {
  if (typeof flags.selector === "string") return page.locator(flags.selector);
  if (typeof flags.placeholder === "string") return page.getByPlaceholder(flags.placeholder);
  if (typeof flags.text === "string") return page.getByText(flags.text);
  if (typeof flags.role === "string") {
    const options = typeof flags.name === "string" ? { name: flags.name } : {};
    return page.getByRole(flags.role, options);
  }
  if (rest[0] !== undefined) return page.locator(rest[0]);
  throw new Error("need --selector, --placeholder, --text, --role or a selector argument");
}

async function report(page, detach, label) {
  const { consoleErrors, failed } = detach();
  const summary = { step: label, url: page.url(), title: await page.title(), consoleErrors, failed };
  console.log(JSON.stringify(summary, null, 2));
}

async function run(command, flags, rest) {
  ensureDirs();
  if (command === "doctor") return doctor();
  if (command === "serve") return serve();
  if (command === "up") return up();
  if (command === "down") return down();
  if (command === "id") {
    if (!fs.existsSync(SEED_FILE)) throw new Error(`no ${SEED_FILE}; seed the fixtures first`);
    const seed = readJson(SEED_FILE);
    const title = rest[0];
    const id = seed.artifacts?.[title];
    if (id === undefined) {
      throw new Error(`no seeded artifact titled ${title}; titles: ${Object.keys(seed.artifacts ?? {}).join(", ")}`);
    }
    console.log(id);
    return;
  }
  if (command === "evidence") {
    for (const entry of fs.readdirSync(EVIDENCE_DIR).sort()) console.log(path.join(EVIDENCE_DIR, entry));
    return;
  }
  const { ui } = instances();
  if (command === "token") {
    const scope = typeof flags.scope === "string" ? flags.scope : "artifacts:read artifacts:write";
    const resource = typeof flags.resource === "string" ? flags.resource : "api";
    console.log(await accessToken(scope, resource));
    return;
  }
  if (command === "mcp") return mcp(flags, rest);
  if (command === "login") {
    const email = typeof flags.email === "string" ? flags.email : OWNER.email;
    const password = typeof flags.password === "string" ? flags.password : OWNER.password;
    const cookie = await signInCookie(email, password);
    const { context } = await connect();
    await context.addCookies([
      {
        name: SESSION_COOKIE,
        value: cookie.slice(`${SESSION_COOKIE}=`.length),
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    console.log(`signed in as ${email} at ${ui}`);
    return;
  }
  const { context } = await connect();
  const page = pageOf(context);
  const timeout = Number(flags.timeout ?? DEFAULT_TIMEOUT);
  if (command === "goto" || command === "open") {
    const target = rest[0];
    if (target === undefined) throw new Error("goto needs a path or URL");
    const url = target.startsWith("http") ? target : `${ui}${target.startsWith("/") ? "" : "/"}${target}`;
    const detach = observe(page);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.max(timeout, 20_000) });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => undefined);
    await sleep(500);
    return report(page, detach, `goto ${url}`);
  }
  if (command === "shot") {
    const name = typeof flags.save === "string" ? flags.save : (rest[0] ?? `shot-${Date.now()}`);
    const file = path.join(EVIDENCE_DIR, name.endsWith(".png") ? name : `${name}.png`);
    await page.screenshot({ path: file, fullPage: flags.full === true });
    console.log(file);
    return;
  }
  if (command === "aria") {
    const snapshot = await page.locator("body").ariaSnapshot();
    const name = typeof flags.save === "string" ? flags.save : (rest[0] ?? `aria-${Date.now()}`);
    const file = path.join(EVIDENCE_DIR, name.endsWith(".aria.txt") ? name : `${name}.aria.txt`);
    fs.writeFileSync(file, snapshot.endsWith("\n") ? snapshot : `${snapshot}\n`);
    console.log(file);
    console.log(snapshot);
    return;
  }
  if (command === "status") {
    const cookies = await context.cookies(ui);
    console.log(
      JSON.stringify(
        { url: page.url(), title: await page.title(), signedIn: cookies.some((c) => c.name === SESSION_COOKIE) },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "click") {
    const detach = observe(page);
    await locatorFor(page, flags, rest)
      .first()
      .click({ timeout, force: flags.force === true });
    await sleep(400);
    return report(page, detach, `click ${flags.role ?? flags.selector ?? flags.placeholder ?? rest[0]}`);
  }
  if (command === "fill") {
    if (typeof flags.value !== "string") throw new Error("fill needs --value");
    const detach = observe(page);
    await locatorFor(page, flags, rest).first().fill(flags.value, { timeout });
    await sleep(300);
    return report(page, detach, `fill ${flags.role ?? flags.selector ?? flags.placeholder ?? rest[0]}`);
  }
  if (command === "type") {
    if (typeof flags.value !== "string") throw new Error("type needs --value");
    const detach = observe(page);
    await locatorFor(page, flags, rest).first().pressSequentially(flags.value, { timeout });
    await sleep(300);
    return report(page, detach, `type ${flags.role ?? flags.selector ?? flags.placeholder ?? rest[0]}`);
  }
  if (command === "select") {
    const needle = typeof flags.text === "string" ? flags.text : rest[0];
    if (needle === undefined) throw new Error("select needs --text");
    const rootSel = typeof flags.selector === "string" ? flags.selector : ".markdown-editor";
    const occurrence = Number(flags.occurrence ?? 1);
    const points = await page.evaluate(
      ({ rootSel, needle, occurrence }) => {
        const container = document.querySelector(rootSel);
        if (container === null) return { found: false, matches: 0 };
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        let node;
        let seen = 0;
        while ((node = walker.nextNode())) {
          const value = node.textContent ?? "";
          let from = 0;
          while (true) {
            const index = value.indexOf(needle, from);
            if (index < 0) break;
            seen += 1;
            if (seen === occurrence) {
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + needle.length);
              const rects = range.getClientRects();
              const first = rects[0] ?? range.getBoundingClientRect();
              const last = rects[rects.length - 1] ?? first;
              return {
                found: true,
                matches: seen,
                startX: first.left + 0.5,
                startY: first.top + first.height / 2,
                endX: last.right - 0.5,
                endY: last.top + last.height / 2,
              };
            }
            from = index + 1;
          }
        }
        return { found: false, matches: seen };
      },
      { rootSel, needle, occurrence },
    );
    if (!points.found) {
      throw new Error(
        `${points.matches} occurrence(s) of "${needle}" in ${rootSel}; occurrence ${occurrence} is out of range`,
      );
    }
    const detach = observe(page);
    await page.mouse.move(points.startX, points.startY);
    await page.mouse.down();
    await page.mouse.move(points.endX, points.endY, { steps: 8 });
    await page.mouse.up();
    await sleep(400);
    return report(page, detach, `select "${needle}" occurrence ${occurrence}`);
  }
  if (command === "drag") {
    const box = await locatorFor(page, flags, rest).first().boundingBox({ timeout });
    if (box === null) throw new Error("the drag target has no bounding box");
    const dx = Number(flags.dx ?? 0);
    const dy = Number(flags.dy ?? 0);
    const detach = observe(page);
    await page.mouse.move(box.x + box.width / 2, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 8 + dy, { steps: 8 });
    await page.mouse.up();
    await sleep(400);
    return report(page, detach, `drag dx=${dx} dy=${dy}`);
  }
  if (command === "press") {
    if (typeof flags.key !== "string") throw new Error("press needs --key");
    const detach = observe(page);
    await page.keyboard.press(flags.key);
    await sleep(400);
    return report(page, detach, `press ${flags.key}`);
  }
  if (command === "wait") {
    if (typeof flags.selector === "string") await page.locator(flags.selector).first().waitFor({ timeout });
    else if (typeof flags.text === "string") await page.getByText(flags.text).first().waitFor({ timeout });
    else if (typeof flags.role === "string") {
      const options = typeof flags.name === "string" ? { name: flags.name } : {};
      await page.getByRole(flags.role, options).first().waitFor({ timeout });
    } else throw new Error("wait needs --selector, --text or --role");
    console.log(`visible: ${flags.selector ?? flags.text ?? flags.role}`);
    return;
  }
  if (command === "text") {
    console.log(await locatorFor(page, flags, rest).first().innerText({ timeout }));
    return;
  }
  if (command === "eval") {
    if (typeof flags.expr !== "string") throw new Error("eval needs --expr");
    const value =
      typeof flags.frame === "string"
        ? await page.frameLocator(flags.frame).locator("body").evaluate(flags.expr)
        : await page.evaluate(flags.expr);
    console.log(JSON.stringify(value ?? null, null, 2));
    return;
  }
  throw new Error(`unknown command: ${command}`);
}

const { flags, rest } = parse(process.argv.slice(2));
const command = rest.shift();
if (command === undefined) {
  console.log(
    "usage: node scripts/verify-dashboard.mjs <doctor|serve|up|down|login|token|mcp|id|goto|shot|aria|status|click|fill|type|press|drag|select|wait|text|eval|evidence> [flags]",
  );
  process.exit(2);
}

try {
  await run(command, flags, rest);
  process.exit(process.exitCode ?? 0);
} catch (error) {
  console.error(`verify-dashboard: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
