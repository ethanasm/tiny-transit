import { describe, expect, it } from "vitest";
import type { Watching } from "../data/ride-link";
import { rideView } from "./view";

const T = 1_800_000_000;
const vehicle = { id: "muni:5900", line: "22", x: 1, y: 2, angle: 3, time: T - 18, destination: "UCSF Mission Bay" };
const known = { line: "22", stop: "16th St & Mission St", stale: false, heard: T, until: T + 7200, vehicle, way: { from: "Bay St & Fillmore St", done: 0.375 } };
const live = (more: object = {}): Watching => ({ state: "live", known: { ...known, ...more } });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("a shared ride's page", () => {
  it("says where the vehicle is and when the link ends", () => {
    const { title, body } = rideView(live(), T);
    expect(title).toBe("On the way");
    expect(text(body)).toMatch(/^Muni 22 Toward UCSF Mission Bay From Bay St &amp; Fillmore St to 16th St &amp; Mission St Vehicle position · 18s ago Ends on arrival or by \d+:\d\d\s[AP]M\.$/);
    expect(body).toContain('style="left:37.5%"');
    expect(text(rideView(live(), T + 102).body)).toContain("2 min ago");
  });

  it("calls BART's places estimates, and its lines by name without a sign", () => {
    const train = live({ line: "Yellow", stop: "Powell", vehicle: { ...vehicle, id: "bart:1", line: "Yellow", destination: "inbound" } });
    expect(text(rideView(train, T).body)).toMatch(/^BART Y BART Yellow Line .*Estimated position/);
  });

  it("shows no way there when it isn't known, and still says where to", () => {
    const { body } = rideView(live({ way: undefined, vehicle: { ...vehicle, destination: undefined } }), T);
    expect(body).not.toContain("trace");
    expect(text(body)).toMatch(/^Muni 22 To 16th St &amp; Mission St Sharing to 16th St &amp; Mission St/);
  });

  it("waits for a train that isn't on the map yet", () => {
    const { title, body } = rideView({ state: "coming", known: { ...known, vehicle: undefined } }, T);
    expect(title).toBe("On the way");
    expect(text(body)).toMatch(/^Sharing to 16th St &amp; Mission St This train isn’t on the map yet\. .* Ends on arrival or by \d+:\d\d/);
    expect(body).not.toContain("<button");
  });

  it("gives away nothing of the trip once updates pause or it is over", () => {
    const paused = { ...known, vehicle: undefined };
    for (const [seen, title, words] of [
      [{ state: "unavailable", known: paused }, "Trip match lost", /^Updates paused\. .* Retry$/],
      [{ state: "offline", known }, "Tracking offline", /^Updates paused\. .* Retry$/],
      [{ state: "ended", why: "arrived" }, "Ride complete", /^This ride is no longer being shared\.$/],
      [{ state: "ended", why: "expired" }, "Link expired", /^This ride is no longer being shared\.$/],
      [{ state: "ended" }, "Link ended", /^This ride is no longer being shared\.$/],
      [{ state: "waiting" }, "Finding this ride…", /^$/],
    ] as [Watching, string, RegExp][]) {
      const view = rideView(seen, T);
      expect(view.title).toBe(title);
      expect(text(view.body)).toMatch(words);
      expect(view.body).not.toMatch(/Mission|22/);
    }
    expect(rideView({ state: "offline" }, T, true).body).toMatch(/aria-disabled="true">Checking…/);
  });

  it("lets no feed write markup", () => {
    const { body } = rideView(live({ stop: "<img>", way: { from: "<b>", done: 0 }, vehicle: { ...vehicle, destination: "<i>x" } }), T);
    expect(body).not.toMatch(/<img>|<b><|<i>x/);
  });
});
