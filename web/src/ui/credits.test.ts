import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CORNER_CREDIT, CORNER_OSM, CREDITS, SF_CREDITS, SFMTA_NOTICE } from "./credits";

// The wording here is required by the data and art licences; these keep an edit from dropping it.
describe("credits", () => {
  const byId = (id: string) => CREDITS.find((c) => c.id === id);

  it("credits 511.org as its terms ask, with a link, in the list and in the corner", () => {
    expect(byId("511")).toMatchObject({ text: "Data provided by 511.org", href: "https://511.org" });
    expect(CORNER_CREDIT).toEqual({ text: "Powered by 511.org", href: "https://511.org" });
  });

  it("credits OpenStreetMap under the ODbL, linking to its copyright page", () => {
    expect(byId("osm")).toMatchObject({ text: "© OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright" });
    // On the map itself, without a tap.
    expect(CORNER_OSM).toEqual({ text: "© OpenStreetMap", href: "https://www.openstreetmap.org/copyright" });
  });

  it("links back to BART", () => {
    expect(byId("bart")?.href).toBe("https://www.bart.gov");
  });

  it("credits the building, municipal and aerial surveys behind the illustrated map", () => {
    expect(byId("lidar")).toMatchObject({ text: "USGS 3DEP", href: "https://www.usgs.gov/3d-elevation-program" });
    expect(byId("city")).toMatchObject({ text: "DataSF", what: "Streets, parks and parcels", href: "https://data.sf.gov/" });
    expect(byId("noaa")).toMatchObject({
      text: "NOAA National Geodetic Survey", what: "Aerial imagery (2025)", href: "https://www.fisheries.noaa.gov/inport/item/75476",
    });
    expect(byId("usda")).toMatchObject({
      text: "USDA-FSA Aerial Photography Field Office", what: "Aerial imagery (2022)", href: "https://www.fisheries.noaa.gov/inport/item/70527",
    });
  });

  it("credits what All SF is drawn from, with the full notices last", () => {
    const ids = SF_CREDITS.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["511", "bart", "osm", "lidar", "city", "usda", "sfmta", "caltrain", "ggt", "samtrans", "census", "terrain"]));
    // Tilezen, which made the elevation tiles, asks for both.
    expect(SF_CREDITS.find((c) => c.id === "terrain")?.what).toBe("Elevation, from USGS and NOAA");
    for (const list of [CREDITS, SF_CREDITS]) expect(list.at(-1)?.href).toMatch(/NOTICE\.md$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("carries SFMTA's notice word for word, as NOTICE.md has it", () => {
    const notice = readFileSync(new URL("../../../NOTICE.md", import.meta.url), "utf8").replace(/\n\s*>? ?/g, " ").replace(/\s+/g, " ");
    for (const text of SFMTA_NOTICE) expect(notice).toContain(text.replace(/[“”]/g, '"'));
  });

  it("links only over https", () => {
    for (const c of [...CREDITS, ...SF_CREDITS]) expect(c.href).toMatch(/^https:\/\//);
  });
});
