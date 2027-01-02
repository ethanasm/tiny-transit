import { afterEach, describe, expect, it, vi } from "vitest";
import type { Commute } from "../../../shared/src/commutes";
import type { Endpoint } from "./places";

const work: Commute = { id: "a", name: "Work", from: "here" as const, to: { name: "Embarcadero", detail: "Station", lat: 37.7929, lon: -122.397 }, avoid: [] };
const memory = () => {
  const values: Record<string, string> = {};
  return { values, getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v), removeItem: (k: string) => void delete values[k] };
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("what a rider leaves behind", () => {
  it("is all removed, and open pages can tell", async () => {
    const store = memory();
    vi.stubGlobal("localStorage", store);
    const { forgetPlaces } = await import("./account-key");
    for (const key of ["tiny-transit:recent-places", "tiny-transit:commutes", "tiny-transit:shared-rides"]) store.setItem(key, "[1]");
    forgetPlaces();
    expect(Object.keys(store.values)).toEqual(["tt-forgotten"]);
  });

  it("ends the ride links first, as nobody has their keys any more", async () => {
    const store = memory(), asked = vi.fn(async (..._: unknown[]) => new Response());
    vi.stubGlobal("localStorage", store);
    vi.stubGlobal("fetch", asked);
    const { forgetPlaces } = await import("./account-key");
    const key = "b".repeat(22);
    store.setItem("tiny-transit:shared-rides", JSON.stringify([{ link: "a".repeat(22), key, expiresAt: 1, line: "N", stop: "Powell", leg: "1" }]));
    forgetPlaces();
    expect(asked.mock.calls).toEqual([["/api/ride", expect.objectContaining({ method: "DELETE", headers: { "ride-key": key }, keepalive: true })]]);
    await new Promise((done) => setTimeout(done, 0));
    expect(Object.keys(store.values)).toEqual(["tt-forgotten"]);
  });

  it("isn't added to by a page on its way out", async () => {
    vi.stubGlobal("document", { body: { style: {} } });
    const store = memory(), key = await import("./account-key"), { saveRecents } = await import("./places"), { saveCommute } = await import("./commutes");
    const place = { name: "555 Market St", detail: "Address", city: { name: "555 Market St", detail: "Address", x: 1010, y: 400 } } as never as Endpoint;
    saveRecents(store, [], [place]);
    expect(store.values[key.RECENTS_KEY]).toContain("555 Market St");
    store.removeItem(key.RECENTS_KEY);
    expect(saveCommute(store, work)).not.toHaveProperty("problem");
    store.removeItem(key.COMMUTES_KEY);
    const told = vi.fn();
    key.whenAway(told);
    key.putAway();
    key.putAway();
    expect(told).toHaveBeenCalledOnce();
    saveRecents(store, [], [place]);
    expect(saveCommute(store, work)).toEqual({ problem: "storage" });
    expect(store.values).toEqual({});
  });
});
