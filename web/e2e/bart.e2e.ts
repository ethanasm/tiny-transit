import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

type Hook = { __tinyTransit: { vehicleScreen(id: string): { x: number; y: number } | null } };

// The BART trains of the recorded snapshot, whichever they are in this recording.
const recorded = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8")) as { vehicles: { id: string; agency: string }[] };
const BART = recorded.vehicles.filter((v) => v.agency === "bart").map((v) => v.id);

// The page builds its tracks from the laid-out tunnels, which the unit tests of the fleet do not.
// When that went wrong (the tube mouth's seaward side came out as the landward one) it drew no BART.
test("the page draws BART trains on recorded real data", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  expect(BART.length).toBeGreaterThan(0);
  await page.goto("/?fixture=1&from=civic-center");
  await expect(page.getByRole("button", { name: /^Where to\?/ })).toBeVisible();
  await page.waitForFunction(() => (window as unknown as Partial<Hook>).__tinyTransit);
  await expect
    .poll(() => page.evaluate((ids) => ids.filter((id) => (window as unknown as Hook).__tinyTransit.vehicleScreen(id)).length, BART), { timeout: 10_000 })
    .toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
