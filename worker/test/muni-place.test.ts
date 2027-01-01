import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFeed } from "../../shared/src/gtfsrt";
import { encodeFeed } from "../../shared/src/testing/rt-encode";
import { along, placesOf } from "../src/muni-place";
import { MuniSchedule, type ScheduleData } from "../src/muni-schedule";

const schedule = new MuniSchedule(JSON.parse(readFileSync(new URL("../src/muni-schedule.json", import.meta.url), "utf8")) as ScheduleData);
const feed = decodeFeed(new Uint8Array(readFileSync(new URL("./fixtures/muni_vp.pb", import.meta.url))));

describe("how far along its trip a Muni vehicle is", () => {
  it("is known for nearly all that name a trip and a stop", () => {
    const places = placesOf(feed);
    let named = 0, known = 0;
    for (const { vehicle: v } of feed.entities) {
      const place = places[`muni:${v!.vehicleId}`];
      if (!v!.trip) expect(place).toBeNull();
      if (!v!.trip || !place) continue;
      named++;
      const found = along(place, v!.trip.routeId, v!.trip.directionId, v!.trip.tripId, schedule);
      if (found && found.made.length + found.left.length > 0) known++;
    }
    expect(named).toBeGreaterThan(400);
    expect(known / named).toBeGreaterThan(0.95);
  });

  it("counts a stop as made once it has stopped there, and the last as soon as it is nearly there", () => {
    const { vehicle: v } = feed.entities.find(({ vehicle }) => vehicle?.trip?.routeId === "N" && vehicle.stopSequence)!;
    const { tripId, directionId } = v!.trip!;
    const ids = schedule.stopsOf("N", tripId, v!.stopId, v!.stopSequence)!;
    const made = (at: number, status: number) => along([ids[at - 1]!, at, status], "N", directionId, tripId, schedule)!.made.length;
    const [third, last] = [made(3, 1), made(ids.length, 1)];
    expect([made(3, 2), made(3, 0), made(4, 2)]).toEqual([third - 1, third - 1, third]);
    expect([made(ids.length, 2), made(ids.length, 0)]).toEqual([last - 1, last]);
    expect(along([ids[2]!, 0, 1], "N", directionId, tripId, schedule)!.made).toHaveLength(third);
  });

  it("says nothing for a trip or a stop that the schedule doesn't have", () => {
    const trip = feed.entities.find(({ vehicle }) => vehicle?.trip?.routeId === "N")!.vehicle!.trip!;
    for (const [place, id] of [[["nowhere", 1, 1], trip.tripId], [["16995", 999, 1], trip.tripId], [["16995", 0, 1], "ADDED"], [null, trip.tripId]] as const) {
      expect(along(place && [...place], "N", trip.directionId, id, schedule)).toBeNull();
    }
  });

  it("reads the stop, its number and the status that the vehicle gives", () => {
    const at = { lat: 37.77, lon: -122.42, timestamp: 1 }, trip = { tripId: "1", routeId: "N" };
    const made = encodeFeed(1, { vehicles: [{ vehicleId: "1", trip, stopId: "16995", sequence: 4, status: 1, ...at }, { vehicleId: "2", trip, ...at }, { vehicleId: "3", ...at }] });
    expect(placesOf(decodeFeed(made))).toEqual({ "muni:1": ["16995", 4, 1], "muni:3": null });
  });
});
