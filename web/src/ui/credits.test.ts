import { describe, expect, it } from "vitest";
import { CORNER_CREDIT, CREDITS } from "./credits";

// The wording here is required by the data and art licences; these keep an edit from dropping it.
describe("credits", () => {
  const byId = (id: string) => CREDITS.find((c) => c.id === id);

  it("credits 511.org as its terms ask, with a link, in the list and in the corner", () => {
    expect(byId("511")).toMatchObject({ text: "Data provided by 511.org", href: "https://511.org" });
    expect(CORNER_CREDIT).toEqual({ text: "Powered by 511.org", href: "https://511.org" });
  });

  it("credits OpenStreetMap under the ODbL, linking to its copyright page", () => {
    expect(byId("osm")).toMatchObject({ text: "© OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright" });
  });

  it("links back to BART and names the source of the map imagery", () => {
    expect(byId("bart")?.href).toBe("https://www.bart.gov");
    expect(byId("imagery")?.text).toMatch(/Google Earth/);
  });

  it("credits the building, municipal and aerial surveys behind the illustrated map", () => {
    expect(byId("lidar")).toMatchObject({ text: "USGS 3DEP", href: "https://www.usgs.gov/3d-elevation-program" });
    expect(byId("city")).toMatchObject({ text: "DataSF", what: "Streets, parks and parcels", href: "https://data.sf.gov/" });
    expect(byId("noaa")).toMatchObject({
      text: "NOAA National Geodetic Survey", what: "Aerial imagery (2025)", href: "https://www.fisheries.noaa.gov/inport/item/75476",
    });
    expect(byId("usda")).toMatchObject({
      text: "USDA-FSA Aerial Photography Field Office", what: "Castro aerial imagery (2022)", href: "https://www.fisheries.noaa.gov/inport/item/70527",
    });
  });

  it("links only over https", () => {
    for (const c of CREDITS) if (c.href) expect(c.href).toMatch(/^https:\/\//);
  });
});
