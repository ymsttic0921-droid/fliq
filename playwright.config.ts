import { defineConfig } from "@playwright/test";

// BASE_URL set  -> run against a deployed URL (production-safe tests only)
// BASE_URL unset -> start the local dev server (with DEV_LOGIN + AI stub)
const baseURL = process.env.BASE_URL ?? "http://localhost:5174";

export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL,
    channel: "chrome", // uses the locally installed Google Chrome
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: "ja-JP",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: "npx vite --port 5174 --strictPort",
        url: "http://localhost:5174",
        reuseExistingServer: true,
        timeout: 120_000,
      },
});
