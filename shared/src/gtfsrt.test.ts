import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFeed, FeedDecodeError } from "./gtfsrt";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../worker/test/fixtures/${name}`, import.meta.url)));

describe("decodeFeed", () => {
  it("reads the header and vehicle positions of the recorded Muni feed", () => {
    const feed = decodeFeed(fixture("muni_vp.pb"));
    expect(feed.timestamp).toBeGreaterThan(1_790_000_000);
    const vehicles = feed.entities.flatMap((e) => (e.vehicle ? [e.vehicle] : []));
    expect(vehicles.length).toBeGreaterThan(400);
    const v = vehicles.find((x) => x.position)!;
    expect(v.position!.lat).toBeGreaterThan(37.6);
    expect(v.position!.lat).toBeLessThan(37.9);
    expect(v.vehicleId).not.toBe("");
  });

  it("reads trip updates with stop times", () => {
    const feed = decodeFeed(fixture("bart_tu.pb"));
    const tus = feed.entities.flatMap((e) => (e.tripUpdate ? [e.tripUpdate] : []));
    expect(tus.length).toBeGreaterThan(10);
    const stu = tus[0]!.stopTimeUpdates[0]!;
    expect(stu.stopId).not.toBe("");
    expect((stu.arrival ?? stu.departure)!).toBeGreaterThan(1_790_000_000);
  });

  it("throws FeedDecodeError for empty or garbage bytes", () => {
    expect(() => decodeFeed(new Uint8Array())).toThrow(FeedDecodeError);
    expect(() => decodeFeed(new TextEncoder().encode("<html>429 Too Many Requests</html>"))).toThrow(FeedDecodeError);
  });
});
