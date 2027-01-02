import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedRides } from "../data/ride-link";
import { RideShare } from "./share";

vi.mock("./share.css", () => ({}));
const T = 1_800_000_000, LINK = "a".repeat(22), KEY = "b".repeat(22);
const ride = { vehicle: "muni:5900", line: "22", direction: 1 as const, stop: "16th St & Mission St", stopIndex: 9 };

let store: { values: Record<string, string>; getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
let presses: Map<string, () => void>, calls: [string, string][], copied: string[], dialogs: string[], answer: (method: string) => Response | Promise<Response>;
let share: RideShare, now: number;
const act = (id: string, press: () => void) => (presses.set(id, press), `id="${id}"`);
const nothing = { update: () => {}, pop: () => {}, copy: async () => {}, origin: "" };
const html = (of: typeof ride | undefined = ride) => (presses = new Map(), share.html(of, true, act));
const text = (of?: typeof ride) => html(of).replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const press = async (id: string) => {
  html();
  presses.get(id)!();
  await new Promise((done) => setTimeout(done, 0));
};
const made = () => Response.json({ link: LINK, key: KEY, expiresAt: now + 7200 }, { status: 201 });

beforeEach(() => {
  now = T;
  const values: Record<string, string> = {};
  store = { values, getItem: (k) => values[k] ?? null, setItem: (k, v) => void (values[k] = v) };
  [calls, copied, dialogs] = [[], [], []];
  answer = (method) => method === "POST" ? made() : Response.json({ ended: true });
  vi.stubGlobal("fetch", async (_: string, { method = "GET", headers }: RequestInit) => {
    calls.push([method, String(Object.values(headers ?? {})[0] ?? "")]);
    return answer(method);
  });
  share = new RideShare({ ...nothing, store, now: () => now, pop: (title, body) => void dialogs.push(title + body), copy: async (s) => void copied.push(s), origin: "https://tiny-transit.example" });
});
afterEach(() => vi.unstubAllGlobals());

describe("the sheet that shares a ride", () => {
  it("makes one link, and then offers that one until it is revoked", async () => {
    expect(text()).toContain("Create ride link");
    await press("h-link");
    expect(text()).toMatch(/Sharing to 16th St &amp; Mission St · Ends by \d+:\d\d/);
    expect(html()).toContain(`href="https://tiny-transit.example/r#${LINK}"`);
    await press("h-copy");
    expect(copied).toEqual([`https://tiny-transit.example/r#${LINK}`]);
    expect(text()).toContain("Link copied");
    expect(text()).not.toContain("Create ride link");
    // Opened again, on a page that started since.
    share = new RideShare({ ...nothing, store, now: () => now, pop: (title, body) => void dialogs.push(title + body) });
    expect(text()).toContain("Copy existing link");
    await press("h-revoke");
    expect(calls.at(-1)).toEqual(["DELETE", KEY]);
    expect(text()).toMatch(/Create ride link $/);
    expect(dialogs).toEqual([expect.stringMatching(/^Link revoked.*Recipients can no longer follow this trip.*\/r#a{22}.*Check ended link/)]);
  });

  it("is for this ride alone, and needs its vehicle", async () => {
    await press("h-link");
    expect(text({ ...ride, vehicle: "muni:1" })).toContain("Create ride link");
    expect(text({ ...ride, stop: "Elsewhere" })).toContain("Create ride link");
    // Without a connection the vehicle isn't known, but the link can still be ended.
    expect(share.html(undefined, true, act)).toContain("Revoke link");
    expect(share.html(undefined, false, act)).toContain("Start a trip before creating a link.");
    now += 7200;
    expect(text()).toContain("Create ride link");
    expect(share.html(undefined, true, act)).not.toContain("<button");
  });

  it("asks once however often it is pressed, and says what went wrong", async () => {
    let done = (_: Response) => {};
    answer = () => new Promise((r) => (done = r));
    await press("h-link");
    expect(html()).toMatch(/aria-disabled="true">Creating…/);
    await press("h-link");
    expect(calls).toHaveLength(1);
    done(new Response(null, { status: 409 }));
    await new Promise((r) => setTimeout(r, 0));
    expect(text()).toMatch(/Create ride link This vehicle isn’t on its way to your stop any more/);
  });

  it("keeps the link when the server couldn't be told to end it", async () => {
    await press("h-link");
    answer = () => new Response(null, { status: 503 });
    await press("h-revoke");
    expect(text()).toMatch(/Copy existing link We couldn’t revoke the link.*Revoke link/);
  });

  it("offers no link whose ride has ended meanwhile", async () => {
    await press("h-link");
    answer = () => Response.json({ error: "ended" }, { status: 410 });
    await share.check(ride);
    expect(text()).toContain("Create ride link");
    expect(sharedRides(store, now)).toEqual([]);
  });

  it("ends the links with the trip, also one that was still being made or that couldn't be kept", async () => {
    await press("h-link");
    share.over();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.at(-1)).toEqual(["DELETE", KEY]);
    expect(text()).toContain("Create ride link");

    let done = (_: Response) => {};
    answer = (method) => method === "POST" ? new Promise((r) => (done = r)) : Response.json({ ended: true });
    await press("h-link");
    share.over();
    const before = calls.length;
    done(made());
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.slice(before)).toEqual([["DELETE", KEY]]);
    expect(sharedRides(store, now)).toEqual([]);

    answer = (method) => method === "POST" ? made() : Response.json({ ended: true });
    store.setItem = () => { throw new Error("quota"); };
    await press("h-link");
    expect(text()).toContain("Copy existing link");
    share.over();
    expect(calls.at(-1)).toEqual(["DELETE", KEY]);
  });

  it("shows the address where the browser won't copy it", async () => {
    share = new RideShare({ ...nothing, store, now: () => now, copy: () => Promise.reject(new Error("no")), origin: "https://x.example" });
    await press("h-link");
    await press("h-copy");
    expect(text()).toContain(`Copy existing link https://x.example/r#${LINK}`);
  });
});
