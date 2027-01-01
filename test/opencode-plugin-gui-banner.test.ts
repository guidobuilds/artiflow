import assert from "node:assert/strict";
import test from "node:test";
import { bannerFor, type BannerInput } from "../plugins/opencode/src/gui-banner.ts";

const quiet: BannerInput = {
  consent: "idle",
  consentError: "",
  phase: "ready",
  message: "",
};
const primary = (buttons: readonly { primary: boolean }[]) => buttons.filter((button) => button.primary);
const secondary = (buttons: readonly { primary: boolean }[]) => buttons.filter((button) => !button.primary);

test("a pending consent renders one busy waiting banner with a Cancel action", () => {
  const banner = bannerFor({ ...quiet, consent: "pending", phase: "login" });
  assert.deepEqual(banner, {
    text: "Waiting for consent in your browser…",
    role: "status",
    busy: true,
    buttons: [{ label: "Cancel", action: "cancel", primary: false }],
  });
  assert.equal(secondary(banner?.buttons ?? []).length, 1);
});

test("a consent error and login ask for sign-in with a secondary Open in browser", () => {
  const failed = bannerFor({
    ...quiet,
    consent: "error",
    consentError: "Artiflow sign-in failed: denied",
    phase: "login",
  });
  const login = bannerFor({ ...quiet, phase: "login" });
  assert.deepEqual(failed, {
    text: "Artiflow sign-in failed: denied",
    role: "alert",
    busy: false,
    buttons: [
      { label: "Sign in to Artiflow", action: "sign-in", primary: true },
      { label: "Open in browser", action: "open", primary: false },
    ],
  });
  assert.deepEqual(login, {
    text: "Sign in to Artiflow to view this artifact.",
    role: "status",
    busy: false,
    buttons: [
      { label: "Sign in to Artiflow", action: "sign-in", primary: true },
      { label: "Open in browser", action: "open", primary: false },
    ],
  });
});

test("missing, denied and error each carry one primary recovery and Open in browser", () => {
  const cases: { input: BannerInput; text: string; label: string }[] = [
    {
      input: { ...quiet, phase: "missing" },
      text: "This artifact does not exist (or was deleted) on the instance.",
      label: "Reload artifact",
    },
    {
      input: { ...quiet, phase: "denied" },
      text: "You do not have access to this artifact.",
      label: "Reload artifact",
    },
    {
      input: { ...quiet, phase: "error", message: "The viewer did not answer in time." },
      text: "The viewer did not answer in time.",
      label: "Reload artifact",
    },
  ];
  for (const entry of cases) {
    const banner = bannerFor(entry.input);
    assert.ok(banner);
    assert.equal(banner.text, entry.text);
    assert.equal(banner.role, "alert");
    assert.equal(primary(banner.buttons).length, 1);
    assert.deepEqual(primary(banner.buttons), [{ label: entry.label, action: "reload", primary: true }]);
    assert.deepEqual(secondary(banner.buttons), [{ label: "Open in browser", action: "open", primary: false }]);
  }
});

test("loading, pending and ready phases have no banner", () => {
  for (const phase of ["idle", "opening", "loading", "ready"] as const) {
    assert.equal(bannerFor({ ...quiet, phase }), undefined);
  }
});
