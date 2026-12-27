import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.ARTIFLOW_E2E_PORT ?? 4173);
const API_ORIGIN = process.env.ARTIFLOW_API_ORIGIN ?? "http://127.0.0.1:8787";
const DIST = process.env.ARTIFLOW_E2E_DIST;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: process.env.CI === "true",
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [["line"], ["html", { open: "never", outputFolder: "../.runtime/e2e-report" }]] : "line",
  timeout: 20_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    ...devices["Desktop Chrome"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `vite preview --config vite.config.ts --host 127.0.0.1 --port ${PORT} --strictPort${DIST ? ` --outDir "${DIST}" --bypass-lock` : ""}`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI && !DIST,
    timeout: 30_000,
    cwd: ".",
    env: {
      ARTIFLOW_API_PROXY_TARGET: API_ORIGIN,
    },
  },
});
