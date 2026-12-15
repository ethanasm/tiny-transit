import { defineConfig } from "@playwright/test";

const isCI = !!process.env.CI;

// Mobile tests against the dev server and the fixtures. No network beyond localhost.
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts", // not *.spec.ts, so the root `vitest run` does not pick it up
  timeout: 30_000,
  // Tests, not files, are the unit of work, so a long file (wide-map is a third of the run) is
  // split over the workers instead of held by one. Every test opens its own page.
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  reporter: isCI ? [["list"], ["html", { open: "never", outputFolder: "../playwright-report" }]] : [["list"]],
  outputDir: "../test-results",
  use: {
    baseURL: "http://localhost:5180",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    browserName: "chromium",
    // CI retries failures, so passing tests need no trace. Local runs have no retries.
    trace: isCI ? "on-all-retries" : "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npx vite --port 5180 --strictPort --bypass-lock",
    cwd: import.meta.dirname,
    url: "http://localhost:5180",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
