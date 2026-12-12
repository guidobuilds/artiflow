import { test as base, expect, type Page } from "@playwright/test";

export { expect };

const ids: Record<string, string> = {};
for (const entry of Object.entries(process.env)) {
  const match = /^ARTIFLOW_E2E_(.+)$/.exec(entry[0] ?? "");
  if (match && entry[1] !== undefined) ids[match[1].toLowerCase().replaceAll("_", " ")] = entry[1];
}

export function artifactOf(title: string): string {
  const id = ids[title.toLowerCase()];
  if (id === undefined) throw new Error(`no seeded artifact titled ${title} in the environment`);
  return id;
}

export const OWNER = {
  email: "e2e-owner@example.test",
  password: "E2e-owner-password-1",
};

const API_ORIGIN = process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787";
const ORIGIN = process.env.ARTIFLOW_PUBLIC_ORIGIN ?? "http://127.0.0.1:4173";

export async function signIn(): Promise<string> {
  const response = await fetch(`${API_ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(OWNER),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`the e2e owner cannot sign in: ${response.status}`);
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .find((value) => value.includes("session_token"));
  if (cookie === undefined) throw new Error("sign-in answered no session cookie");
  return cookie.slice("artiflow.session_token=".length);
}

export const SESSION_COOKIE = "artiflow.session_token";

export async function readSession(page: Page): Promise<string | null> {
  const cookies = await page.context().cookies("http://127.0.0.1");
  return cookies.find((entry) => entry.name === SESSION_COOKIE)?.value ?? null;
}

export async function writeSession(page: Page, value: string): Promise<void> {
  await page.context().addCookies([
    {
      name: SESSION_COOKIE,
      value,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}

export const test = base.extend<{ ownerPage: Page }>({
  ownerPage: async ({ browser }, use) => {
    const value = await signIn();
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: SESSION_COOKIE,
        value,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    await use(page);
    await context.close();
  },
});
