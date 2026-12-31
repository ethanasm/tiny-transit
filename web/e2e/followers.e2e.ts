import { readFileSync } from "node:fs";
import { expect, test } from "./page";

const snapshot = JSON.parse(readFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), "utf8"));

for (const bus of [false, true]) {
  test(`All SF shows all ${bus ? "regional bus" : "Metro"} stops and the live vehicles either side, even at overview`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const line = bus ? "SM:292" : "L";
    const path = [[625, 516], [1100, 516]];
    const route = { line, paths: [path, [...path].reverse()], directions: [0, 1] };
    const stops = Array.from({ length: 21 }, (_, i) => ({
      name: "Local stop " + (i + 1), x: 665 + i * 20, y: 516, lines: [line], direction: 0,
    }));
    const lead = { id: "lead", line, x: 865, y: 516, angle: 90, time: snapshot.generatedAt, destination: "Downtown",
      mode: bus ? "bus" : undefined };
    const vehicles = [
      lead,
      { ...lead, id: "crowded", x: 858, destination: "Next" },
      { ...lead, id: "last", x: 703, destination: "Last" },
      { ...lead, id: "ahead", x: 965 },
      { ...lead, id: "opposite", x: 782, angle: 270 },
    ];
    await page.route("**/api/snapshot", r => r.fulfill({ json: snapshot }));
    await page.route("**/api/sf-vehicles?buses=1", r => r.fulfill({ json: { vehicles } }));
    await page.route("**/sf/rail.json", r => r.fulfill({ json: {
      routes: bus ? [] : [{ ...route, mode: "metro", agency: "muni" }], labels: [], stops: bus ? [] : stops,
    } }));
    if (bus) {
      await page.addInitScript(() => localStorage.setItem("hiddenMapAgencies", JSON.stringify(["muni", "bart", "caltrain"])));
      await page.route("**/sf/bus.json", r => r.fulfill({ json: { routes: [{ ...route, name: "SamTrans", stops: [
        ...stops, { ...stops[0], direction: 1, name: "Other direction" },
      ] }] } }));
    }

    // Record the actual tapped badges and stop dots from each canvas paint.
    await page.addInitScript(() => {
      const proto = CanvasRenderingContext2D.prototype;
      const clear = proto.clearRect, fill = proto.fillText, arc = proto.arc;
      proto.clearRect = function (...args) {
        if (this.canvas.classList.contains("sf-vehicles")) this.canvas.dataset.marks = "[]";
        if (this.canvas.classList.contains("sf-stops")) this.canvas.dataset.dots = "0";
        return clear.apply(this, args);
      };
      proto.fillText = function (...args) {
        if (this.canvas.classList.contains("sf-vehicles")) {
          const { e, f } = this.getTransform();
          const marks = JSON.parse(this.canvas.dataset.marks!);
          marks.push({ x: e * this.canvas.clientWidth / this.canvas.width, y: f * this.canvas.clientHeight / this.canvas.height });
          this.canvas.dataset.marks = JSON.stringify(marks);
        }
        return fill.apply(this, args);
      };
      proto.arc = function (...args) {
        if (this.canvas.classList.contains("sf-stops")) this.canvas.dataset.dots = String(Number(this.canvas.dataset.dots) + 1);
        return arc.apply(this, args);
      };
    });
    await page.goto("/");
    const overlay = page.locator(".sf-vehicles");
    const marks = async () => JSON.parse(await overlay.getAttribute("data-marks") ?? "[]") as { x: number; y: number }[];
    const map = page.locator(".sf-map");
    const card = page.getByRole("dialog");
    const all = card.getByRole("button", { name: "All 21 stops" });
    const behind = card.getByRole("button", { name: /^Vehicle \d behind it$/ });
    // The lead and the one crowding it have no room for a badge. It is on the line between the first and the last with one.
    await expect.poll(async () => (await marks()).length).toBeGreaterThan(1);
    const named = (await marks()).sort((a, b) => a.x - b.x);
    const from = named[0]!, to = named.at(-1)!, along = (lead.x - 703) / (965 - 703);
    await map.tap({ position: { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along } });
    await expect(card).toContainText("2 behind it");
    await expect(behind).toHaveText(["1", "2"]);
    await expect(all).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".sf-stops")).toHaveAttribute("data-dots", "21");
    const ahead = card.getByRole("button", { name: /^Vehicle \d ahead of it$/ });
    const back = card.getByRole("button", { name: `Back to the ${bus ? "bus" : "train"} you opened` });
    await expect(card).toContainText("1 ahead of it");
    await expect(back).toHaveCount(0);
    await expect.poll(marks).toHaveLength(4);
    const [leader, neighbor] = await marks();
    expect(Math.hypot(leader!.x - neighbor!.x, leader!.y - neighbor!.y)).toBeGreaterThan(25);
    await map.tap({ position: neighbor });
    await expect(page.locator(".sf .vc-sub")).toHaveText("To Next");
    await expect(card).toContainText("1 behind it");
    await expect(ahead).toHaveText(["1", "2"]);
    await expect(back).toContainText("1 ahead");
    await all.tap();
    const list = page.getByRole("list", { name: "Stops in travel order" });
    await expect(list.getByRole("button")).toHaveText(stops.map(s => s.name));
    await expect(behind).toHaveCount(1);
    vehicles[0]!.x = 792;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(card).toContainText("2 behind it");
    // The poll leaves the list as it was.
    await expect(list).toBeVisible();
    await behind.last().tap();
    await expect(page.locator(".sf .vc-sub")).toHaveText("To Last");
    await expect(card).not.toContainText("behind it");
    await expect(ahead).toHaveText(["1", "2", "3"]);
    // The way back goes to the vehicle opened first, not the last one stepped from.
    await back.tap();
    await expect(page.locator(".sf .vc-sub")).toHaveText("To Downtown");
    await expect(back).toHaveCount(0);
    await behind.last().tap();
    await expect(page.locator(".sf .vc-sub")).toHaveText("To Last");
    await expect(back).toBeVisible();
    await expect(list).toBeHidden();
    const follow = card.getByRole("button", { name: /follow/i });
    await expect(follow).toHaveText("Stop following");
    await all.tap();
    await list.getByRole("button").last().tap();
    // Looking at a stop lets go of the vehicle, and its card stays.
    await expect(follow).toHaveText("Follow on the map");
    await expect(list).toBeVisible();
    await page.locator(".sf .vc-close").tap();
    await expect(card).toBeHidden();
  });
}
