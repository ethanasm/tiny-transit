import { defineConfig } from "@playwright/test";

// One phone smoke test against the dev server and the sample fixture. No network beyond localhost.
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts", // not *.spec.ts, so the root `vitest run` does not pick it up
  timeout: 30_000,
  reporter: [["list"]],
  outputDir: "../test-results",
  use: {
    baseURL: "http://localhost:5180",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    browserName: "chromium",
  },
  webServer: {
    command: "npx vite --port 5180 --strictPort --bypass-lock",
    cwd: import.meta.dirname,
    url: "http://localhost:5180",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
