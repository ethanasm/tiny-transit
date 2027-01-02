import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_KEY, FORGOTTEN_KEY, PLACE_KEYS, RIDES_KEY } from "../ui/account-key";
import { endLeg, endRide, endRides, linkIn, look, offline, rideAddress, sharingIsOn, sharedRides, shareRide, type Watching, watchRide } from "./ride-link";

const LINK = "a".repeat(22), KEY = "b".repeat(22), T = 1_800_000_000;
const N = { vehicle: "muni:2004", line: "N", direction: 1 as const, stop: "Powell" };
const memory = (values: Record<string, string> = { [ACCOUNT_KEY]: "1" }) => ({
  values, getItem: (k: string) => values[k] ?? null, setItem: (k: string, v: string) => void (values[k] = v),
});
const LEG = "trip 1", NEXT = "trip 2";
const vehicle = { id: N.vehicle, line: "N", x: 1, y: 2, angle: 3, time: T };
const answered = { generatedAt: T, state: "live", line: "N", stop: "Powell", stale: false, expiresAt: T + 7200, vehicle };
const known = { line: "N", stop: "Powell", stale: false, heard: T, until: T + 7200 };
const live: Watching = { state: "live", known: { ...known, vehicle } };

let answer: () => Response | Promise<Response>;
let calls: [string, RequestInit][];
beforeEach(() => {
  calls = [];
  // No locks, as in an old browser, but for the tests of two tabs.
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    return answer();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const gives = (status: number, body: unknown = {}) => (answer = () => Response.json(body, { status }));
const fails = () => (answer = () => Promise.reject(new TypeError("offline")));

describe("a link's address", () => {
  it("keeps the link out of what is sent to the server", () => {
    const address = new URL(rideAddress("https://tiny-transit.example", LINK));
    expect([address.pathname, address.search]).toEqual(["/r", ""]);
    expect(linkIn(address.hash)).toBe(LINK);
    for (const bad of ["", "#", `#${LINK}x`, `#${LINK.slice(1)}/`]) expect(linkIn(bad)).toBeNull();
  });
});

describe("sharing a ride", () => {
  it("keeps the key here, to end it with later", async () => {
    const store = memory();
    gives(201, { link: LINK, key: KEY, expiresAt: T + 7200 });
    const shared = { link: LINK, key: KEY, expiresAt: T + 7200, line: "N", stop: "Powell", leg: LEG };
    expect(await shareRide(N, store, T, LEG)).toEqual(shared);
    expect(JSON.parse(calls[0]![1].body as string)).toEqual(N);
    expect(sharedRides(store, T)).toEqual([shared]);
    expect(sharedRides(store, T + 7200)).toEqual([]);
    gives(200, { ended: true });
    expect(await endRide(KEY, store, T)).toBe(true);
    expect(calls[1]![1]).toMatchObject({ method: "DELETE", headers: { "ride-key": KEY } });
    expect(sharedRides(store, T)).toEqual([]);
    for (const [url] of calls) expect(url).toBe("/api/ride");
  });

  it("says why there is none", async () => {
    for (const [status, why] of [[401, "signed out"], [402, "no subscription"], [409, "passed"], [429, "too many"], [503, "unsure"], [405, "unavailable"]] as const) {
      gives(status);
      expect(await shareRide(N, memory(), T, LEG)).toBe(why);
    }
    // The server may have made one before the answer was lost.
    fails();
    expect(await shareRide(N, memory(), T, LEG)).toBe("unsure");
    for (const odd of [null, {}, { link: LINK, key: 4, expiresAt: T }]) {
      gives(201, odd);
      expect(await shareRide(N, memory(), T, LEG)).toBe("unsure");
    }
  });

  it("makes none in a browser that can't keep it, as no other tab could end it, and passes over what it can't read", async () => {
    const full = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); } };
    for (const store of [null, full]) expect(await shareRide(N, store, T, LEG)).toBe("no room");
    expect(calls).toEqual([]);
    for (const bad of ["{", "{}", "[null, 4, {\"link\":\"x\"}]"]) expect(sharedRides(memory({ [RIDES_KEY]: bad }), T)).toEqual([]);
  });

  it("doesn't call a ride ended while the server hasn't heard", async () => {
    const store = memory();
    gives(201, { link: LINK, key: KEY, expiresAt: T + 7200 });
    await shareRide(N, store, T, LEG);
    gives(503);
    expect(await endRide(KEY, store, T)).toBe(false);
    fails();
    expect(await endRide(KEY, store, T)).toBe(false);
    expect(sharedRides(store, T)).toHaveLength(1);
    gives(410);
    expect(await endRide(KEY, store, T)).toBe(true);
  });

  describe("when the rider changes before the answer comes", () => {
    const made = (key = KEY) => Response.json({ link: LINK, key, expiresAt: T + 7200 }, { status: 201 });
    /** As signing out does, in this tab or in another. */
    const leave = (store: ReturnType<typeof memory>) => {
      for (const key of [...PLACE_KEYS, ACCOUNT_KEY]) delete store.values[key];
      store.values[FORGOTTEN_KEY] = String(T * 1000);
    };
    const slow = async (meanwhile: (store: ReturnType<typeof memory>) => void | Promise<void>) => {
      const store = memory();
      answer = async () => {
        answer = () => Response.json({ ended: true });
        await meanwhile(store);
        return made();
      };
      return { store, got: await shareRide(N, store, T, LEG) };
    };

    it("keeps nothing for the next one, and ends the link", async () => {
      for (const next of [false, true]) {
        calls = [];
        const { store, got } = await slow((s) => {
          leave(s);
          if (next) s.values[ACCOUNT_KEY] = "1";
        });
        expect(got).toBe("signed out");
        expect(sharedRides(store, T)).toEqual([]);
        expect(store.values[RIDES_KEY]).toBeUndefined();
        expect(calls[1]![1]).toMatchObject({ method: "DELETE", headers: { "ride-key": KEY } });
      }
    });

    it("gives no link that there is no room to keep by then", async () => {
      const store = memory({ [ACCOUNT_KEY]: "1", [FORGOTTEN_KEY]: "1" }), set = store.setItem;
      answer = () => {
        // Something else took the room. What gets smaller still fits.
        store.setItem = (k, v) => { if (v.length > store.values[k]!.length) throw new Error("quota"); set(k, v); };
        answer = () => Response.json({ ended: true });
        return made();
      };
      expect(await shareRide(N, store, T, LEG)).toBe("no room");
      expect(calls.at(-1)![1]).toMatchObject({ method: "DELETE", headers: { "ride-key": KEY } });
      expect(sharedRides(store, T)).toEqual([]);
    });

    it("lets go of rides whose time is up", async () => {
      const { store } = await slow(() => {});
      gives(409);
      await shareRide(N, store, T + 7200, LEG);
      expect(store.values[RIDES_KEY]).toBe("[]");
    });

    it("leaves the next one's own rides alone", async () => {
      const key = "c".repeat(22);
      const { store, got } = await slow(async (s) => {
        leave(s);
        s.values[ACCOUNT_KEY] = "1";
        answer = () => made(key);
        await shareRide(N, s, T, NEXT);
      });
      expect(got).toBe("signed out");
      expect(sharedRides(store, T).map((r) => r.key)).toEqual([key]);
    });

    it("keeps both of two rides that the same rider asks for at once, and nothing of one that failed", async () => {
      const key = "c".repeat(22);
      const { store } = await slow(async (s) => {
        answer = () => made(key);
        await shareRide(N, s, T, NEXT);
        gives(409);
        await shareRide(N, s, T, NEXT);
      });
      expect(sharedRides(store, T).map((r) => r.key)).toEqual([key, KEY]);
      expect(JSON.parse(store.values[RIDES_KEY]!)).toHaveLength(2);
    });
  });

  describe("from two tabs", () => {
    const B = "c".repeat(22);
    /** A server that answers each request for a link when the test says so. */
    const server = () => {
      const live = new Set<string>(), waiting: ((res?: Response) => void)[] = [];
      vi.stubGlobal("fetch", async (_: string, { method, headers }: RequestInit) => {
        if (method === "DELETE") return live.delete((headers as Record<string, string>)["ride-key"]!), Response.json({ ended: true });
        const key = waiting.length ? B : KEY;
        return new Promise<Response>((done) => waiting.push((res) => {
          if (!res) live.add(key);
          done(res ?? Response.json({ link: key, key, expiresAt: T + 7200 }, { status: 201 }));
        }));
      });
      return { live, waiting };
    };
    const settled = () => new Promise((done) => setTimeout(done, 5));
    // Each tab may run in a process of its own, which hears a little later of what another stored.
    const tab = (own: ReturnType<typeof memory>, other: typeof own) => ({ ...own, setItem: (k: string, v: string) => {
      own.setItem(k, v);
      setTimeout(() => other.setItem(k, v), 100);
    } });
    /** The browser's locks, for one name: first come, first served. */
    const locks = () => {
      let last: Promise<unknown> = Promise.resolve();
      return { request: (_name: string, { signal }: { signal: AbortSignal }, run: () => Promise<unknown>) => new Promise((done, fail) => {
        let begun = false;
        signal.addEventListener("abort", () => { if (!begun) fail(signal.reason as Error); });
        last = last.then(() => {
          if (signal.aborted) return;
          begun = true;
          return run().then(done, fail);
        });
      }) };
    };
    beforeEach(() => vi.stubGlobal("navigator", { locks: locks() }));

    it("doesn't wait for ever for a tab that is asleep, whose link is ended when it wakes", async () => {
      vi.useFakeTimers({ now: T * 1000 });
      const wait = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const c = new AbortController();
        setTimeout(() => c.abort(new DOMException("", "TimeoutError")), ms);
        return c.signal;
      });
      const store = memory(), { live, waiting } = server(), asleep = shareRide(N, store, T, LEG);
      await vi.advanceTimersByTimeAsync(0);
      const ended = endLeg(LEG, store, T);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(await ended).toBe(true);
      waiting[0]!();
      expect(await asleep).toBe("revoked");
      await vi.advanceTimersByTimeAsync(0);
      expect([...live]).toEqual([]);
      wait.mockRestore();
    });

    it("gives both the one link, and revoking it waits for one that is still being made", async () => {
      const store = memory(), { live, waiting } = server();
      const one = shareRide(N, store, T, LEG), two = shareRide(N, store, T, LEG), ended = endLeg(LEG, store, T);
      await settled();
      expect(waiting).toHaveLength(1);
      waiting[0]!();
      expect(await one).toMatchObject({ key: KEY });
      expect(await two).toEqual(await one);
      expect(await ended).toBe(true);
      expect([...live]).toEqual([]);
      expect(store.values[RIDES_KEY]).toBe("[]");
    });

    it("lets the second make it when the first couldn't", async () => {
      const store = memory(), { waiting } = server();
      const one = shareRide(N, store, T, LEG), two = shareRide(N, store, T, LEG);
      await settled();
      waiting[0]!(new Response(null, { status: 503 }));
      expect(await one).toBe("unsure");
      await vi.waitFor(() => expect(waiting).toHaveLength(2));
      waiting[1]!();
      expect(await two).toMatchObject({ key: B });
    });

    it("gives the second tab its turn once it can see what the first one stored", async () => {
      const here = memory(), there = memory(), { live, waiting } = server();
      const one = shareRide(N, tab(here, there), T, LEG), two = shareRide(N, tab(there, here), T, LEG);
      await settled();
      waiting[0]!();
      expect(await two).toEqual(await one);
      expect(waiting).toHaveLength(1);
      expect(await endLeg(LEG, tab(there, here), T)).toBe(true);
      expect([...live]).toEqual([]);
    });

    // An old browser, or a tab that is asleep with the lock.
    describe("that can't wait for each other", () => {
      beforeEach(() => vi.stubGlobal("navigator", {}));

      it.each([[0, 1], [1, 0]])("still leaves one link, whichever answer comes first (%i)", async (first, last) => {
        const store = memory(), { live, waiting } = server(), got = [shareRide(N, store, T, LEG), shareRide(N, store, T, LEG)];
        await settled();
        waiting[first]!();
        const made = await got[first];
        waiting[last]!();
        expect(await got[last]).toEqual(made);
        await settled();
        expect([...live]).toEqual([(made as { key: string }).key]);
        expect(sharedRides(store, T)).toEqual([made]);
      });

      it("gives both the first tab's link when the second couldn't make one", async () => {
        const store = memory(), { live, waiting } = server(), one = shareRide(N, store, T, LEG), two = shareRide(N, store, T, LEG);
        await settled();
        waiting[1]!(new Response(null, { status: 503 }));
        expect(await two).toBe("unsure");
        waiting[0]!();
        expect(await one).toMatchObject({ key: KEY });
        expect([...live]).toEqual([KEY]);
      });

      it("ends a link that was asked for before the revoke, but waited for an earlier one's end", async () => {
        const last = { link: LINK, key: "d".repeat(22), expiresAt: T + 7200, line: "N", stop: "Powell", leg: LEG, over: true };
        const store = memory({ [RIDES_KEY]: JSON.stringify([last]) }), { live, waiting } = server(), answers = fetch;
        let heard = () => {};
        const slow = new Promise<void>((done) => (heard = done));
        vi.stubGlobal("fetch", vi.fn(answers).mockImplementationOnce(async () => (await slow, Response.json({ ended: true }))));
        const late = shareRide(N, store, T, LEG);
        expect(await endLeg(LEG, store, T)).toBe(true);
        heard();
        await vi.waitFor(() => expect(waiting).toHaveLength(1));
        waiting[0]!();
        expect(await late).toBe("revoked");
        await settled();
        expect([...live]).toEqual([]);
        expect(store.values[RIDES_KEY]).toBe("[]");
      });

      it("ends a link that comes after the ride's was revoked, or after the ride", async () => {
        for (const end of [(s: ReturnType<typeof memory>) => endLeg(LEG, s, T), (s: ReturnType<typeof memory>) => endRides(s, T, (r) => r.leg === LEG)]) {
          const store = memory(), { live, waiting } = server(), late = shareRide(N, store, T, LEG);
          await settled();
          expect(await end(store)).toBe(true);
          waiting[0]!();
          expect(await late).toBe("revoked");
          await settled();
          expect([...live]).toEqual([]);
          expect(sharedRides(store, T)).toEqual([]);
        }
      });
    });

    it("keeps the link to the next ride, which another tab makes while this one ends the last one's", async () => {
      const last = JSON.stringify([{ link: LINK, key: "d".repeat(22), expiresAt: T + 7200, line: "N", stop: "Powell", leg: LEG }]);
      const here = memory({ [RIDES_KEY]: last }), there = memory({ [RIDES_KEY]: last }), { live, waiting } = server();
      const made = shareRide(N, tab(here, there), T, NEXT), ended = endRides(tab(there, here), T, (r) => r.leg === LEG);
      await settled();
      waiting[0]!();
      expect(await made).toMatchObject({ key: KEY });
      expect(await ended).toBe(true);
      await new Promise((done) => setTimeout(done, 150));
      for (const store of [here, there]) expect(sharedRides(store, T).map((r) => r.key)).toEqual([KEY]);
      expect(await endLeg(NEXT, tab(there, here), T)).toBe(true);
      expect([...live]).toEqual([]);
    });

    it("ends the link to a ride that is over at once, though another tab is still making one", async () => {
      const store = memory({ [RIDES_KEY]: JSON.stringify([{ link: LINK, key: "d".repeat(22), expiresAt: T + 7200, line: "N", stop: "Powell", leg: LEG }]) });
      const { live, waiting } = server(), made = shareRide(N, store, T, NEXT);
      live.add("d".repeat(22));
      await settled();
      const ended = endRides(store, T, (r) => r.leg === LEG);
      expect([...live]).toEqual([]);
      waiting[0]!();
      await made;
      expect(await ended).toBe(true);
      expect(sharedRides(store, T).map((r) => r.leg)).toEqual([NEXT]);
    });

    it("isn't done while one of two that are left can still be followed, and makes no other", async () => {
      const shared = { link: LINK, expiresAt: T + 7200, line: "N", stop: "Powell", leg: LEG };
      const store = memory({ [RIDES_KEY]: JSON.stringify([{ ...shared, key: KEY }, { ...shared, key: B }, { ...shared, key: "d".repeat(22), leg: NEXT }]) });
      vi.stubGlobal("fetch", async (_: string, { headers }: RequestInit) => new Response(null, { status: (headers as Record<string, string>)["ride-key"] === KEY ? 200 : 503 }));
      expect(await endLeg(LEG, store, T)).toBe(false);
      expect(sharedRides(store, T).map((r) => r.key)).toEqual([B, "d".repeat(22)]);
      expect(await shareRide(N, store, T, LEG)).toMatchObject({ key: B });
      // Nor while the server has yet to hear that an earlier one is over.
      await endRides(store, T, (r) => r.leg === LEG);
      expect(await shareRide(N, store, T, LEG)).toBe("unsure");
      gives(200);
      vi.stubGlobal("fetch", async () => answer());
      expect(await endLeg(LEG, store, T)).toBe(true);
      expect(sharedRides(store, T).map((r) => r.leg)).toEqual([NEXT]);
    });
  });

  it("is forgotten with the rider's places when they sign out", () => expect(PLACE_KEYS).toContain(RIDES_KEY));
});

describe("whether sharing is on", () => {
  it("is what the server says, or not known", async () => {
    for (const [status, on] of [[400, true], [404, false], [200, false], [503, undefined]] as const) {
      gives(status);
      expect(await sharingIsOn()).toBe(on);
    }
    fails();
    expect(await sharingIsOn()).toBeUndefined();
  });
});

describe("watching one", () => {
  beforeEach(() => void vi.useFakeTimers({ now: T * 1000 }));
  const first: Watching = { state: "waiting" };

  it("shows the vehicle, and says so when nobody can say where it is", async () => {
    gives(200, answered);
    expect(await look(LINK, first)).toEqual(live);
    expect(calls[0]![1].headers).toEqual({ "ride-token": LINK });
    gives(200, { ...answered, state: "unavailable", vehicle: null });
    expect(await look(LINK, live)).toEqual({ state: "unavailable", known });
    gives(200, { ...answered, state: "coming", vehicle: null });
    expect(await look(LINK, live)).toEqual({ state: "coming", known });
  });

  it("goes by the time that is left, whatever this device's clock says", async () => {
    vi.setSystemTime((T - 9_000) * 1000);
    gives(200, answered);
    expect(await look(LINK, first)).toMatchObject({ known: { heard: T - 9_000, until: T - 1_800 } });
  });

  it("gives the position's time by this device's clock, and how far the vehicle has come", async () => {
    vi.setSystemTime((T + 500) * 1000);
    const way = { from: "Church", done: 0.5 };
    gives(200, { ...answered, vehicle: { ...vehicle, time: T - 20 }, way });
    expect(await look(LINK, first)).toMatchObject({ state: "live", known: { vehicle: { time: T + 480 }, way } });
  });

  it("looks again at once when asked to", async () => {
    fails();
    const seen: string[] = [], watch = watchRide(LINK, (w) => seen.push(w.state), { hidden: false, addEventListener() {}, removeEventListener() {} } as unknown as Document);
    await vi.advanceTimersByTimeAsync(0);
    gives(200, answered);
    watch.again();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual(["offline", "live"]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls).toHaveLength(3);
    watch.stop();
  });

  it("says that it can't reach the server, and lets go of what it knew", async () => {
    fails();
    for (const before of [first, { state: "offline" } as const]) expect(await look(LINK, before)).toEqual({ state: "offline" });
    expect(await look(LINK, { state: "unavailable", known })).toEqual({ state: "offline", known });
    gives(503);
    const old = await look(LINK, live);
    expect(old).toEqual({ state: "offline", known: { ...known, vehicle } });
    expect(offline(old, T + 179)).toEqual(old);
    expect(offline(old, T + 180)).toEqual({ state: "offline", known });
    expect(offline(old, T + 7200)).toEqual({ state: "ended", why: "expired" });
  });

  /** An answer that comes some seconds after it was asked for. */
  const after = (wait: number, body: object) => () => {
    vi.setSystemTime(Date.now() + wait * 1000);
    return Response.json(body);
  };

  it("counts an answer from when it was asked for, and never takes a slow one for live", async () => {
    // A second left when the server wrote it, and two on the way.
    answer = after(2, { ...answered, expiresAt: T + 1 });
    expect(await look(LINK, first)).toEqual({ state: "ended", why: "expired" });
    vi.setSystemTime(T * 1000);
    answer = after(65, answered);
    expect(await look(LINK, first)).toEqual({ state: "offline", known: { ...known, until: known.until + 65, vehicle } });
    // Its time may be up, or the server may only just have written it.
    vi.setSystemTime(T * 1000);
    answer = after(65, { ...answered, expiresAt: T + 60 });
    expect(await look(LINK, first)).toMatchObject({ state: "offline", known: { until: T + 125 } });
  });

  it("doesn't take an odd answer for the end", async () => {
    gives(200, { ...answered, expiresAt: undefined });
    expect(await look(LINK, live)).toEqual({ state: "offline", known: { ...known, vehicle } });
  });

  it("doesn't keep asking at once while every answer is slow", async () => {
    answer = after(12, answered);
    const { stop } = watchRide(LINK, () => {}, { hidden: false, addEventListener() {}, removeEventListener() {} } as unknown as Document);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(calls).toHaveLength(2);
    stop();
  });

  it("asks again at once after a slow answer", async () => {
    const seen: string[] = [];
    answer = () => {
      gives(410);
      return after(65, answered)();
    };
    watchRide(LINK, (w) => seen.push(w.state), { hidden: false, addEventListener() {}, removeEventListener() {} } as unknown as Document);
    await vi.advanceTimersByTimeAsync(1);
    expect([seen[0], seen.at(-1), calls.length]).toEqual(["offline", "ended", 2]);
  });

  it("ends for good", async () => {
    for (const status of [410, 400, 404]) {
      gives(status);
      expect(await look(LINK, live)).toEqual({ state: "ended" });
    }
    gives(410, { error: "arrived" });
    expect(await look(LINK, live)).toEqual({ state: "ended", why: "arrived" });
    gives(200, answered);
    expect(await look(LINK, { state: "ended" })).toEqual({ state: "ended" });
  });

  it("says that the time is up to whoever watched until then", async () => {
    gives(410);
    vi.setSystemTime((T + 7199) * 1000);
    expect(await look(LINK, live)).toEqual({ state: "ended" });
    vi.setSystemTime((T + 7200) * 1000);
    expect(await look(LINK, live)).toEqual({ state: "ended", why: "expired" });
  });

  it("doesn't tell of being offline again before there is an answer", async () => {
    const seen: string[] = [];
    gives(200, { ...answered, state: "unavailable", vehicle: null });
    const watch = watchRide(LINK, (w) => seen.push(w.state), { hidden: false, addEventListener() {}, removeEventListener() {} } as unknown as Document);
    await vi.advanceTimersByTimeAsync(0);
    fails();
    await vi.advanceTimersByTimeAsync(60_000);
    const before = seen.length;
    answer = () => new Promise(() => {});
    watch.again();
    expect(seen).toHaveLength(before);
    expect(seen.at(-1)).toBe("offline");
    watch.stop();
  });

  it("looks every 15 seconds, rests while hidden, and stops at the end", async () => {
    let shown = () => {};
    const page = { hidden: false, addEventListener: (_: string, run: () => void) => void (shown = run), removeEventListener: vi.fn() };
    const seen: string[] = [];
    gives(200, answered);
    watchRide(LINK, (w) => seen.push(w.state), page as unknown as Document);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(seen).toEqual(["live", "live"]);
    page.hidden = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(2);
    page.hidden = false;
    shown();
    // Until there is an answer.
    expect(seen.at(-1)).toBe("offline");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(3);
    gives(410);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).toEqual(["live", "live", "offline", "live", "ended"]);
    expect(calls).toHaveLength(4);
    expect(page.removeEventListener).toHaveBeenCalled();
  });

  it("goes on after a mistake in showing it, and drops an old vehicle when it is shown again offline", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let shown = () => {};
    const page = { hidden: false, addEventListener: (_: string, run: () => void) => void (shown = run), removeEventListener() {} };
    const seen: Watching[] = [];
    gives(200, answered);
    const { stop } = watchRide(LINK, (w) => {
      seen.push(w);
      throw new Error("drawing");
    }, page as unknown as Document);
    await vi.advanceTimersByTimeAsync(0);
    fails();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(seen.at(-1)).toMatchObject({ state: "offline", known: { vehicle } });
    page.hidden = true;
    await vi.advanceTimersByTimeAsync(3_600_000);
    page.hidden = false;
    // An answer that never comes.
    answer = () => new Promise(() => {});
    shown();
    expect(seen.at(-1)).toEqual({ state: "offline", known });
    expect(calls).toHaveLength(3);
    stop();
    vi.restoreAllMocks();
  });

  describe("when the link's time is up", () => {
    /** Four seconds left, and what it was then. */
    const start = async (more: object = {}) => {
      let shown = () => {};
      const page = { hidden: false, addEventListener: (_: string, run: () => void) => void (shown = run), removeEventListener() {} };
      const seen: Watching[] = [];
      gives(200, { ...answered, expiresAt: T + 4, ...more });
      const watch = watchRide(LINK, (w) => seen.push(w), page as unknown as Document);
      await vi.advanceTimersByTimeAsync(0);
      return { page, seen, watch, show: () => shown() };
    };
    const expired = { state: "ended", why: "expired" };

    it.each([["live", {}], ["coming", { state: "coming", vehicle: null }], ["unavailable", { state: "unavailable", vehicle: null }]])("ends by the clock, without another look (%s)", async (state, more) => {
      const { seen } = await start(more);
      fails();
      await vi.advanceTimersByTimeAsync(3000);
      expect(seen.map((w) => w.state)).toEqual([state]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen.at(-1)).toEqual(expired);
      await vi.advanceTimersByTimeAsync(60_000);
      expect([seen.length, calls.length]).toEqual([2, 1]);
    });

    it("also while it is offline, and hears nothing of a look that is under way", async () => {
      const { seen, watch } = await start();
      fails();
      watch.again();
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.at(-1)!.state).toBe("offline");
      let late = (_: Response) => {};
      answer = () => new Promise((done) => (late = done));
      watch.again();
      await vi.advanceTimersByTimeAsync(4000);
      expect(seen.at(-1)).toEqual(expired);
      late(Response.json(answered));
      watch.again();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([seen.length, seen.at(-1), calls.length]).toEqual([3, expired, 3]);
    });

    it("shows nothing old to whoever comes back after it", async () => {
      const { page, seen, show } = await start();
      page.hidden = true;
      show();
      // The device slept, so no timer ran.
      vi.setSystemTime((T + 3600) * 1000);
      page.hidden = false;
      show();
      expect(seen.at(-1)).toEqual(expired);
      expect(calls).toHaveLength(1);
    });

    it("isn't put off by a slow answer", async () => {
      answer = after(65, answered);
      expect(await look(LINK, live)).toMatchObject({ state: "offline", known: { until: known.until } });
    });
  });

  it("tells nothing more once it is stopped", async () => {
    gives(200, answered);
    const show = vi.fn();
    watchRide(LINK, show, { hidden: false, addEventListener() {}, removeEventListener() {} } as unknown as Document).stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(show).not.toHaveBeenCalled();
  });
});
