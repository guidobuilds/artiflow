import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => {
  const file = new URL(path, import.meta.url);
  assert.ok(existsSync(file), `missing ${path}: T3 has not created it yet`);
  return readFileSync(file, "utf8");
};
const RESET = "../apps/dashboard/src/auth/ResetPage.tsx";
const ROUTER = "../apps/dashboard/src/router.tsx";
const CLIENT = "../apps/dashboard/src/lib/auth-client.ts";
const SCREEN = "../apps/dashboard/src/auth/AuthScreen.tsx";

test("the reset page is routed from /reset-password and its fragment, before the 404 fallback", () => {
  const router = read(ROUTER);
  assert.match(router, /from "\.\/auth\/ResetPage\.tsx"/);
  assert.match(router, /path: "\/reset-password"/);
  assert.match(router, /hash=\{fragmentOf\(location\.hash\)\}/);
  assert.match(router, /component: ResetRoute/, "the reset page keeps its own route");
  assert.match(router, /notFoundComponent: NotFoundPage/, "unknown paths still render the not-found page");
  assert.match(router, /path: "\/register"/);
  assert.match(router, /from "\.\/auth\/RegisterPage\.tsx"/);
});

test("the reset page reads the fragment token once and previews it before showing the form", () => {
  const page = read(RESET);
  assert.match(page, /window\.location\.hash/);
  assert.match(page, /tokenFromFragment\(/);
  assert.match(page, /previewPasswordReset\(/);
  assert.match(page, /"checking"/);
  assert.match(page, /"ready"/);
  assert.match(page, /"refused"/);
  assert.match(page, /"done"/);
  assert.doesNotMatch(page, /\{43\}/);
  assert.doesNotMatch(page, /\?token=|searchParams\.get\("token"\)/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|document\.cookie|history\.(replace|push)State|console\./);
});

test("the account email is fixed and read-only, and both password fields are masked new-password fields", () => {
  const page = read(RESET);
  assert.match(page, /id="reset-email"/);
  assert.match(page, /\{state\.email\}/);
  assert.doesNotMatch(page, /type="email"|name="email"|htmlFor="reset-email"/);
  assert.doesNotMatch(page, /onChange=\{[^}]*email/);
  assert.doesNotMatch(page, /readOnly/);

  assert.equal((page.match(/type="password"/g) ?? []).length, 2, "password and confirmation are both masked");
  assert.equal((page.match(/autoComplete="new-password"/g) ?? []).length, 2);
  assert.match(page, /htmlFor="reset-password"/);
  assert.match(page, /htmlFor="reset-confirmation"/);

  const check = page.indexOf("resetPasswordError(values.password, values.confirmation)");
  const request = page.indexOf("completePasswordReset(");
  assert.ok(check > 0, "ResetPage must validate the pair with resetPasswordError");
  assert.ok(request > check, "the form validates before it sends anything");
  assert.equal((page.match(/completePasswordReset\(/g) ?? []).length, 1);

  assert.match(page, /password: "", confirmation: ""/);
});

test("a completed reset shows a confirmation with a sign-in link and never signs the person in", () => {
  const page = read(RESET);
  assert.match(page, /href="\/login"/);
  assert.match(page, /role="status"/);
  assert.match(page, /Password (?:updated|changed)/);
  assert.doesNotMatch(page, /signIn\(/, "the person signs in with the new password, never automatically");
  assert.doesNotMatch(page, /signUp\(/, "a reset never creates an account");
  assert.doesNotMatch(page, /window\.location\.assign/, "no navigation away from the confirmation");
});

test("a refused reset link shows one generic message for every reason and stops offering the form", () => {
  const page = read(RESET);
  assert.match(page, /RESET_REFUSED/);
  assert.match(page, /role="alert"/);
  assert.doesNotMatch(page, /INVALID_RESET|PASSWORD_INVALID|"expired"|"already_used"|"replaced"/);
  const refused = page.indexOf('state.kind === "refused"');
  assert.ok(refused > 0, "the refused state has its own render branch");
});

test("the reset page renders in the bare shell as one centered column", () => {
  const page = read(RESET);
  assert.match(page, /import \{ BareShell \} from "@\/components\/app\/app-shell\.tsx"/);
  assert.match(page, /<BareShell>/);
  assert.match(page, /place-items-center/);
  assert.match(page, /max-w-\[380px\]/);
  assert.doesNotMatch(page, /my-auto/);
  assert.doesNotMatch(page, /Logo/, "the shared shell header owns the logo");
  assert.equal((page.match(/<h1/g) ?? []).length, 1, "the shared layout owns the only heading");
});

test("the invitation and login surfaces keep their source and the reset client is additive", () => {
  const router = read(ROUTER);
  assert.match(router, /<RegisterPage hash=\{fragmentOf\(location\.hash\)\} \/>/);

  const screen = read(SCREEN);
  assert.match(screen, /invitation\.email/);
  assert.match(screen, /readOnly/);
  assert.match(screen, /invitation\.submit/);

  const client = read(CLIENT);
  assert.match(client, /export const INVITE_REFUSED/);
  assert.match(client, /export async function previewInvitation\(/);
  assert.match(client, /export async function completeInvitation\(/);
  assert.match(client, /export async function previewPasswordReset\(/);
  assert.match(client, /export async function completePasswordReset\(/);
  assert.equal((client.match(/export function tokenFromFragment\(/g) ?? []).length, 1);
});
