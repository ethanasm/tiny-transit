import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let answers: Record<string, number[]>;
let asked: string[];
let access: typeof import("./access");

beforeEach(async () => {
  vi.resetModules();
  access = await import("./access");
  asked = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const status = answers[url]?.shift() ?? 200;
    if (!status) throw new TypeError("offline");
    return new Response("{}", { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("live data", () => {
  it("asks for nothing more while the server lets everyone in", async () => {
    answers = {};
    expect((await access.liveFetch("/live")).status).toBe(200);
    expect(asked).toEqual(["/live"]);
  });
  it("gets a new pass when the last one has run out, once for two requests", async () => {
    answers = { "/live": [402], "/other": [402] };
    const both = await Promise.all([access.liveFetch("/live"), access.liveFetch("/other")]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(asked.filter((u) => u === "/api/pass")).toHaveLength(1);
    expect(access.isClosed()).toBe(false);
  });
  it("closes for someone signed out or not subscribed, and stops asking", async () => {
    for (const status of [401, 402]) {
      vi.resetModules();
      access = await import("./access");
      answers = { "/live": [402], "/api/pass": [status] };
      const closed = vi.fn();
      access.whenClosed(closed);
      await expect(access.liveFetch("/live")).rejects.toBeInstanceOf(access.ClosedError);
      expect(closed).toHaveBeenCalledOnce();
      asked = [];
      await expect(access.liveFetch("/live")).rejects.toBeInstanceOf(access.ClosedError);
      expect(asked).toEqual([]);
      access.whenClosed(closed);
      expect(closed).toHaveBeenCalledTimes(2);
    }
  });
  it("closes when the browser won't keep the pass", async () => {
    answers = { "/live": [402, 402] };
    await expect(access.liveFetch("/live")).rejects.toBeInstanceOf(access.ClosedError);
  });
  it("stays open to a subscriber when the server or the network is in trouble", async () => {
    for (const trouble of [503, 429, 0]) {
      answers = { "/live": [402], "/api/pass": [trouble] };
      await expect(access.liveFetch("/live")).rejects.toThrow();
      expect(access.isClosed()).toBe(false);
    }
  });
});
