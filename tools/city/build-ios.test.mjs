import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { iosSource, widgetSource } from "./build-ios.mjs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

it("ships the same planner and map data on iOS and web", async () => {
  const js = read("shared/data/city-planner.js");
  expect(js === await iosSource(), "Run node tools/city/build-ios.mjs").toBe(true);
  const cityNetworkJSON = read("shared/data/city-network.json");
  const { rail, grid } = JSON.parse(cityNetworkJSON);
  expect(rail).toEqual(JSON.parse(read("web/public/sf/rail.json")));
  expect(grid).toEqual(JSON.parse(read("worker/src/sf-elevation.json")));
  const result = runInNewContext(js + '\nCityPlanner.search("Church")[0].name', { cityNetworkJSON });
  expect(result).toBe("Church");
});

it("ships the widget's script with the stops of today's map", async () => {
  expect(read("shared/data/stop-departures.js") === await widgetSource(), "Run node tools/city/build-ios.mjs").toBe(true);
});
