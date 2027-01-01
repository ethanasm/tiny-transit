import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axiomRow, createLog } from "../src/axiom";
import { handleApi } from "../src/router";

const env = { AXIOM_TOKEN: "xaat-test-secret", AXIOM_DATASET: "logs" };
const line = (event: string, rest = {}) => JSON.stringify({ event, ...rest });

describe("Axiom logs", () => {
  let out: string[];
  let sent: { url: string; init: RequestInit }[];
  let waiting: Promise<unknown>[];
  let answer: () => Promise<Response>;
  const log = (e = env as Parameters<typeof createLog>[0]) =>
    createLog(e, {
      fetch: (url, init) => {
        sent.push({ url, init });
        return answer();
      },
      waitUntil: (p) => void waiting.push(p),
    });
  const rows = () => sent.map((s) => JSON.parse(String(s.init.body))[0]);

  beforeEach(() => {
    out = [];
    sent = [];
    waiting = [];
    answer = async () => new Response("{}");
    vi.spyOn(console, "log").mockImplementation((l) => void out.push(l));
    vi.spyOn(console, "error").mockImplementation((l) => void out.push(l));
  });
  afterEach(() => vi.restoreAllMocks());

  it("uses the other apps' columns and puts everything else in one map field", () => {
    expect(axiomRow(line("feed_error", { feed: "bart", status: 403, remaining: null }), new Date(0))).toEqual({
      _time: "1970-01-01T00:00:00.000Z",
      app: "tiny-transit",
      service: "tiny-transit",
      env: "production",
      level: "warn",
      event: "feed_error",
      msg: "feed_error",
      status: 403,
      fields: { feed: "bart", remaining: null },
    });
  });

  it("puts the cause where the dashboard's error tables look", () => {
    expect(axiomRow(line("refresh_failed", { feed: "bart", error: "TypeError" }), new Date())).toMatchObject({
      err: { message: "TypeError" },
      fields: { feed: "bart" },
    });
  });

  it("marks failures as errors and the rest as info", () => {
    const level = (event: string) => axiomRow(line(event), new Date()).level;
    expect(["refresh_failed", "snapshot_failed", "city_bart_error", "bart_estimate_error"].map(level)).toEqual(["error", "error", "error", "error"]);
    expect(["billing_failed", "accounts_misconfigured", "duplicate_subscription", "unknown_product"].map(level)).toEqual(["error", "error", "error", "error"]);
    expect(["sold_outside", "withdrawal_not_emailed", "notice_not_emailed", "no_visitor_country"].map(level)).toEqual(["error", "error", "error", "error"]);
    expect(level("feed_error")).toBe("warn");
    expect(["feed_ok", "feed_slow", "http.request"].map(level)).toEqual(["info", "info", "info"]);
  });

  it("marks a missing or refused 511 token as an error, but not BART refusing", () => {
    const level = (rest: object) => axiomRow(line("feed_error", rest), new Date()).level;
    expect(level({ feed: "muniTrips", error: "API_511_TOKEN is not set" })).toBe("error");
    expect(level({ feed: "regional", status: 401 })).toBe("error");
    expect(level({ feed: "muniTrips", status: 429 })).toBe("warn");
    expect(level({ feed: "bart", status: 403 })).toBe("warn");
    expect(level({ feed: "bartAlerts", status: 403 })).toBe("warn");
    expect(level({ feed: "bartElevators", status: 403 })).toBe("warn");
    expect(level({ feed: "muniAlerts", status: 403 })).toBe("error");
  });

  it("sends a line to the dataset and still prints it", async () => {
    log()(line("feed_ok", { feed: "muniTrips" }));
    await Promise.all(waiting);
    expect(sent[0]?.url).toBe("https://api.axiom.co/v1/datasets/logs/ingest");
    expect(new Headers(sent[0]?.init.headers).get("authorization")).toBe("Bearer xaat-test-secret");
    expect(rows()[0].fields).toEqual({ feed: "muniTrips" });
    expect(out).toEqual([line("feed_ok", { feed: "muniTrips" })]);
  });

  it("sends a sign-in but never prints it, with or without a token", async () => {
    const signIn = line("auth.signin", { provider: "google", platform: "web", free: false });
    log()(signIn);
    log({ AXIOM_DATASET: "logs" })(signIn);
    await Promise.all(waiting);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].event).toBe("auth.signin");
    expect(out).toEqual([]);
  });

  it("only prints when there is no token", () => {
    log({ AXIOM_DATASET: "logs" })(line("feed_ok"));
    expect(sent).toEqual([]);
    expect(out).toHaveLength(1);
  });

  it("survives Axiom refusing or not answering, and never prints the token", async () => {
    answer = async () => new Response("no", { status: 403 });
    log()(line("feed_ok"));
    await Promise.all(waiting);
    answer = async () => { throw new TypeError("failed with xaat-test-secret"); };
    log()(line("feed_ok"));
    await Promise.all(waiting);
    expect(out.filter((l) => l.includes("axiom_send_failed"))).toEqual([
      line("axiom_send_failed", { status: 403 }),
      line("axiom_send_failed", { error: "TypeError" }),
    ]);
    expect(out.join()).not.toContain("xaat");
  });

  it("does not throw on a line that is not JSON", () => {
    expect(() => log()("nonsense")).not.toThrow();
  });

  it("logs each API request without its query, address or an unknown path", async () => {
    const deps = { sfVehicles: async () => ({ vehicles: [] }), snapshot: async () => { throw new Error("down"); }, health: async () => { throw new Error("no store"); }, staticJson: "{}", log: log() };
    const get = (path: string) => handleApi(new Request(`https://x.test${path}`, { headers: { "cf-connecting-ip": "203.0.113.9" } }), deps);
    await get("/api/sf-vehicles?buses=1&from=home");
    await get("/api/jane@example.com");
    await get("/api/snapshot");
    // The uptime check's own requests are not logged, only a failure to answer them.
    await get("/api/health");
    expect(await get("/")).toBeNull();
    const requests = rows().filter((r) => r.event === "http.request");
    expect(requests.map((r) => [r.fields.route, r.status])).toEqual([["/api/sf-vehicles", 200], ["unmatched", 404], ["/api/snapshot", 503]]);
    expect(JSON.stringify(rows())).not.toMatch(/home|jane|203\.0/);
    // Requests stay out of Cloudflare's logs; the failure behind the 503 is in both.
    expect(out).toEqual([line("snapshot_failed", { error: "Error" }), line("health_failed", { error: "Error" })]);
  });
});
