import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedRides } from "../data/ride-link";
import { RIDES_KEY } from "../ui/account-key";
import { RideShare } from "./share";

vi.mock("./share.css", () => ({}));
const T = 1_800_000_000, LINK = "a".repeat(22), KEY = "b".repeat(22);
const ride = { vehicle: "muni:5900", line: "22", direction: 1 as const, stop: "16th St & Mission St", stopIndex: 9 };

let store: { values: Record<string, string>; getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
let presses: Map<string, () => void>, calls: [string, string][], copied: string[], dialogs: string[], answer: (method: string) => Response | Promise<Response>;
let share: RideShare, now: number, leg: string | undefined;
const settled = () => new Promise((done) => setTimeout(done, 0));
const act = (id: string, press: () => void) => (presses.set(id, press), `id="${id}"`);
const nothing = { leg: () => leg, update: () => {}, pop: () => {}, copy: async () => {}, origin: "" };
const html = (of: typeof ride | undefined = ride) => (presses = new Map(), share.html(of, true, act));
const text = (of?: typeof ride) => html(of).replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const press = async (id: string) => {
  html();
  presses.get(id)!();
  await new Promise((done) => setTimeout(done, 0));
};
const made = () => Response.json({ link: LINK, key: KEY, expiresAt: now + 7200 }, { status: 201 });

beforeEach(() => {
  // No locks, as in an old browser, so that no test waits for what the one before left. Those in ride-link.test.ts and the browser tests have them.
  vi.stubGlobal("navigator", {});
  [now, leg] = [T, "trip 1"];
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
    // Without a connection there is no word of the vehicle, but the link can still be ended.
    expect(share.html(undefined, true, act)).toContain("Revoke link");
    leg = "trip 2";
    expect(text()).toContain("Create ride link");
    leg = undefined;
    expect(share.html(undefined, true, act)).not.toContain("<button");
    expect(share.html(undefined, false, act)).toContain("Start a trip before creating a link.");
    [now, leg] = [now + 7200, "trip 1"];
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

  it("ends the link that another tab has made, also while this one still asks for it", async () => {
    let done = (_: Response) => {};
    answer = (method) => method === "POST" ? new Promise((r) => (done = r)) : Response.json({ ended: true });
    await press("h-link");
    const key = "d".repeat(22);
    store.setItem(RIDES_KEY, JSON.stringify([...JSON.parse(store.values[RIDES_KEY]!), { link: "c".repeat(22), key, expiresAt: T + 7200, line: "22", stop: "16th St & Mission St", leg: "trip 1" }]));
    await press("h-revoke");
    expect(calls.at(-1)).toEqual(["DELETE", key]);
    expect(dialogs).toHaveLength(1);
    done(made());
    await new Promise((later) => setTimeout(later, 0));
    expect(calls.at(-1)).toEqual(["DELETE", KEY]);
    expect(text()).toMatch(/Create ride link $/);
    expect(sharedRides(store, now)).toEqual([]);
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
    await share.check();
    expect(text()).toContain("Create ride link");
    expect(sharedRides(store, now)).toEqual([]);
  });

  it("ends the links with the trip, also one that was still being made", async () => {
    await press("h-link");
    share.over("trip 1");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.at(-1)).toEqual(["DELETE", KEY]);
    expect(text()).toContain("Create ride link");

    let done = (_: Response) => {};
    answer = (method) => method === "POST" ? new Promise((r) => (done = r)) : Response.json({ ended: true });
    await press("h-link");
    share.over("trip 1");
    leg = undefined;
    const before = calls.length;
    done(made());
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.slice(before)).toEqual([["DELETE", KEY]]);
    expect(sharedRides(store, now)).toEqual([]);
  });

  it("makes no link that another tab couldn't end", async () => {
    store.setItem = () => { throw new Error("quota"); };
    await press("h-link");
    expect(text()).toMatch(/Create ride link This browser has no room/);
    expect(calls).toEqual([]);
  });

  it("goes by what another tab has done with the link", async () => {
    await press("h-link");
    expect(text()).toContain("Link ready");
    const other = new RideShare({ ...nothing, store, now: () => now });
    share.changed();
    presses = new Map();
    other.html(ride, true, act);
    presses.get("h-revoke")!();
    await settled();
    share.changed();
    expect(text()).toMatch(/Create ride link $/);
  });

  it("ends a link later when the server couldn't be told as the ride ended, and doesn't offer it", async () => {
    await press("h-link");
    answer = () => Promise.reject(new TypeError("offline"));
    share.over("trip 1");
    await settled();
    expect(text()).toContain("Create ride link");
    await share.retry();
    answer = () => Response.json({ ended: true });
    calls = [];
    await share.retry();
    await share.retry();
    expect(calls).toEqual([["DELETE", KEY]]);

    // The page was closed before it could, or the trip ended without it.
    answer = (method) => method === "POST" ? made() : Response.json({ ended: true });
    await press("h-link");
    calls = [];
    new RideShare({ ...nothing, store, now: () => now });
    expect(calls).toEqual([]);
    leg = undefined;
    new RideShare({ ...nothing, store, now: () => now });
    await settled();
    expect(calls).toEqual([["DELETE", KEY]]);
    expect(store.values["tiny-transit:shared-rides"]).toBe("[]");
  });

  it("leaves alone the link to the next ride, which another tab has made", async () => {
    leg = "trip 2";
    await press("h-link");
    share.over("trip 1");
    await settled();
    expect(calls.map(([method]) => method)).toEqual(["POST"]);
    expect(text()).toContain("Copy existing link");
  });

  it("shows the address where the browser won't copy it", async () => {
    share = new RideShare({ ...nothing, store, now: () => now, copy: () => Promise.reject(new Error("no")), origin: "https://x.example" });
    await press("h-link");
    await press("h-copy");
    expect(text()).toContain(`Copy existing link https://x.example/r#${LINK}`);
  });
});
