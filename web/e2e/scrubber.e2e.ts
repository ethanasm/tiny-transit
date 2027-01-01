import type { Page } from "@playwright/test";
import { expect, test } from "./page.ts";
import { useLongMap } from "./long-map.ts";

// Most of these run on a stand-in long map of Market (Embarcadero to Van Ness) served in place of the
// manifest, with the shipped map's first tiles repeated, so they don't depend on the art's extent.

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

const valueNow = async (page: Page) => Number(await page.getByRole("slider").getAttribute("aria-valuenow"));

async function centreOf(page: Page, selector: string) {
  const b = (await page.locator(selector).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
}

test("the slider on the shipped map: shown, named, and dragging it moves the map", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const slider = page.getByRole("slider", { name: "Position along Market Street" });
  await expect(slider).toBeVisible();
  await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
  const before = await valueNow(page);
  const t = await centreOf(page, ".scrub-thumb");
  await page.mouse.move(t.x, t.y);
  await page.mouse.down();
  await page.mouse.move(t.x, t.y + 120, { steps: 6 });
  await page.mouse.up();
  expect(await valueNow(page)).toBeLessThan(before);
  expect(errors).toEqual([]);
});

test.describe("on a long map of Market", () => {
  test.beforeEach(async ({ page }) => {
    await useLongMap(page);
  });

  test("stays between the map controls and the sheet, clear of the credit, with labels that don't collide", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    await expect(page.locator(".row").first()).toBeVisible();
    const scrub = (await page.locator(".scrub").boundingBox())!;
    const float = (await page.locator(".float").boundingBox())!;
    const sheet = (await page.locator(".sheet").boundingBox())!;
    const credit = (await page.locator(".attrib").boundingBox())!;
    expect(scrub.y).toBeGreaterThan(float.y + float.height);
    expect(scrub.y + scrub.height).toBeLessThan(sheet.y);
    expect(scrub.y + scrub.height).toBeLessThanOrEqual(credit.y);
    expect(scrub.x + scrub.width).toBeLessThanOrEqual(390);
    expect(scrub.width).toBeGreaterThanOrEqual(44);

    // Labels are quiet until the slider is touched.
    const labels = page.locator(".scrub-label:not([hidden])");
    await expect(labels.first()).toHaveCSS("opacity", "0");
    const t = await centreOf(page, ".scrub-thumb");
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    await expect(labels.first()).toHaveCSS("opacity", "1");
    await page.mouse.up();
    const names = await labels.allTextContents();
    for (const n of ["Embarcadero", "Montgomery", "Powell", "Civic Center"]) expect(names).toContain(n);
    const boxes = await Promise.all((await labels.all()).map(async (l) => (await l.boundingBox())!));
    boxes.sort((a, b) => a.y - b.y);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height);
    for (const b of boxes) {
      expect(b.x).toBeGreaterThan(0);
      expect(b.y).toBeGreaterThan(float.y + float.height);
      expect(b.y + b.height).toBeLessThan(sheet.y);
    }
    expect(errors).toEqual([]);
  });

  test("drag keeps the thumb under the finger; a tap on the track goes there; a label jumps to its station", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    const slider = page.getByRole("slider");
    await expect(slider).toBeVisible();

    const t = await centreOf(page, ".scrub-thumb");
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    // The track runs to the map's bay edge, about 140 px below Powell on this map.
    await page.mouse.move(t.x, t.y + 80, { steps: 8 });
    await expect.poll(async () => Math.abs((await centreOf(page, ".scrub-thumb")).y - (t.y + 80))).toBeLessThan(2);
    await page.mouse.up();

    // A tap high on the track brings the thumb there at once.
    const scrub = (await page.locator(".scrub").boundingBox())!;
    await page.mouse.move(scrub.x + 22, scrub.y + 60);
    await page.mouse.down();
    await expect.poll(async () => Math.abs((await centreOf(page, ".scrub-thumb")).y - (scrub.y + 60))).toBeLessThan(2);

    // Measure while pressed. Only the two real pointer actions need to fit
    // within the label's brief linger after release, even on a busy runner.
    const target = await centreOf(page, '.scrub-label[data-station="montgomery"]');
    await page.mouse.up();
    await page.mouse.click(target.x, target.y);
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Montgomery");
    const tick = (await page.locator('.scrub-label[data-station="montgomery"]').boundingBox())!;
    await expect.poll(async () => Math.abs((await centreOf(page, ".scrub-thumb")).y - (tick.y + tick.height / 2))).toBeLessThan(2);
    expect(errors).toEqual([]);
  });

  test("using the slider stops following a vehicle", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    const live = page.locator('.row[data-status="live"]').first();
    await live.click();
    await page.getByRole("button", { name: "All options" }).click(); // back to the list, still following
    await expect(live).toContainText("Following");
    const t = await centreOf(page, ".scrub-thumb");
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    await page.mouse.move(t.x, t.y + 80, { steps: 4 });
    await page.mouse.up();
    await expect(live).not.toContainText("Following");
    // Nothing pulls the map back to the vehicle.
    const v = await valueNow(page);
    await page.waitForTimeout(800);
    expect(await valueNow(page)).toBe(v);
  });

  test("the bay end of the slider shows Embarcadero's board on the real data, not a stop past the map's edge", async ({ page }) => {
    // The Ferry Building's F stop is a place just past the bottom of this map, as it is on today's
    // art (16 m past), and nearer the bay end's middle than Embarcadero station.
    await page.goto("/?fixture=1&from=powell");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Powell");
    const slider = page.getByRole("slider");
    await slider.focus();
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Embarcadero");
    await expect(page.locator(".sheet h1")).toHaveText("Leaving Embarcadero");
  });

  test("the slider's keys step station to station, with a visible focus ring", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    const slider = page.getByRole("slider");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
    await slider.focus();
    // Home is the slider's minimum: the bottom of the track, where the map ends just past Embarcadero.
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Embarcadero");
    await expect(slider).toHaveAttribute("aria-valuenow", "0");
    // One step up from the map's edge is Embarcadero station itself, then the stations in turn.
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => valueNow(page)).toBeGreaterThan(0);
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Embarcadero");
    await page.waitForTimeout(700); // let the eased move land before the next step
    await page.keyboard.press("ArrowUp");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Montgomery");
    await page.keyboard.press("ArrowUp");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
    await page.keyboard.press("PageUp");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Civic Center");
    await page.keyboard.press("ArrowDown");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
    // The thumb ends up on Powell's tick.
    await expect
      .poll(async () => {
        const lab = (await page.locator('.scrub-label[data-station="powell"]').boundingBox())!;
        return Math.abs((await centreOf(page, ".scrub-thumb")).y - (lab.y + lab.height / 2));
      })
      .toBeLessThan(2);
    // Keyboard focus shows the ring.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(slider).toBeFocused();
    await expect(slider).toHaveCSS("outline-style", "solid");
  });

  test("arrow keys anywhere on the page glide along Market; Page and Shift+arrow jump between stations", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    const slider = page.getByRole("slider");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");

    // Held down: the map keeps moving down Market, and the thumb with it.
    const start = await valueNow(page);
    await page.keyboard.down("ArrowDown");
    // How far it gets in a given time depends on the machine's frames (one moves it 50 ms at most).
    await expect.poll(() => valueNow(page), { intervals: [50] }).toBeLessThan(start);
    const early = await valueNow(page);
    await expect.poll(() => valueNow(page), { intervals: [50] }).toBeLessThan(early);
    await page.keyboard.up("ArrowDown");
    await page.waitForTimeout(100); // the frame under way
    const held = await valueNow(page);
    await page.waitForTimeout(300);
    expect(await valueNow(page)).toBe(held); // stops when the key comes up

    await page.keyboard.press("Shift+ArrowUp");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
    await page.keyboard.press("PageUp");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Civic Center");
    await page.keyboard.press("PageDown");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");

    // With the place picker open the keys are left alone.
    await page.getByRole("button", { name: /^Change trip/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(700);
    const v = await valueNow(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("PageDown");
    await page.waitForTimeout(400);
    expect(await valueNow(page)).toBe(v);
    expect(errors).toEqual([]);
  });

  for (const when of ["before", "after"]) test(`with reduced motion set ${when} load, keys move in steps at once`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: when === "before" ? "reduce" : "no-preference" });
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    const slider = page.getByRole("slider");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Powell");
    if (when === "after") await page.emulateMedia({ reducedMotion: "reduce" });
    const v0 = await valueNow(page);
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => valueNow(page)).toBeLessThan(v0);
    const v1 = await valueNow(page);
    await page.waitForTimeout(300);
    expect(await valueNow(page)).toBe(v1); // one step, no glide
    await page.keyboard.press("PageDown");
    await expect(slider).toHaveAttribute("aria-valuetext", "Near Montgomery");
  });
});

test("Market zoom follows motion changes without reloading the map", async ({ page }) => {
  await page.clock.install({ time: new Date("2027-01-01T12:00:00Z") });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  await page.waitForFunction(() => "__tinyTransit" in window);
  await page.clock.pauseAt(new Date("2027-01-01T12:02:00Z"));
  const scale = () => page.evaluate(() => (window as unknown as { __tinyTransit: { scale(): number } }).__tinyTransit.scale());
  const initial = await scale();

  // Interrupt a 180 ms zoom. The very next frame must land on its destination.
  await page.keyboard.press("+");
  await page.clock.runFor(32);
  expect(await scale()).toBeGreaterThan(initial);
  expect(await scale()).toBeLessThan(initial * 1.6);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(16);
  expect(await scale()).toBeCloseTo(initial * 1.6);

  // Reduced motion applies the step immediately. Switching back restores easing.
  await page.keyboard.press("-");
  expect(await scale()).toBeCloseTo(initial);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("+");
  expect(await scale()).toBeCloseTo(initial);
  await page.clock.runFor(200);
  expect(await scale()).toBeCloseTo(initial * 1.6);
});
