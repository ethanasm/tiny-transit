import type { Locator } from "@playwright/test";
import { expect, test } from "./page.ts";

function trackErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function box(l: Locator) {
  return (await l.boundingBox())!;
}

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("the 511 credit sits in the map's corner, clear of the top bar, the slider and the sheet", async ({ page }) => {
  const errors = trackErrors(page);
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const corner = page.getByRole("link", { name: "Powered by 511.org" });
  await expect(corner).toBeVisible();
  await expect(corner).toHaveAttribute("href", "https://511.org");
  await expect(page.getByRole("link", { name: "Privacy", exact: true })).toHaveAttribute("href", "/privacy");
  await expect(page.locator(".sheet")).toBeVisible();

  const line = await box(page.locator(".attrib-line"));
  const sheet = await box(page.locator(".sheet"));
  expect(line.y + line.height).toBeLessThanOrEqual(sheet.y);
  expect(overlaps(line, await box(page.locator(".top")))).toBe(false);
  expect(overlaps(line, await box(page.locator(".scrub")))).toBe(false);
  expect(overlaps(line, await box(page.locator(".key-btn")))).toBe(false);
  expect(errors).toEqual([]);
});

test("Credits opens the full list with its links, and a tap on the map or Escape closes it", async ({ page }) => {
  await page.goto("/?fixture=sample&from=powell&to=embarcadero");
  const button = page.getByRole("button", { name: "Data and map credits" });
  await button.click();
  const card = page.getByRole("dialog", { name: "Data and map credits" });
  await expect(card).toBeVisible();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByRole("link", { name: "Data provided by 511.org" })).toHaveAttribute("href", "https://511.org");
  await expect(card.getByRole("link", { name: "Real-time data from BART" })).toHaveAttribute("href", "https://www.bart.gov");
  await expect(card.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute(
    "href",
    "https://www.openstreetmap.org/copyright",
  );

  await expect(card.getByRole("link", { name: "USGS 3DEP" })).toHaveAttribute("href", "https://www.usgs.gov/3d-elevation-program");
  await expect(card.getByRole("link", { name: "DataSF" })).toHaveAttribute("href", "https://data.sf.gov/");

  await expect(card).toContainText("Streets, parks and parcels");
  await expect(card.getByRole("link", { name: "NOAA National Geodetic Survey" })).toHaveAttribute(
    "href", "https://www.fisheries.noaa.gov/inport/item/75476",
  );
  await expect(card.getByRole("link", { name: "USDA-FSA Aerial Photography Field Office" })).toHaveAttribute(
    "href", "https://www.fisheries.noaa.gov/inport/item/70527",
  );

  // The card stays clear of the top bar.
  const c = await box(card);
  const top = await box(page.locator(".top"));
  expect(c.y).toBeGreaterThanOrEqual(top.y + top.height);

  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(button).toBeFocused();

  await button.click();
  await expect(card).toBeVisible();
  // Font metrics and wrapping vary by platform. Tap the exposed map, clear of both panels.
  const open = await box(card);
  const topBottom = top.y + top.height;
  const key = await box(page.locator(".key-btn"));
  expect(open.y).toBeGreaterThanOrEqual(key.y + key.height);
  await page.locator("#map").tap({ position: { x: open.x + open.width / 2, y: (topBottom + open.y) / 2 } });
  await expect(card).toBeHidden();

  // Credits and the map key don't stack: opening one closes the other.
  await button.click();
  await page.getByRole("button", { name: "How to read the map" }).click();
  await expect(card).toBeHidden();
});

/** Every credit link, and the not-affiliated line, is the topmost thing where it is drawn: nothing shows through the card. */
async function expectCardOnTop(page: import("@playwright/test").Page) {
  const card = page.getByRole("dialog", { name: "Data and map credits" });
  await expect(card).toBeVisible();
  // On systems with wider fonts the last lines can wrap below the fold.
  // Check each target after scrolling it into view when the card overflows.
  const targets = card.locator("a[href], .credits-foot");
  if (await card.evaluate((panel) => panel.scrollHeight > panel.clientHeight)) {
    const items = await targets.all();
    expect(items.length).toBeGreaterThanOrEqual(8);
    for (const item of items) {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.99 });
      await item.click({ trial: true });
    }
    return;
  }
  // Take all the hit tests in one frame. Dozens of round trips to a phone
  // drawing a live map can run out the clock on a shared CI runner.
  const hits = await card.evaluate((panel) => {
    const targets = panel.querySelectorAll("a[href], .credits-foot");
    return [...targets].flatMap((target) => {
      const b = target.getBoundingClientRect();
      return [0.15, 0.5, 0.85].map((fx) => {
        const top = document.elementFromPoint(b.x + b.width * fx, b.y + b.height / 2);
        return { text: target.textContent, fx, onTop: b.width > 0 && b.height > 0 && panel.contains(top) };
      });
    });
  });
  expect(hits.length).toBeGreaterThanOrEqual(8 * 3); // seven source links and the footer
  for (const hit of hits) expect(hit.onTop, `${hit.text} at ${Math.round(hit.fx * 100)}% is covered`).toBe(true);
}

test("on the phone the credits card opens above the departures, and nothing draws over it", async ({ page }) => {
  await page.goto("/?fixture=1&from=powell");
  await expect(page.locator(".dep").first()).toBeVisible();
  await page.getByRole("button", { name: "Data and map credits" }).click();
  // Over the map, clear of the sheet, rather than over the list.
  const c = await box(page.getByRole("dialog", { name: "Data and map credits" }));
  expect(c.y + c.height).toBeLessThanOrEqual((await box(page.locator(".sheet"))).y);
  await expectCardOnTop(page);
});

test("on a small phone the credits scroll to the final sources without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/?fixture=sample&from=powell");
  await page.getByRole("button", { name: "Data and map credits" }).tap();
  const card = page.getByRole("dialog", { name: "Data and map credits" });
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const source = card.getByRole("link", { name: /USDA-FSA/ });
  await source.scrollIntoViewIfNeeded();
  await expect(source).toBeInViewport();
  const foot = card.locator(".credits-foot").last();
  // SFMTA's notice is taller than the card here, so what counts is that its end can be reached.
  await card.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  const [last, frame] = [await box(foot), await box(card)];
  expect(last.y + last.height).toBeLessThanOrEqual(frame.y + frame.height);
});

test.describe("wide screens", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test("the credits card opens over the departures list in the side panel, not under it", async ({ page }) => {
    await page.goto("/?fixture=1&from=powell");
    await expect(page.locator(".dep").first()).toBeVisible();
    await page.getByRole("button", { name: "Data and map credits" }).click();
    // The card opens upward over the list: the list's rows are right behind it.
    const c = await box(page.getByRole("dialog", { name: "Data and map credits" }));
    expect(overlaps(c, await box(page.locator(".sheet")))).toBe(true);
    await expectCardOnTop(page);
  });

  test("and over a trip's ways to go", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    await expect(page.locator(".sheet .row").first()).toBeVisible();
    await page.getByRole("button", { name: "Data and map credits" }).click();
    await expectCardOnTop(page);
  });

  test("and over the ride panel while following a ride", async ({ page }) => {
    await page.goto("/?fixture=sample&from=powell&to=embarcadero");
    await page.locator('.row[data-status="live"]').first().click();
    const ride = page.getByRole("region", { name: "Your ride" });
    await expect(ride).toBeVisible();
    await page.getByRole("button", { name: "Data and map credits" }).click();
    const c = await box(page.getByRole("dialog", { name: "Data and map credits" }));
    expect(overlaps(c, await box(ride))).toBe(true);
    await expectCardOnTop(page);
  });
});

test("the All SF footer settles on one layout at every width", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/");
  await expect(page.locator(".sf-legend button")).toHaveCount(5);
  const flips = await page.evaluate(() => {
    const seen = { count: 0 };
    new MutationObserver((list) => { seen.count += list.length; }).observe(document.querySelector("#app")!, { attributeFilter: ["data-credits-below"] });
    return (window as unknown as { seen: typeof seen }).seen = seen;
  });
  expect(flips.count).toBe(0);
  for (const font of ["inherit", "monospace"]) {
    await page.addStyleTag({ content: `.attrib-line, .sf-footer * { font-family: ${font} !important; }` });
    // Every width that used to flip, in either font, and some around them.
    for (const width of [1020, 1040, 1060, 1150, 1280, 1290, 1300, 1310, 1320, 1340, 1360, 1380, 1400]) {
      await page.setViewportSize({ width, height: 800 });
      const changes = await page.evaluate(async () => {
        const { seen } = window as unknown as { seen: { count: number } };
        const frames = async (n: number) => { while (n--) await new Promise(requestAnimationFrame); };
        await frames(4);
        const before = seen.count;
        await frames(6);
        return seen.count - before;
      });
      expect(changes, `${font} ${width}`).toBe(0);
    }
  }
});

test("on All SF held sideways the credits line covers none of the line filters", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, json: {} }));
  await page.goto("/");
  const filters = page.locator(".sf-legend button");
  await expect(filters).toHaveCount(5);
  // With a font wider than ours, which decides how long the line is.
  await page.addStyleTag({ content: ".attrib-line { font-family: monospace !important; }" });
  const phone = await page.context().newCDPSession(page);
  for (const size of [{ width: 844, height: 390, notch: 47 }, { width: 810, height: 700 }, { width: 480, height: 320 }, { width: 568, height: 320 }, { width: 667, height: 375 }]) {
    const side = "notch" in size ? size.notch : 0;
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: side, right: side } });
    await page.setViewportSize(size);
    await expect.poll(async () => {
      const line = await box(page.locator(".attrib-line"));
      const covered = await filters.evaluateAll((all, l) => all.filter((f) => {
        const r = f.getBoundingClientRect();
        return r.left < l.x + l.width && r.right > l.x && r.top < l.y + l.height && r.bottom > l.y;
      }).map((f) => f.textContent), line);
      return covered;
    }, `${size.width}x${size.height}`).toEqual([]);
  }
});
