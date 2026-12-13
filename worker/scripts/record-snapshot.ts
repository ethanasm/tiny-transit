// Writes shared/fixtures/snapshot.recorded.json: a real snapshot built by the poller from the
// feeds recorded in worker/test/fixtures (2026-12-12 around 18:30 Pacific), for the page to
// develop against. No network: fetch is stubbed with the recorded bytes.
//
//   npm run fixtures:recorded
import { readFileSync, writeFileSync } from "node:fs";
import type { StaticData } from "../../shared/src/contract";
import { decodeFeed } from "../../shared/src/gtfsrt";
import type { TripIndex } from "../../shared/src/lines";
import { memoryStore, Poller } from "../src/poller";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url));
const feeds = {
  vp: new Uint8Array(read("../test/fixtures/muni_vp.pb")),
  tu: new Uint8Array(read("../test/fixtures/muni_tu.pb")),
  bart: new Uint8Array(read("../test/fixtures/bart_tu.pb")),
};
const staticData = JSON.parse(read("../../shared/data/static.json").toString()) as StaticData;
const index = JSON.parse(read("../../shared/data/trip-index.json").toString()) as TripIndex;

const poller = new Poller({
  fetch: async (url) => {
    const body = url.includes("vehiclepositions") ? feeds.vp : url.includes("tripupdates") ? feeds.tu : feeds.bart;
    return new Response(body.slice(), { status: 200 });
  },
  token: "recorded",
  staticData,
  index,
  store: memoryStore(),
  log: () => {},
});

// Shortly after the Muni capture, as a visitor would have seen it.
const now = decodeFeed(feeds.vp).timestamp + 5;
const snapshot = await poller.snapshot(now);
writeFileSync(new URL("../../shared/fixtures/snapshot.recorded.json", import.meta.url), JSON.stringify(snapshot, null, 1) + "\n");
const count = (agency: string) => snapshot.vehicles.filter((v) => v.agency === agency).length;
console.log(`snapshot at ${now}: ${count("muni")} Muni and ${count("bart")} BART vehicles, ${snapshot.trips.length} trips`);
