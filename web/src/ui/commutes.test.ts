import { describe, expect, it } from "vitest";
import { COMMUTES_KEY } from "./account-key";
import { deleteCommute, loadCommutes, saveCommute } from "./commutes";

const memory = (values: Record<string, string> = {}) => ({
  values, getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v),
});
const work = { id: "a", name: "Work", from: "here" as const, to: { name: "Embarcadero", detail: "Station", lat: 37.7929, lon: -122.397 }, avoid: [] };

describe("commutes in this browser", () => {
  it("are there the next time, and change with another tab's", () => {
    const store = memory();
    expect(saveCommute(store, work)).toEqual({ commutes: [work] });
    expect(loadCommutes(store)).toEqual([work]);
    store.setItem(COMMUTES_KEY, JSON.stringify([work, { ...work, id: "b" }]));
    expect(deleteCommute(store, "a")).toEqual({ commutes: [{ ...work, id: "b" }] });
    deleteCommute(store, "b");
    // Taking the key away is how another tab hears that someone signed out.
    expect(store.values[COMMUTES_KEY]).toBe("[]");
  });

  it("say so when the browser keeps nothing", () => {
    const full = { getItem: () => null, setItem: () => { throw new Error("quota"); } };
    expect(saveCommute(full, work)).toEqual({ problem: "storage" });
    expect(saveCommute(null, work)).toEqual({ problem: "storage" });
    const blocked = { getItem: () => { throw new Error("denied"); }, setItem: () => {} };
    expect(loadCommutes(blocked)).toEqual([]);
  });
});
